import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";

const node = {
  name: "能力节点",
  goal: "处理真实资料",
  prompt: "核对后交付",
  input: "真实材料",
  output: "结论",
  deliveryFormat: "markdown",
  completion: "结论有依据",
  questions: "资料缺失时等待",
  skillIds: [],
  executionMode: "ai_review",
  skippable: false,
};
const config = (mcpIds: string[] = ["knowledge"]) => ({
  format: "superpm.sop-config",
  formatVersion: 2,
  kind: "workflow",
  content: { name: "能力配置", description: "", nodes: [{ ...node, mcpIds }] },
});

describe("SOP library capability formats", () => {
  let app: FastifyInstance;
  let directory: string;
  let cookie: string;
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-library-capabilities-"));
    app = await createApp({
      databasePath: join(directory, "db.sqlite"),
      workspacePath: join(directory, "workspace"),
      logger: false,
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: "admin123" },
    });
    cookie = login.cookies
      .map((item) => `${item.name}=${item.value}`)
      .join("; ");
  });
  afterEach(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const request = (
    method: "GET" | "POST" | "PATCH",
    url: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie },
      ...(payload ? { payload } : {}),
    });

  it("persists v2 MCP references through save, update, export and fresh workflow creation", async () => {
    const value = config();
    const created = await request("POST", "/api/sop/library-templates", {
      name: "能力模板",
      config: value,
    });
    expect(created.statusCode).toBe(201);
    const template = created.json();
    const base = `/api/sop/library-templates/${template.id}`;
    expect((await request("GET", base)).json().config).toEqual(value);
    const updated = await request("PATCH", base, {
      expectedVersion: 1,
      config: config(["knowledge", "search"]),
    });
    expect(updated.statusCode).toBe(200);
    expect((await request("GET", `${base}/export`)).json()).toEqual(
      config(["knowledge", "search"]),
    );
    const first = (
      await request("POST", `${base}/create-workflow`, { expectedVersion: 2 })
    ).json();
    const second = (
      await request("POST", `${base}/create-workflow`, { expectedVersion: 2 })
    ).json();
    expect(first.template.draft.nodes[0].mcpIds).toEqual([
      "knowledge",
      "search",
    ]);
    expect(second.template.draft.nodes[0].id).not.toBe(
      first.template.draft.nodes[0].id,
    );
    expect(first.publishedVersion).toBeNull();
  });

  it("keeps v1 strict and readable while allowing explicit upgrade to v2", async () => {
    const legacy = {
      format: "superpm.sop-config",
      formatVersion: 1,
      kind: "workflow",
      content: { name: "旧配置", description: "", nodes: [node] },
    };
    const created = await request("POST", "/api/sop/library-templates", {
      name: "旧模板",
      config: legacy,
    });
    expect(created.statusCode).toBe(201);
    const base = `/api/sop/library-templates/${created.json().id}`;
    expect((await request("GET", `${base}/export`)).json()).toEqual(legacy);
    expect(
      (
        await request("POST", "/api/sop/config/preview", {
          ...config(),
          formatVersion: 1,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await request("PATCH", base, { expectedVersion: 1, config: config([]) }))
        .statusCode,
    ).toBe(200);
    expect((await request("GET", `${base}/export`)).json().formatVersion).toBe(
      2,
    );
  });

  it("diagnoses absent and disabled MCP using the current private catalog", async () => {
    const missing = await request("POST", "/api/sop/config/preview", config());
    expect(missing.statusCode).toBe(200);
    expect(missing.json().missingMcps).toEqual([
      { nodeIndex: 0, missingMcpIds: ["knowledge"] },
    ]);
    const created = await request("POST", "/api/sop/capabilities", {
      id: "knowledge",
      kind: "mcp",
      name: "知识检索",
      description: "检索资料",
      version: "1.0",
      serverKey: "knowledge",
      toolNames: ["search"],
    });
    expect(created.statusCode).toBe(201);
    expect(
      (await request("POST", "/api/sop/config/preview", config())).json()
        .missingMcps,
    ).toEqual([]);
    expect(
      (
        await request("PATCH", "/api/sop/capabilities/knowledge", {
          expectedRevision: 1,
          enabled: false,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await request("POST", "/api/sop/config/preview", config())).json()
        .missingMcps,
    ).toHaveLength(1);
    expect(
      (await request("POST", "/api/sop/config/import", config())).statusCode,
    ).toBe(201);
  });
});
