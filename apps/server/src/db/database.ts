/** The only SQL connection contract used by runtime business services. */
export interface SqlRunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface SqlStatement {
  get<T = Record<string, unknown>>(
    ...params: unknown[]
  ): Promise<T | undefined>;
  all<T = Record<string, unknown>>(...params: unknown[]): Promise<T[]>;
  run(...params: unknown[]): Promise<SqlRunResult>;
}

export type SqlTransaction<T> = (() => Promise<T>) & {
  /** Serialize business writers on a schema-scoped lock, held through outer commit/rollback. */
  immediate(): Promise<T>;
};

export interface SqlDatabase {
  prepare(sql: string): SqlStatement;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: () => T | Promise<T>): SqlTransaction<T>;
  /** Run a callback on one leased connection without starting a transaction. */
  connection<T>(fn: () => T | Promise<T>): Promise<T>;
  /** Lease a distinct session even when a transaction/connection scope already exists. */
  isolatedConnection<T>(fn: () => T | Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Allows existing `Database.Database` annotations to migrate without a driver type. */
declare namespace Database {
  type Database = SqlDatabase;
  type Statement = SqlStatement;
  type RunResult = SqlRunResult;
  type Transaction<T> = SqlTransaction<T>;
}
export default Database;
