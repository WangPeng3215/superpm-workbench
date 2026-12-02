import { AsyncLocalStorage } from "node:async_hooks";
import {
  createPool,
  type PoolConnection,
  type PoolOptions,
  type ResultSetHeader,
  type RowDataPacket,
} from "mysql2/promise";
import type { ExecuteValues } from "mysql2";
import type { SqlDatabase, SqlStatement, SqlTransaction } from "./database.js";

export type MysqlDatabaseOptions = PoolOptions | string;
interface ConnectionContext {
  connection: PoolConnection;
  transactionDepth: number;
  savepoint: number;
  active: boolean;
  writeLock: boolean;
  rollbackOnly?: unknown;
}

function parameters(args: unknown[]): ExecuteValues[] {
  const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  return values.map((value) => {
    if (value === undefined)
      throw new TypeError("SQL parameters cannot be undefined; use null");
    return (
      typeof value === "boolean" ? Number(value) : value
    ) as ExecuteValues;
  });
}

/** A real asynchronous pool. Every awaited transaction uses its leased connection. */
export function createMysqlDatabase(
  options: MysqlDatabaseOptions,
): SqlDatabase {
  const config: PoolOptions =
    typeof options === "string" ? { uri: options } : options;
  const pool = createPool({
    charset: "utf8mb4",
    timezone: "Z",
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: false,
    connectionLimit: 10,
    ...config,
    multipleStatements: false,
  });
  const contexts = new AsyncLocalStorage<ConnectionContext>();
  let closed = false;
  let closing: Promise<void> | undefined;
  function assertOpen() {
    if (closed) throw new Error("Database connection is closed");
  }
  function executor() {
    assertOpen();
    const context = contexts.getStore();
    if (context && !context.active)
      throw new Error("Database connection scope has ended");
    return context?.connection ?? pool;
  }
  const db: SqlDatabase = {
    prepare(sql): SqlStatement {
      assertOpen();
      return {
        async all<T>(...args: unknown[]): Promise<T[]> {
          const [rows] = await executor().execute<RowDataPacket[]>(
            sql,
            parameters(args),
          );
          if (!Array.isArray(rows))
            throw new Error("SQL query did not return rows");
          return rows as T[];
        },
        async get<T>(...args: unknown[]): Promise<T | undefined> {
          return (await this.all<T>(...args))[0];
        },
        async run(...args: unknown[]) {
          const [result] = await executor().execute<ResultSetHeader>(
            sql,
            parameters(args),
          );
          if (Array.isArray(result))
            throw new Error("SQL command unexpectedly returned rows");
          const lastInsertRowid = Number(result.insertId);
          if (!Number.isSafeInteger(lastInsertRowid))
            throw new Error("Inserted ID exceeds the supported integer range");
          return { changes: result.affectedRows, lastInsertRowid };
        },
      };
    },
    async exec(sql) {
      await executor().query(sql);
    },
    transaction<T>(fn: () => T | Promise<T>): SqlTransaction<T> {
      const run = async (immediate = false): Promise<T> =>
        db.connection(async () => {
          const context = contexts.getStore()!;
          if (immediate && !context.writeLock) {
            const [rows] = await context.connection.query<RowDataPacket[]>(
              "SELECT GET_LOCK(CONCAT('superpm-writes:',LEFT(SHA2(DATABASE(),256),32)),30) AS acquired",
            );
            if (rows[0]?.acquired !== 1) {
              const error = new Error(
                "Could not acquire the MySQL business write lock; another write is still running",
              );
              Object.assign(error, { code: "SUPERPM_WRITE_LOCK_TIMEOUT" });
              throw error;
            }
            context.writeLock = true;
          }
          if (context.transactionDepth > 0) {
            const savepoint = `superpm_sp_${++context.savepoint}`;
            await context.connection.query(`SAVEPOINT ${savepoint}`);
            context.transactionDepth += 1;
            try {
              const result = await fn();
              await context.connection.query(`RELEASE SAVEPOINT ${savepoint}`);
              return result;
            } catch (error) {
              try {
                await context.connection.query(
                  `ROLLBACK TO SAVEPOINT ${savepoint}`,
                );
                await context.connection.query(
                  `RELEASE SAVEPOINT ${savepoint}`,
                );
              } catch {
                context.rollbackOnly = error;
              }
              throw error;
            } finally {
              context.transactionDepth -= 1;
            }
          }
          try {
            await context.connection.beginTransaction();
            context.transactionDepth = 1;
            const result = await fn();
            if (context.rollbackOnly) throw context.rollbackOnly;
            await context.connection.commit();
            return result;
          } catch (error) {
            try {
              await context.connection.rollback();
            } catch {
              /* Preserve the primary SQL/callback error. */
            }
            throw error;
          } finally {
            context.transactionDepth = 0;
            context.rollbackOnly = undefined;
            if (context.writeLock) {
              context.writeLock = false;
              await context.connection.query(
                "SELECT RELEASE_LOCK(CONCAT('superpm-writes:',LEFT(SHA2(DATABASE(),256),32)))",
              );
            }
          }
        });
      return Object.assign(() => run(), { immediate: () => run(true) });
    },
    async connection<T>(fn: () => T | Promise<T>): Promise<T> {
      assertOpen();
      const current = contexts.getStore();
      if (current) {
        if (!current.active)
          throw new Error("Database connection scope has ended");
        return fn();
      }
      const connection = await pool.getConnection();
      const context: ConnectionContext = {
        connection,
        transactionDepth: 0,
        savepoint: 0,
        active: true,
        writeLock: false,
      };
      try {
        return await contexts.run(context, fn);
      } finally {
        context.active = false;
        connection.release();
      }
    },
    close() {
      if (!closing) {
        closed = true;
        closing = pool.end();
      }
      return closing;
    },
    isolatedConnection<T>(fn: () => T | Promise<T>): Promise<T> {
      assertOpen();
      return contexts.exit(() => db.connection(fn));
    },
  };
  return db;
}

export function mysqlOptionsFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): MysqlDatabaseOptions {
  const url = env.SUPERPM_DATABASE_URL ?? env.DATABASE_URL;
  if (url) return url;
  const database = env.SUPERPM_MYSQL_DATABASE ?? env.MYSQL_DATABASE;
  const user = env.SUPERPM_MYSQL_USER ?? env.MYSQL_USER;
  if (!database || !user)
    throw new Error(
      "Configure SUPERPM_DATABASE_URL or the MySQL database and user",
    );
  const port = Number(env.SUPERPM_MYSQL_PORT ?? env.MYSQL_PORT ?? 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid MySQL port");
  return {
    host: env.SUPERPM_MYSQL_HOST ?? env.MYSQL_HOST ?? "127.0.0.1",
    port,
    user,
    database,
    password: env.SUPERPM_MYSQL_PASSWORD ?? env.MYSQL_PASSWORD ?? "",
  };
}
