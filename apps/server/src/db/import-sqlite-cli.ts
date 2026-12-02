import { open, rm, type FileHandle } from "node:fs/promises";
import { createMysqlDatabase, mysqlOptionsFromEnvironment } from "./mysql.js";
import { migrateMysql } from "./mysql-migrate.js";
import { importSqlite } from "./import-sqlite.js";

const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.info(
    "Usage: import-sqlite --source <SQLite path> [--workspace <read-only workspace path>] [--report <new JSON report path>]",
  );
} else {
  const options = new Map<string, string>();
  let db: ReturnType<typeof createMysqlDatabase> | undefined;
  let reportFile: FileHandle | undefined;
  let imported = false;
  try {
    for (let index = 0; index < args.length; index += 2) {
      const name = args[index];
      const value = args[index + 1];
      if (
        !["--source", "--workspace", "--report"].includes(name) ||
        !value ||
        value.startsWith("--") ||
        options.has(name)
      )
        throw new Error("Invalid import arguments; use --help");
      options.set(name, value);
    }
    const sourcePath = options.get("--source");
    if (!sourcePath) throw new Error("--source is required");
    const reportPath = options.get("--report");
    if (reportPath) reportFile = await open(reportPath, "wx");
    db = createMysqlDatabase(mysqlOptionsFromEnvironment());
    await migrateMysql(db);
    const report = await importSqlite({
      sourcePath,
      target: db,
      sourceWorkspacePath: options.get("--workspace"),
    });
    imported = true;
    const json = JSON.stringify(report, null, 2) + String.fromCharCode(10);
    console.info(json);
    if (reportFile) {
      try {
        await reportFile.writeFile(json, "utf8");
      } catch (error) {
        throw new Error(
          "SQLite import completed; saving its report failed. The completed report was printed to stdout.",
          { cause: error },
        );
      }
    }
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "SQLite import failed",
    );
    process.exitCode = 1;
  } finally {
    await reportFile?.close();
    if (reportFile && !imported)
      await rm(options.get("--report")!, { force: true });
    await db?.close();
  }
}
