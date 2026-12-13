import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import {
  defaultSopNodes,
  SOP_CONFIG_MAX_BYTES,
  toSopWorkflowConfig,
} from "@superpm/shared";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/services/auth.js";
import { SopService } from "../src/services/sop.js";
import { runAsUser } from "../src/db/scope.js";

const config = (skillIds: string[] = []) =>
  toSopWorkflowConfig({
    name: "可移植流程",
    description: "独立配置",
    nodes: [{ ...defaultSopNodes[0], id: "source-node", skillIds }],
  });

describe("private SOP template library HTTP", () => {
  let app: FastifyInstance;
  let directory: string;
  let cookie: string;
  let databasePath: string;
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-sop-library-"));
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
      .map((item) => `${item.name}=${item.value}`)
      .join("; ");
  }
  const request = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: unknown,
    auth = cookie,
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie: auth },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  const create = async (value = config()) => {
    const response = await request("POST", "/api/sop/library-templates", {
      name: "我的模板",
      description: "库说明",
      config: value,
    });
    expect(response.statusCode).toBe(201);
    return response.json();
  };

  it("creates, updates, exports and deletes private templates with revisions and a fixed kind", async () => {
    expect((await request("GET", "/api/sop/library-templates")).json()).toEqual(
      { templates: [] },
    );
    const template = await create();
    expect(template).toMatchObject({
      name: "我的模板",
      kind: "workflow",
      version: 1,
      config: config(),
    });
    const base = `/api/sop/library-templates/${template.id}`;
    expect((await request("GET", base)).json()).toEqual(template);
    const listed = (await request("GET", "/api/sop/library-templates")).json()
      .templates;
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty("config");
    const saved = await request("PATCH", base, {
      expectedVersion: 1,
      name: "重命名",
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      version: 2,
      name: "重命名",
      config: config(),
    });
    expect(
      (
        await request("PATCH", base, {
          expectedVersion: 1,
          description: "stale",
        })
      ).statusCode,
    ).toBe(409);
    const nodeConfig = {
      ...config(),
      kind: "node",
      content: config().content.nodes[0],
    };
    expect(
      (await request("PATCH", base, { expectedVersion: 2, config: nodeConfig }))
        .statusCode,
    ).toBe(400);
    const exported = await request("GET", `${base}/export`);
    expect(exported.statusCode).toBe(200);
    expect(exported.json()).toEqual(config());
    expect(exported.headers["content-disposition"]).toBe(
      'attachment; filename="superpm-sop-workflow.json"',
    );
    expect(
      (await request("DELETE", base, { expectedVersion: 1 })).statusCode,
    ).toBe(409);
    expect(
      (await request("DELETE", base, { expectedVersion: 2 })).statusCode,
    ).toBe(204);
    expect((await request("GET", base)).statusCode).toBe(404);
  });

  it("applies a checked snapshot and creates fresh independent unpublished workflows", async () => {
    const template = await create();
    const base = `/api/sop/library-templates/${template.id}`;
    expect(
      (await request("POST", `${base}/apply`, { expectedVersion: 1 })).json(),
    ).toEqual({ config: config(), missingSkills: [], missingMcps: [] });
    const firstResponse = await request("POST", `${base}/create-workflow`, {
      expectedVersion: 1,
    });
    const secondResponse = await request("POST", `${base}/create-workflow`, {
      expectedVersion: 1,
    });
    expect(firstResponse.statusCode).toBe(201);
    expect(secondResponse.statusCode).toBe(201);
    const first = firstResponse.json();
    const second = secondResponse.json();
    expect(first).toMatchObject({
      draftVersion: 1,
      publishedVersion: null,
      runCount: 0,
      lastRunAt: null,
    });
    expect(second.id).not.toBe(first.id);
    expect(first.template.draft.nodes[0].id).not.toBe("source-node");
    expect(second.template.draft.nodes[0].id).not.toBe(
      first.template.draft.nodes[0].id,
    );
    const snapshot = JSON.stringify(first);
    await request("PATCH", base, {
      expectedVersion: 1,
      name: "changed",
      config: {
        ...config(),
        content: { ...config().content, name: "改变内容" },
      },
    });
    expect(
      (await request("POST", `${base}/apply`, { expectedVersion: 1 }))
        .statusCode,
    ).toBe(409);
    expect(
      (await request("POST", `${base}/create-workflow`, { expectedVersion: 1 }))
        .statusCode,
    ).toBe(409);
    expect(
      JSON.stringify(
        (await request("GET", `/api/sop/workflows/${first.id}`)).json(),
      ),
    ).toBe(snapshot);
    const db = new Database(databasePath);
    for (const table of [
      "sop_runs",
      "sop_workflow_versions",
      "sop_execution_grants",
      "sop_harness_bindings",
    ])
      expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({
        n: 0,
      });
    db.close();
  });

  it("reuses a node template as configuration and keeps workflow creation atomic on database failure", async () => {
    const portable = {
      ...config(),
      kind: "node",
      content: config().content.nodes[0],
    };
    const created = await request("POST", "/api/sop/library-templates", {
      name: "节点模板",
      config: portable,
    });
    expect(created.statusCode).toBe(201);
    const nodeTemplate = created.json();
    const base = `/api/sop/library-templates/${nodeTemplate.id}`;
    for (let index = 0; index < 2; index++)
      expect(
        (await request("POST", `${base}/apply`, { expectedVersion: 1 })).json(),
      ).toEqual({ config: portable, missingSkills: [], missingMcps: [] });
    expect(
      (await request("POST", `${base}/create-workflow`, { expectedVersion: 1 }))
        .statusCode,
    ).toBe(400);
    expect(
      (await request("POST", "/api/sop/config/preview", portable)).json()
        .config,
    ).toEqual(portable);
    const workflowTemplate = await create();
    const db = new Database(databasePath);
    // Fail the read after persistence: the entire insert must roll back, not leave a partial draft.
    db.exec(
      "CREATE TRIGGER reject_library_workflow AFTER INSERT ON sop_workflows BEGIN UPDATE sop_workflows SET draft_json='{}' WHERE id=NEW.id; END",
    );
    const failed = await request(
      "POST",
      `/api/sop/library-templates/${workflowTemplate.id}/create-workflow`,
      { expectedVersion: 1 },
    );
    expect(failed.statusCode).toBe(400);
    expect(db.prepare("SELECT count(*) AS n FROM sop_workflows").get()).toEqual(
      { n: 0 },
    );
    expect(
      db
        .prepare("SELECT version FROM sop_library_templates WHERE id=?")
        .get(workflowTemplate.id),
    ).toEqual({ version: 1 });
    db.exec("DROP TRIGGER reject_library_workflow");
    db.close();
    expect(
      (
        await request(
          "POST",
          `/api/sop/library-templates/${workflowTemplate.id}/create-workflow`,
          { expectedVersion: 1 },
        )
      ).statusCode,
    ).toBe(201);
  });

  it("preserves missing Skills through preview, import, save and export while blocking publication", async () => {
    const value = config(["unavailable-skill"]);
    const preview = await request("POST", "/api/sop/config/preview", value);
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toEqual({
      config: value,
      missingSkills: [{ nodeIndex: 0, missingSkillIds: ["unavailable-skill"] }],
      missingMcps: [],
    });
    expect((await request("GET", "/api/sop/workflows")).json()).toEqual({
      workflows: [],
    });
    const imported = await request("POST", "/api/sop/config/import", value);
    expect(imported.statusCode).toBe(201);
    let workflow = imported.json();
    const base = `/api/sop/workflows/${workflow.id}`;
    const saved = await request("PATCH", base, {
      expectedVersion: 1,
      definition: workflow.template.draft,
    });
    expect(saved.statusCode).toBe(200);
    workflow = saved.json();
    expect(workflow.template.draft.nodes[0].skillIds).toEqual([
      "unavailable-skill",
    ]);
    expect(
      (await request("POST", `${base}/publish`, { expectedVersion: 2 }))
        .statusCode,
    ).toBe(400);
    expect(
      (await request("POST", "/api/sop/config/export", value)).json(),
    ).toEqual(value);
    const template = await create(value);
    expect(
      (await request("GET", `/api/sop/library-templates/${template.id}`)).json()
        .config,
    ).toEqual(value);
    workflow.template.draft.nodes[0].skillIds = [];
    const fixed = await request("PATCH", base, {
      expectedVersion: 2,
      definition: workflow.template.draft,
    });
    expect(fixed.statusCode).toBe(200);
    expect(
      (await request("POST", `${base}/publish`, { expectedVersion: 3 }))
        .statusCode,
    ).toBe(200);
  });

  it("rejects unsupported envelopes, node imports and oversized bodies without creating resources", async () => {
    for (const value of [
      { ...config(), formatVersion: 999 },
      { ...config(), harnessToken: "credential" },
      { ...config(), kind: "node", content: config().content.nodes[0] },
    ]) {
      expect(
        (await request("POST", "/api/sop/config/import", value)).statusCode,
      ).toBe(400);
    }
    const oversized = JSON.stringify(config()) + " ".repeat(2 * 1024 * 1024);
    const response = await app.inject({
      method: "POST",
      url: "/api/sop/config/import",
      headers: { cookie, "content-type": "application/json" },
      payload: oversized,
    });
    expect(response.statusCode).toBe(413);
    expect(response.json().error).toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
      message: "SOP 配置文件不能超过 2 MiB",
    });
    expect((await request("GET", "/api/sop/workflows")).json()).toEqual({
      workflows: [],
    });
    expect((await request("GET", "/api/sop/library-templates")).json()).toEqual(
      { templates: [] },
    );
  });

  it("allows bounded library metadata around a full-sized config while retaining the config limit", async () => {
    const value = config();
    const empty = {
      ...value.content.nodes[0],
      name: "",
      goal: "",
      input: "",
      output: "",
      completion: "",
      questions: "",
      prompt: "",
    };
    value.content.nodes = [];
    const target = SOP_CONFIG_MAX_BYTES - 128;
    for (;;) {
      value.content.nodes.push({
        ...empty,
        skillIds: [],
        prompt: "x".repeat(10000),
      });
      const size = Buffer.byteLength(JSON.stringify(value));
      if (size >= target) {
        const last = value.content.nodes[value.content.nodes.length - 1];
        last.prompt = last.prompt.slice(
          0,
          last.prompt.length - (size - target),
        );
        break;
      }
    }
    expect(Buffer.byteLength(JSON.stringify(value))).toBe(target);
    const body = {
      name: "near limit",
      description: "元".repeat(3000),
      config: value,
    };
    expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(
      SOP_CONFIG_MAX_BYTES,
    );
    const created = await request("POST", "/api/sop/library-templates", body);
    expect(created.statusCode).toBe(201);
    value.content.nodes.push({ ...empty, prompt: "too much".repeat(100) });
    const invalid = await request("POST", "/api/sop/library-templates", {
      ...body,
      config: value,
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe("VALIDATION_ERROR");
    expect(
      (await request("GET", "/api/sop/library-templates")).json().templates,
    ).toHaveLength(1);
  });

  it("isolates every library operation from other accounts including administrators and anonymous callers", async () => {
    const db = new Database(databasePath);
    new AuthService(db).register({
      username: "library-other",
      password: "secret123",
      displayName: "其他账号",
    });
    db.close();
    const otherCookie = await login("library-other", "secret123");
    const created = await request(
      "POST",
      "/api/sop/library-templates",
      { name: "private", config: config() },
      otherCookie,
    );
    expect(created.statusCode).toBe(201);
    const base = `/api/sop/library-templates/${created.json().id}`;
    for (const [method, suffix, payload] of [
      ["GET", "", undefined],
      ["GET", "/export", undefined],
      ["PATCH", "", { expectedVersion: 1, name: "stolen" }],
      ["DELETE", "", { expectedVersion: 1 }],
      ["POST", "/apply", { expectedVersion: 1 }],
      ["POST", "/create-workflow", { expectedVersion: 1 }],
    ] as const) {
      expect((await request(method, base + suffix, payload)).statusCode).toBe(
        404,
      );
      expect(
        (await request(method, base + suffix, payload, "")).statusCode,
      ).toBe(401);
    }
    expect((await request("GET", "/api/sop/library-templates")).json()).toEqual(
      { templates: [] },
    );
    for (const endpoint of ["preview", "import", "export"])
      expect(
        (await request("POST", `/api/sop/config/${endpoint}`, config(), ""))
          .statusCode,
      ).toBe(401);
  });

  it("requires a live user scope in every service entry even outside HTTP", () => {
    const db = new Database(databasePath);
    const service = new SopService(db);
    const operations = [
      () => service.library.list(),
      () => service.library.get("unknown"),
      () => service.library.create({ name: "private", config: config() }),
      () =>
        service.library.update("unknown", {
          expectedVersion: 1,
          name: "private",
        }),
      () => service.library.delete("unknown", { expectedVersion: 1 }),
      () => service.library.apply("unknown", { expectedVersion: 1 }),
      () => service.library.createWorkflow("unknown", { expectedVersion: 1 }),
      () => service.library.export("unknown"),
      () => service.library.preview(config()),
      () => service.library.exportConfig(config()),
      () => service.library.import(config()),
      () => service.createWorkflowFromConfig(config()),
    ];
    for (const operation of operations) {
      expect(operation).toThrowError(
        expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
      );
      expect(() =>
        runAsUser({ userId: 999, isAdmin: true }, operation),
      ).toThrowError(
        expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
      );
    }
    db.close();
  });
});
