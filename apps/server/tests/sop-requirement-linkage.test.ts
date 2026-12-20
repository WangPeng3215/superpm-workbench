import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAsUser } from "../src/db/scope.js";
import {
  createServiceContainer,
  type ServiceContainer,
} from "../src/services/container.js";
import type { SopHarnessBindingIssued, Requirement } from "@superpm/shared";

const as = <T>(userId: number, fn: () => T) =>
  runAsUser({ userId, isAdmin: userId === 1 }, fn);
const owner = <T>(fn: () => T) => as(2, fn);
const other = <T>(fn: () => T) => as(3, fn);
const permissions = { execute: true, requirementRead: true, memorySync: true };
const error = (code: string) => expect.objectContaining({ code });

describe("SOP requirement linkage", () => {
  let c: ServiceContainer;
  let root: string;
  let binding: SopHarnessBindingIssued;
  let req: Requirement;
  const create = (name: string, projectId?: number) =>
    c.requirements.create({
      name,
      projectId,
      proposedAt: "2026-12-14",
      description: "绝不复制的需求正文",
    });
  const start = (
    requirementId: number | undefined = req.id,
    key = "linkage-start",
  ) =>
    c.sop.startHarnessExecution(binding.harnessToken, {
      title: "我的运行",
      brief: "简报",
      requirementId,
      idempotencyKey: key,
    });
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "superpm-sop-linkage-"));
    c = createServiceContainer({
      databasePath: ":memory:",
      sopSessionId: "requirement-session",
      workspacePath: root,
    });
    for (const username of ["author", "peer"])
      c.auth.register({
        username,
        displayName: username,
        password: "secret123",
      });
    owner(() => {
      req = create("个人需求");
      c.sop.publish({ expectedVersion: 1 });
      binding = c.sop.createHarnessBinding({ name: "本机", permissions });
    });
  });
  afterEach(() => {
    c.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  it("keeps only the authorized reference, enforces replay identity and retains private history after deletion", () => {
    const hidden = other(() => create("另一账号的需求"));
    for (const id of [hidden.id, 999999])
      expect(() => start(id)).toThrowError(
        expect.objectContaining({ code: "NOT_FOUND", message: "需求不存在" }),
      );
    expect(owner(() => c.sop.overview().runs)).toEqual([]);
    const started = start();
    const ref = {
      id: req.id,
      requirementNo: req.requirementNo,
      name: req.name,
    };
    expect(started.requirement).toEqual(ref);
    expect(
      c.sop.currentHarnessSession(binding.harnessToken).run?.requirement,
    ).toEqual(ref);
    expect(start()).toEqual(started);
    expect(() => start(owner(() => create("其他需求")).id)).toThrowError(
      error("IDEMPOTENCY_CONFLICT"),
    );
    const run = owner(() => c.sop.getRun(started.runId));
    expect(run.requirement).toEqual(ref);
    expect(JSON.stringify(run)).not.toContain("绝不复制的需求正文");
    expect(owner(() => c.sop.overview().runs)).toMatchObject([
      { requirement: ref },
    ]);
    owner(() =>
      c.sop.updateHarnessBindingPermissions(binding.id, {
        ...permissions,
        requirementRead: false,
      }),
    );
    expect(() => start()).toThrowError(error("UNAUTHORIZED"));
    expect(
      c.sop.getExecutionForHarness(binding.harnessToken, run.id).run.id,
    ).toBe(run.id);
    owner(() => {
      c.sop.updateHarnessBindingPermissions(binding.id, permissions);
      c.requirements.remove(req.id);
      expect(c.sop.getRun(run.id).requirement).toEqual(ref);
      expect(() => c.sop.listRunsForRequirement(req.id)).toThrowError(
        error("NOT_FOUND"),
      );
    });
    expect(() => start()).toThrowError(error("NOT_FOUND"));
  });

  it("isolates linked runs even between project members and rechecks membership on replay", () => {
    const project = other(
      () => c.projects.create({ name: "协作项目" }).project,
    );
    const shared = other(() => {
      c.projects.writeMember(project.id, {
        userId: 2,
        roles: ["viewer"],
        expectedVersion: project.version,
      });
      return create("项目需求", project.id);
    });
    const linked = start(shared.id);
    expect(linked.requirement?.id).toBe(shared.id);
    expect(
      owner(() => c.sop.listRunsForRequirement(shared.id).runs),
    ).toMatchObject([{ id: linked.runId }]);
    expect(other(() => c.sop.listRunsForRequirement(shared.id).runs)).toEqual(
      [],
    );
    expect(as(1, () => c.sop.listRunsForRequirement(shared.id).runs)).toEqual(
      [],
    );
    c.db
      .prepare(
        "UPDATE project_members SET status='removed' WHERE project_id=? AND user_id=2",
      )
      .run(project.id);
    for (const fn of [
      () => start(shared.id),
      () => owner(() => c.sop.listRunsForRequirement(shared.id)),
    ])
      expect(fn).toThrowError(
        expect.objectContaining({ code: "NOT_FOUND", message: "需求不存在" }),
      );
    expect(owner(() => c.sop.getRun(linked.runId).requirement?.name)).toBe(
      shared.name,
    );
  });

  function submitted(
    status: "waiting_input" | "waiting_external" | "review" = "review",
  ) {
    const { runId } = start();
    const { node, skills, run } = c.sop.getExecutionForHarness(
      binding.harnessToken,
      runId,
    );
    return c.sop.submitExecutionForHarness(binding.harnessToken, {
      runId,
      expectedVersion: run.version,
      nodeId: node!.id,
      status,
      content: "原始已确认交付物",
      idempotencyKey: "submission-01",
      skillReceipts: skills.map(({ id, digest }) => ({ id, digest })),
    });
  }
  function accepted() {
    const run = submitted();
    return owner(() =>
      c.sop.approve(run.id, { expectedVersion: run.version, revision: 1 }),
    );
  }
  const preview = (runId: number, patch: Record<string, unknown> = {}) =>
    owner(() =>
      c.sop.previewRequirementSync(runId, {
        bindingId: binding.id,
        requirementId: req.id,
        nodeId: "intake",
        revision: 1,
        content: "编辑后的结论",
        idempotencyKey: "sync-preview-01",
        ...patch,
      }),
    );
  const confirm = (runId: number, operationId: string) =>
    owner(() => c.sop.confirmRequirementSync(runId, { operationId }));
  const memory = () => owner(() => c.artifacts.readMemory(req.id));
  const row = (id: string) =>
    c.db
      .prepare(
        "SELECT status,append_block,result_json FROM sop_requirement_sync_operations WHERE operation_id=?",
      )
      .get(id);
  it("previews without initialization, pins the block, and retries a confirmation without a second append", () => {
    const run = accepted();
    owner(() =>
      c.sop.updateHarnessBindingPermissions(binding.id, {
        execute: false,
        requirementRead: false,
        memorySync: true,
      }),
    );
    const p = preview(run.id);
    expect(p).toMatchObject({
      runId: run.id,
      target: run.requirement,
      memoryExists: false,
      expectedVersion: null,
    });
    expect(p.appendBlock).toContain(`sop-run:${run.id}:node:intake:revision:1`);
    expect(p.appendBlock).toContain("编辑后的结论");
    expect(memory().status).toBe("not_initialized");
    expect(preview(run.id)).toEqual(p);
    expect(() => preview(run.id, { content: "覆盖" })).toThrowError(
      error("IDEMPOTENCY_CONFLICT"),
    );
    expect(() =>
      other(() =>
        c.sop.confirmRequirementSync(run.id, { operationId: p.operationId }),
      ),
    ).toThrowError(error("NOT_FOUND"));
    expect(() => confirm(run.id + 1, p.operationId)).toThrowError(
      error("NOT_FOUND"),
    );
    const result = confirm(run.id, p.operationId);
    expect(result).toMatchObject({
      operationId: p.operationId,
      requirementId: req.id,
      created: true,
      version: memory().version,
    });
    expect(confirm(run.id, p.operationId)).toEqual(result);
    expect(memory().content.split(p.appendBlock)).toHaveLength(2);
    expect(row(p.operationId)).toMatchObject({
      status: "completed",
      append_block: null,
    });
    expect(JSON.stringify(row(p.operationId))).not.toContain("编辑后的结论");
  });
  it.each(["waiting_input", "waiting_external", "review"] as const)(
    "rejects %s before human confirmation",
    (status) => {
      const run = submitted(status);
      expect(() => preview(run.id)).toThrowError(error("APPROVAL_CONFLICT"));
      expect(memory().exists).toBe(false);
    },
  );
  it("rejects wrong target, another owner's binding, expired previews and invalidated revisions", () => {
    const run = accepted();
    const foreign = other(() =>
      c.sop.createHarnessBinding({ name: "其他账号", permissions }),
    );
    expect(() => preview(run.id, { bindingId: foreign.id })).toThrow();
    expect(() =>
      preview(run.id, { requirementId: owner(() => create("错误目标")).id }),
    ).toThrowError(error("NOT_FOUND"));
    expect(() => preview(run.id, { revision: 2 })).toThrowError(
      error("APPROVAL_CONFLICT"),
    );
    expect(() =>
      preview(run.id, { content: binding.harnessToken }),
    ).toThrowError(error("EXECUTION_CREDENTIAL_DISCLOSURE"));
    const p = preview(run.id);
    c.db
      .prepare(
        "UPDATE sop_requirement_sync_operations SET expires_at='2000-01-01' WHERE operation_id=?",
      )
      .run(p.operationId);
    owner(() => c.sop.getRun(run.id));
    expect(row(p.operationId)).toMatchObject({
      status: "expired",
      append_block: null,
    });
    expect(() => confirm(run.id, p.operationId)).toThrowError(
      error("PREVIEW_EXPIRED"),
    );
    const q = preview(run.id, { idempotencyKey: "second-preview" });
    owner(() =>
      c.sop.returnTo(run.id, {
        expectedVersion: run.version,
        nodeId: "intake",
        reason: "退回上一版",
      }),
    );
    expect(() => confirm(run.id, q.operationId)).toThrowError(
      error("APPROVAL_CONFLICT"),
    );
    expect(() => preview(run.id)).toThrowError(error("APPROVAL_CONFLICT"));
    expect(memory().exists).toBe(false);
  });
  it("keeps requirement labels out of feedback responses", () => {
    const { runId } = start();
    const response = owner(() =>
      c.sop.createFeedback(runId, {
        nodeId: "intake",
        type: "repeat",
        reason: "确认",
        context: "测试",
      }),
    );
    expect(response).not.toHaveProperty("requirement");
  });
  it("requires a new preview when the target is renamed, preserving the run's historical label", () => {
    const run = accepted();
    const p = preview(run.id);
    owner(() => c.requirements.update(req.id, { name: "更新后的名称" }));
    expect(() => preview(run.id)).toThrowError(error("IDEMPOTENCY_CONFLICT"));
    expect(() => confirm(run.id, p.operationId)).toThrowError(
      error("VERSION_CONFLICT"),
    );
    expect(memory().exists).toBe(false);
    expect(row(p.operationId)).toMatchObject({
      status: "conflict",
      append_block: null,
    });
    const fresh = preview(run.id, { idempotencyKey: "renamed-target" });
    expect(fresh.target.name).toBe("更新后的名称");
    expect(owner(() => c.sop.getRun(run.id)).requirement?.name).toBe(req.name);
    confirm(run.id, fresh.operationId);
    expect(memory().content).toContain(fresh.appendBlock);
  });
  it.each([
    "opening marker",
    "closing marker",
    "both markers",
    "content",
    "extra closing marker",
  ])(
    "refuses a second append when the recorded source has changed: %s",
    (change) => {
      const run = accepted();
      const p = preview(run.id);
      const result = confirm(run.id, p.operationId);
      const initial = memory().content;
      const closing = p.appendBlock.split("\n").at(-1)!;
      const changed =
        change === "opening marker"
          ? initial.replace("<!-- sop-run:", "<!-- changed:")
          : change === "closing marker"
            ? initial.replace("<!-- /sop-run:", "<!-- /changed:")
            : change === "both markers"
              ? initial.replaceAll("sop-run:", "changed:")
              : change === "extra closing marker"
                ? initial + "\n" + closing
                : initial.replace("编辑后的结论", "手工修改的结论");
      const modified = owner(() =>
        c.artifacts.updateMemory(req.id, {
          mode: "replace",
          content: changed,
          expectedVersion: result.version,
        }),
      );
      const fresh = preview(run.id, { idempotencyKey: "fresh-after-edit" });
      expect(() => confirm(run.id, fresh.operationId)).toThrowError(
        error("VERSION_CONFLICT"),
      );
      expect(() => confirm(run.id, p.operationId)).toThrowError(
        error("VERSION_CONFLICT"),
      );
      expect(memory().version).toBe(modified.version);
    },
  );
  it("recognizes a partial marker even without a completed receipt", () => {
    const run = accepted();
    const p = preview(run.id);
    const closing = p.appendBlock.split("\n").at(-1)!;
    const modified = owner(() =>
      c.artifacts.updateMemory(req.id, { mode: "append", content: closing }),
    );
    const fresh = preview(run.id, { idempotencyKey: "orphan-marker" });
    expect(() => confirm(run.id, fresh.operationId)).toThrowError(
      error("VERSION_CONFLICT"),
    );
    expect(memory().version).toBe(modified.version);
  });
  it("refuses concurrent memory changes and purges the conflicting pending content", () => {
    const run = accepted();
    const p = preview(run.id);
    owner(() =>
      c.artifacts.updateMemory(req.id, {
        mode: "append",
        content: "其他人追加",
      }),
    );
    expect(() => confirm(run.id, p.operationId)).toThrowError(
      error("VERSION_CONFLICT"),
    );
    expect(row(p.operationId)).toMatchObject({
      status: "conflict",
      append_block: null,
    });
    const q = preview(run.id, { idempotencyKey: "fresh-preview" });
    expect(q.expectedVersion).toMatch(/^[a-f0-9]{64}$/);
    expect(q.expectedVersion).toBe(memory().version);
    owner(() =>
      c.artifacts.updateMemory(req.id, {
        mode: "append",
        content: "又有更新",
        expectedVersion: q.expectedVersion,
      }),
    );
    expect(() => confirm(run.id, q.operationId)).toThrowError(
      error("VERSION_CONFLICT"),
    );
    expect(memory().content).toContain("又有更新");
    expect(memory().content).not.toContain(p.appendBlock);
  });
  it("recovers a committed append beyond the read limit after receipt persistence fails", () => {
    owner(() =>
      c.artifacts.updateMemory(req.id, {
        mode: "append",
        content: "长".repeat(110000),
      }),
    );
    const run = accepted();
    const p = preview(run.id);
    c.db.exec(
      `CREATE TRIGGER interrupt_receipt BEFORE UPDATE ON sop_requirement_sync_operations WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`,
    );
    expect(() => confirm(run.id, p.operationId)).toThrow(/interrupted/);
    const written = memory().version;
    expect(written).not.toBe(p.expectedVersion);
    expect(row(p.operationId)).toMatchObject({
      status: "pending",
      append_block: p.appendBlock,
    });
    c.db.exec("DROP TRIGGER interrupt_receipt");
    expect(confirm(run.id, p.operationId).version).toBe(written);
    expect(memory().version).toBe(written);
    const otherPreview = preview(run.id, {
      idempotencyKey: "retry-same-source",
      content: "新内容",
    });
    expect(() => confirm(run.id, otherPreview.operationId)).toThrowError(
      error("VERSION_CONFLICT"),
    );
    expect(memory().version).toBe(written);
  });
  it.each(["revoked", "expired", "permission"])(
    "rechecks a %s binding before writing",
    (change) => {
      const run = accepted();
      const p = preview(run.id);
      if (change === "revoked")
        owner(() => c.sop.revokeHarnessBinding(binding.id));
      if (change === "permission")
        owner(() =>
          c.sop.updateHarnessBindingPermissions(binding.id, {
            ...permissions,
            memorySync: false,
          }),
        );
      if (change === "expired")
        c.db
          .prepare(
            "UPDATE sop_harness_bindings SET expires_at='2000-01-01' WHERE id=?",
          )
          .run(binding.id);
      expect(() => confirm(run.id, p.operationId)).toThrow();
      expect(() => preview(run.id)).toThrow();
      expect(memory().exists).toBe(false);
    },
  );
  it.each(["viewer", "removed", "archived", "final"])(
    "enforces project write permissions at confirmation after a change to %s",
    (change) => {
      const project = other(
        () => c.projects.create({ name: "共享记忆" }).project,
      );
      other(() =>
        c.projects.writeMember(project.id, {
          userId: 2,
          roles: ["product_owner"],
          expectedVersion: project.version,
        }),
      );
      req = owner(() => create("项目需求", project.id));
      owner(() =>
        c.artifacts.updateMemory(req.id, {
          mode: "append",
          content: "受保护的已有记忆",
        }),
      );
      const run = accepted();
      const p = preview(run.id);
      if (change === "viewer")
        c.db
          .prepare(
            "UPDATE project_member_roles SET role='viewer' WHERE project_id=? AND user_id=2",
          )
          .run(project.id);
      if (change === "removed")
        c.db
          .prepare(
            "UPDATE project_members SET status='removed' WHERE project_id=? AND user_id=2",
          )
          .run(project.id);
      if (change === "archived")
        c.db
          .prepare("UPDATE projects SET archived_at='2026-12-14' WHERE id=?")
          .run(project.id);
      if (change === "final") {
        c.db
          .prepare("UPDATE requirements SET assignee_user_id=2 WHERE id=?")
          .run(req.id);
        c.db
          .prepare(
            "UPDATE project_member_roles SET role='contributor' WHERE project_id=? AND user_id=2",
          )
          .run(project.id);
        c.db
          .prepare(
            "UPDATE artifact_nodes SET is_final=1 WHERE requirement_id=?",
          )
          .run(req.id);
      }
      expect(() => confirm(run.id, p.operationId)).toThrow();
      expect(() =>
        preview(run.id, { idempotencyKey: "new-preview-2" }),
      ).toThrow();
      expect(other(() => c.artifacts.readMemory(req.id).version)).toBe(
        p.expectedVersion,
      );
    },
  );
});
