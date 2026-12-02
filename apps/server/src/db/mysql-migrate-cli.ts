import { createMysqlDatabase, mysqlOptionsFromEnvironment } from "./mysql.js";
import { migrateMysql } from "./mysql-migrate.js";

let db: ReturnType<typeof createMysqlDatabase> | undefined;
try {
  db = createMysqlDatabase(mysqlOptionsFromEnvironment());
  await migrateMysql(db);
  console.info("MySQL schema is current");
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "MySQL migration failed",
  );
  process.exitCode = 1;
} finally {
  await db?.close();
}
