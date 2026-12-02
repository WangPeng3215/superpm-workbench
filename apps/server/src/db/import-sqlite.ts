import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdtemp,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { tmpdir } from "node:os";
import type { SqlDatabase } from "./database.js";
import { SCHEMA_VERSION } from "./migrate.js";
import { MYSQL_SCHEMA_VERSION } from "./mysql-migrate.js";
import { withOfflineMaintenance } from "./maintenance.js";
import { verifyMysqlForeignKeys } from "./mysql-integrity.js";
export { verifyMysqlForeignKeys } from "./mysql-integrity.js";

interface LegacyColumn {
  name: string;
  pk: number;
}
interface TableDigest {
  rows: number;
  sha256: string;
}
interface WorkspaceDigest {
  files: { path: string; bytes: number; sha256: string }[];
  bytes: number;
  sha256: string;
}
export interface SqliteImportReport {
  sourceFile: string;
  sourceSha256: string;
  legacySchemaVersion: number;
  mysqlSchemaVersion: number;
  startedAt: string;
  completedAt: string;
  tables: Record<string, TableDigest>;
  workspace?: WorkspaceDigest;
}
export interface SqliteImportOptions {
  sourcePath: string;
  target: SqlDatabase;
  /** Read-only manifest; this command never copies or replaces workspace files. */
  sourceWorkspacePath?: string;
}

function quote(name: string): string {
  return "`" + name.replaceAll("`", "``") + "`";
}
function canonical(row: Record<string, unknown>, columns: string[]): string {
  return (
    JSON.stringify(
      columns.map((column) => {
        const value = row[column];
        if (Buffer.isBuffer(value)) return { base64: value.toString("base64") };
        if (
          typeof value === "number" &&
          Number.isInteger(value) &&
          !Number.isSafeInteger(value)
        )
          throw new Error("Source integer exceeds the supported range");
        return value;
      }),
    ) + String.fromCharCode(10)
  );
}
async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path))
    hash.update(chunk as Buffer);
  return hash.digest("hex");
}
async function sqliteFileDigests(
  path: string,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const suffix of ["", "-wal"]) {
    try {
      if (suffix !== "" && (await lstat(path + suffix)).size === 0) continue;
      result[suffix] = await fileSha256(path + suffix);
    } catch (error) {
      if (suffix === "" || (error as NodeJS.ErrnoException).code !== "ENOENT")
        throw error;
    }
  }
  return result;
}
async function workspaceDigest(path: string): Promise<WorkspaceDigest> {
  const root = await realpath(path);
  if ((await lstat(path)).isSymbolicLink())
    throw new Error("Workspace root cannot be a symbolic link");
  const files: WorkspaceDigest["files"] = [];
  async function walk(directory: string): Promise<void> {
    for (const entry of (
      await readdir(directory, { withFileTypes: true })
    ).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(directory, entry.name);
      const info = await lstat(full);
      if (info.isSymbolicLink())
        throw new Error("Workspace manifest refuses symbolic links");
      const distance = relative(root, await realpath(full));
      if (distance.startsWith("..") || isAbsolute(distance))
        throw new Error("Workspace file escapes the configured root");
      if (info.isDirectory()) await walk(full);
      else if (info.isFile())
        files.push({
          path: distance.split(String.fromCharCode(92)).join("/"),
          bytes: info.size,
          sha256: await fileSha256(full),
        });
    }
  }
  await walk(root);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    files,
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    sha256: createHash("sha256").update(JSON.stringify(files)).digest("hex"),
  };
}

