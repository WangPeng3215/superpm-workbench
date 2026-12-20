import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";
import { runAsUser } from "../src/db/scope.js";
import { createServiceContainer } from "../src/services/container.js";
import { AuthService } from "../src/services/auth.js";
import Database from "better-sqlite3";
import { SopService } from "../src/services/sop.js";
import { defaultSopNodes, type SopRun } from "@superpm/shared";

describe("standalone SOP API", () => {
  let app: FastifyInstance;
  let directory: string;
  let cookie: string;
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-sop-api-"));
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

  it("manages explicit workflows and versions with stable validation and conflict errors", async () => {
    const request = (
      method: "GET" | "POST" | "PATCH" | "DELETE",
      url: string,
      payload?: unknown,
    ) =>
      app.inject({
        method,
        url,
        headers: { cookie },
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
    expect((await request("GET", "/api/sop/workflows")).json()).toEqual({
      workflows: [],
    });
    expect((await request("GET", "/api/sop")).json().workflows).toEqual([]);
    const created = await request("POST", "/api/sop/workflows", {
      name: "API 工作流",
    });
    expect(created.statusCode).toBe(201);
    let workflow = created.json();
    const base = `/api/sop/workflows/${workflow.id}`;
    expect((await request("GET", base)).json()).toEqual(workflow);
    expect(
      (await request("POST", `${base}/publish`, { expectedVersion: 1 }))
        .statusCode,
    ).toBe(400);
    const { enabled: _enabled, ...node } = defaultSopNodes[0];
    const definition = {
      name: "API 工作流",
      description: "说明",
      nodes: [{ ...node, id: "dynamic-api-node", skillIds: [] }],
    };
    const saved = await request("PATCH", base, {
      expectedVersion: 1,
      definition,
    });
    expect(saved.statusCode).toBe(200);
    workflow = saved.json();
    const stale = await request("PATCH", base, {
      expectedVersion: 1,
      definition,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("VERSION_CONFLICT");
    const published = await request("POST", `${base}/publish`, {
      expectedVersion: workflow.draftVersion,
    });
    expect(published.statusCode).toBe(200);
    workflow = published.json();
    expect(
      (await request("GET", `${base}/versions`)).json().versions,
    ).toMatchObject([{ workflowId: workflow.id, version: 3 }]);
    expect(
      (await request("GET", `${base}/versions/3`)).json().definition,
    ).toEqual(definition);
    const restored = await request("POST", `${base}/versions/3/restore`, {
      expectedVersion: 3,
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().draftVersion).toBe(4);
    const inactive = await request("PATCH", `${base}/status`, {
      expectedVersion: 4,
      status: "inactive",
    });
    expect(inactive.statusCode).toBe(200);
    const blocked = await request("POST", `${base}/publish`, {
      expectedVersion: 5,
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.code).toBe("WORKFLOW_INACTIVE");
    expect(
      (
        await request("PATCH", `${base}/status`, {
          expectedVersion: 5,
          status: "active",
        })
      ).statusCode,
    ).toBe(200);
    const cannotDelete = await request("DELETE", base, { expectedVersion: 6 });
    expect(cannotDelete.statusCode).toBe(409);
    expect(cannotDelete.json().error.code).toBe("WORKFLOW_IN_USE");
    const cloned = await request("POST", `${base}/copy`, {});
    expect(cloned.statusCode).toBe(201);
    expect(cloned.json()).toMatchObject({
      publishedVersion: null,
      draftVersion: 1,
      status: "active",
    });
    const clonedBase = `/api/sop/workflows/${cloned.json().id}`;
    expect(
      (await request("DELETE", clonedBase, { expectedVersion: 1 })).statusCode,
    ).toBe(204);
    const missing = await request("GET", clonedBase);
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe("NOT_FOUND");
    expect((await request("GET", `${base}/versions/0`)).statusCode).toBe(400);
    const unavailableDependency = await request("PATCH", base, {
      expectedVersion: 6,
      definition: {
        ...definition,
        nodes: [{ ...node, skillIds: ["unknown-skill"] }],
      },
    });
    expect(unavailableDependency.statusCode).toBe(200);
    expect(
      (await request("POST", `${base}/publish`, { expectedVersion: 7 }))
        .statusCode,
    ).toBe(400);
    expect((await request("GET", "/api/sop")).json().template.draft.name).toBe(
      "产品工作 SOP",
    );
  });

  it("hides every workflow route from another account including administrators", async () => {
    const raw = new Database(join(directory, "db.sqlite"));
    new AuthService(raw).register({
      username: "workflow_other",
      password: "secret123",
      displayName: "其他账号",
    });
    raw.close();
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "workflow_other", password: "secret123" },
    });
    const otherCookie = login.cookies
      .map((item) => `${item.name}=${item.value}`)
      .join("; ");
    const created = await app.inject({
      method: "POST",
      url: "/api/sop/workflows",
      headers: { cookie: otherCookie },
      payload: {},
    });
    expect(created.statusCode).toBe(201);
    const base = `/api/sop/workflows/${created.json().id}`;
    for (const [method, suffix, payload] of [
      ["GET", "", undefined],
      [
        "PATCH",
        "",
        {
          expectedVersion: 1,
          definition: { name: "x", description: "", nodes: [] },
        },
      ],
      ["POST", "/publish", { expectedVersion: 1 }],
      ["POST", "/copy", {}],
      ["PATCH", "/status", { expectedVersion: 1, status: "inactive" }],
      ["DELETE", "", { expectedVersion: 1 }],
      ["GET", "/versions", undefined],
      ["GET", "/versions/2", undefined],
      ["POST", "/versions/2/restore", { expectedVersion: 1 }],
    ] as const) {
      const response = await app.inject({
        method,
        url: base + suffix,
        headers: { cookie },
        ...(payload === undefined ? {} : { payload }),
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe("NOT_FOUND");
    }
    expect(
      (
        await app.inject({ url: "/api/sop/workflows", headers: { cookie } })
      ).json(),
    ).toEqual({ workflows: [] });
  });

  it("exposes a private 12-node template and requires publication before starting", async () => {
    const response = await app.inject({ url: "/api/sop", headers: { cookie } });
    expect(response.statusCode).toBe(200);
    const overview = response.json();
    expect(overview.template.draft.nodes).toHaveLength(12);
    expect(overview.template.published).toBeNull();
    expect(overview.runs).toEqual([]);
    expect(overview.skills.length).toBeGreaterThan(0);
    expect(overview.skills[0]).not.toHaveProperty("instructions");
    expect((await app.inject("/api/sop")).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/sop/runs",
          headers: { cookie },
          payload: { title: "独立 SOP", brief: "不依赖需求或项目" },
        })
      ).statusCode,
    ).toBe(409);
    const publish = await app.inject({
      method: "POST",
      url: "/api/sop/definition/publish",
      headers: { cookie },
      payload: { expectedVersion: overview.template.version },
    });
    expect(publish.statusCode).toBe(200);
    const started = await app.inject({
      method: "POST",
      url: "/api/sop/runs",
      headers: { cookie },
      payload: { title: "独立 SOP", brief: "不依赖需求或项目" },
    });
    expect(started.statusCode).toBe(201);
    expect(started.json()).toMatchObject({
      currentNodeId: "intake",
      status: "active",
      version: 1,
    });
    expect(
      (
        await app.inject({
          url: `/api/sop/runs/${started.json().id}`,
          headers: { cookie },
        })
      ).json(),
    ).toEqual(started.json());
  });

  it("validates actions and exposes one-time executor grants only through the grant route", async () => {
    await app.inject({
      method: "POST",
      url: "/api/sop/definition/publish",
      headers: { cookie },
      payload: { expectedVersion: 1 },
    });
    const run = (
      await app.inject({
        method: "POST",
        url: "/api/sop/runs",
        headers: { cookie },
        payload: { title: "执行", brief: "输入" },
      })
    ).json();
    const base = `/api/sop/runs/${run.id}`;
    const grant = await app.inject({
      method: "POST",
      url: `${base}/executor`,
      headers: { cookie },
    });
    expect(grant.statusCode).toBe(200);
    expect(grant.json().executionToken).toMatch(/^sop_/);
    for (const url of ["/api/sop", base]) {
      const body = (await app.inject({ url, headers: { cookie } })).body;
      expect(body).not.toContain(grant.json().executionToken);
      expect(body).not.toContain("executionToken");
    }
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/input`,
          headers: { cookie },
          payload: { expectedVersion: 1, content: "补充" },
        })
      ).statusCode,
    ).toBe(200);
    const stale = await app.inject({
      method: "POST",
      url: `${base}/lifecycle`,
      headers: { cookie },
      payload: { expectedVersion: 1, action: "pause" },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("VERSION_CONFLICT");
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/skip`,
          headers: { cookie },
          payload: { expectedVersion: 2, reason: "" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/executor`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(204);
  });

  it("issues a Harness binding once, lists metadata, and revokes only the owner's binding", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/sop/harness-bindings",
      headers: { cookie },
      payload: { name: "Codex 本机", expiresInDays: 30 },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().harnessToken).toMatch(
      /^sop_harness_[A-Za-z0-9_-]{43}$/,
    );
    const token = created.json().harnessToken as string;
    const listed = await app.inject({
      url: "/api/sop/harness-bindings",
      headers: { cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().bindings).toHaveLength(1);
    expect(listed.body).not.toContain(token);

    const permissions = {
      execute: true,
      requirementRead: true,
      memorySync: false,
    };
    const path = `/api/sop/harness-bindings/${created.json().id}`;
    const patch = (session: string, payload: object) =>
      app.inject({
        method: "PATCH",
        url: path,
        headers: { cookie: session },
        payload,
      });
    expect(listed.json().bindings[0].permissions).toEqual({
      ...permissions,
      requirementRead: false,
    });
    expect(
      (await patch(cookie, { ...permissions, userId: 2 })).statusCode,
    ).toBe(400);
    const updated = await patch(cookie, permissions);
    expect(updated.statusCode).toBe(200);
    expect(updated.json().permissions).toEqual(permissions);
    expect(updated.body).not.toContain(token);
    expect(
      (
        await app.inject({
          url: `${path}/requirements?projectId=1`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({ url: `${path}/requirements`, headers: { cookie } })
      ).json(),
    ).toMatchObject({ items: [], total: 0 });
    const raw = new Database(join(directory, "db.sqlite"));
    new AuthService(raw).register({
      username: "binding_other",
      password: "secret123",
      displayName: "其他账号",
    });
    raw.close();
    const otherLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "binding_other", password: "secret123" },
    });
    const otherCookie = otherLogin.cookies
      .map((item) => item.name + "=" + item.value)
      .join("; ");
    const otherList = await app.inject({
      url: "/api/sop/harness-bindings",
      headers: { cookie: otherCookie },
    });
    expect(otherList.statusCode).toBe(200);
    expect(otherList.json().bindings).toEqual([]);
    expect((await patch(otherCookie, permissions)).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          url: `${path}/requirements`,
          headers: { cookie: otherCookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: "/api/sop/harness-bindings/" + created.json().id,
          headers: { cookie: otherCookie },
        })
      ).statusCode,
    ).toBe(404);

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: "/api/sop/harness-bindings/" + created.json().id,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(204);
    const afterRevoke = await app.inject({
      url: "/api/sop/harness-bindings",
      headers: { cookie },
    });
    expect(afterRevoke.json().bindings[0].revokedAt).toEqual(
      expect.any(String),
    );
    expect(
      (await app.inject({ url: "/api/sop/harness-bindings" })).statusCode,
    ).toBe(401);
  });

  it("only accepts the signed-in owner's frozen operation for HTTP memory confirmation", async () => {
    const services = createServiceContainer({
      databasePath: join(directory, "db.sqlite"),
      workspacePath: join(directory, "workspace"),
    });
    try {
      const credentials = { username: "other_sync", password: "secret123" };
      services.auth.register({ ...credentials, displayName: "其他用户" });
      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: credentials,
      });
      const peer = login.cookies
        .map((item) => `${item.name}=${item.value}`)
        .join("; ");
      const owner = <T>(fn: () => T) =>
        runAsUser({ userId: 1, isAdmin: true }, fn);
      const { binding, requirementId } = owner(() => {
        const requirement = services.requirements.create({
          name: "待同步需求",
          proposedAt: "2026-12-14",
        });
        services.sop.publish({ expectedVersion: 1 });
        return {
          requirementId: requirement.id,
          binding: services.sop.createHarnessBinding({
            name: "HTTP",
            permissions: {
              execute: true,
              requirementRead: true,
              memorySync: true,
            },
          }),
        };
      });
      const { runId } = services.sop.startHarnessExecution(
        binding.harnessToken,
        {
          requirementId,
          title: "受控同步",
          brief: "简报",
          idempotencyKey: "http-sync-start",
        },
      );
      const { run, node, skills } = services.sop.getExecutionForHarness(
        binding.harnessToken,
        runId,
      );
      const submitted = services.sop.submitExecutionForHarness(
        binding.harnessToken,
        {
          runId,
          expectedVersion: run.version,
          nodeId: node!.id,
          status: "review",
          content: "已确认结论",
          idempotencyKey: "http-sync-submission",
          skillReceipts: skills.map(({ id, digest }) => ({ id, digest })),
        },
      );
      owner(() =>
        services.sop.approve(runId, {
          expectedVersion: submitted.version,
          revision: 1,
        }),
      );
      const post = (
        action: "preview" | "confirm",
        payload: object,
        session = cookie,
      ) =>
        app.inject({
          method: "POST",
          url: `/api/sop/runs/${runId}/requirement-sync/${action}`,
          headers: { cookie: session },
          payload,
        });
      const input = {
        bindingId: binding.id,
        requirementId,
        nodeId: node!.id,
        revision: 1,
        content: "用户核对的结论",
        idempotencyKey: "http-sync-preview",
      };
      expect((await post("preview", input, peer)).statusCode).toBe(404);
      const preview = await post("preview", input);
      expect(preview.statusCode).toBe(200);
      const { operationId } = preview.json();
      expect((await post("confirm", { operationId }, "")).statusCode).toBe(401);
      const denied = await post("confirm", { operationId }, peer);
      expect(denied.statusCode).toBe(404);
      expect(denied.body).not.toContain(input.content);
      for (const patch of [
        { requirementId: requirementId + 1 },
        { content: "修改正文" },
        { bindingId: binding.id },
        { userId: 1 },
      ])
        expect(
          (await post("confirm", { operationId, ...patch })).statusCode,
        ).toBe(400);
      const memory = () =>
        owner(() => services.artifacts.readMemory(requirementId));
      expect(memory().exists).toBe(false);
      expect((await post("confirm", { operationId })).statusCode).toBe(200);
      expect(memory().content).toContain(preview.json().appendBlock);
    } finally {
      services.close();
    }
  });

  it("isolates owner templates and all run actions from other login accounts", async () => {
    const raw = new Database(join(directory, "db.sqlite"));
    new AuthService(raw).register({
      username: "sop_owner",
      password: "secret123",
      displayName: "SOP 用户",
    });
    raw.close();
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "sop_owner", password: "secret123" },
    });
    const ownerCookie = login.cookies
      .map((item) => `${item.name}=${item.value}`)
      .join("; ");
    const template = (
      await app.inject({ url: "/api/sop", headers: { cookie: ownerCookie } })
    ).json().template;
    template.draft.name = "个人模板";
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/sop/definition",
          headers: { cookie: ownerCookie },
          payload: {
            expectedVersion: template.version,
            definition: template.draft,
          },
        })
      ).statusCode,
    ).toBe(200);
    await app.inject({
      method: "POST",
      url: "/api/sop/definition/publish",
      headers: { cookie: ownerCookie },
      payload: { expectedVersion: 2 },
    });
    const run = (
      await app.inject({
        method: "POST",
        url: "/api/sop/runs",
        headers: { cookie: ownerCookie },
        payload: { title: "另一用户流程", brief: "私有资料" },
      })
    ).json();
    const overview = (
      await app.inject({ url: "/api/sop", headers: { cookie } })
    ).json();
    expect(overview.runs).toEqual([]);
    expect(overview.template.draft.name).not.toBe("个人模板");
    expect(
      (
        await app.inject({
          url: `/api/sop/runs/${run.id}`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(404);
    for (const [action, payload] of [
      ["input", { expectedVersion: 1, content: "修改" }],
      ["approve", { expectedVersion: 1, revision: 1 }],
      ["return", { expectedVersion: 1, nodeId: "intake", reason: "修改" }],
      ["skip", { expectedVersion: 1, reason: "修改" }],
      ["lifecycle", { expectedVersion: 1, action: "pause" }],
      ["executor", undefined],
    ] as const)
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/sop/runs/${run.id}/${action}`,
            headers: { cookie },
            ...(payload ? { payload } : {}),
          })
        ).statusCode,
      ).toBe(404);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/sop/runs/${run.id}/executor`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("lists published versions and restores a selected snapshot into the draft only", async () => {
    const first = await app.inject({
      method: "POST",
      url: "/api/sop/definition/publish",
      headers: { cookie },
      payload: { expectedVersion: 1 },
    });
    expect(first.statusCode).toBe(200);
    const firstVersion = first.json().published.version as number;
    const draft = (
      await app.inject({ url: "/api/sop", headers: { cookie } })
    ).json().template;
    draft.draft.nodes[0].name = "接口第二版";
    const saved = await app.inject({
      method: "PATCH",
      url: "/api/sop/definition",
      headers: { cookie },
      payload: { expectedVersion: draft.version, definition: draft.draft },
    });
    const second = await app.inject({
      method: "POST",
      url: "/api/sop/definition/publish",
      headers: { cookie },
      payload: { expectedVersion: saved.json().version },
    });
    expect(second.statusCode).toBe(200);
    const secondVersion = second.json().published.version as number;

    const versions = await app.inject({
      url: "/api/sop/definition/versions",
      headers: { cookie },
    });
    expect(versions.statusCode).toBe(200);
    expect(
      versions.json().versions.map((item: { version: number }) => item.version),
    ).toEqual([secondVersion, firstVersion]);
    const detail = await app.inject({
      url: `/api/sop/definition/versions/${firstVersion}`,
      headers: { cookie },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().definition.nodes[0].name).toBe("需求接收与澄清");

    const restored = await app.inject({
      method: "POST",
      url: `/api/sop/definition/versions/${firstVersion}/restore`,
      headers: { cookie },
      payload: { expectedVersion: second.json().version },
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().template.draft.nodes[0].name).toBe("需求接收与澄清");
    expect(restored.json().template.published.version).toBe(secondVersion);

    const stale = await app.inject({
      method: "POST",
      url: `/api/sop/definition/versions/${secondVersion}/restore`,
      headers: { cookie },
      payload: { expectedVersion: second.json().version },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("VERSION_CONFLICT");
  });

  it("approves executor submissions, skips optional work, returns and pauses through HTTP", async () => {
    await app.inject({
      method: "POST",
      url: "/api/sop/definition/publish",
      headers: { cookie },
      payload: { expectedVersion: 1 },
    });
    let run = (
      await app.inject({
        method: "POST",
        url: "/api/sop/runs",
        headers: { cookie },
        payload: { title: "HTTP 流转", brief: "真实执行器成果" },
      })
    ).json<SopRun>();
    const base = `/api/sop/runs/${run.id}`;
    const grant = (
      await app.inject({
        method: "POST",
        url: `${base}/executor`,
        headers: { cookie },
      })
    ).json();
    const raw = new Database(join(directory, "db.sqlite"));
    try {
      const executor = new SopService(raw);
      const execution = executor.getExecution(grant.executionToken);
      expect(execution.run).not.toHaveProperty("skills");
      run = executor.submitExecution(grant.executionToken, {
        nodeId: "intake",
        expectedVersion: run.version,
        content: "需求简报",
        status: "review",
        skillReceipts: execution.skills.map(({ id, digest }) => ({
          id,
          digest,
        })),
        idempotencyKey: "api-submission-001",
      });
      const accepted = await app.inject({
        method: "POST",
        url: `${base}/approve`,
        headers: { cookie },
        payload: { expectedVersion: run.version, revision: 1 },
      });
      expect(accepted.statusCode).toBe(200);
      run = accepted.json<SopRun>();
      expect(run.currentNodeId).toBe("research-plan");
      const skipped = await app.inject({
        method: "POST",
        url: `${base}/skip`,
        headers: { cookie },
        payload: { expectedVersion: run.version, reason: "已有用户研究材料" },
      });
      expect(skipped.statusCode).toBe(200);
      run = skipped.json<SopRun>();
      expect(run.currentNodeId).toBe("evidence");
      const returned = await app.inject({
        method: "POST",
        url: `${base}/return`,
        headers: { cookie },
        payload: {
          expectedVersion: run.version,
          nodeId: "intake",
          reason: "澄清目标",
        },
      });
      expect(returned.statusCode).toBe(200);
      run = returned.json<SopRun>();
      expect(run.steps[0].acceptedRevision).toBeNull();
      const paused = await app.inject({
        method: "POST",
        url: `${base}/lifecycle`,
        headers: { cookie },
        payload: { expectedVersion: run.version, action: "pause" },
      });
      expect(paused.statusCode).toBe(200);
      expect(paused.json()).toMatchObject({ status: "paused" });
      expect(() => executor.getExecution(grant.executionToken)).toThrowError(
        expect.objectContaining({ status: 401 }),
      );
    } finally {
      raw.close();
    }
  });

  it("records and filters structured feedback, and exports review evidence as JSON", async () => {
    await app.inject({
      method: "POST",
      url: "/api/sop/definition/publish",
      headers: { cookie },
      payload: { expectedVersion: 1 },
    });
    const run = (
      await app.inject({
        method: "POST",
        url: "/api/sop/runs",
        headers: { cookie },
        payload: { title: "反馈 API", brief: "复盘" },
      })
    ).json<SopRun>();
    const created = await app.inject({
      method: "POST",
      url: `/api/sop/runs/${run.id}/feedback`,
      headers: { cookie },
      payload: {
        nodeId: "intake",
        type: "prompt_change",
        reason: "补充边界",
        context: "上下文不足",
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      runId: run.id,
      type: "prompt_change",
      workflowId: "legacy-1",
      nodeName: run.definition.nodes[0].name,
    });
    const listed = await app.inject({
      url: "/api/sop/feedback?workflowId=legacy-1&type=prompt_change",
      headers: { cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().items).toHaveLength(1);
    expect(listed.json().counts.prompt_change).toBe(1);
    const anotherWorkflow = await app.inject({
      url: "/api/sop/feedback?workflowId=other-workflow",
      headers: { cookie },
    });
    expect(anotherWorkflow.statusCode).toBe(200);
    expect(anotherWorkflow.json()).toEqual({ items: [], counts: {} });
    const exported = await app.inject({
      url: "/api/sop/feedback/export?workflowId=legacy-1&runId=" + run.id,
      headers: { cookie },
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.json().items).toHaveLength(1);
    expect(exported.json().items[0].context).toBe("上下文不足");
  });
});
