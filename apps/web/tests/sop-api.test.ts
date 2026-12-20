import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultSopNodes } from "@superpm/shared";
import { sopApi } from "../src/api/sop";

afterEach(() => vi.unstubAllGlobals());

describe("SOP API", () => {
  it("uses independent permissions and account-scoped requirement endpoints", async () => {
    const fetch = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response("{}"),
    );
    vi.stubGlobal("fetch", fetch);
    const permissions = {
      execute: false,
      requirementRead: true,
      memorySync: false,
    };
    const create = { name: "本地", expiresInDays: 30, permissions };
    await sopApi.createHarnessBinding(create);
    await sopApi.updateHarnessBindingPermissions(12, permissions);
    await sopApi.listHarnessRequirements(12, {
      q: "A & B",
      page: 2,
      pageSize: 10,
    });
    await sopApi.listRunsForRequirement(42);
    expect(
      fetch.mock.calls.map(([path, options]) => [
        path,
        options?.method ?? "GET",
        options?.body && JSON.parse(String(options.body)),
      ]),
    ).toEqual([
      ["/api/sop/harness-bindings", "POST", create],
      ["/api/sop/harness-bindings/12", "PATCH", permissions],
      [
        "/api/sop/harness-bindings/12/requirements?q=A+%26+B&page=2&pageSize=10",
        "GET",
        undefined,
      ],
      ["/api/sop/requirements/42/runs", "GET", undefined],
    ]);
  });

  it("validates the shared preview input and confirms only its operation ID", async () => {
    const fetch = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response("{}"),
    );
    vi.stubGlobal("fetch", fetch);
    const payload = {
      bindingId: 12,
      requirementId: 42,
      nodeId: "intake",
      revision: 2,
      content: "  结论  ",
      idempotencyKey: "sync-key-1",
    };
    expect(() =>
      sopApi.previewRequirementSync(7, { ...payload, content: " " }),
    ).toThrow();
    await sopApi.previewRequirementSync(7, payload);
    await sopApi.confirmRequirementSync(7, { operationId: "operation-1" });
    expect(
      fetch.mock.calls.map(([path, options]) => [
        path,
        options?.method,
        JSON.parse(String(options?.body)),
      ]),
    ).toEqual([
      [
        "/api/sop/runs/7/requirement-sync/preview",
        "POST",
        { ...payload, content: "结论" },
      ],
      [
        "/api/sop/runs/7/requirement-sync/confirm",
        "POST",
        { operationId: "operation-1" },
      ],
    ]);
  });

  it("uses private capability endpoints with preview digests and optimistic revisions", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await sopApi.listCapabilities();
    await sopApi.getCapability("my:skill");
    await sopApi.previewSkill({ directory: "C:\\skills\\review" });
    const payload = {
      id: "my:skill",
      kind: "skill" as const,
      name: "评审",
      description: "",
      version: "1",
      directory: "C:\\skills\\review",
      expectedDigest: "a".repeat(64),
    };
    await sopApi.createCapability(payload);
    await sopApi.updateCapability("my:skill", {
      expectedRevision: 2,
      enabled: false,
    });
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/sop/capabilities",
      "/api/sop/capabilities/my%3Askill",
      "/api/sop/capabilities/skill-preview",
      "/api/sop/capabilities",
      "/api/sop/capabilities/my%3Askill",
    ]);
    const options = fetch.mock.calls.map(([, init]) => init as RequestInit);
    expect(options.map((item) => item.method ?? "GET")).toEqual([
      "GET",
      "GET",
      "POST",
      "POST",
      "PATCH",
    ]);
    expect(JSON.parse(String(options[3].body))).toEqual(payload);
    expect(JSON.parse(String(options[4].body))).toEqual({
      expectedRevision: 2,
      enabled: false,
    });
  });
  it("addresses private library templates and portable config endpoints with source versions", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const config = {
      format: "superpm.sop-config",
      formatVersion: 1,
      kind: "workflow",
      content: { name: "导入", description: "", nodes: [] },
    } as const;
    await sopApi.listLibraryTemplates();
    await sopApi.createLibraryTemplate({
      name: "模板",
      description: "说明",
      config,
    });
    await sopApi.getLibraryTemplate("a:b");
    await sopApi.updateLibraryTemplate("a:b", {
      expectedVersion: 2,
      name: "新名称",
    });
    await sopApi.deleteLibraryTemplate("a:b", { expectedVersion: 3 });
    await sopApi.applyLibraryTemplate("a:b", { expectedVersion: 4 });
    await sopApi.createWorkflowFromTemplate("a:b", { expectedVersion: 4 });
    await sopApi.exportLibraryTemplate("a:b");
    await sopApi.previewConfig(config);
    await sopApi.importConfig(config);
    await sopApi.exportConfig(config);
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/sop/library-templates",
      "/api/sop/library-templates",
      "/api/sop/library-templates/a%3Ab",
      "/api/sop/library-templates/a%3Ab",
      "/api/sop/library-templates/a%3Ab",
      "/api/sop/library-templates/a%3Ab/apply",
      "/api/sop/library-templates/a%3Ab/create-workflow",
      "/api/sop/library-templates/a%3Ab/export",
      "/api/sop/config/preview",
      "/api/sop/config/import",
      "/api/sop/config/export",
    ]);
    const options = fetch.mock.calls.map(([, init]) => init as RequestInit);
    expect(options[3].method).toBe("PATCH");
    expect(options[4].method).toBe("DELETE");
    expect(JSON.parse(String(options[5].body))).toEqual({ expectedVersion: 4 });
    expect(JSON.parse(String(options[9].body))).toEqual(config);
  });
  it("addresses workflow lifecycle and immutable versions by stable ID", async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetch);
    const definition = { name: "", description: "", nodes: [] };
    await sopApi.listWorkflows();
    await sopApi.createWorkflow();
    await sopApi.getWorkflow("workflow-a");
    await sopApi.saveWorkflow("workflow-a", { expectedVersion: 2, definition });
    await sopApi.publishWorkflow("workflow-a", { expectedVersion: 3 });
    await sopApi.copyWorkflow("workflow-a");
    await sopApi.setWorkflowStatus("workflow-a", {
      expectedVersion: 4,
      status: "inactive",
    });
    await sopApi.deleteWorkflow("workflow-a", { expectedVersion: 5 });
    await sopApi.listWorkflowVersions("workflow-a");
    await sopApi.getWorkflowVersion("workflow-a", 1);
    await sopApi.restoreWorkflowVersion("workflow-a", 1, {
      expectedVersion: 6,
    });
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/sop/workflows",
      "/api/sop/workflows",
      "/api/sop/workflows/workflow-a",
      "/api/sop/workflows/workflow-a",
      "/api/sop/workflows/workflow-a/publish",
      "/api/sop/workflows/workflow-a/copy",
      "/api/sop/workflows/workflow-a/status",
      "/api/sop/workflows/workflow-a",
      "/api/sop/workflows/workflow-a/versions",
      "/api/sop/workflows/workflow-a/versions/1",
      "/api/sop/workflows/workflow-a/versions/1/restore",
    ]);
    const options = fetch.mock.calls.map(([, init]) => init as RequestInit);
    expect(options.map((option) => option?.method ?? "GET")).toEqual([
      "GET",
      "POST",
      "GET",
      "PATCH",
      "POST",
      "POST",
      "PATCH",
      "DELETE",
      "GET",
      "GET",
      "POST",
    ]);
    expect(JSON.parse(String(options[3].body))).toEqual({
      expectedVersion: 2,
      definition,
    });
    expect(JSON.parse(String(options[6].body))).toEqual({
      expectedVersion: 4,
      status: "inactive",
    });
    expect(JSON.parse(String(options[7].body))).toEqual({ expectedVersion: 5 });
    expect(JSON.parse(String(options[10].body))).toEqual({
      expectedVersion: 6,
    });
  });
  it("uses standalone SOP URLs and preserves optimistic versions and review revision", async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetch);
    const definition = {
      name: "产品 SOP",
      description: "",
      nodes: defaultSopNodes,
    };
    await sopApi.overview();
    await sopApi.saveDefinition(3, definition);
    await sopApi.publishDefinition(4);
    await sopApi.definitionVersions();
    await sopApi.definitionVersion(2);
    await sopApi.restoreDefinitionVersion(2, 5);
    await sopApi.getRun(7);
    await sopApi.harnessBindings();
    await sopApi.createHarnessBinding({
      name: "Local Codex",
      expiresInDays: 30,
    });
    await sopApi.revokeHarnessBinding(12);
    expect(sopApi).not.toHaveProperty("start");
    await sopApi.approveRun(7, 3, 2);
    await sopApi.returnRun(7, 4, "intake", "补充证据");
    expect(sopApi).not.toHaveProperty("lifecycle");
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/sop",
      "/api/sop/definition",
      "/api/sop/definition/publish",
      "/api/sop/definition/versions",
      "/api/sop/definition/versions/2",
      "/api/sop/definition/versions/2/restore",
      "/api/sop/runs/7",
      "/api/sop/harness-bindings",
      "/api/sop/harness-bindings",
      "/api/sop/harness-bindings/12",
      "/api/sop/runs/7/approve",
      "/api/sop/runs/7/return",
    ]);
    const options = fetch.mock.calls.map(
      ([, init]) => init as RequestInit | undefined,
    );
    expect(options.map((option) => option?.method ?? "GET")).toEqual([
      "GET",
      "PATCH",
      "POST",
      "GET",
      "GET",
      "POST",
      "GET",
      "GET",
      "POST",
      "DELETE",
      "POST",
      "POST",
    ]);
    expect(JSON.parse(String(options[10]?.body))).toEqual({
      expectedVersion: 3,
      revision: 2,
    });
    expect(JSON.parse(String(options[11]?.body))).toEqual({
      expectedVersion: 4,
      nodeId: "intake",
      reason: "补充证据",
    });
    expect(JSON.parse(String(options[1]?.body))).toEqual({
      expectedVersion: 3,
      definition,
    });
    expect(JSON.parse(String(options[2]?.body))).toEqual({
      expectedVersion: 4,
    });
    expect(JSON.parse(String(options[5]?.body))).toEqual({
      expectedVersion: 5,
    });
    expect(JSON.parse(String(options[8]?.body))).toEqual({
      name: "Local Codex",
      expiresInDays: 30,
    });
  });
});
