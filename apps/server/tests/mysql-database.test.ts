import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SqlDatabase } from "../src/db/database.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";

describe("asynchronous MySQL database contract", () => {
  it("exports the asynchronous connection factory", async () => {
    const api = await import("../src/db/mysql.js");
    expect(api.createMysqlDatabase).toBeTypeOf("function");
  });
});

describe.skipIf(!mysqlTestEnabled)("real MySQL transaction behavior", () => {
  let db: SqlDatabase;
  beforeEach(async () => {
    db = await createMysqlTestDatabase({ migrate: false });
    await db.exec(
      "CREATE TABLE records (id INT PRIMARY KEY AUTO_INCREMENT, value LONGTEXT NOT NULL, flag INT NOT NULL DEFAULT 0) ENGINE=InnoDB",
    );
  });
  afterEach(async () => {
    await db?.close();
  });

  it("binds positional and array parameters and returns insert IDs", async () => {
    const first = await db
      .prepare("INSERT INTO records(value,flag) VALUES (?,?)")
      .run("中文 🐬 ' ?", true);
    const second = await db
      .prepare("INSERT INTO records(value,flag) VALUES (?,?)")
      .run(["second", false]);
    expect(first).toEqual({ changes: 1, lastInsertRowid: 1 });
    expect(second.lastInsertRowid).toBe(2);
    expect(
      await db.prepare("SELECT value,flag FROM records WHERE id=?").get(1),
    ).toEqual({ value: "中文 🐬 ' ?", flag: 1 });
    expect(
      await db.prepare("SELECT id FROM records WHERE id=?").get(999),
    ).toBeUndefined();
    expect(
      await db.prepare("SELECT id FROM records WHERE id>?").all(999),
    ).toEqual([]);
  });
  it("rolls back writes when an awaited transaction rejects", async () => {
    await expect(
      db
        .transaction(async () => {
          await db
            .prepare("INSERT INTO records(value) VALUES (?)")
            .run("discard");
          throw new Error("abort");
        })
        .immediate(),
    ).rejects.toThrow("abort");
    expect(await db.prepare("SELECT * FROM records").all()).toEqual([]);
  });
  it("rolls back an inner savepoint while committing its outer transaction", async () => {
    await db.transaction(async () => {
      await db.prepare("INSERT INTO records(value) VALUES (?)").run("outer");
      await expect(
        db.transaction(async () => {
          await db
            .prepare("INSERT INTO records(value) VALUES (?)")
            .run("inner");
          throw new Error("inner abort");
        })(),
      ).rejects.toThrow("inner abort");
      await db.prepare("INSERT INTO records(value) VALUES (?)").run("after");
    })();
    expect(
      await db.prepare("SELECT value FROM records ORDER BY id").all(),
    ).toEqual([{ value: "outer" }, { value: "after" }]);
  });
  it("rolls back a successful nested transaction if the outer transaction fails", async () => {
    await expect(
      db.transaction(async () => {
        await db.transaction(async () => {
          await db
            .prepare("INSERT INTO records(value) VALUES (?)")
            .run("inner");
        })();
        throw new Error("outer abort");
      })(),
    ).rejects.toThrow("outer abort");
    expect(await db.prepare("SELECT * FROM records").all()).toEqual([]);
  });
  it("leases different connections for concurrent transactions", async () => {
    let arrive!: () => void;
    let release!: () => void;
    const firstArrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const secondArrived = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = db.transaction(async () => {
      const row = await db
        .prepare("SELECT CONNECTION_ID() AS id")
        .get<{ id: number }>();
      arrive();
      await secondArrived;
      return row!.id;
    })();
    await firstArrived;
    const second = db.transaction(async () => {
      const row = await db
        .prepare("SELECT CONNECTION_ID() AS id")
        .get<{ id: number }>();
      release();
      return row!.id;
    })();
    const [a, b] = await Promise.all([first, second]);
    expect(a).not.toBe(b);
  });
  it("keeps a leased session across independent commands", async () => {
    await db.connection(async () => {
      await db.exec("SET @superpm_test_value=42");
      expect(
        await db.prepare("SELECT @superpm_test_value AS value").get(),
      ).toEqual({ value: 42 });
    });
  });
  it("serializes immediate read-modify-write callbacks on different pool connections", async () => {
    let arrive!: () => void;
    let release!: () => void;
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = db
      .transaction(async () => {
        const row = await db
          .prepare("SELECT COUNT(*) AS n FROM records")
          .get<{ n: number }>();
        arrive();
        await gate;
        await db
          .prepare("INSERT INTO records(value) VALUES (?)")
          .run(String(row!.n + 1));
      })
      .immediate();
    await arrived;
    const second = db
      .transaction(async () => {
        const row = await db
          .prepare("SELECT COUNT(*) AS n FROM records")
          .get<{ n: number }>();
        await db
          .prepare("INSERT INTO records(value) VALUES (?)")
          .run(String(row!.n + 1));
      })
      .immediate();
    release();
    await Promise.all([first, second]);
    expect(
      await db.prepare("SELECT value FROM records ORDER BY id").all(),
    ).toEqual([{ value: "1" }, { value: "2" }]);
  });
  it("holds a nested immediate write lock until its ordinary outer transaction finishes", async () => {
    await db.transaction(async () => {
      await db
        .transaction(async () => {
          await db
            .prepare("INSERT INTO records(value) VALUES ('nested')")
            .run();
        })
        .immediate();
      const owner = await db
        .prepare(
          "SELECT CONNECTION_ID() AS id,IS_USED_LOCK(CONCAT('superpm-writes:',LEFT(SHA2(DATABASE(),256),32))) AS owner",
        )
        .get<{ id: number; owner: number }>();
      expect(owner!.owner).toBe(owner!.id);
    })();
    const lock = await db
      .prepare(
        "SELECT IS_FREE_LOCK(CONCAT('superpm-writes:',LEFT(SHA2(DATABASE(),256),32))) AS free",
      )
      .get<{ free: number }>();
    expect(lock?.free).toBe(1);
  });
  it("rejects queries after idempotent close", async () => {
    const statement = db.prepare("SELECT * FROM records");
    await db.close();
    await db.close();
    await expect(statement.all()).rejects.toThrow(/closed/);
    expect(() => db.prepare("SELECT 1")).toThrow(/closed/);
  });
});