/** Offline, one-time import. The source is opened read-only and never migrated. */
export async function importSqlite(
  options: SqliteImportOptions,
): Promise<SqliteImportReport> {
  const startedAt = new Date().toISOString();
  const sourceDigests = await sqliteFileDigests(options.sourcePath);
  // WAL readers can create sidecars even with SQLite's read-only flag. Open an
  // immutable input copy so the original source directory receives no writes.
  const snapshotRoot = await mkdtemp(join(tmpdir(), "superpm-sqlite-import-"));
  const snapshotPath = join(snapshotRoot, "source.sqlite");
  let source: Database.Database;
  try {
    await copyFile(options.sourcePath, snapshotPath);
    if (sourceDigests["-wal"])
      await copyFile(options.sourcePath + "-wal", snapshotPath + "-wal");
    if (
      JSON.stringify(sourceDigests) !==
      JSON.stringify(await sqliteFileDigests(snapshotPath))
    )
      throw new Error(
        "Source SQLite changed while taking the read-only import snapshot",
      );
    source = new Database(snapshotPath, {
      readonly: true,
      fileMustExist: true,
    });
  } catch (error) {
    await rm(snapshotRoot, { recursive: true, force: true });
    throw error;
  }
  const target = options.target;
  try {
    source.pragma("query_only = ON");
    source.exec("BEGIN");
    if (source.pragma("integrity_check", { simple: true }) !== "ok")
      throw new Error("Source SQLite integrity check failed");
    if ((source.pragma("foreign_key_check") as unknown[]).length)
      throw new Error("Source SQLite contains invalid foreign keys");
    const legacyVersion = (
      source
        .prepare("SELECT MAX(version) AS version FROM schema_migrations")
        .get() as { version: number }
    ).version;
    // Schema 0028 changes only optimization status values and their CHECK;
    // keep the established 0027 import source usable without migrating it.
    if (![27, SCHEMA_VERSION].includes(legacyVersion))
      throw new Error(
        `Unsupported SQLite schema version ${legacyVersion}; expected 27 or ${SCHEMA_VERSION}`,
      );
    const sourceTables = source
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name<>'schema_migrations' ORDER BY name",
      )
      .all() as { name: string }[];
    const tables = sourceTables.map(({ name }) => {
      const metadata = source
        .prepare(`PRAGMA table_info(${quote(name)})`)
        .all() as LegacyColumn[];
      const columns = metadata.map((column) => column.name);
      const primary = metadata
        .filter((column) => column.pk)
        .sort((a, b) => a.pk - b.pk)
        .map((column) => column.name);
      return {
        name,
        columns,
        order: (primary.length ? primary : columns).map(quote).join(","),
      };
    });
    const workspace = options.sourceWorkspacePath
      ? await workspaceDigest(options.sourceWorkspacePath)
      : undefined;
    const imported: Record<string, TableDigest> = {};
    await withOfflineMaintenance(target, async () => {
      const lock = await target
        .prepare(
          "SELECT GET_LOCK(CONCAT('superpm_import_',LEFT(SHA2(DATABASE(),256),40)),30) AS acquired",
        )
        .get<{ acquired: number }>();
      if (lock?.acquired !== 1)
        throw new Error("Could not acquire the MySQL import lock");
      try {
        const targetTables = await target
          .prepare(
            "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME",
          )
          .all<{ name: string }>();
        const newTables = new Set([
          "mysql_schema_migrations",
          "app_sequences",
          "server_maintenance_lock",
          "teams",
          "team_members",
          "team_admin_audit",
          "auth_sessions",
        ]);
        const missing = targetTables.filter(
          ({ name }) =>
            !newTables.has(name) &&
            !tables.some((table) => table.name === name),
        );
        if (missing.length)
          throw new Error(
            `Source SQLite is missing expected tables: ${missing.map((table) => table.name).join(",")}`,
          );
        for (const { name } of targetTables) {
          if (
            name === "mysql_schema_migrations" ||
            name === "app_sequences" ||
            name === "server_maintenance_lock"
          )
            continue;
          const count = await target
            .prepare(`SELECT COUNT(*) AS n FROM ${quote(name)}`)
            .get<{ n: number }>();
          if (count?.n)
            throw new Error(
              `MySQL import requires an empty target; ${name} already contains data`,
            );
        }
        const migration = await target
          .prepare("SELECT status FROM mysql_schema_migrations WHERE version=?")
          .get<{ status: string }>(MYSQL_SCHEMA_VERSION);
        if (migration?.status !== "applied")
          throw new Error("Target MySQL schema has not been migrated");
        for (const table of tables) {
          if (!targetTables.some((x) => x.name === table.name))
            throw new Error(`Source table is unsupported: ${table.name}`);
          const columns = await target
            .prepare(
              "SELECT COLUMN_NAME AS name,EXTRA AS extra FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?",
            )
            .all<{ name: string; extra: string }>(table.name);
          if (
            table.columns.some(
              (name) => !columns.some((column) => column.name === name),
            )
          )
            throw new Error(
              `Source columns do not match MySQL table ${table.name}`,
            );
          const required = columns.filter(
            (column) =>
              !/VIRTUAL GENERATED|STORED GENERATED/.test(column.extra) &&
              !(
                table.name === "users" &&
                ["auth_version", "version", "must_change_password"].includes(
                  column.name,
                )
              ),
          );
          if (required.some((column) => !table.columns.includes(column.name)))
            throw new Error(
              `Source columns are missing from MySQL table ${table.name}`,
            );
        }
        await target.exec("SET FOREIGN_KEY_CHECKS=0");
        await target.exec("SET @superpm_importing=1");
        try {
          await target.transaction(async () => {
            for (const table of tables) {
              const hash = createHash("sha256");
              let rows = 0;
              const statement = target.prepare(
                `INSERT INTO ${quote(table.name)} (${table.columns.map(quote).join(",")}) VALUES (${table.columns.map(() => "?").join(",")})`,
              );
              for (const row of source
                .prepare(
                  `SELECT * FROM ${quote(table.name)} ORDER BY ${table.order}`,
                )
                .iterate() as Iterable<Record<string, unknown>>) {
                // Normalize the snapshot row only. Both legacy states mean
                // work is in progress, including points linked to a requirement.
                if (
                  table.name === "optimization_points" &&
                  legacyVersion === 27 &&
                  ["evaluating", "converted"].includes(String(row.status))
                )
                  row.status = "in_progress";
                hash.update(canonical(row, table.columns));
                await statement.run(
                  ...table.columns.map((column) => row[column]),
                );
                rows += 1;
              }
              const expected = hash.digest("hex");
              const actual = createHash("sha256");
              let actualRows = 0;
              for (let offset = 0; ; offset += 500) {
                const batch = await target
                  .prepare(
                    `SELECT ${table.columns.map(quote).join(",")} FROM ${quote(table.name)} ORDER BY ${table.order} LIMIT 500 OFFSET ${offset}`,
                  )
                  .all<Record<string, unknown>>();
                for (const row of batch) {
                  actual.update(canonical(row, table.columns));
                  actualRows += 1;
                }
                if (batch.length < 500) break;
              }
              if (rows !== actualRows || expected !== actual.digest("hex"))
                throw new Error(
                  `Imported content checksum failed: ${table.name}`,
                );
              imported[table.name] = { rows, sha256: expected };
            }
            await verifyMysqlForeignKeys(target);
            for (const [table, column, prefix] of [
              ["requirements", "requirement_no", "REQ-"],
              ["projects", "project_no", "PRJ-"],
            ] as const) {
              const rows = source
                .prepare(
                  `SELECT ${quote(column)} AS value FROM ${quote(table)}`,
                )
                .all() as { value: string }[];
              const max = rows.reduce((highest, row) => {
                const value = row.value.startsWith(prefix)
                  ? Number(row.value.slice(prefix.length))
                  : NaN;
                if (!Number.isSafeInteger(value) || value < 0)
                  throw new Error(`Invalid legacy number in ${table}`);
                return Math.max(highest, value);
              }, 0);
              await target
                .prepare("UPDATE app_sequences SET value=? WHERE name=?")
                .run(max, table);
            }
            if (
              JSON.stringify(sourceDigests) !==
              JSON.stringify(await sqliteFileDigests(options.sourcePath))
            )
              throw new Error(
                "Source SQLite changed during import; keep all source writers stopped",
              );
            if (
              workspace &&
              JSON.stringify(workspace) !==
                JSON.stringify(
                  await workspaceDigest(options.sourceWorkspacePath!),
                )
            )
              throw new Error("Source workspace changed during import");
          })();
        } finally {
          await target.exec("SET @superpm_importing=0");
          await target.exec("SET FOREIGN_KEY_CHECKS=1");
        }
      } finally {
        await target
          .prepare(
            "SELECT RELEASE_LOCK(CONCAT('superpm_import_',LEFT(SHA2(DATABASE(),256),40)))",
          )
          .get();
      }
    });
    return {
      sourceFile: basename(options.sourcePath),
      sourceSha256: sourceDigests[""],
      legacySchemaVersion: legacyVersion,
      mysqlSchemaVersion: MYSQL_SCHEMA_VERSION,
      startedAt,
      completedAt: new Date().toISOString(),
      tables: imported,
      ...(workspace ? { workspace } : {}),
    };
  } finally {
    if (source.inTransaction) source.exec("ROLLBACK");
    source.close();
    await rm(snapshotRoot, { recursive: true, force: true });
  }
}
