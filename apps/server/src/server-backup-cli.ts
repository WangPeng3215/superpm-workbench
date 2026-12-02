import { appVersion } from "./config/index.js";
import {
  createMysqlDatabase,
  mysqlOptionsFromEnvironment,
} from "./db/mysql.js";
import {
  createServerBackup,
  restoreServerBackup,
} from "./services/server-backups.js";

function usage() {
  console.info(`superPM MySQL offline backup tool ${appVersion}
Stop every superPM HTTP service and MCP client before running this tool.
The database maintenance lock verifies the offline condition.

  server-backup-cli create --workspace <business workspace> --output <new backup directory> --offline
  server-backup-cli restore --backup <backup directory> --target-workspace <existing empty directory> --target-database <superpm_test_*|superpm_restore_*> --offline

MySQL connection settings come from SUPERPM_DATABASE_URL or SUPERPM_MYSQL_* variables.
Restore requires an already migrated empty test database matching --target-database.
Personal prototype files and environment secrets are excluded.`);
}

let db: ReturnType<typeof createMysqlDatabase> | undefined;
try {
  const [command, ...args] = process.argv.slice(2);
  if (
    !command ||
    command === "help" ||
    command === "--help" ||
    args.includes("--help")
  )
    usage();
  else {
    if (command !== "create" && command !== "restore")
      throw new Error("Unknown backup command; use --help");
    const options = new Map<string, string>();
    let offline = false;
    const allowed =
      command === "create"
        ? ["--workspace", "--output"]
        : ["--backup", "--target-workspace", "--target-database"];
    for (let index = 0; index < args.length; index += 1) {
      const key = args[index];
      if (key === "--offline" && !offline) {
        offline = true;
        continue;
      }
      const value = args[++index];
      if (
        !allowed.includes(key) ||
        !value ||
        value.startsWith("--") ||
        options.has(key)
      )
        throw new Error("Invalid or repeated argument; use --help");
      options.set(key, value);
    }
    if (!offline || allowed.some((key) => !options.has(key)))
      throw new Error(
        "Every listed argument and --offline are required; use --help",
      );
    db = createMysqlDatabase(mysqlOptionsFromEnvironment());
    if (command === "create") {
      const manifest = await createServerBackup({
        db,
        workspacePath: options.get("--workspace")!,
        backupDir: options.get("--output")!,
        version: appVersion,
        offline: true,
      });
      console.info(
        JSON.stringify({
          ok: true,
          command,
          backup: options.get("--output"),
          tables: manifest.database.tables.length,
          files: manifest.files.length,
          createdAt: manifest.createdAt,
        }),
      );
    } else {
      const result = await restoreServerBackup({
        db,
        backupDir: options.get("--backup")!,
        targetWorkspacePath: options.get("--target-workspace")!,
        expectedDatabase: options.get("--target-database")!,
        offline: true,
      });
      console.info(
        JSON.stringify({
          ok: true,
          command,
          database: result.database,
          workspace: result.workspace,
          tables: result.manifest.database.tables.length,
          files: result.manifest.files.length,
        }),
      );
    }
  }
} catch (error) {
  // Driver errors can include SQL content; report the safe operation error only.
  const code = (error as { code?: unknown }).code;
  console.error(
    typeof code === "string"
      ? `MySQL backup operation failed (${code})`
      : error instanceof Error
        ? error.message
        : "Server backup operation failed",
  );
  process.exitCode = 1;
} finally {
  await db?.close();
}
