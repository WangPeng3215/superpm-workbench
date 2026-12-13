import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/services/auth.js";

describe("SOP capability HTTP", () => {
  let app: FastifyInstance;
  let directory: string;
  let databasePath: string;
  let cookie: string;
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-capability-api-"));
    databasePath = join(directory, "db.sqlite");
    app = await createApp({
      databasePath,
      workspacePath: join(directory, "workspace"),
      logger: false,
    });
    cookie = await login("admin", "admin123");
  });
  afterEach(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  async function login(username: string, password: string) {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username, password },
    });
    return response.cookies
      .map((item) => item.name + "=" + item.value)
      .join("; ");
  }
  const request = (
    method: "GET" | "POST" | "PATCH",
    url: string,
    payload?: unknown,
    auth?: string,
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie: auth ?? cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  it("registers owner-private MCP requirements and uses optimistic revisions", async () => {
    const list = await request("GET", "/api/sop/capabilities");
    expect(list.statusCode).toBe(200);
    expect(list.json().capabilities[0].builtin).toBe(true);
    const created = await request("POST", "/api/sop/capabilities", {
      id: "lookup",
      kind: "mcp",
      name: "Lookup",
      description: "",
      version: "1",
      serverKey: "lookup",
      toolNames: ["search"],
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      revision: 1,
      mcp: { toolNames: ["search"] },
    });
    expect(
      (await request("GET", "/api/sop/capabilities/lookup")).json(),
    ).toEqual(created.json());
    const updated = await request("PATCH", "/api/sop/capabilities/lookup", {
      expectedRevision: 1,
      enabled: false,
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().revision).toBe(2);
    expect(
      (
        await request("PATCH", "/api/sop/capabilities/lookup", {
          expectedRevision: 1,
          enabled: true,
        })
      ).statusCode,
    ).toBe(409);
    const db = new Database(databasePath);
    new AuthService(db).register({
      username: "second",
      password: "secret123",
      displayName: "Second",
    });
    db.close();
    const second = await login("second", "secret123");
    expect(
      (await request("GET", "/api/sop/capabilities/lookup", undefined, second))
        .statusCode,
    ).toBe(404);
  });
  it("requires preview reread, rejects credentials and binds ownership to login", async () => {
    writeFileSync(join(directory, "SKILL.md"), "# Local\nRead dependencies.");
    const preview = await request(
      "POST",
      "/api/sop/capabilities/skill-preview",
      { directory },
    );
    expect(preview.statusCode).toBe(200);
    writeFileSync(join(directory, "SKILL.md"), "changed");
    const input = {
      id: "local",
      kind: "skill",
      name: "Local",
      description: "",
      version: "1",
      directory,
      expectedDigest: preview.json().digest,
    };
    expect(
      (await request("POST", "/api/sop/capabilities", input)).statusCode,
    ).toBe(409);
    expect(
      (await request("POST", "/api/sop/capabilities", { ...input, userId: 2 }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await request("POST", "/api/sop/capabilities", {
          id: "conn",
          kind: "mcp",
          name: "x",
          version: "1",
          serverKey: "https://token@example.com",
          toolNames: ["search"],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await request("GET", "/api/sop/capabilities", undefined, "")).statusCode,
    ).toBe(401);
  });
});
