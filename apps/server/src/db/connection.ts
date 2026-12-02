import { createMysqlDatabase, mysqlOptionsFromEnvironment } from "./mysql.js";
import { migrateMysql } from "./mysql-migrate.js";

/** Production migration target is MySQL. SQLite remains an explicit import source only. */
export async function migrateDefaultDatabase(): Promise<string> {
  const db = createMysqlDatabase(mysqlOptionsFromEnvironment());
  try {
    await migrateMysql(db);
  } finally {
    await db.close();
  }
  return "mysql";
}
