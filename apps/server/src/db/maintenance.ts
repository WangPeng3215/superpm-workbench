import type { SqlDatabase } from "./database.js";

/** Shared runtime leases allow HTTP and stdio together. Offline operations need the exclusive row lock. */
export async function acquireRuntimeLease(
  db: SqlDatabase,
): Promise<() => Promise<void>> {
  let ready!: () => void;
  let failed!: (error: unknown) => void;
  let release!: () => void;
  const acquired = new Promise<void>((resolve, reject) => {
    ready = resolve;
    failed = reject;
  });
  const stopped = new Promise<void>((resolve) => {
    release = resolve;
  });
  const lifetime = db.transaction(async () => {
    const row = await db
      .prepare(
        "SELECT id FROM server_maintenance_lock WHERE id=1 FOR SHARE NOWAIT",
      )
      .get<{ id: number }>();
    if (row?.id !== 1)
      throw new Error("数据库缺少维护锁记录，请先检查迁移完整性");
    let heartbeat: Promise<unknown> | undefined;
    let lost!: (error: unknown) => void;
    const broken = new Promise<never>((_resolve, reject) => {
      lost = reject;
    });
    // Retain the transaction's connection and fail closed if the maintenance lease is lost.
    const timer = setInterval(() => {
      if (heartbeat) return;
      heartbeat = db
        .prepare("SELECT 1")
        .get()
        .catch(lost)
        .finally(() => {
          heartbeat = undefined;
        });
    }, 15000);
    timer.unref();
    ready();
    try {
      await Promise.race([stopped, broken]);
    } finally {
      clearInterval(timer);
      await heartbeat;
    }
  })();
  // Attach the rejection handler immediately, including when acquisition fails.
  void lifetime.catch((error) => {
    failed(error);
    void db.close().catch(() => undefined);
  });
  try {
    await acquired;
  } catch {
    throw new Error("数据库正在维护，请等待备份或恢复完成后启动服务");
  }
  return async () => {
    release();
    await lifetime;
  };
}

export async function withOfflineMaintenance<T>(
  db: SqlDatabase,
  fn: () => T | Promise<T>,
): Promise<T> {
  return db.transaction(async () => {
    try {
      const row = await db
        .prepare(
          "SELECT id FROM server_maintenance_lock WHERE id=1 FOR UPDATE NOWAIT",
        )
        .get<{ id: number }>();
      if (row?.id !== 1) throw new Error("数据库缺少维护锁记录");
    } catch {
      throw new Error(
        "请先停止全部 superPM HTTP/MCP 服务，再执行离线备份或恢复",
      );
    }
    return await fn();
  })();
}
