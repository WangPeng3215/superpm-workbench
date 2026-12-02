import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { projectRoot } from "../config/index.js";
import type { SqlDatabase } from "./database.js";

export const MYSQL_SCHEMA_VERSION = 2;
const sourceMigrationsDir = join(projectRoot, "apps/server/drizzle-mysql");
const defaultMigrationsDir = existsSync(sourceMigrationsDir)
  ? sourceMigrationsDir
  : join(projectRoot, "apps/server/dist/drizzle-mysql");

/** Statements are explicitly delimited so trigger bodies keep their semicolons. */
export function mysqlMigrationStatements(source: string): string[] {
  return source
    .split("-- statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
}

/** MySQL DDL commits implicitly; interrupted migrations require explicit repair. */
export async function migrateMysql(
  db: SqlDatabase,
  migrationsDir = defaultMigrationsDir,
): Promise<void> {
  await db.isolatedConnection(async () => {
    const lock = await db
      .prepare(
        "SELECT GET_LOCK(CONCAT('superpm_schema_',LEFT(SHA2(DATABASE(),256),40)),30) AS acquired",
      )
      .get<{ acquired: number }>();
    if (lock?.acquired !== 1)
      throw new Error("Could not acquire the MySQL schema migration lock");
    try {
      const files = (await readdir(migrationsDir))
        .filter((file) => /^[0-9]+_.*[.]sql$/.test(file))
        .sort();
      const ledger = await db
        .prepare(
          "SELECT 1 AS present FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='mysql_schema_migrations'",
        )
        .get();
      const applied = ledger
        ? await db
            .prepare(
              "SELECT version,checksum,status FROM mysql_schema_migrations ORDER BY version",
            )
            .all<{ version: number; checksum: string; status: string }>()
        : [];
      const pending: {
        file: string;
        version: number;
        source: string;
        checksum: string;
      }[] = [];
      const versions = new Set<number>();
      for (const file of files) {
        const version = Number(file.split("_")[0]);
        if (
          !Number.isSafeInteger(version) ||
          version < 1 ||
          versions.has(version)
        )
          throw new Error(
            "MySQL migration artifact versions must be unique positive integers",
          );
        versions.add(version);
        const source = await readFile(join(migrationsDir, file), "utf8");
        const checksum = createHash("sha256").update(source).digest("hex");
        const previous = applied.find((row) => row.version === version);
        if (previous) {
          if (previous.checksum !== checksum)
            throw new Error(
              `MySQL migration ${file} checksum does not match the applied artifact`,
            );
          if (previous.status !== "applied")
            throw new Error(
              `MySQL migration ${file} is ${previous.status}; repair the isolated schema before retrying`,
            );
          continue;
        }
        pending.push({ file, version, source, checksum });
      }
      if (applied.some((row) => !versions.has(row.version)))
        throw new Error(
          "MySQL contains a migration version missing from this application artifact",
        );
      if (!pending.length) return;
      const applyPending = async () => {
        if (!ledger)
          await db.exec(
            "CREATE TABLE mysql_schema_migrations (version INT PRIMARY KEY, checksum CHAR(64) NOT NULL, status VARCHAR(20) NOT NULL, started_at VARCHAR(32) NOT NULL, applied_at VARCHAR(32) NULL, error_code VARCHAR(64) NULL) ENGINE=InnoDB",
          );
        for (const { file, version, source, checksum } of pending) {
          await db
            .prepare(
              "INSERT INTO mysql_schema_migrations(version,checksum,status,started_at) VALUES (?,?,'applying',?)",
            )
            .run(version, checksum, new Date().toISOString());
          let statement = 0;
          try {
            for (const sql of mysqlMigrationStatements(source)) {
              statement += 1;
              await db.exec(sql);
            }
            await db
              .prepare(
                "UPDATE mysql_schema_migrations SET status='applied',applied_at=? WHERE version=?",
              )
              .run(new Date().toISOString(), version);
          } catch (error) {
            const code = String(
              (error as { code?: string }).code ?? "MIGRATION_FAILED",
            ).slice(0, 64);
            await db
              .prepare(
                "UPDATE mysql_schema_migrations SET status='failed',error_code=? WHERE version=?",
              )
              .run(code, version);
            throw new Error(
              `MySQL migration ${file} failed at statement ${statement} (${code}); DDL may already be applied`,
              { cause: error },
            );
          }
        }
      };
      const maintenance = await db
        .prepare(
          "SELECT 1 AS present FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='server_maintenance_lock'",
        )
        .get();
      if (!maintenance) {
        await applyPending();
        return;
      }
      // Keep the exclusion lease on another connection: every DDL statement can
      // commit implicitly, so using the DDL session would release the row lock.
      await db.isolatedConnection(() =>
        db.transaction(async () => {
          try {
            const row = await db
              .prepare(
                "SELECT id FROM server_maintenance_lock WHERE id=1 FOR UPDATE NOWAIT",
              )
              .get();
            if (!row) throw new Error("Missing maintenance singleton");
          } catch {
            throw new Error(
              "Pending MySQL migrations require stopping every superPM HTTP/MCP service first",
            );
          }
          await db.isolatedConnection(applyPending);
        })(),
      );
    } finally {
      await db
        .prepare(
          "SELECT RELEASE_LOCK(CONCAT('superpm_schema_',LEFT(SHA2(DATABASE(),256),40)))",
        )
        .get();
    }
  });
}
