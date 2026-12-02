import { describe, expect, it } from "vitest";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";
import {
  acquireRuntimeLease,
  withOfflineMaintenance,
} from "../src/db/maintenance.js";
import { createMysqlDatabase } from "../src/db/mysql.js";

describe.skipIf(!mysqlTestEnabled)("offline maintenance locks", () => {
  it("supports simultaneous runtimes and excludes offline maintenance until all stop", async () => {
    const db = await createMysqlTestDatabase({ migrate: false });
    const url = new URL(process.env.SUPERPM_TEST_MYSQL_URL!);
    url.pathname = "/" + db.databaseName;
    const other = createMysqlDatabase(url.toString());
    await db.exec(
      "CREATE TABLE server_maintenance_lock(id INT PRIMARY KEY) ENGINE=InnoDB",
    );
    await db.prepare("INSERT INTO server_maintenance_lock VALUES (1)").run();
    let a: (() => Promise<void>) | undefined, b: typeof a;
    try {
      a = await acquireRuntimeLease(db);
      b = await acquireRuntimeLease(db);
      await expect(
        withOfflineMaintenance(db, async () => true),
      ).rejects.toThrow(/停止全部/);
      await a();
      a = undefined;
      await expect(
        withOfflineMaintenance(db, async () => true),
      ).rejects.toThrow(/停止全部/);
      await b();
      b = undefined;
      expect(await withOfflineMaintenance(db, async () => 42)).toBe(42);
      await withOfflineMaintenance(db, async () => {
        await expect(acquireRuntimeLease(other)).rejects.toThrow(/正在维护/);
      });
    } finally {
      await a?.();
      await b?.();
      await other.close();
      await db.close();
    }
  }, 30000);
});
