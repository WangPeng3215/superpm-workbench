import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { SqlDatabase } from "../db/database.js";
import { withOfflineMaintenance } from "../db/maintenance.js";
import { MYSQL_SCHEMA_VERSION } from "../db/mysql-migrate.js";
import { verifyMysqlForeignKeys } from "../db/mysql-integrity.js";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const countSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const fileSchema = z
  .object({ path: z.string().min(1), bytes: countSchema, sha256: digestSchema })
  .strict();
const tableSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    columns: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).min(1),
    primary: z.array(z.string()),
    file: z.string(),
    rows: countSchema,
    bytes: countSchema,
    sha256: digestSchema,
  })
  .strict();
const migrationSchema = z
  .object({ version: z.number().int().positive(), checksum: digestSchema })
  .strict();
const manifestSchema = z
  .object({
    format: z.literal("superpm-mysql-backup"),
    formatVersion: z.literal(1),
    createdAt: z.string().datetime(),
    appVersion: z.string().min(1),
    mysqlSchemaVersion: z.literal(MYSQL_SCHEMA_VERSION),
    configuration: z
      .object({
        mode: z.literal("server"),
        prototypeFiles: z.literal("excluded"),
        secrets: z.literal("not-exported"),
      })
      .strict(),
    database: z
      .object({
        engine: z.literal("mysql"),
        serverVersion: z.string(),
        migrations: z.array(migrationSchema),
        tables: z.array(tableSchema),
      })
      .strict(),
    directories: z.array(z.string()),
    files: z.array(fileSchema),
  })
  .strict();
export type ServerBackupManifest = z.infer<typeof manifestSchema>;
type FileDigest = z.infer<typeof fileSchema>;
type TableDefinition = Pick<
  z.infer<typeof tableSchema>,
  "name" | "columns" | "primary"
>;
const infrastructure = new Set([
  "mysql_schema_migrations",
  "server_maintenance_lock",
]);

