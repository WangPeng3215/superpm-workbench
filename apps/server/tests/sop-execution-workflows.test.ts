import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  instantiateSopWorkflow,
  toSopWorkflowConfig,
  defaultSopNodes,
  type SopNode,
  type SopRun,
} from "@superpm/shared";
import { migrate } from "../src/db/migrate.js";
import { runAsUser } from "../src/db/scope.js";
import { AuthService } from "../src/services/auth.js";
import { SopService } from "../src/services/sop.js";
import { createApp } from "../src/app.js";

const own = <T>(fn: () => T) => runAsUser({ userId: 1, isAdmin: true }, fn);
const other = <T>(fn: () => T) => runAsUser({ userId: 2, isAdmin: false }, fn);
const node = (
  id: string,
  executionMode: SopNode["executionMode"] = "ai_auto",
): SopNode => ({
  ...structuredClone(defaultSopNodes[0]),
  id,
  name: `节点 ${id}`,
  executionMode,
  skillIds: [],
  skippable: true,
});

describe("workflow-bound SOP execution", () => {
  let db: Database.Database;
  let service: SopService;
  let token: string;
  beforeEach(() => {
    db = new Database(":memory:");
    migrate(db);
    const auth = new AuthService(db);
    auth.ensureSeed();
    auth.register({
      username: "other",
      password: "secret123",
      displayName: "其他用户",
    });
    service = new SopService(db);
    token = own(
      () => service.createHarnessBinding({ name: "工作流测试" }).harnessToken,
    );
  });
  afterEach(() => db.close());

  function workflow(
    nodes = [node("custom:first"), node("custom:second"), node("custom:last")],
  ) {
    return own(() => {
      const created = service.createWorkflow({ name: "自定义流程" });
      const saved = service.saveWorkflow(created.id, {
        expectedVersion: created.draftVersion,
        definition: { name: created.name, description: "动态编排", nodes },
      });
      return service.publishWorkflow(created.id, {
        expectedVersion: saved.draftVersion,
      });
    });
  }
  it("isolates simultaneous runs of one workflow and transfers control only after owner approval", () => {
    const workflowId = workflow().id;
    const client = (thread: string) =>
      new SopService(db, undefined, undefined, thread);
    const a = client("thread-a"),
      b = client("thread-b"),
      c = client("thread-c");
    const input = (title: string) => ({
      workflowId,
      title,
      brief: "并行任务",
      idempotencyKey: "session-test-" + title,
    });
    const first = a.startHarnessExecution(token, input("task-a"));
    expect(() => a.startHarnessExecution(token, input("task-b"))).toThrow(
      /已有运行/,
    );
    const second = b.startHarnessExecution(token, input("task-b"));
    expect(a.currentHarnessSession(token).run).toEqual(first);
    expect(b.currentHarnessSession(token).run).toEqual(second);
    expect(() => b.getExecutionForHarness(token, first.runId)).toThrow(
      /申请接管/,
    );
    expect(() => service.getExecutionForHarness(token, first.runId)).toThrow(
      /申请接管/,
    );
    expect(() => b.requestSessionTakeover(token, first.runId)).toThrow(
      /已有运行/,
    );
    const read = () => own(() => service.getRun(first.runId));
    const request = c.requestSessionTakeover(token, first.runId);
    expect(c.requestSessionTakeover(token, first.runId)).toEqual(request);
    expect(read().version).toBe(first.version);
    expect(read().session?.label).toBe(a.currentHarnessSession(token).label);
    expect(read().takeover?.label).toBe(request.label);
    const decide = (requestId: string, approve: boolean) =>
      own(() =>
        service.decideSessionTakeover(first.runId, {
          expectedVersion: read().version,
          requestId,
          approve,
        }),
      );
    const old = read().takeover!.requestId;
    expect(decide(old, false).takeover).toBeUndefined();
    c.requestSessionTakeover(token, first.runId);
    expect(() => decide(old, true)).toThrow(/失效/);
    expect(a.getExecutionForHarness(token, first.runId).run.id).toBe(
      first.runId,
    );
    const changed = decide(read().takeover!.requestId, true);
    expect(changed.session?.label).toBe(request.label);
    expect(a.currentHarnessSession(token).run).toBeNull();
    expect(() =>
      a.submitExecutionForHarness(token, {
        runId: first.runId,
        nodeId: first.currentNodeId,
        expectedVersion: changed.version,
        idempotencyKey: "session-old-submit",
        content: "过期会话",
        status: "review",
        skillReceipts: [],
      }),
    ).toThrow(/申请接管/);
    expect(c.getExecutionForHarness(token, first.runId).run.id).toBe(
      first.runId,
    );
    expect(b.currentHarnessSession(token).run).toEqual(second);
  });
  it("rechecks the session slot on resume and approval and expires pending requests", () => {
    const workflowId = workflow().id;
    const a = new SopService(db, undefined, undefined, "slot-a");
    const b = new SopService(db, undefined, undefined, "slot-b");
    const input = (title: string) => ({
      workflowId,
      title,
      brief: "并行",
      idempotencyKey: "slot-key-" + title,
    });
    const { runId, version } = a.startHarnessExecution(
      token,
      input("original"),
    );
    b.requestSessionTakeover(token, runId);
    const read = () => own(() => service.getRun(runId));
    const requestId = read().takeover!.requestId;
    const decide = () =>
      own(() =>
        service.decideSessionTakeover(runId, {
          expectedVersion: version,
          requestId,
          approve: true,
        }),
      );
    b.startHarnessExecution(token, input("another"));
    expect(decide).toThrow(/已有运行/);
    expect(read().takeover?.requestId).toBe(requestId);
    db.prepare(
      "UPDATE sop_session_requests SET expires_at=? WHERE run_id=?",
    ).run("2000-01-01T00:00:00.000Z", runId);
    expect(decide).toThrow(/失效/);
    expect(read().takeover).toBeUndefined();
    const paused = own(() =>
      service.lifecycle(runId, { expectedVersion: version, action: "pause" }),
    );
    expect(a.currentHarnessSession(token).run).toBeNull();
    const next = a.startHarnessExecution(token, input("next"));
    expect(() =>
      a.resumeHarnessExecution(token, {
        runId,
        expectedVersion: paused.version,
        idempotencyKey: "slot-resume-original",
      }),
    ).toThrow(/已有运行/);
    expect(a.currentHarnessSession(token).run).toEqual(next);
  });
  it("creates owner-scoped workflow drafts with a separate grant, validates branches and deduplicates retries", () => {
    const request = {
      name: "分支评审",
      idempotencyKey: "create-review-01",
      nodes: [
        {
          ...node("review", "human"),
          nextIds: ["pass", "fail"],
          branch: {
            source: "output",
            operator: "equals",
            value: "通过",
            otherwiseId: "fail",
          },
        },
        { ...node("pass"), nextIds: [] },
        { ...node("fail"), nextIds: [] },
      ],
    };
    expect(() => service.createWorkflowForHarness(token, request)).toThrow(
      /SOP 创建/,
    );
    const permissions = {
      workflowCreate: true,
      execute: false,
      requirementRead: false,
      memorySync: false,
    };
    const issued = own(() =>
      service.createHarnessBinding({ name: "仅建草稿", permissions }),
    );
    const create = (data: unknown) =>
      service.createWorkflowForHarness(issued.harnessToken, data);
    expect(() =>
      create({ ...request, nodes: request.nodes.slice(0, 2) }),
    ).toThrow(/连线/);
    expect(() => create({ ...request, userId: 2 })).toThrow();
    expect(() =>
      create({ ...request, description: issued.harnessToken }),
    ).toThrow(/凭据/);
    const created = create(request);
    expect(created).toMatchObject({ nodeCount: 3, created: true });
    expect(create(request)).toEqual({ ...created, created: false });
    expect(() => create({ ...request, name: "另一流程" })).toThrow(/不同内容/);
    const detail = own(() => service.getWorkflow(created.workflowId));
    expect(detail.template.draft.nodes).toEqual(request.nodes);
    expect(detail.template.published).toBeNull();
    expect(() =>
      other(() => service.getWorkflow(created.workflowId)),
    ).toThrow();
    expect(() =>
      service.startHarnessExecution(issued.harnessToken, {
        workflowId: created.workflowId,
        title: "任务",
        brief: "简报",
        idempotencyKey: "test-not-executable",
      }),
    ).toThrow(/授权/);
    expect(
      create({ name: "空白", idempotencyKey: "empty-draft-01" }).nodeCount,
    ).toBe(0);
    own(() =>
      service.updateHarnessBindingPermissions(issued.id, {
        ...permissions,
        workflowCreate: false,
      }),
    );
    expect(() => create(request)).toThrow(/SOP 创建/);
  });
  it("edits only the selected owner's draft and rejects stale writes, invalid graphs and cross-account access", () => {
    const published = workflow();
    const workflowId = published.id;
    const frozen = start(workflowId);
    const permissions = {
      workflowEdit: true,
      execute: false,
      requirementRead: false,
      memorySync: false,
    };
    const grant = own(() =>
      service.createHarnessBinding({ name: "仅修改", permissions }),
    );
    const key = grant.harnessToken;
    const get = () => service.getWorkflowForHarness(key, { workflowId });
    expect(() => service.getWorkflowForHarness(token, { workflowId })).toThrow(
      /SOP 修改/,
    );
    expect(() => service.listWorkflowsForHarness(token, {})).toThrow(
      /SOP 修改/,
    );
    expect(() =>
      service.createWorkflowForHarness(key, {
        name: "新增",
        idempotencyKey: "edit-cannot-create",
      }),
    ).toThrow(/SOP 创建/);
    const stranger = other(() =>
      service.createHarnessBinding({ name: "其他人", permissions }),
    );
    expect(() =>
      service.getWorkflowForHarness(stranger.harnessToken, { workflowId }),
    ).toThrow(/不存在/);
    expect(
      service.listWorkflowsForHarness(stranger.harnessToken, {
        keyword: workflowId,
      }).total,
    ).toBe(0);
    expect(
      service.listWorkflowsForHarness(key, { keyword: "自定义" }).workflows,
    ).toContainEqual(expect.objectContaining({ workflowId }));
    const { draftVersion, draft } = get();
    const patch = {
      workflowId,
      expectedVersion: draftVersion,
      nodeChanges: [{ id: draft.nodes[0]!.id, prompt: "明确目标" }],
    };
    expect(() =>
      service.updateWorkflowForHarness(stranger.harnessToken, patch),
    ).toThrow(/不存在/);
    expect(() =>
      service.updateWorkflowForHarness(key, { ...patch, name: key }),
    ).toThrow(/凭据/);
    expect(() =>
      service.updateWorkflowForHarness(key, {
        ...patch,
        nodeChanges: [{ id: "absent", name: "错" }],
      }),
    ).toThrow(/不存在/);
    expect(() =>
      service.updateWorkflowForHarness(key, { ...patch, nodes: draft.nodes }),
    ).toThrow(/同时/);
    expect(() =>
      service.updateWorkflowForHarness(key, {
        ...patch,
        nodeChanges: [{ id: draft.nodes[0]!.id, nextIds: ["missing"] }],
      }),
    ).toThrow(/连线/);
    expect(get().draftVersion).toBe(draftVersion);
    expect(service.updateWorkflowForHarness(key, patch).draftVersion).toBe(
      draftVersion + 1,
    );
    expect(get().draft.nodes).toEqual([
      { ...draft.nodes[0], prompt: "明确目标" },
      ...draft.nodes.slice(1),
    ]);
    expect(() => service.updateWorkflowForHarness(key, patch)).toThrow(
      /最新版本/,
    );
    const result = service.updateWorkflowForHarness(key, {
      workflowId,
      expectedVersion: get().draftVersion,
      name: "修改后",
      nodes: [node("new")],
    });
    expect(result.nodeCount).toBe(1);
    expect(
      own(() => service.getWorkflow(workflowId)).template.published,
    ).toEqual(published.template.published);
    expect(own(() => service.getRun(frozen.id))).toEqual(frozen);
    own(() =>
      service.updateHarnessBindingPermissions(grant.id, {
        ...permissions,
        workflowEdit: false,
      }),
    );
    expect(() => service.updateWorkflowForHarness(key, patch)).toThrow(
      /SOP 修改/,
    );
  });
  function start(
    workflowId: string,
    extra: Record<string, unknown> = {},
  ): SopRun {
    const started = service.startHarnessExecution(token, {
      workflowId,
      title: "真实任务",
      brief: "用户提供的需求",
      idempotencyKey: `start-${workflowId}`,
      ...extra,
    });
    return own(() => service.getRun(started.runId));
  }
  function submit(run: SopRun, extra: Record<string, unknown> = {}): SopRun {
    const execution = service.getExecutionForHarness(token, run.id);
    return service.submitExecutionForHarness(token, {
      runId: run.id,
      nodeId: run.currentNodeId,
      expectedVersion: run.version,
      content: "实际提交成果",
      status: "review",
      skillReceipts: execution.skills.map(({ id, digest }) => ({ id, digest })),
      idempotencyKey: `submit-${run.id}-${run.version}`,
      ...extra,
    });
  }
  function confirm(run: SopRun, extra: Record<string, unknown> = {}): SopRun {
    return service.approveExecutionForHarness(token, {
      runId: run.id,
      expectedVersion: run.version,
      revision: run.steps.find((step) => step.nodeId === run.currentNodeId)!
        .revision,
      ...extra,
    });
  }

  const decision: SopNode = {
    ...node("decision"),
    branch: {
      source: "output",
      operator: "equals",
      value: "通过",
      otherwiseId: "no",
      joinId: "merge",
    },
  };
  it("routes approved output, rejoins, and re-evaluates after a return", () => {
    const flow = workflow([decision, node("yes"), node("no"), node("merge")]);
    let run = confirm(submit(start(flow.id), { content: "通过" }));
    expect(run.currentNodeId).toBe("yes");
    run = confirm(submit(run));
    expect(run.currentNodeId).toBe("merge");
    expect(run.steps[2].branchExcluded).toBe(true);
    const back = (nodeId: string) =>
      service.returnExecutionForHarness(token, {
        runId: run.id,
        expectedVersion: run.version,
        nodeId,
        reason: "重新判断",
      });
    expect(() => back("no")).toThrow();
    run = confirm(submit(back("decision"), { content: "未通过" }));
    expect(run.currentNodeId).toBe("no");
    expect(run.steps[1].branchExcluded).toBe(true);
    expect(run.steps[2].branchExcluded).toBeUndefined();
    run = confirm(submit(run));
    expect(run.currentNodeId).toBe("merge");
    expect(confirm(submit(run)).status).toBe("completed");
  });
  it("uses brief, supports multiple steps per path and a terminal join", () => {
    const source = {
      ...decision,
      branch: {
        ...decision.branch!,
        source: "brief" as const,
        operator: "contains" as const,
        value: "需求",
        joinId: undefined,
      },
    };
    const flow = workflow([source, node("yes"), node("more"), node("no")]);
    let run = confirm(submit(start(flow.id)));
    expect(run.currentNodeId).toBe("yes");
    run = confirm(submit(run));
    expect(run.currentNodeId).toBe("more");
    expect(confirm(submit(run)).status).toBe("completed");
  });
  it("skipping an output decision takes the fallback, then runs the next decision independently", () => {
    const second: SopNode = {
      ...node("merge"),
      branch: {
        source: "brief",
        operator: "excludes",
        value: "无需",
        otherwiseId: "fallback",
      },
    };
    const flow = workflow([
      decision,
      node("yes"),
      node("no"),
      second,
      node("next"),
      node("fallback"),
    ]);
    let run = start(flow.id);
    run = service.skipExecutionForHarness(token, {
      runId: run.id,
      expectedVersion: run.version,
      reason: "不提供产物",
    });
    expect(run.currentNodeId).toBe("no");
    expect(run.steps[1].branchExcluded).toBe(true);
    run = confirm(submit(run));
    expect(run.currentNodeId).toBe("merge");
    run = confirm(submit(run));
    expect(run.currentNodeId).toBe("next");
    run = confirm(submit(run));
    expect(run.status).toBe("completed");
    expect(run.events.filter((e) => e.type === "branch")).toHaveLength(2);
    expect(run.steps.at(-1)?.branchExcluded).toBe(true);
  });
  it("runs explicit edges in topological order, with no implied successors or duplicate joins", () => {
    const nodes = [
      { ...node("merge"), nextIds: [] },
      { ...node("B"), nextIds: ["merge"] },
      { ...node("A"), nextIds: ["B", "C"] },
      { ...node("C"), nextIds: ["merge"] },
    ];
    const flow = workflow(nodes);
    let run = start(flow.id);
    for (const id of ["A", "B", "C", "merge"]) {
      expect(run.currentNodeId).toBe(id);
      run = confirm(submit(run));
    }
    expect(run.status).toBe("completed");
    const config = toSopWorkflowConfig({
      nodes,
      name: "自由连接",
      description: "",
    });
    let i = 0;
    const draft = instantiateSopWorkflow(config.content, () => "new-" + ++i);
    expect(draft.nodes.map((n) => n.nextIds)).toEqual([
      [],
      ["new-1"],
      ["new-2", "new-4"],
      ["new-1"],
    ]);
  });
  it("resolves real branch edges and replays through a different path on return", () => {
    const flow = workflow([
      {
        ...decision,
        branch: { ...decision.branch!, joinId: undefined },
        nextIds: ["yes", "no"],
      },
      { ...node("merge"), nextIds: [] },
      { ...node("no"), nextIds: ["merge"] },
      { ...node("yes"), nextIds: ["merge"] },
    ]);
    let run = confirm(submit(start(flow.id), { content: "通过" }));
    expect(run.currentNodeId).toBe("yes");
    run = confirm(submit(run));
    expect(run.currentNodeId).toBe("merge");
    run = service.returnExecutionForHarness(token, {
      runId: run.id,
      expectedVersion: run.version,
      nodeId: "decision",
      reason: "重选",
    });
    run = confirm(submit(run, { content: "不通过" }));
    expect(run.currentNodeId).toBe("no");
    expect(run.steps.find((s) => s.nodeId === "yes")?.branchExcluded).toBe(
      true,
    );
    expect(confirm(submit(run)).currentNodeId).toBe("merge");
  });
  it("rejects cycles, missing targets, duplicate edges and disconnected publications", () => {
    for (const [a, b] of [
      [["b"], ["a"]],
      [["missing"], []],
      [["b", "b"], []],
      [[], []],
    ] as [string[], string[]][]) {
      expect(() =>
        workflow([
          { ...node("a"), nextIds: a },
          { ...node("b"), nextIds: b },
        ]),
      ).toThrow();
    }
  });
  it("rejects broken paths and remaps both boundaries in templates", () => {
    expect(() => workflow([decision, node("no"), node("merge")])).toThrow();
    expect(() =>
      workflow([
        { ...decision, branch: { ...decision.branch!, value: " " } },
        node("yes"),
        node("no"),
        node("merge"),
      ]),
    ).toThrow();
    const config = toSopWorkflowConfig({
      name: "审批",
      description: "",
      nodes: [decision, node("yes"), node("no"), node("merge")],
    });
    let i = 0;
    const restored = instantiateSopWorkflow(config.content, () => "new-" + ++i);
    expect(restored.nodes[0].branch).toMatchObject({
      otherwiseId: "new-3",
      joinId: "new-4",
    });
  });

  it("starts at a selected node of a 13-node workflow and freezes identity, order and publication", () => {
    const first = workflow(
      Array.from({ length: 13 }, (_, index) => node(`dynamic-${index}`)),
    );
    const second = workflow([node("other-workflow")]);
    const run = start(first.id, {
      expectedSopVersion: first.publishedVersion,
      startNodeId: "dynamic-1",
    });
    expect(run).toMatchObject({
      workflowId: first.id,
      workflowName: "自定义流程",
      sopVersion: first.publishedVersion,
      currentNodeId: "dynamic-1",
    });
    expect(run.steps).toHaveLength(13);
    expect(run.steps[0]).toMatchObject({
      status: "not_started",
      acceptedRevision: null,
      revision: 0,
    });
    expect(
      service.getExecutionForHarness(token, run.id).acceptedArtifacts,
    ).toEqual([]);
    own(() => {
      const changed = structuredClone(first.template.draft);
      changed.name = "新名称";
      changed.nodes.reverse();
      const saved = service.saveWorkflow(first.id, {
        expectedVersion: first.draftVersion,
        definition: changed,
      });
      service.publishWorkflow(first.id, {
        expectedVersion: saved.draftVersion,
      });
    });
    expect(own(() => service.getRun(run.id))).toEqual(run);
    expect(start(second.id).currentNodeId).toBe("other-workflow");
    expect(() =>
      service.returnExecutionForHarness(token, {
        runId: run.id,
        expectedVersion: run.version,
        nodeId: "dynamic-0",
        reason: "前置未执行",
      }),
    ).toThrowError(expect.objectContaining({ code: "INVALID_TRANSITION" }));
  });

  it("hashes workflow, start node and expected publication into start idempotency", () => {
    const first = workflow();
    const second = workflow();
    const request = {
      workflowId: first.id,
      title: "相同任务",
      brief: "真实输入",
      startNodeId: "custom:second",
      expectedSopVersion: first.publishedVersion,
      idempotencyKey: "same-start-request",
    };
    const created = service.startHarnessExecution(token, request);
    expect(service.startHarnessExecution(token, request)).toEqual(created);
    for (const change of [
      { workflowId: second.id },
      { startNodeId: "custom:first" },
      { expectedSopVersion: 999 },
    ])
      expect(() =>
        service.startHarnessExecution(token, { ...request, ...change }),
      ).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }));
  });

  it("rejects unpublished, inactive, foreign, stale-version and unknown-start workflows", () => {
    const unpublished = own(() => service.createWorkflow({ name: "未发布" }));
    expect(() => start(unpublished.id)).toThrowError(
      expect.objectContaining({ code: "SOP_NOT_PUBLISHED" }),
    );
    const published = workflow();
    expect(() => start("missing-workflow")).toThrowError(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
    expect(() =>
      service.startHarnessExecution(token, {
        title: "未指定工作流",
        brief: "不允许任意选取已有自定义工作流",
        idempotencyKey: "no-implicit-custom-workflow",
      }),
    ).toThrowError(expect.objectContaining({ code: "SOP_NOT_PUBLISHED" }));
    expect(() => start(published.id, { expectedSopVersion: 999 })).toThrowError(
      expect.objectContaining({ code: "VERSION_CONFLICT" }),
    );
    expect(() => start(published.id, { startNodeId: "missing" })).toThrowError(
      expect.objectContaining({ code: "INVALID_TRANSITION" }),
    );
    const foreign = other(() => service.createWorkflow({ name: "私有" }));
    expect(() => start(foreign.id)).toThrowError(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
    own(() =>
      service.setWorkflowStatus(published.id, {
        expectedVersion: published.draftVersion,
        status: "inactive",
      }),
    );
    expect(() => start(published.id)).toThrowError(
      expect.objectContaining({ code: "WORKFLOW_INACTIVE" }),
    );
  });

  it("uses configured automatic confirmation and requires an audited user reason for ai_review", () => {
    const published = workflow([
      node("auto", "ai_auto"),
      node("review", "ai_review"),
      node("last"),
    ]);
    let run = start(published.id);
    expect(service.getExecutionForHarness(token, run.id)).toMatchObject({
      node: { executionMode: "ai_auto" },
      allowedActions: expect.arrayContaining(["submit"]),
    });
    run = confirm(submit(run));
    expect(run.currentNodeId).toBe("review");
    expect(run.events).toContainEqual(
      expect.objectContaining({ type: "approved", source: "workflow_auto" }),
    );
    run = submit(run);
    expect(() => confirm(run)).toThrowError(
      expect.objectContaining({ code: "USER_CONFIRMATION_REQUIRED" }),
    );
    expect(() => confirm(run, { reason: "  " })).toThrow();
    expect(own(() => service.getRun(run.id))).toEqual(run);
    run = confirm(run, { reason: "用户已确认本版结果符合要求" });
    expect(run.events).toContainEqual(
      expect.objectContaining({
        type: "approved",
        source: "user_harness",
        reason: expect.stringContaining("用户已确认"),
      }),
    );
  });

  it("keeps human work waiting until an actual user result and its source are supplied", () => {
    const published = workflow([node("human", "human"), node("next")]);
    let run = start(published.id);
    expect(run.steps[0].status).toBe("waiting_external");
    const pkg = service.getExecutionForHarness(token, run.id);
    expect(pkg.instruction).toContain("不代替");
    expect(pkg.acceptedArtifacts).toEqual([]);
    expect(() => submit(run)).toThrowError(
      expect.objectContaining({ code: "USER_RESULT_REQUIRED" }),
    );
    run = submit(run, { resultSource: "用户在本次对话提供的实际测试记录" });
    expect(run.steps[0].submissions[0]).toMatchObject({
      resultSource: "用户在本次对话提供的实际测试记录",
      source: "user_harness",
    });
    expect(() => confirm(run)).toThrowError(
      expect.objectContaining({ code: "USER_CONFIRMATION_REQUIRED" }),
    );
    run = confirm(run, { reason: "本人确认实际测试结果" });
    expect(run.currentNodeId).toBe("next");
  });

  it("enforces exact zero and six-Skill receipts, including duplicate and digest mismatches", () => {
    const skills = own(() =>
      service
        .overview()
        .skills.slice(0, 6)
        .map((skill) => skill.id),
    );
    const withSkills = { ...node("six"), skillIds: skills };
    const published = workflow([node("zero"), withSkills]);
    let run = start(published.id);
    expect(() =>
      submit(run, {
        skillReceipts: [{ id: skills[0], digest: "a".repeat(64) }],
      }),
    ).toThrowError(expect.objectContaining({ code: "SKILL_RECEIPT_MISMATCH" }));
    run = confirm(submit(run));
    const pkg = service.getExecutionForHarness(token, run.id);
    const receipts = pkg.skills.map(({ id, digest }) => ({ id, digest }));
    expect(receipts).toHaveLength(6);
    for (const invalid of [
      [],
      receipts.slice(1),
      [...receipts, receipts[0]],
      receipts.map((receipt, index) =>
        index ? receipt : { ...receipt, digest: "0".repeat(64) },
      ),
    ])
      expect(() => submit(run, { skillReceipts: invalid })).toThrowError(
        expect.objectContaining({ code: "SKILL_RECEIPT_MISMATCH" }),
      );
    expect(confirm(submit(run)).status).toBe("completed");
  });

  it("retains submissions on dynamic return and resumes a disabled workflow snapshot", () => {
    const published = workflow();
    let run = start(published.id);
    run = confirm(submit(run));
    run = confirm(submit(run));
    run = service.returnExecutionForHarness(token, {
      runId: run.id,
      expectedVersion: run.version,
      nodeId: "custom:first",
      reason: "真实证据变更",
    });
    expect(
      run.steps
        .slice(0, 2)
        .every(
          (step) =>
            step.acceptedRevision === null && step.submissions.length === 1,
        ),
    ).toBe(true);
    expect(
      service.getExecutionForHarness(token, run.id).acceptedArtifacts,
    ).toEqual([]);
    run = service.lifecycleExecutionForHarness(token, {
      runId: run.id,
      expectedVersion: run.version,
      action: "pause",
    });
    own(() =>
      service.setWorkflowStatus(published.id, {
        expectedVersion: published.draftVersion,
        status: "inactive",
      }),
    );
    service.resumeHarnessExecution(token, {
      runId: run.id,
      expectedVersion: run.version,
      idempotencyKey: "resume-disabled-workflow",
    });
    run = own(() => service.getRun(run.id));
    run = submit(run);
    expect(run.steps[0].submissions).toHaveLength(2);
    expect(confirm(run).currentNodeId).toBe("custom:second");
  });

  it("normalizes legacy identity and mode on read without rewriting raw JSON or frozen Skills", () => {
    const template = own(() => service.overview().template);
    own(() => service.publish({ expectedVersion: template.version }));
    const run = own(() =>
      service.start({
        title: "升级前的真实任务",
        brief: "保留旧运行与 Skill 快照",
      }),
    );
    const {
      workflowId: _workflowId,
      workflowName: _workflowName,
      ...snapshot
    } = run;
    const definition = {
      ...run.definition,
      nodes: structuredClone(defaultSopNodes).map(
        ({ prompt, executionMode, deliveryFormat, ...value }, index) => ({
          ...value,
          enabled: index !== 1,
        }),
      ),
    };
    const legacy = {
      ...snapshot,
      definition,
      currentNodeId: "intake",
      steps: definition.nodes.map((node, index) => ({
        nodeId: node.id,
        status: index ? "pending" : "working",
        revision: 0,
        acceptedRevision: null,
        submissions: [],
        inputs: [],
      })),
    };
    const raw = JSON.stringify(legacy);
    db.prepare("UPDATE sop_runs SET document_json=? WHERE id=?").run(
      raw,
      run.id,
    );
    const loaded = own(() => service.getRun(run.id));
    expect(loaded).toMatchObject({
      workflowId: "legacy-1",
      workflowName: legacy.definition.name,
      skills: run.skills,
    });
    expect(
      loaded.definition.nodes.every(
        (node) => node.executionMode === "ai_review",
      ),
    ).toBe(true);
    expect(
      db.prepare("SELECT document_json FROM sop_runs WHERE id=?").get(run.id),
    ).toEqual({ document_json: raw });
    const grant = own(() => service.grant(run.id));
    const pkg = service.getExecution(grant.executionToken);
    let continued = service.submitExecution(grant.executionToken, {
      nodeId: "intake",
      expectedVersion: loaded.version,
      status: "review",
      content: "旧运行的真实成果",
      skillReceipts: pkg.skills.map(({ id, digest }) => ({ id, digest })),
      idempotencyKey: "legacy-continuation-result",
    });
    expect(() =>
      service.approveExecution(grant.executionToken, {
        expectedVersion: continued.version,
        revision: 1,
      }),
    ).toThrowError(
      expect.objectContaining({ code: "USER_CONFIRMATION_REQUIRED" }),
    );
    continued = service.approveExecution(grant.executionToken, {
      expectedVersion: continued.version,
      revision: 1,
      reason: "测试用户确认旧运行成果",
    });
    expect(continued.currentNodeId).toBe("evidence");
    expect(continued.steps[1].status).toBe("skipped");
    expect(continued.skills).toEqual(run.skills);
  });

  it("requires user confirmation through executor tokens and records management approval separately", () => {
    const published = workflow([
      node("review-token", "ai_review"),
      node("management", "ai_review"),
    ]);
    let run = start(published.id);
    const grant = own(() => service.grant(run.id));
    run = service.submitExecution(grant.executionToken, {
      nodeId: run.currentNodeId,
      expectedVersion: run.version,
      content: "真实成果",
      status: "review",
      skillReceipts: [],
      idempotencyKey: "token-confirmation-review",
    });
    expect(() =>
      service.approveExecution(grant.executionToken, {
        expectedVersion: run.version,
        revision: 1,
      }),
    ).toThrowError(
      expect.objectContaining({ code: "USER_CONFIRMATION_REQUIRED" }),
    );
    run = service.approveExecution(grant.executionToken, {
      expectedVersion: run.version,
      revision: 1,
      reason: "用户明确同意这一版成果",
    });
    expect(run.events).toContainEqual(
      expect.objectContaining({
        type: "approved",
        source: "user_harness",
        reason: "用户明确同意这一版成果",
      }),
    );
    run = own(() =>
      service.submit(run.id, {
        nodeId: run.currentNodeId,
        expectedVersion: run.version,
        content: "管理界面提交的实际结果",
        status: "review",
        skillReceipts: [],
        idempotencyKey: "management-confirmation-review",
      }),
    );
    run = own(() =>
      service.approve(run.id, { expectedVersion: run.version, revision: 1 }),
    );
    expect(run.status).toBe("completed");
    expect(run.events).toContainEqual(
      expect.objectContaining({ type: "approved", source: "user_management" }),
    );
  });

  it("retains actual human results and management provenance without granting another account access", () => {
    const published = workflow([node("human-management", "human")]);
    let run = start(published.id);
    const request = {
      nodeId: run.currentNodeId,
      expectedVersion: run.version,
      content: "用户提供的验收记录",
      status: "review",
      skillReceipts: [],
      idempotencyKey: "human-management-result",
    };
    expect(() => own(() => service.submit(run.id, request))).toThrowError(
      expect.objectContaining({ code: "USER_RESULT_REQUIRED" }),
    );
    expect(() =>
      other(() =>
        service.submit(run.id, { ...request, resultSource: "本次用户输入" }),
      ),
    ).toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    run = own(() =>
      service.submit(run.id, {
        ...request,
        resultSource: "用户上传记录中的实际结果",
      }),
    );
    expect(run.steps[0].submissions[0]).toMatchObject({
      source: "user_management",
      resultSource: "用户上传记录中的实际结果",
    });
    expect(
      own(() =>
        service.submit(run.id, {
          ...request,
          resultSource: "用户上传记录中的实际结果",
        }),
      ),
    ).toEqual(run);
    expect(() =>
      own(() =>
        service.submit(run.id, { ...request, resultSource: "改变来源" }),
      ),
    ).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }));
    run = own(() =>
      service.approve(run.id, { expectedVersion: run.version, revision: 1 }),
    );
    expect(run.status).toBe("completed");
  });

  it("keeps human nodes waiting after additional input and refuses confirmation of wait submissions", () => {
    const published = workflow([node("human-input", "human"), node("next")]);
    let run = start(published.id);
    run = service.addInputExecutionForHarness(token, {
      runId: run.id,
      expectedVersion: run.version,
      content: "用户补充准备材料",
    });
    expect(run.steps[0].status).toBe("waiting_external");
    run = submit(run, { status: "waiting_external" });
    expect(
      service.getExecutionForHarness(token, run.id).allowedActions,
    ).not.toContain("confirm");
    expect(() => confirm(run, { reason: "有待真实结果" })).toThrowError(
      expect.objectContaining({ code: "APPROVAL_CONFLICT" }),
    );
    expect(run.currentNodeId).toBe("human-input");
    run = own(() =>
      service.addInput(run.id, {
        expectedVersion: run.version,
        content: "真实结果尚待提供",
      }),
    );
    expect(run.steps[0].status).toBe("waiting_external");
  });

  it("validates unknown, not-started and future return targets on management and executor paths", () => {
    const published = workflow();
    let run = start(published.id, { startNodeId: "custom:second" });
    const grant = own(() => service.grant(run.id));
    for (const nodeId of ["missing", "custom:first", "custom:last"]) {
      expect(() =>
        own(() =>
          service.returnTo(run.id, {
            expectedVersion: run.version,
            nodeId,
            reason: "需要重新执行",
          }),
        ),
      ).toThrowError(expect.objectContaining({ code: "INVALID_TRANSITION" }));
      expect(() =>
        service.returnExecution(grant.executionToken, {
          expectedVersion: run.version,
          nodeId,
          reason: "需要重新执行",
        }),
      ).toThrowError(expect.objectContaining({ code: "INVALID_TRANSITION" }));
    }
    expect(own(() => service.getRun(run.id))).toEqual(run);
  });

  it("honors dynamic skippable rules and rejects credential disclosure in new start, source and reason fields", () => {
    const published = workflow([
      { ...node("required"), skippable: false },
      node("optional"),
      node("review", "ai_review"),
    ]);
    let run = start(published.id);
    expect(
      service.getExecutionForHarness(token, run.id).allowedActions,
    ).not.toContain("skip");
    expect(() =>
      service.skipExecutionForHarness(token, {
        runId: run.id,
        expectedVersion: run.version,
        reason: "尝试跳过必需项",
      }),
    ).toThrowError(expect.objectContaining({ code: "INVALID_TRANSITION" }));
    run = confirm(submit(run));
    run = service.skipExecutionForHarness(token, {
      runId: run.id,
      expectedVersion: run.version,
      reason: "用户同意复用现有结果",
    });
    expect(run.currentNodeId).toBe("review");
    expect(run.steps[1].status).toBe("skipped");
    expect(() => submit(run, { resultSource: token })).toThrowError(
      expect.objectContaining({ code: "EXECUTION_CREDENTIAL_DISCLOSURE" }),
    );
    run = submit(run);
    expect(() => confirm(run, { reason: token })).toThrowError(
      expect.objectContaining({ code: "EXECUTION_CREDENTIAL_DISCLOSURE" }),
    );
    for (const field of ["workflowId", "startNodeId"])
      expect(() =>
        service.startHarnessExecution(token, {
          workflowId: published.id,
          title: "真实需求",
          brief: "真实输入",
          idempotencyKey: `credential-${field}`,
          [field]: token,
        }),
      ).toThrowError(
        expect.objectContaining({ code: "EXECUTION_CREDENTIAL_DISCLOSURE" }),
      );
  });

  it("starts a selected published workflow through HTTP and accepts an authenticated human result", async () => {
    const directory = mkdtempSync(
      join(tmpdir(), "superpm-sop-execution-http-"),
    );
    const app = await createApp({
      databasePath: join(directory, "db.sqlite"),
      workspacePath: join(directory, "workspace"),
      logger: false,
    });
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "admin", password: "admin123" },
      });
      const cookie = login.cookies
        .map((item) => `${item.name}=${item.value}`)
        .join("; ");
      const request = (
        method: "POST" | "PATCH" | "GET",
        url: string,
        payload?: unknown,
      ) =>
        app.inject({
          method,
          url,
          headers: { cookie },
          ...(payload === undefined ? {} : { payload: payload as object }),
        });
      const created = (
        await request("POST", "/api/sop/workflows", { name: "HTTP 人工工作流" })
      ).json();
      const saved = (
        await request("PATCH", `/api/sop/workflows/${created.id}`, {
          expectedVersion: created.draftVersion,
          definition: {
            name: created.name,
            description: "用户执行",
            nodes: [node("unused"), node("actual-result", "human")],
          },
        })
      ).json();
      const published = (
        await request("POST", `/api/sop/workflows/${created.id}/publish`, {
          expectedVersion: saved.draftVersion,
        })
      ).json();
      const startPayload = {
        workflowId: created.id,
        title: "HTTP 真实任务",
        brief: "用户需求",
        expectedSopVersion: published.publishedVersion,
        startNodeId: "actual-result",
      };
      const stale = await request("POST", "/api/sop/runs", {
        ...startPayload,
        expectedSopVersion: 999,
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe("VERSION_CONFLICT");
      const started = await request("POST", "/api/sop/runs", startPayload);
      expect(started.statusCode).toBe(201);
      let run = started.json() as SopRun;
      expect(run).toMatchObject({
        workflowId: created.id,
        workflowName: "HTTP 人工工作流",
        currentNodeId: "actual-result",
      });
      expect(run.steps.map((step) => step.status)).toEqual([
        "not_started",
        "waiting_external",
      ]);
      const result = {
        nodeId: "actual-result",
        expectedVersion: run.version,
        status: "review",
        content: "用户已经完成的实际测试结果",
        skillReceipts: [],
        idempotencyKey: "http-human-result-001",
      };
      const missing = await request(
        "POST",
        `/api/sop/runs/${run.id}/submit`,
        result,
      );
      expect(missing.statusCode).toBe(409);
      expect(missing.json().error.code).toBe("USER_RESULT_REQUIRED");
      const submitted = await request(
        "POST",
        `/api/sop/runs/${run.id}/submit`,
        { ...result, resultSource: "用户在管理面提供的实际结果" },
      );
      expect(submitted.statusCode).toBe(200);
      run = submitted.json();
      expect(run.steps[1].submissions[0]).toMatchObject({
        source: "user_management",
        resultSource: "用户在管理面提供的实际结果",
      });
      const confirmed = await request(
        "POST",
        `/api/sop/runs/${run.id}/approve`,
        { expectedVersion: run.version, revision: 1 },
      );
      expect(confirmed.statusCode).toBe(200);
      expect(confirmed.json().status).toBe("completed");
      const unauthorized = await app.inject({
        method: "POST",
        url: `/api/sop/runs/${run.id}/submit`,
        payload: result,
      });
      expect(unauthorized.statusCode).toBe(401);
    } finally {
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("replays immutable pre-upgrade legacy start and submission requests without rewriting their records", () => {
    const template = own(() => service.overview().template);
    own(() => service.publish({ expectedVersion: template.version }));
    let run = own(() =>
      service.start({ title: "旧版启动请求", brief: "重试旧版请求" }),
    );
    const request = {
      title: run.title,
      brief: run.brief,
      expectedSopVersion: run.sopVersion,
      idempotencyKey: "pre-upgrade-start-request",
    };
    const digest = (value: unknown) =>
      createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const binding = db
      .prepare("SELECT id FROM sop_harness_bindings WHERE user_id=1")
      .get() as { id: number };
    db.prepare(
      "INSERT INTO sop_harness_start_idempotency(binding_id,user_id,idempotency_key,request_hash,run_id,created_at) VALUES (?,1,?,?,?,?)",
    ).run(
      binding.id,
      request.idempotencyKey,
      digest(request),
      run.id,
      run.createdAt,
    );
    expect(service.startHarnessExecution(token, request)).toMatchObject({
      runId: run.id,
      currentNodeId: "intake",
    });
    expect(() =>
      service.startHarnessExecution(token, {
        ...request,
        startNodeId: "research-plan",
      }),
    ).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }));
    const grant = own(() => service.grant(run.id));
    const pkg = service.getExecution(grant.executionToken);
    const submitRequest = {
      nodeId: "intake",
      expectedVersion: run.version,
      content: "旧版不可变提交",
      status: "review" as const,
      skillReceipts: pkg.skills.map(({ id, digest }) => ({ id, digest })),
      idempotencyKey: "pre-upgrade-submit-request",
    };
    const submission = {
      revision: 1,
      content: submitRequest.content,
      status: submitRequest.status,
      skillReceipts: submitRequest.skillReceipts,
      idempotencyKey: submitRequest.idempotencyKey,
      createdAt: run.createdAt,
    };
    run.steps[0] = {
      ...run.steps[0],
      revision: 1,
      status: "review",
      submissions: [submission],
    };
    run = { ...run, version: 2 };
    const raw = JSON.stringify(run);
    db.prepare("UPDATE sop_runs SET version=?,document_json=? WHERE id=?").run(
      run.version,
      raw,
      run.id,
    );
    db.prepare(
      "INSERT INTO sop_submissions(run_id,user_id,node_id,revision,content,request_hash,idempotency_key,submission_json,response_json,created_at) VALUES (?,1,?,1,?,?,?,?,?,?)",
    ).run(
      run.id,
      "intake",
      submission.content,
      digest(submitRequest),
      submission.idempotencyKey,
      JSON.stringify(submission),
      raw,
      run.createdAt,
    );
    expect(
      service.submitExecution(grant.executionToken, submitRequest),
    ).toEqual(run);
    expect(
      db.prepare("SELECT document_json FROM sop_runs WHERE id=?").get(run.id),
    ).toEqual({ document_json: raw });
    expect(
      db
        .prepare("SELECT response_json FROM sop_submissions WHERE run_id=?")
        .get(run.id),
    ).toEqual({ response_json: raw });
  });
});
