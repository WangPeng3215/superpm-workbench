import { randomBytes } from "node:crypto";
import type { SqlDatabase } from "../src/db/database.js";
import { createMysqlDatabase } from "../src/db/mysql.js";
import { migrateMysql } from "../src/db/mysql-migrate.js";

export const mysqlTestEnabled = Boolean(process.env.SUPERPM_TEST_MYSQL_URL);

/** Every fixture owns a fresh schema, and closing it drops only that test schema. */
export async function createMysqlTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<SqlDatabase & { databaseName: string }> {
  const configured = process.env.SUPERPM_TEST_MYSQL_URL;
  if (!configured)
    throw new Error("SUPERPM_TEST_MYSQL_URL is required for real MySQL tests");
  const url = new URL(configured);
  const databaseName = `superpm_test_${process.pid}_${randomBytes(6).toString("hex")}`;
  const adminUrl = new URL(url);
  adminUrl.pathname = "/";
  const admin = createMysqlDatabase(adminUrl.toString());
  await admin.exec(
    `CREATE DATABASE ${databaseName} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`,
  );
  url.pathname = `/${databaseName}`;
  const db = Object.assign(createMysqlDatabase(url.toString()), {
    databaseName,
  });
  const closeConnection = db.close.bind(db);
  let closing: Promise<void> | undefined;
  db.close = () => {
    closing ??= (async () => {
      await closeConnection();
      try {
        if (!databaseName.startsWith("superpm_test_"))
          throw new Error("Refusing to drop a non-test database");
        await admin.exec(`DROP DATABASE ${databaseName}`);
      } finally {
        await admin.close();
      }
    })();
    return closing;
  };
  try {
    if (options.migrate !== false) await migrateMysql(db);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