export interface CreateServerBackupOptions {
  db: SqlDatabase;
  workspacePath: string;
  backupDir: string;
  version: string;
  offline: true;
  prototypePath?: string;
}
export interface RestoreServerBackupOptions {
  db: SqlDatabase;
  backupDir: string;
  targetWorkspacePath: string;
  expectedDatabase: string;
  offline: true;
  prototypePath?: string;
}
function quote(name: string) {
  return "`" + name.replaceAll("`", "``") + "`";
}
function inside(root: string, path: string) {
  const distance = relative(resolve(root), resolve(path));
  return (
    distance === "" || (!distance.startsWith("..") && !isAbsolute(distance))
  );
}
function portable(path: string) {
  return path.split(String.fromCharCode(92)).join("/");
}
function safeRelative(path: string): boolean {
  return (
    !isAbsolute(path) &&
    !path.includes(String.fromCharCode(92)) &&
    path
      .split("/")
      .every(
        (part) =>
          part !== "" &&
          part !== "." &&
          part !== ".." &&
          !/[<>:"|?*]/.test(part) &&
          !part.endsWith(".") &&
          !part.endsWith(" "),
      )
  );
}
function safeBackupPath(root: string, path: string): string {
  if (!safeRelative(path))
    throw new Error("Backup manifest contains an unsafe relative path");
  const full = resolve(root, ...path.split("/"));
  if (!inside(root, full)) throw new Error("Backup file escapes its root");
  return full;
}
async function digestFile(
  path: string,
): Promise<Pick<FileDigest, "bytes" | "sha256">> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
    bytes += (chunk as Buffer).length;
  }
  return { bytes, sha256: hash.digest("hex") };
}
function prototypeRoots(workspace: string, configured?: string): string[] {
  if (
    portable(resolve(workspace))
      .split("/")
      .some((part) => part.toLowerCase() === "prototype-workbench")
  )
    throw new Error(
      "Refusing to use a personal prototype directory as business workspace",
    );
  const roots = [join(workspace, "prototype-workbench")];
  if (configured) roots.push(resolve(configured));
  if (process.env.SUPERPM_PROTOTYPE_DIR)
    roots.push(resolve(process.env.SUPERPM_PROTOTYPE_DIR));
  if (roots.some((root) => inside(root, workspace)))
    throw new Error(
      "Refusing to use a personal prototype directory as business workspace",
    );
  return roots;
}
async function scanTree(
  path: string,
  excluded: string[] = [],
): Promise<{ directories: string[]; files: FileDigest[] }> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error(
      "Workspace must be a real directory, without symbolic links",
    );
  const root = await realpath(path);
  const directories: string[] = [];
  const files: FileDigest[] = [];
  async function walk(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (excluded.some((exclude) => inside(exclude, full))) continue;
      const stat = await lstat(full);
      if (stat.isSymbolicLink())
        throw new Error("Backup refuses symbolic links");
      const actual = await realpath(full);
      if (!inside(root, actual))
        throw new Error("Backup file escapes the workspace");
      const name = portable(relative(root, full));
      if (!safeRelative(name))
        throw new Error(
          "Workspace filename is not portable to a server backup",
        );
      if (stat.isDirectory()) {
        directories.push(name);
        await walk(full);
      } else if (stat.isFile())
        files.push({ path: name, ...(await digestFile(full)) });
      else throw new Error("Backup refuses non-regular files");
    }
  }
  await walk(root);
  directories.sort();
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { directories, files };
}
async function definitions(db: SqlDatabase): Promise<TableDefinition[]> {
  const columns = await db
    .prepare(
      "SELECT TABLE_NAME AS tableName,COLUMN_NAME AS name,COLUMN_KEY AS columnKey,EXTRA AS extra FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() ORDER BY TABLE_NAME,ORDINAL_POSITION",
    )
    .all<{
      tableName: string;
      name: string;
      columnKey: string;
      extra: string;
    }>();
  const tables = new Map<string, TableDefinition>();
  for (const column of columns) {
    if (
      infrastructure.has(column.tableName) ||
      /VIRTUAL GENERATED|STORED GENERATED/.test(column.extra)
    )
      continue;
    if (
      !/^[a-z][a-z0-9_]*$/.test(column.tableName) ||
      !/^[a-z][a-z0-9_]*$/.test(column.name)
    )
      throw new Error("Unexpected database identifier");
    let table = tables.get(column.tableName);
    if (!table) {
      table = { name: column.tableName, columns: [], primary: [] };
      tables.set(column.tableName, table);
    }
    table.columns.push(column.name);
    if (column.columnKey === "PRI") table.primary.push(column.name);
  }
  return [...tables.values()];
}
function encodeRow(row: Record<string, unknown>, columns: string[]): string {
  return (
    JSON.stringify(
      columns.map((column) => {
        const value = row[column];
        if (Buffer.isBuffer(value)) return { binary: value.toString("base64") };
        if (
          value !== null &&
          typeof value !== "string" &&
          typeof value !== "number"
        )
          throw new Error("Unsupported logical database value");
        if (
          typeof value === "number" &&
          (!Number.isFinite(value) ||
            (Number.isInteger(value) && !Number.isSafeInteger(value)))
        )
          throw new Error("Database number cannot be preserved safely");
        return value;
      }),
    ) + String.fromCharCode(10)
  );
}
function decodeRow(line: string, columns: string[]): unknown[] {
  const values: unknown = JSON.parse(line);
  if (!Array.isArray(values) || values.length !== columns.length)
    throw new Error("Backup row does not match its table columns");
  return values.map((value) => {
    if (
      value === null ||
      typeof value === "string" ||
      (typeof value === "number" &&
        Number.isFinite(value) &&
        (!Number.isInteger(value) || Number.isSafeInteger(value)))
    )
      return value;
    if (
      value &&
      typeof value === "object" &&
      Object.keys(value).length === 1 &&
      typeof value.binary === "string"
    ) {
      const decoded = Buffer.from(value.binary, "base64");
      if (decoded.toString("base64") === value.binary) return decoded;
    }
    throw new Error("Backup contains an unsupported database value");
  });
}
async function dumpTable(
  db: SqlDatabase,
  table: TableDefinition,
  path: string,
) {
  const handle = await open(path, "wx");
  const hash = createHash("sha256");
  let rows = 0;
  let bytes = 0;
  try {
    for (let offset = 0; ; offset += 500) {
      const batch = await db
        .prepare(
          `SELECT ${table.columns.map(quote).join(",")} FROM ${quote(table.name)} ORDER BY ${(table.primary.length ? table.primary : table.columns).map(quote).join(",")} LIMIT 500 OFFSET ${offset}`,
        )
        .all<Record<string, unknown>>();
      for (const row of batch) {
        const line = encodeRow(row, table.columns);
        hash.update(line);
        bytes += Buffer.byteLength(line);
        await handle.writeFile(line);
        rows += 1;
      }
      if (batch.length < 500) break;
    }
  } finally {
    await handle.close();
  }
  return { rows, bytes, sha256: hash.digest("hex") };
}
async function migrations(db: SqlDatabase) {
  const rows = await db
    .prepare(
      "SELECT version,checksum,status FROM mysql_schema_migrations ORDER BY version",
    )
    .all<{ version: number; checksum: string; status: string }>();
  if (
    !rows.length ||
    rows.some((row) => row.status !== "applied") ||
    rows.at(-1)?.version !== MYSQL_SCHEMA_VERSION
  )
    throw new Error(
      "MySQL schema is not at the expected completed migration version",
    );
  return rows.map(({ version, checksum }) => ({ version, checksum }));
}

