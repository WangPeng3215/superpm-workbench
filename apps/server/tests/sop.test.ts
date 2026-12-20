import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { migrate } from "../src/db/migrate.js";
import { runAsUser, SCOPED_TABLES } from "../src/db/scope.js";
import { AuthService } from "../src/services/auth.js";
import { SopService } from "../src/services/sop.js";
import type { SopRun, SopSubmit } from "@superpm/shared";

const own = <T>(fn: () => T) => runAsUser({ userId: 1, isAdmin: true }, fn);
const other = <T>(fn: () => T) => runAsUser({ userId: 2, isAdmin: false }, fn);
const receipts = (run: SopRun) => {
  const node = run.definition.nodes.find(
    (item) => item.id === run.currentNodeId,
  )!;
  return node.skillIds.map((id) => ({
    id,
    digest: run.skills.find((item) => item.id === id)!.digest,
  }));
};

describe("standalone SOP execution", () => {
  let db: Database.Database;
  let service: SopService;
  beforeEach(() => {
    db = new Database(":memory:");
    migrate(db);
    const auth = new AuthService(db);
    auth.ensureSeed();
    auth.register({
      username: "second",
      password: "secret123",
      displayName: "另一账号",
    });
    service = new SopService(db);
  });
  afterEach(() => db.close());
  it("creates account-scoped Harness grants and start idempotency records", () => {
    const columns = (table: string) =>
      (
        db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
      ).map(({ name }) => name);
    expect(columns("sop_harness_bindings")).toEqual(
      expect.arrayContaining([
        "id",
        "user_id",
        "name",
        "scope",
        "token_hash",
        "created_at",
        "expires_at",
        "revoked_at",
        "last_used_at",
      ]),
    );
    expect(columns("sop_harness_start_idempotency")).toEqual(
      expect.arrayContaining([
        "binding_id",
        "user_id",
        "idempotency_key",
        "request_hash",
        "run_id",
        "created_at",
      ]),
    );
    expect(columns("sop_harness_resume_idempotency")).toEqual(
      expect.arrayContaining([
        "binding_id",
        "user_id",
        "idempotency_key",
        "request_hash",
        "run_id",
        "created_at",
      ]),
    );
    expect(columns("sop_execution_grants")).toContain("harness_binding_id");
    expect(SCOPED_TABLES.has("sop_harness_bindings")).toBe(true);
    expect(SCOPED_TABLES.has("sop_harness_start_idempotency")).toBe(true);
    expect(SCOPED_TABLES.has("sop_harness_resume_idempotency")).toBe(true);
  });
  function start(): SopRun {
    return own(() => {
      const overview = service.overview();
      if (!overview.template.published)
        service.publish({ expectedVersion: overview.template.version });
      return service.start({ title: "新产品", brief: "解决用户实际问题" });
    });
  }
  function submit(run: SopRun, key = `request-${run.version}`): SopRun {
    const grant = own(() => service.grant(run.id));
    return service.submitExecution(grant.executionToken, {
      nodeId: run.currentNodeId!,
      expectedVersion: run.version,
      content: `成果 ${run.currentNodeId}`,
      status: "review",
      skillReceipts: receipts(run),
      idempotencyKey: key,
    });
  }
  function approve(run: SopRun): SopRun {
    return own(() =>
      service.approve(run.id, {
        expectedVersion: run.version,
        revision: run.steps.find((item) => item.nodeId === run.currentNodeId)!
          .revision,
      }),
    );
  }

  it("runs all 12 nodes and completes only after the last reviewed revision is approved", () => {
    let run = start();
    for (let index = 0; index < 12; index++) {
      expect(run.currentNodeId).toBe(run.definition.nodes[index].id);
      expect(() =>
        own(() =>
          service.approve(run.id, {
            expectedVersion: run.version,
            revision: 1,
          }),
        ),
      ).toThrowError(expect.objectContaining({ status: 409 }));
      run = submit(run);
      expect(run.steps[index].status).toBe("review");
      run = approve(run);
    }
    expect(run.status).toBe("completed");
    expect(run.currentNodeId).toBeNull();
    expect(
      run.steps.every(
        (step) => step.status === "approved" && step.acceptedRevision === 1,
      ),
    ).toBe(true);
    expect(own(() => service.overview().runs)).toHaveLength(1);
    expect(start().id).not.toBe(run.id);
  });

  it("requires a new execution grant after a completed run is returned", () => {
    let run = start();
    const grant = own(() => service.grant(run.id));
    for (let index = 0; index < run.definition.nodes.length; index++) {
      const execution = service.getExecution(grant.executionToken);
      run = service.submitExecution(grant.executionToken, {
        nodeId: run.currentNodeId!,
        expectedVersion: run.version,
        content: `成果 ${run.currentNodeId}`,
        status: "review",
        skillReceipts: execution.skills.map(({ id, digest }) => ({
          id,
          digest,
        })),
        idempotencyKey: `single-grant-node-${index}`,
      });
      run = approve(run);
    }
    expect(run.status).toBe("completed");
    expect(() => service.getExecution(grant.executionToken)).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
    );

    run = own(() =>
      service.returnTo(run.id, {
        expectedVersion: run.version,
        nodeId: "intake",
        reason: "完成后重新澄清",
      }),
    );
    expect(() => service.getExecution(grant.executionToken)).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
    );
    const payload: SopSubmit = {
      nodeId: "intake",
      expectedVersion: run.version,
      content: "重新澄清后的成果",
      status: "review",
      skillReceipts: receipts(run),
      idempotencyKey: "returned-new-submission",
    };
    expect(() =>
      service.submitExecution(grant.executionToken, payload),
    ).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
    );

    const replacement = own(() => service.grant(run.id));
    expect(service.getExecution(replacement.executionToken).run.id).toBe(
      run.id,
    );
    expect(
      service.submitExecution(replacement.executionToken, payload).steps[0],
    ).toMatchObject({ status: "review", revision: 2 });
  });

  it("freezes the published definition and exact skill bodies for existing runs", () => {
    const run = start();
    own(() => {
      const template = service.overview().template;
      template.draft.nodes[0].name = "新的需求澄清";
      const saved = service.saveDefinition({
        expectedVersion: template.version,
        definition: template.draft,
      });
      service.publish({ expectedVersion: saved.version });
      expect(
        service.start({ title: "新版本", brief: "内容" }).definition.nodes[0]
          .name,
      ).toBe("新的需求澄清");
      expect(service.getRun(run.id).definition.nodes[0].name).toBe(
        "需求接收与澄清",
      );
      expect(service.getRun(run.id).skills).toEqual(run.skills);
      const grant = service.grant(run.id);
      const execution = service.getExecution(grant.executionToken);
      expect(execution.skills.map((skill) => skill.id)).toEqual(
        run.definition.nodes[0].skillIds,
      );
      expect(execution.skills[0].instructions.length).toBeGreaterThan(100);
    });
  });

  it("keeps immutable published snapshots and restores a selected version into draft", () => {
    const run = start();
    const originalName = run.definition.nodes[0].name;
    own(() => {
      let template = service.overview().template;
      template.draft.nodes[0].name = "第二版需求澄清";
      const saved = service.saveDefinition({
        expectedVersion: template.version,
        definition: template.draft,
      });
      const published = service.publish({ expectedVersion: saved.version });
      const firstVersion = run.sopVersion;
      const secondVersion = published.published!.version;

      const history = service.listPublishedVersions();
      expect(history.versions.map((item) => item.version)).toEqual([
        secondVersion,
        firstVersion,
      ]);
      expect(
        service.getPublishedVersion(firstVersion).definition.nodes[0].name,
      ).toBe(originalName);
      expect(
        service.getPublishedVersion(secondVersion).definition.nodes[0].name,
      ).toBe("第二版需求澄清");
      expect(() =>
        db
          .prepare(
            "UPDATE sop_workflow_versions SET definition_json='{}' WHERE user_id=1 AND workflow_id='legacy-1' AND version=?",
          )
          .run(firstVersion),
      ).toThrow(/immutable/i);
      expect(() =>
        db
          .prepare(
            "DELETE FROM sop_workflow_versions WHERE user_id=1 AND workflow_id='legacy-1' AND version=?",
          )
          .run(firstVersion),
      ).toThrow(/immutable/i);

      const restored = service.restorePublishedVersion(firstVersion, {
        expectedVersion: published.version,
      });
      expect(restored.draft.nodes[0].name).toBe(originalName);
      expect(restored.published?.version).toBe(secondVersion);
      expect(restored.version).toBe(published.version + 1);
      expect(
        service.start({ title: "仍按第二版发布", brief: "内容" }).definition
          .nodes[0].name,
      ).toBe("第二版需求澄清");
      expect(service.getRun(run.id).definition.nodes[0].name).toBe(
        originalName,
      );
    });
    expect(other(() => service.listPublishedVersions()).versions).toEqual([]);
    expect(() =>
      other(() => service.getPublishedVersion(run.sopVersion)),
    ).toThrowError(expect.objectContaining({ code: "NOT_FOUND", status: 404 }));
  });

  it("preserves disabled optional nodes when the explicit legacy adapter restores and republishes history", () => {
    own(() => {
      let template = service.overview().template;
      template.draft.nodes[1].enabled = false;
      template = service.saveDefinition({
        expectedVersion: template.version,
        definition: template.draft,
      });
      template = service.publish({ expectedVersion: template.version });
      const disabledVersion = template.published!.version;
      const history = service.getPublishedVersion(disabledVersion);
      template.draft.nodes[1].enabled = true;
      template = service.saveDefinition({
        expectedVersion: template.version,
        definition: template.draft,
      });
      template = service.publish({ expectedVersion: template.version });
      const restored = service.restorePublishedVersion(disabledVersion, {
        expectedVersion: template.version,
      });
      expect(restored.draft.nodes[1].enabled).toBe(false);
      const republished = service.publish({
        expectedVersion: restored.version,
      });
      expect(republished.published!.definition.nodes[1].enabled).toBe(false);
      expect(service.getPublishedVersion(disabledVersion)).toEqual(history);
    });
    const run = approve(submit(start()));
    expect(run.currentNodeId).toBe("evidence");
    expect(run.steps[1].status).toBe("skipped");
  });

  it("requires exact pinned skill receipts, current node and optimistic run versions", () => {
    const run = start();
    const grant = own(() => service.grant(run.id));
    const payload: SopSubmit = {
      nodeId: "intake",
      expectedVersion: 1,
      content: "结果",
      status: "review",
      skillReceipts: receipts(run),
      idempotencyKey: "receipt-check",
    };
    for (const change of [
      {
        skillReceipts: [
          { id: payload.skillReceipts[0].id, digest: "a".repeat(64) },
        ],
      },
      { skillReceipts: [...payload.skillReceipts, ...payload.skillReceipts] },
      { nodeId: "evidence" },
      { expectedVersion: 2 },
    ])
      expect(() =>
        service.submitExecution(grant.executionToken, {
          ...payload,
          ...change,
        }),
      ).toThrow();
    const result = service.submitExecution(grant.executionToken, payload);
    expect(result.version).toBe(2);
    expect(() =>
      own(() =>
        service.addInput(run.id, { expectedVersion: 1, content: "迟到编辑" }),
      ),
    ).toThrowError(
      expect.objectContaining({ code: "VERSION_CONFLICT", status: 409 }),
    );
    expect(() =>
      own(() => service.approve(run.id, { expectedVersion: 2, revision: 2 })),
    ).toThrowError(expect.objectContaining({ status: 409 }));
  });

  it.each(["content", "idempotencyKey", "skillReceipt"] as const)(
    "rejects execution credential disclosure in %s without persisting it",
    (field) => {
      const run = start();
      const grant = own(() => service.grant(run.id));
      const payload: SopSubmit = {
        nodeId: "intake",
        expectedVersion: run.version,
        content: "安全的成果",
        status: "review",
        skillReceipts: receipts(run),
        idempotencyKey: "safe-request-key",
      };
      if (field === "skillReceipt")
        payload.skillReceipts[0].id = grant.executionToken;
      else payload[field] = grant.executionToken;

      let error: unknown;
      try {
        service.submitExecution(grant.executionToken, payload);
      } catch (cause) {
        error = cause;
      }
      expect(error).toEqual(
        expect.objectContaining({
          code: "EXECUTION_CREDENTIAL_DISCLOSURE",
          status: 400,
        }),
      );
      expect(String(error)).not.toContain(grant.executionToken);
      expect(own(() => service.getRun(run.id))).toEqual(run);
      expect(
        db.prepare("SELECT COUNT(*) AS count FROM sop_submissions").get(),
      ).toEqual({ count: 0 });
    },
  );

  it("keeps submissions immutable and returns the original idempotent response", () => {
    const run = start();
    const grant = own(() => service.grant(run.id));
    const payload: SopSubmit = {
      nodeId: "intake",
      expectedVersion: 1,
      content: "第一版",
      status: "review",
      skillReceipts: receipts(run),
      idempotencyKey: "repeat-request",
    };
    const first = service.submitExecution(grant.executionToken, payload);
    const accepted = approve(first);
    expect(service.submitExecution(grant.executionToken, payload)).toEqual(
      first,
    );
    expect(() =>
      service.submitExecution(grant.executionToken, {
        ...payload,
        content: "替换",
      }),
    ).toThrowError(
      expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT", status: 409 }),
    );
    expect(own(() => service.getRun(run.id))).toEqual(accepted);
    expect(() =>
      db.prepare("UPDATE sop_submissions SET content=?").run("替换"),
    ).toThrow();
  });

  it("invalidates accepted artifacts on return while retaining prior submissions", () => {
    let run = start();
    for (let index = 0; index < 3; index++) run = approve(submit(run));
    run = own(() =>
      service.returnTo(run.id, {
        expectedVersion: run.version,
        nodeId: "intake",
        reason: "证据变化",
      }),
    );
    expect(run.currentNodeId).toBe("intake");
    expect(run.steps[0]).toMatchObject({
      status: "working",
      acceptedRevision: null,
      revision: 1,
    });
    expect(run.steps[1]).toMatchObject({
      status: "pending",
      acceptedRevision: null,
      revision: 1,
    });
    const grant = own(() => service.grant(run.id));
    expect(
      service.getExecution(grant.executionToken).acceptedArtifacts,
    ).toEqual([]);
    run = submit(run, "revised-request");
    expect(run.steps[0].submissions).toHaveLength(2);
    expect(run.steps[0].revision).toBe(2);
  });

  it("supports waiting states, reasoned optional skips and template-disabled optional nodes", () => {
    own(() => {
      const template = service.overview().template;
      template.draft.nodes[4].enabled = false;
      service.saveDefinition({
        expectedVersion: 1,
        definition: template.draft,
      });
    });
    let run = start();
    expect(() =>
      own(() =>
        service.skip(run.id, {
          expectedVersion: run.version,
          reason: "想跳过",
        }),
      ),
    ).toThrowError(expect.objectContaining({ status: 409 }));
    const grant = own(() => service.grant(run.id));
    run = service.submitExecution(grant.executionToken, {
      nodeId: "intake",
      expectedVersion: run.version,
      content: "请补充用户",
      status: "waiting_input",
      skillReceipts: receipts(run),
      idempotencyKey: "waiting-request",
    });
    expect(() => approve(run)).toThrow();
    run = own(() =>
      service.addInput(run.id, {
        expectedVersion: run.version,
        content: "真实用户反馈",
      }),
    );
    expect(run.steps[0].status).toBe("working");
    run = approve(submit(run));
    run = own(() =>
      service.skip(run.id, {
        expectedVersion: run.version,
        reason: "复用现有研究",
      }),
    );
    expect(run.currentNodeId).toBe("evidence");
    run = approve(submit(run));
    run = approve(submit(run));
    expect(run.currentNodeId).toBe("scope");
    expect(run.steps[4].status).toBe("skipped");
    expect(run.events.some((event) => event.reason === "复用现有研究")).toBe(
      true,
    );
  });

  it("isolates accounts including administrators and requires authenticated service scope", () => {
    const foreign = other(() => {
      service.publish({ expectedVersion: 1 });
      return service.start({ title: "私有", brief: "私有" });
    });
    expect(own(() => service.overview().runs)).toEqual([]);
    for (const action of [
      () => service.getRun(foreign.id),
      () => service.grant(foreign.id),
      () => service.revokeGrants(foreign.id),
      () =>
        service.addInput(foreign.id, { expectedVersion: 1, content: "修改" }),
    ])
      expect(() => own(action)).toThrowError(
        expect.objectContaining({ status: 404 }),
      );
    for (const action of [
      () => service.overview(),
      () => service.start({ title: "测试", brief: "测试" }),
      () => service.grant(foreign.id),
    ])
      expect(action).toThrowError(expect.objectContaining({ status: 401 }));
    expect(() => service.getExecution("")).toThrowError(
      expect.objectContaining({ status: 401 }),
    );
    expect(() => service.getExecution("invented-token")).toThrowError(
      expect.objectContaining({ status: 401 }),
    );
  });

  it("expires and revokes grants, disables execution during pause and owner disablement", () => {
    let run = start();
    let grant = own(() => service.grant(run.id));
    expect(service.getExecution(grant.executionToken).run.id).toBe(run.id);
    const replacement = own(() => service.grant(run.id));
    expect(() => service.getExecution(grant.executionToken)).toThrowError(
      expect.objectContaining({ status: 401 }),
    );
    grant = replacement;
    expect(
      (
        db
          .prepare(
            "SELECT token_hash FROM sop_execution_grants WHERE revoked_at IS NULL",
          )
          .get() as { token_hash: string }
      ).token_hash,
    ).not.toBe(grant.executionToken);
    db.prepare(
      "UPDATE sop_execution_grants SET expires_at=? WHERE revoked_at IS NULL",
    ).run("2000-01-01T00:00:00.000Z");
    expect(() => service.getExecution(grant.executionToken)).toThrowError(
      expect.objectContaining({ status: 401 }),
    );
    grant = own(() => service.grant(run.id));
    run = own(() =>
      service.lifecycle(run.id, {
        expectedVersion: run.version,
        action: "pause",
      }),
    );
    expect(() => service.getExecution(grant.executionToken)).toThrow();
    expect(() => own(() => service.grant(run.id))).toThrow();
    run = own(() =>
      service.lifecycle(run.id, {
        expectedVersion: run.version,
        action: "resume",
      }),
    );
    expect(() => service.getExecution(grant.executionToken)).toThrow();
    grant = own(() => service.grant(run.id));
    db.prepare("UPDATE users SET status=? WHERE id=1").run("disabled");
    expect(() => service.getExecution(grant.executionToken)).toThrowError(
      expect.objectContaining({ status: 401 }),
    );
    db.prepare("UPDATE users SET status=? WHERE id=1").run("active");
    own(() => service.revokeGrants(run.id));
    expect(() => service.getExecution(grant.executionToken)).toThrowError(
      expect.objectContaining({ status: 401 }),
    );
    grant = own(() => service.grant(run.id));
    own(() =>
      service.lifecycle(run.id, {
        expectedVersion: run.version,
        action: "cancel",
      }),
    );
    expect(() => service.getExecution(grant.executionToken)).toThrow();
  });

  it("allows Harness confirmation and invalidates its token when pausing", () => {
    let run = start();
    const grant = own(() => service.grant(run.id));
    run = service.submitExecution(grant.executionToken, {
      nodeId: run.currentNodeId!,
      expectedVersion: run.version,
      content: "Harness 产物",
      status: "review",
      skillReceipts: receipts(run),
      idempotencyKey: "harness-confirmation",
    });
    run = service.approveExecution(grant.executionToken, {
      expectedVersion: run.version,
      revision: 1,
      reason: "测试用户明确确认当前 Harness 成果",
    });
    expect(run.currentNodeId).toBe("research-plan");

    run = service.lifecycleExecution(grant.executionToken, {
      expectedVersion: run.version,
      action: "pause",
    });
    expect(run.status).toBe("paused");
    expect(() => service.getExecution(grant.executionToken)).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
    );

    run = own(() =>
      service.lifecycle(run.id, {
        expectedVersion: run.version,
        action: "resume",
      }),
    );
    const replacement = own(() => service.grant(run.id));
    expect(service.getExecution(replacement.executionToken).run.status).toBe(
      "active",
    );
  });

  it("rejects stale publications while keeping unknown Skills editable until publication", () => {
    own(() => {
      const template = service.overview().template;
      service.saveDefinition({
        expectedVersion: 1,
        definition: template.draft,
      });
      expect(() => service.publish({ expectedVersion: 1 })).toThrowError(
        expect.objectContaining({ code: "VERSION_CONFLICT", status: 409 }),
      );
      template.draft.nodes[0].skillIds = ["unknown-skill"];
      const saved = service.saveDefinition({
        expectedVersion: 2,
        definition: template.draft,
      });
      expect(saved.draft.nodes[0].skillIds).toEqual(["unknown-skill"]);
      expect(() => service.publish({ expectedVersion: 3 })).toThrow();
    });
  });

  it("persists templates, pinned skills, submissions and grants across file database restarts", () => {
    const directory = mkdtempSync(join(tmpdir(), "superpm-sop-persist-"));
    const path = join(directory, "sop.sqlite");
    const persisted = new Database(path);
    migrate(persisted);
    const auth = new AuthService(persisted);
    auth.ensureSeed();
    let stored = new SopService(persisted);
    const run = own(() => {
      stored.publish({ expectedVersion: 1 });
      return stored.start({ title: "持久化", brief: "重启可继续" });
    });
    const grant = own(() => stored.grant(run.id));
    const saved = stored.submitExecution(grant.executionToken, {
      nodeId: "intake",
      expectedVersion: 1,
      content: "已写入",
      status: "review",
      skillReceipts: receipts(run),
      idempotencyKey: "persist-request",
    });
    persisted.close();
    const reopened = new Database(path);
    migrate(reopened);
    stored = new SopService(reopened);
    const { skills: _skills, ...executionRun } = saved;
    try {
      expect(own(() => stored.getRun(run.id))).toEqual(saved);
      expect(stored.getExecution(grant.executionToken).run).toEqual(
        executionRun,
      );
    } finally {
      reopened.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("checks independent permissions on existing Harness grants and restricts changes to the owner", () => {
    const binding = own(() =>
      service.createHarnessBinding({ name: "旧式绑定" }),
    );
    expect(binding.permissions).toEqual({
      execute: true,
      requirementRead: false,
      memorySync: false,
    });
    own(() => service.publish({ expectedVersion: 1 }));
    const request = {
      title: "授权变更",
      brief: "校验",
      idempotencyKey: "auth-check-01",
    };
    const started = service.startHarnessExecution(
      binding.harnessToken,
      request,
    );
    const permissions = {
      execute: false,
      requirementRead: true,
      memorySync: true,
    };
    expect(() =>
      other(() =>
        service.updateHarnessBindingPermissions(binding.id, permissions),
      ),
    ).toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    expect(
      own(() =>
        service.updateHarnessBindingPermissions(binding.id, permissions),
      ),
    ).toEqual(expect.objectContaining({ permissions }));
    expect(
      own(() => service.listHarnessBindings()).bindings[0].permissions,
    ).toEqual(permissions);
    expect(() =>
      service.startHarnessExecution(binding.harnessToken, request),
    ).toThrowError(expect.objectContaining({ code: "UNAUTHORIZED" }));
    expect(() =>
      service.getExecutionForHarness(binding.harnessToken, started.runId),
    ).toThrowError(expect.objectContaining({ code: "UNAUTHORIZED" }));
    own(() =>
      service.updateHarnessBindingPermissions(binding.id, binding.permissions),
    );
    expect(
      service.getExecutionForHarness(binding.harnessToken, started.runId).run
        .id,
    ).toBe(started.runId);
    own(() => service.revokeHarnessBinding(binding.id));
    expect(() =>
      own(() =>
        service.updateHarnessBindingPermissions(binding.id, permissions),
      ),
    ).toThrow();
  });

  it("binds Harness start, run controls, pause/resume, idempotency and revocation to one account capability", () => {
    const binding = own(() =>
      service.createHarnessBinding({ name: "Codex 本机", expiresInDays: 30 }),
    );
    expect(binding.harnessToken).toMatch(/^sop_harness_[A-Za-z0-9_-]{43}$/);
    const safeBindings = own(() => service.listHarnessBindings());
    expect(safeBindings.bindings).toEqual([
      expect.objectContaining({
        id: binding.id,
        name: "Codex 本机",
        scope: "sop:execute",
        revokedAt: null,
        lastUsedAt: null,
      }),
    ]);
    expect(JSON.stringify(safeBindings)).not.toContain(binding.harnessToken);

    own(() => service.publish({ expectedVersion: 1 }));
    const request = {
      title: "绑定启动",
      brief: "账号归属必须从凭据解析",
      expectedSopVersion: 2,
      idempotencyKey: "binding-start-0001",
    };
    const started = service.startHarnessExecution(
      binding.harnessToken,
      request,
    );
    expect(JSON.stringify(started)).not.toContain(binding.harnessToken);
    expect(started).not.toHaveProperty("executionToken");
    expect(() =>
      service.startHarnessExecution(binding.harnessToken, {
        ...request,
        brief: `不得保存凭据 ${binding.harnessToken}`,
        idempotencyKey: "binding-start-secret",
      }),
    ).toThrowError(
      expect.objectContaining({ code: "EXECUTION_CREDENTIAL_DISCLOSURE" }),
    );
    expect(started).toMatchObject({
      status: "active",
      currentNodeId: "intake",
    });
    expect(
      service.startHarnessExecution(binding.harnessToken, request).runId,
    ).toBe(started.runId);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM sop_harness_start_idempotency WHERE binding_id=?",
        )
        .get(binding.id),
    ).toEqual({ count: 1 });
    expect(() =>
      service.startHarnessExecution(binding.harnessToken, {
        ...request,
        title: "不同请求",
      }),
    ).toThrowError(
      expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT", status: 409 }),
    );

    const secondBinding = own(() =>
      service.createHarnessBinding({ name: "另一 Harness", expiresInDays: 30 }),
    );
    expect(() =>
      service.getExecutionForHarness(secondBinding.harnessToken, started.runId),
    ).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
    );

    const execution = service.getExecutionForHarness(
      binding.harnessToken,
      started.runId,
    );
    expect(execution.run.id).toBe(started.runId);
    const paused = service.lifecycleExecutionForHarness(binding.harnessToken, {
      runId: started.runId,
      expectedVersion: started.version,
      action: "pause",
    });
    expect(paused.status).toBe("paused");
    expect(() =>
      service.getExecutionForHarness(binding.harnessToken, started.runId),
    ).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
    );

    const resumeRequest = {
      runId: started.runId,
      expectedVersion: paused.version,
      idempotencyKey: "resume-binding-0001",
    };
    const resumed = service.resumeHarnessExecution(
      binding.harnessToken,
      resumeRequest,
    );
    expect(JSON.stringify(resumed)).not.toContain(binding.harnessToken);
    expect(resumed).not.toHaveProperty("executionToken");
    expect(resumed).toMatchObject({ status: "active", runId: started.runId });
    const resumeRetry = service.resumeHarnessExecution(
      binding.harnessToken,
      resumeRequest,
    );
    expect(resumeRetry).toEqual(resumed);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM sop_harness_resume_idempotency WHERE binding_id=?",
        )
        .get(binding.id),
    ).toEqual({ count: 1 });
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM sop_execution_grants WHERE run_id=? AND harness_binding_id=?",
        )
        .get(started.runId, binding.id),
    ).toEqual({ count: 2 });
    expect(
      own(() => service.getRun(started.runId)).events.filter(
        (event) => event.type === "resume",
      ),
    ).toHaveLength(1);
    expect(() =>
      service.resumeHarnessExecution(binding.harnessToken, {
        ...resumeRequest,
        expectedVersion: resumed.version,
      }),
    ).toThrowError(
      expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT", status: 409 }),
    );
    expect(
      service.getExecutionForHarness(binding.harnessToken, started.runId).run
        .id,
    ).toBe(started.runId);

    own(() => service.revokeHarnessBinding(binding.id));
    expect(own(() => service.listHarnessBindings()).bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: binding.id,
          revokedAt: expect.any(String),
        }),
      ]),
    );
    expect(() =>
      service.getExecutionForHarness(binding.harnessToken, started.runId),
    ).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
    );
    expect(() =>
      service.startHarnessExecution(binding.harnessToken, {
        ...request,
        idempotencyKey: "binding-start-0002",
      }),
    ).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
    );

    const persisted = db
      .prepare("SELECT token_hash FROM sop_harness_bindings WHERE id=?")
      .get(binding.id) as { token_hash: string };
    expect(persisted.token_hash).not.toBe(binding.harnessToken);
    expect(persisted.token_hash).toHaveLength(64);
  });

  it("rejects a disabled owner, expired Harness binding, or another user's run", () => {
    const binding = own(() =>
      service.createHarnessBinding({ name: "即将过期", expiresInDays: 1 }),
    );
    own(() => service.publish({ expectedVersion: 1 }));
    const started = service.startHarnessExecution(binding.harnessToken, {
      title: "账号隔离",
      brief: "绑定内执行",
      expectedSopVersion: 2,
      idempotencyKey: "account-bound-start-01",
    });
    expect(JSON.stringify(started)).not.toContain(binding.harnessToken);
    expect(() =>
      service.startHarnessExecution(binding.harnessToken, {
        title: "伪造账号",
        brief: "userId 不能改变归属",
        expectedSopVersion: 2,
        idempotencyKey: "account-bound-start-02",
        userId: 2,
      }),
    ).toThrow();
    other(() =>
      expect(() => service.getRun(started.runId)).toThrowError(
        expect.objectContaining({ code: "NOT_FOUND", status: 404 }),
      ),
    );

    db.prepare("UPDATE sop_harness_bindings SET expires_at=? WHERE id=?").run(
      new Date(Date.now() - 1000).toISOString(),
      binding.id,
    );
    expect(() =>
      service.getExecutionForHarness(binding.harnessToken, started.runId),
    ).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
    );
    db.prepare("UPDATE sop_harness_bindings SET expires_at=? WHERE id=?").run(
      new Date(Date.now() + 60_000).toISOString(),
      binding.id,
    );

    db.prepare("UPDATE users SET status='disabled' WHERE id=1").run();
    expect(() =>
      service.getExecutionForHarness(binding.harnessToken, started.runId),
    ).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED", status: 401 }),
    );
  });

  it("captures Harness interventions with their source node and event while excluding approval", () => {
    const binding = own(() =>
      service.createHarnessBinding({ name: "反馈试跑", expiresInDays: 30 }),
    );
    own(() => service.publish({ expectedVersion: 1 }));
    const started = service.startHarnessExecution(binding.harnessToken, {
      title: "Harness 反馈",
      brief: "反馈必须跟随执行行为保存",
      idempotencyKey: "harness-feedback-start",
    });
    let run = service.addInputExecutionForHarness(binding.harnessToken, {
      runId: started.runId,
      expectedVersion: started.version,
      content: "补充真实用户背景",
    });
    const inputEvent = run.events.at(-1)!;
    expect(own(() => service.listFeedback({ runId: run.id })).items).toEqual([
      expect.objectContaining({
        type: "missing_context",
        nodeId: "intake",
        sopVersion: run.sopVersion,
        reason: "补充真实用户背景",
        context: "补充真实用户背景",
        sourceEventType: "input",
        sourceEventReason: inputEvent.reason,
        sourceEventCreatedAt: inputEvent.createdAt,
      }),
    ]);
    expect(() =>
      service.addInputExecutionForHarness(binding.harnessToken, {
        runId: run.id,
        expectedVersion: started.version,
        content: "过期的补充",
      }),
    ).toThrowError(expect.objectContaining({ code: "VERSION_CONFLICT" }));
    run = service.submitExecutionForHarness(binding.harnessToken, {
      runId: run.id,
      nodeId: run.currentNodeId!,
      expectedVersion: run.version,
      status: "review",
      content: "可供用户评审的澄清产物",
      skillReceipts: receipts(run),
      idempotencyKey: "harness-feedback-submit",
    });
    run = service.approveExecutionForHarness(binding.harnessToken, {
      runId: run.id,
      expectedVersion: run.version,
      revision: run.steps[0].revision,
      reason: "测试用户明确确认当前澄清产物",
    });
    expect(
      own(() => service.listFeedback({ runId: run.id })).items,
    ).toHaveLength(1);

    run = service.skipExecutionForHarness(binding.harnessToken, {
      runId: run.id,
      expectedVersion: run.version,
      reason: "已有研究，无需重复准备",
    });
    expect(run.currentNodeId).toBe("evidence");
    expect(
      own(() => service.listFeedback({ runId: run.id, type: "skip" })).items,
    ).toEqual([
      expect.objectContaining({
        nodeId: "research-plan",
        reason: "已有研究，无需重复准备",
        context: "已有研究，无需重复准备",
        sourceEventType: "skipped",
        sourceEventReason: "已有研究，无需重复准备",
      }),
    ]);

    run = service.returnExecutionForHarness(binding.harnessToken, {
      runId: run.id,
      expectedVersion: run.version,
      nodeId: "intake",
      reason: "用户否决当前问题定义，需要重新澄清",
    });
    expect(
      own(() => service.listFeedback({ runId: run.id, type: "rejection" }))
        .items,
    ).toEqual([
      expect.objectContaining({
        nodeId: "intake",
        reason: "用户否决当前问题定义，需要重新澄清",
        context: "用户否决当前问题定义，需要重新澄清",
        sourceEventType: "returned",
        sourceEventReason: "用户否决当前问题定义，需要重新澄清",
        sourceEventCreatedAt: run.events.at(-1)!.createdAt,
      }),
    ]);
    expect(
      own(() => service.listFeedback({ runId: run.id })).items,
    ).toHaveLength(3);
    expect(other(() => service.listFeedback({})).items).toEqual([]);
  });

  it("records structured intervention feedback with source evidence and filters it by owner", () => {
    let run = start();
    run = own(() =>
      service.addInput(run.id, {
        expectedVersion: run.version,
        content: "缺少用户背景",
      }),
    );
    let feedback = own(() => service.listFeedback({}));
    expect(feedback.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "missing_context",
          runId: run.id,
          nodeId: "intake",
          context: "缺少用户背景",
        }),
      ]),
    );
    const missing = feedback.items.find(
      (item) => item.type === "missing_context",
    )!;
    expect(missing.sourceEventType).toBe("input");
    expect(missing.sopVersion).toBe(run.sopVersion);
    own(() =>
      service.createFeedback(run.id, {
        nodeId: "intake",
        type: "prompt_change",
        reason: "提示词需要补充边界",
        context: "用户强调不依赖项目",
      }),
    );
    feedback = own(() =>
      service.listFeedback({ type: "prompt_change", runId: run.id }),
    );
    expect(feedback.items).toHaveLength(1);
    expect(feedback.counts.prompt_change).toBe(1);
    expect(() =>
      own(() =>
        service.createFeedback(run.id, {
          nodeId: "intake",
          type: "prompt_change",
          reason: "",
          context: "x",
        }),
      ),
    ).toThrow();
    const raw = db
      .prepare("SELECT id FROM sop_feedback WHERE run_id=?")
      .get(run.id) as { id: number };
    expect(() =>
      db.prepare("DELETE FROM sop_feedback WHERE id=?").run(raw.id),
    ).toThrow();
    expect(() =>
      db
        .prepare("UPDATE sop_feedback SET reason='changed' WHERE id=?")
        .run(raw.id),
    ).toThrow();
  });

  it("does not record ordinary approval as feedback and isolates feedback rows by account", () => {
    let run = start();
    run = submit(run);
    run = approve(run);
    expect(own(() => service.listFeedback({})).items).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "approval" })]),
    );
    expect(other(() => service.listFeedback({})).items).toEqual([]);
    other(() =>
      expect(() =>
        service.createFeedback(run.id, {
          nodeId: "intake",
          type: "skill_change",
          reason: "越权",
          context: "不可见",
        }),
      ).toThrowError(expect.objectContaining({ status: 404 })),
    );
  });
});
