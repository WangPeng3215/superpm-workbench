import type { SqlDatabase } from "./database.js";

/** Serializes commands whose confirmation consumption intentionally lives outside their business transaction. */
export async function withSerializedWrite<T>(
  db: SqlDatabase,
  fn: () => T | Promise<T>,
): Promise<T> {
  return db.connection(async () => {
    const lock = await db
      .prepare(
        "SELECT GET_LOCK(CONCAT('superpm-writes:',LEFT(SHA2(DATABASE(),256),32)),30) AS acquired",
      )
      .get<{ acquired: number }>();
    if (lock?.acquired !== 1)
      throw new Error("等待数据库写入锁超时，请稍后重试");
    try {
      return await fn();
    } finally {
      await db
        .prepare(
          "SELECT RELEASE_LOCK(CONCAT('superpm-writes:',LEFT(SHA2(DATABASE(),256),32)))",
        )
        .get();
    }
  });
}