/** Offline logical snapshot. Output is published by a single directory rename. */
export async function createServerBackup(
  options: CreateServerBackupOptions,
): Promise<ServerBackupManifest> {
  if (options.offline !== true)
    throw new Error("Offline backup requires explicit offline confirmation");
  if ((await lstat(options.workspacePath)).isSymbolicLink())
    throw new Error("Workspace root cannot be a symbolic link");
  const workspace = await realpath(options.workspacePath);
  const backup = resolve(options.backupDir);
  if (inside(workspace, backup))
    throw new Error("Backup destination must be outside the source workspace");
  const excluded = prototypeRoots(workspace, options.prototypePath);
  try {
    await lstat(backup);
    throw new Error("Backup destination already exists");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const parent = await realpath(dirname(backup));
  const stage = join(parent, ".superpm-backup-" + randomUUID());
  await mkdir(stage);
  try {
    const manifest = await withOfflineMaintenance(options.db, async () => {
      const files = await scanTree(workspace, excluded);
      await mkdir(join(stage, "files"));
      await mkdir(join(stage, "database"));
      for (const path of files.directories)
        await mkdir(safeBackupPath(join(stage, "files"), path), {
          recursive: true,
        });
      for (const file of files.files) {
        const target = safeBackupPath(join(stage, "files"), file.path);
        await mkdir(dirname(target), { recursive: true });
        await copyFile(safeBackupPath(workspace, file.path), target);
        if (
          JSON.stringify(await digestFile(target)) !==
          JSON.stringify({ bytes: file.bytes, sha256: file.sha256 })
        )
          throw new Error("Workspace changed while copying backup files");
      }
      const tables: ServerBackupManifest["database"]["tables"] = [];
      for (const table of await definitions(options.db)) {
        const file = `database/${table.name}.ndjson`;
        tables.push({
          ...table,
          file,
          ...(await dumpTable(options.db, table, safeBackupPath(stage, file))),
        });
      }
      await verifyMysqlForeignKeys(options.db);
      if (
        JSON.stringify(files) !==
        JSON.stringify(await scanTree(workspace, excluded))
      )
        throw new Error(
          "Workspace changed during backup; keep all source writers stopped",
        );
      const version = await options.db
        .prepare("SELECT VERSION() AS version")
        .get<{ version: string }>();
      return manifestSchema.parse({
        format: "superpm-mysql-backup",
        formatVersion: 1,
        createdAt: new Date().toISOString(),
        appVersion: options.version,
        mysqlSchemaVersion: MYSQL_SCHEMA_VERSION,
        configuration: {
          mode: "server",
          prototypeFiles: "excluded",
          secrets: "not-exported",
        },
        database: {
          engine: "mysql",
          serverVersion: version!.version,
          migrations: await migrations(options.db),
          tables,
        },
        ...files,
      });
    });
    const handle = await open(join(stage, "manifest.json"), "wx");
    try {
      await handle.writeFile(
        JSON.stringify(manifest, null, 2) + String.fromCharCode(10),
      );
    } finally {
      await handle.close();
    }
    await rename(stage, backup);
    return manifest;
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

async function validateBackup(
  backupDir: string,
): Promise<ServerBackupManifest> {
  if ((await lstat(backupDir)).isSymbolicLink())
    throw new Error("Backup root cannot be a symbolic link");
  const manifestPath = join(backupDir, "manifest.json");
  if ((await lstat(manifestPath)).isSymbolicLink())
    throw new Error("Backup manifest cannot be a symbolic link");
  const manifest = manifestSchema.parse(
    JSON.parse(await readFile(manifestPath, "utf8")),
  );
  const expected = new Map<string, { bytes: number; sha256: string }>();
  const names = new Set<string>();
  for (const table of manifest.database.tables) {
    if (
      names.has(table.name) ||
      infrastructure.has(table.name) ||
      table.file !== `database/${table.name}.ndjson` ||
      new Set(table.columns).size !== table.columns.length ||
      table.primary.some((column) => !table.columns.includes(column))
    )
      throw new Error("Backup contains inconsistent table metadata");
    names.add(table.name);
    expected.set(table.file, table);
  }
  const directories = new Set<string>();
  for (const path of manifest.directories) {
    if (
      !safeRelative(path) ||
      path.split("/")[0].toLowerCase() === "prototype-workbench" ||
      directories.has(path)
    )
      throw new Error("Backup contains an unsafe or prototype directory");
    directories.add(path);
  }
  for (const file of manifest.files) {
    if (
      !safeRelative(file.path) ||
      file.path.split("/")[0].toLowerCase() === "prototype-workbench" ||
      expected.has("files/" + file.path)
    )
      throw new Error("Backup contains an unsafe, duplicate or prototype file");
    expected.set("files/" + file.path, file);
  }
  const actual = await scanTree(backupDir);
  const expectedDirectories = [
    "database",
    "files",
    ...manifest.directories.map((path) => "files/" + path),
  ].sort();
  if (
    JSON.stringify(actual.directories) !== JSON.stringify(expectedDirectories)
  )
    throw new Error("Backup contains missing or unexpected directories");
  if (actual.files.length !== expected.size + 1)
    throw new Error("Backup contains missing or unexpected files");
  for (const file of actual.files) {
    if (file.path === "manifest.json") continue;
    const wanted = expected.get(file.path);
    if (!wanted || file.bytes !== wanted.bytes || file.sha256 !== wanted.sha256)
      throw new Error(`Backup checksum mismatch: ${file.path}`);
  }
  for (const path of manifest.directories)
    if (!actual.directories.includes("files/" + path))
      throw new Error("Backup is missing a workspace directory");
  return manifest;
}
async function emptyTarget(db: SqlDatabase): Promise<void> {
  for (const table of await definitions(db)) {
    if (table.name === "app_sequences") {
      const rows = await db
        .prepare("SELECT name,value FROM app_sequences ORDER BY name")
        .all<{ name: string; value: number }>();
      if (
        JSON.stringify(rows) !==
        JSON.stringify([
          { name: "projects", value: 0 },
          { name: "requirements", value: 0 },
        ])
      )
        throw new Error(
          "Restore requires an empty target database with fresh sequence seeds",
        );
    } else if (
      (
        await db
          .prepare(`SELECT COUNT(*) AS n FROM ${quote(table.name)}`)
          .get<{ n: number }>()
      )?.n
    )
      throw new Error(
        `Restore requires an empty target database: ${table.name}`,
      );
  }
}
async function requireEmptyDirectory(path: string) {
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (await readdir(path)).length !== 0
  )
    throw new Error(
      "Restore requires an explicitly created empty target directory",
    );
}

/** Restore only to an explicit empty test schema and empty directory; never replaces existing data. */
export async function restoreServerBackup(
  options: RestoreServerBackupOptions,
): Promise<{
  database: string;
  workspace: string;
  manifest: ServerBackupManifest;
}> {
  if (options.offline !== true)
    throw new Error("Offline restore requires explicit offline confirmation");
  if (!/^superpm_(test|restore)_[a-z0-9_]+$/.test(options.expectedDatabase))
    throw new Error(
      "Restore is restricted to an explicitly named superpm_test_ or superpm_restore_ database",
    );
  const current = await options.db
    .prepare("SELECT DATABASE() AS name")
    .get<{ name: string }>();
  if (current?.name !== options.expectedDatabase)
    throw new Error(
      "Restore database does not match the explicitly confirmed target",
    );
  const requestedDestination = resolve(options.targetWorkspacePath);
  await requireEmptyDirectory(requestedDestination);
  const destination = await realpath(requestedDestination);
  prototypeRoots(destination, options.prototypePath);
  const backup = await realpath(options.backupDir);
  if (inside(backup, destination) || inside(destination, backup))
    throw new Error(
      "Backup and restore destination must be separate directories",
    );
  const manifest = await validateBackup(backup);
  const stage = await mkdtemp(
    join(await realpath(dirname(destination)), ".superpm-restore-"),
  );
  let published = false;
  try {
    for (const path of manifest.directories)
      await mkdir(safeBackupPath(stage, path), { recursive: true });
    for (const file of manifest.files) {
      const target = safeBackupPath(stage, file.path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(safeBackupPath(join(backup, "files"), file.path), target);
      const copied = await digestFile(target);
      if (copied.bytes !== file.bytes || copied.sha256 !== file.sha256)
        throw new Error(
          "Backup file checksum changed during restore preparation",
        );
    }
    await withOfflineMaintenance(options.db, async () => {
      if (
        JSON.stringify(await migrations(options.db)) !==
        JSON.stringify(manifest.database.migrations)
      )
        throw new Error(
          "Backup migration artifacts do not match the target schema",
        );
      const targetTables = await definitions(options.db);
      if (
        JSON.stringify(targetTables) !==
        JSON.stringify(
          manifest.database.tables.map(({ name, columns, primary }) => ({
            name,
            columns,
            primary,
          })),
        )
      )
        throw new Error(
          "Backup tables or columns do not match the target schema",
        );
      await emptyTarget(options.db);
      await requireEmptyDirectory(destination);
      await options.db.exec("SET FOREIGN_KEY_CHECKS=0");
      await options.db.exec("SET @superpm_importing=1");
      try {
        await options.db.prepare("DELETE FROM app_sequences").run();
        for (const table of manifest.database.tables) {
          const statement = options.db.prepare(
            `INSERT INTO ${quote(table.name)} (${table.columns.map(quote).join(",")}) VALUES (${table.columns.map(() => "?").join(",")})`,
          );
          const hash = createHash("sha256");
          let count = 0;
          const input = createReadStream(safeBackupPath(backup, table.file));
          const lines = createInterface({ input, crlfDelay: Infinity });
          try {
            for await (const line of lines) {
              hash.update(line + String.fromCharCode(10));
              await statement.run(...decodeRow(line, table.columns));
              count += 1;
            }
          } finally {
            lines.close();
            input.destroy();
          }
          if (count !== table.rows || hash.digest("hex") !== table.sha256)
            throw new Error(
              `Backup table checksum changed during restore: ${table.name}`,
            );
          const restored = await options.db
            .prepare(`SELECT COUNT(*) AS n FROM ${quote(table.name)}`)
            .get<{ n: number }>();
          if (restored?.n !== table.rows)
            throw new Error(`Restored row count failed: ${table.name}`);
        }
        await verifyMysqlForeignKeys(options.db);
        for (const table of manifest.database.tables) {
          const hash = createHash("sha256");
          for (let offset = 0; ; offset += 500) {
            const batch = await options.db
              .prepare(
                `SELECT ${table.columns.map(quote).join(",")} FROM ${quote(table.name)} ORDER BY ${(table.primary.length ? table.primary : table.columns).map(quote).join(",")} LIMIT 500 OFFSET ${offset}`,
              )
              .all<Record<string, unknown>>();
            for (const row of batch) hash.update(encodeRow(row, table.columns));
            if (batch.length < 500) break;
          }
          if (hash.digest("hex") !== table.sha256)
            throw new Error(`Restored content checksum failed: ${table.name}`);
        }
        await requireEmptyDirectory(destination);
        await rmdir(destination);
        try {
          await rename(stage, destination);
          published = true;
        } catch (error) {
          await mkdir(destination);
          throw error;
        }
      } finally {
        await options.db.exec("SET @superpm_importing=0");
        await options.db.exec("SET FOREIGN_KEY_CHECKS=1");
      }
    });
    return { database: current.name, workspace: destination, manifest };
  } catch (error) {
    if (published) {
      const actual = await scanTree(destination);
      if (
        JSON.stringify(actual) !==
        JSON.stringify({
          directories: manifest.directories,
          files: manifest.files,
        })
      )
        throw new Error(
          "Database restore failed and published files changed externally; inspect the restore destination manually",
          { cause: error },
        );
      await rm(destination, { recursive: true });
      await mkdir(destination);
    }
    throw error;
  } finally {
    if (!published) await rm(stage, { recursive: true, force: true });
  }
}
