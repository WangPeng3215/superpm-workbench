import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AuthService,
  parseAuthCookie,
  resolveSeedPassword,
} from "../src/services/auth.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";
import type { SqlDatabase } from "../src/db/database.js";

describe.skipIf(!mysqlTestEnabled)("MySQL session lifecycle", () => {
  vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });
  let db: SqlDatabase | undefined;
  afterEach(async () => {
    await db?.close();
    db = undefined;
  });
  async function fixture() {
    db = await createMysqlTestDatabase();
    const auth = new AuthService(db);
    await auth.ensureSeed();
    return auth;
  }
  it("revokes only the logged-out session and rejects old token format", async () => {
    const auth = await fixture();
    const a = await auth.login("admin", "admin123");
    const b = await auth.login("admin", "admin123");
    expect(await auth.verifyToken(a.token)).toBe(a.user.id);
    await auth.revokeToken(a.token);
    expect(await auth.verifyToken(a.token)).toBeNull();
    expect(await auth.verifyToken(b.token)).toBe(a.user.id);
    expect(await auth.verifyToken("1.9999999999999.signature")).toBeNull();
  });
  it("password changes invalidate every earlier session and clear forced change", async () => {
    const auth = await fixture();
    const a = await auth.login("admin", "admin123");
    const b = await auth.login("admin", "admin123");
    await db!
      .prepare("UPDATE users SET must_change_password=1 WHERE id=?")
      .run(a.user.id);
    await auth.changePassword(a.user.id, "admin123", "new-password");
    expect(await auth.verifyToken(a.token)).toBeNull();
    expect(await auth.verifyToken(b.token)).toBeNull();
    expect(
      (await auth.login("admin", "new-password")).user.mustChangePassword,
    ).toBe(false);
  });
  it("disabled then reactivated accounts cannot revive earlier tokens", async () => {
    const auth = await fixture();
    const { user, token } = await auth.login("admin", "admin123");
    await db!
      .prepare(
        "UPDATE users SET status='disabled',auth_version=auth_version+1 WHERE id=?",
      )
      .run(user.id);
    expect(await auth.verifyToken(token)).toBeNull();
    await db!
      .prepare("UPDATE users SET status='active' WHERE id=?")
      .run(user.id);
    expect(await auth.verifyToken(token)).toBeNull();
  });
});

describe("server auth configuration", () => {
  it("requires an explicit seed password in server mode", () => {
    expect(() => resolveSeedPassword({ SUPERPM_MODE: "server" })).toThrow(
      /SUPERPM_ADMIN_PASSWORD/,
    );
  });
  it("ignores a malformed encoded cookie", () => {
    expect(parseAuthCookie("superpm_token=%zz")).toBeNull();
  });
});
