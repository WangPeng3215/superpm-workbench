import { describe, openTestDatabase } from "./mysql-legacy-helper.js";
import type Database from "../src/db/database.js";
import { afterEach, beforeEach, expect, it } from "vitest";

import { runAsUser } from "../src/db/scope";
import { ProjectTaskService } from "../src/services/project-tasks";
import { ProjectService } from "../src/services/projects";

describe("project task service", () => {
  let db: Database.Database;
  let tasks: ProjectTaskService;
  let projectId: number;
  const owner = 1;
  const assignee = 2;
  const confirmer = 3;
  const viewer = 4;
  const stranger = 5;
  const admin = 6;
  const as = <T>(userId: number, fn: () => T): T =>
    runAsUser({ userId, isAdmin: false }, fn);

  beforeEach(async () => {
    db = await openTestDatabase(":memory:");

    const user = db.prepare(
      "INSERT INTO users(username,display_name,password_hash,password_salt,created_at,updated_at) VALUES(?,?,'x','x','now','now')",
    );
    for (let id = owner; id <= admin; id++)
      await user.run("actor" + id, "Actor " + id);
    const projects = new ProjectService(db);
    tasks = new ProjectTaskService(db);
    projectId = await as(
      owner,
      async () =>
        (await projects.create({ name: "Task project" }, "project")).project.id,
    );
    for (const [userId, role] of [
      [assignee, "contributor"],
      [confirmer, "contributor"],
      [viewer, "viewer"],
    ]) {
      await db
        .prepare(
          "INSERT INTO project_members(project_id,user_id,joined_at) VALUES (?,?,'now')",
        )
        .run(projectId, userId);
      await db
        .prepare(
          "INSERT INTO project_member_roles(project_id,user_id,role) VALUES (?,?,?)",
        )
        .run(projectId, userId, role);
    }
  });
  afterEach(() => db.close());

  const createInput = {
    type: "development",
    title: "Implement workflow",
    assigneeUserId: assignee,
    confirmerUserId: confirmer,
  };

  it("requires active project roles and returns scoped task capabilities", async () => {
    const task = await as(owner, () => tasks.create(projectId, createInput));
    expect(task).toMatchObject({
      status: "pending",
      previousStatus: null,
      version: 1,
      createdBy: owner,
    });
    expect(task.actions).toMatchObject([
      {
        action: "created",
        actorUserId: owner,
        actorNameSnapshot: "Actor 1",
        changes: {
          title: { after: "Implement workflow" },
          assigneeUserId: { after: assignee },
        },
      },
    ]);
    expect(
      (
        await as(assignee, () =>
          tasks.list(projectId, { assigneeUserId: assignee }),
        )
      ).items[0].capabilities,
    ).toMatchObject({
      canEdit: true,
      canPlan: true,
      actions: expect.arrayContaining(["start", "block"]),
    });
    expect((await as(viewer, () => tasks.get(task.id))).capabilities).toEqual({
      canEdit: false,
      canPlan: false,
      actions: [],
    });
    await expect(() => as(stranger, () => tasks.get(task.id))).rejects.toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
    await expect(() =>
      as(viewer, () => tasks.create(projectId, createInput)),
    ).rejects.toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
    await expect(() =>
      runAsUser({ userId: admin, isAdmin: true }, () =>
        tasks.create(projectId, createInput),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
  });

  it("revokes task write capabilities when an assignee is demoted to viewer", async () => {
    const task = await as(owner, () => tasks.create(projectId, createInput));
    await db
      .prepare(
        "DELETE FROM project_member_roles WHERE project_id=? AND user_id=?",
      )
      .run(projectId, assignee);
    await db
      .prepare(
        "INSERT INTO project_member_roles(project_id,user_id,role) VALUES (?,?,'viewer')",
      )
      .run(projectId, assignee);

    const viewerTask = await as(assignee, () => tasks.get(task.id));
    expect(viewerTask.capabilities).toEqual({
      canEdit: false,
      canPlan: false,
      actions: [],
    });
    await expect(() =>
      as(assignee, () =>
        tasks.update(task.id, { title: "viewer edit", expectedVersion: 1 }),
      ),
    ).rejects.toThrow(
      expect.objectContaining({ code: "FORBIDDEN", status: 403 }),
    );
    await expect(() =>
      as(assignee, () =>
        tasks.action(task.id, { action: "start", expectedVersion: 1 }),
      ),
    ).rejects.toThrow(
      expect.objectContaining({ code: "FORBIDDEN", status: 403 }),
    );
    await expect(() =>
      as(assignee, () => tasks.assertDailyPlanAccess(task.id)),
    ).rejects.toThrow(
      expect.objectContaining({ code: "FORBIDDEN", status: 403 }),
    );
  });

  it("runs a versioned append-only submit, return, resubmit and approve flow", async () => {
    const task = await as(owner, () => tasks.create(projectId, createInput));
    const act = (
      userId: number,
      action: string,
      expectedVersion: number,
      fields: object = {},
    ) =>
      as(userId, () =>
        tasks.action(task.id, { action, expectedVersion, ...fields }),
      );
    expect(
      await act(assignee, "block", 1, { reason: "Waiting for access" }),
    ).toMatchObject({
      status: "blocked",
      previousStatus: "pending",
      version: 2,
    });
    expect(await act(assignee, "resume", 2)).toMatchObject({
      status: "pending",
      previousStatus: null,
      version: 3,
    });
    expect((await act(assignee, "start", 3)).status).toBe("in_progress");
    await expect(() => act(assignee, "submit", 4)).rejects.toThrow();
    expect(
      (await act(assignee, "submit", 4, { summary: "Initial" })).status,
    ).toBe("pending_confirmation");
    await expect(() => act(owner, "approve", 5)).rejects.toThrow(
      expect.objectContaining({ status: 403 }),
    );
    expect(
      (await act(confirmer, "return", 5, { reason: "Add test evidence" }))
        .status,
    ).toBe("in_progress");
    expect(
      (await act(assignee, "submit", 6, { summary: "Revised" })).status,
    ).toBe("pending_confirmation");
    expect((await act(confirmer, "approve", 7)).status).toBe("completed");
    const reopened = await act(owner, "reopen", 8, {
      reason: "Requirements changed",
    });
    expect(reopened).toMatchObject({ status: "in_progress", version: 9 });
    expect(reopened.submissions).toMatchObject([
      {
        summary: "Initial",
        review: {
          result: "returned",
          reason: "Add test evidence",
          reviewerUserId: confirmer,
        },
      },
      {
        summary: "Revised",
        review: { result: "approved", reviewerUserId: confirmer },
      },
    ]);
    expect(
      reopened.actions.map((item: { action: string }) => item.action),
    ).toEqual([
      "created",
      "block",
      "resume",
      "start",
      "submit",
      "return",
      "submit",
      "approve",
      "reopen",
    ]);
  });

  it("rejects stale ordinary edits and replays an idempotent command only while authorized", async () => {
    const task = await as(owner, () =>
      tasks.create(projectId, createInput, "create-task"),
    );
    expect(
      (
        await as(owner, () =>
          tasks.create(projectId, createInput, "create-task"),
        )
      ).id,
    ).toBe(task.id);
    await expect(() =>
      as(owner, () => tasks.update(task.id, { title: "No version" })),
    ).rejects.toThrow(expect.objectContaining({ status: 428 }));
    const renamed = await as(owner, () =>
      tasks.update(task.id, { title: "New title", expectedVersion: 1 }),
    );
    expect(renamed).toMatchObject({ title: "New title", version: 2 });
    expect(renamed.actions).toMatchObject([
      { action: "created", actorNameSnapshot: "Actor 1" },
      {
        action: "edit",
        actorNameSnapshot: "Actor 1",
        changes: {
          title: { before: "Implement workflow", after: "New title" },
        },
      },
    ]);
    await expect(() =>
      as(owner, () =>
        tasks.update(task.id, { title: "Stale title", expectedVersion: 1 }),
      ),
    ).rejects.toThrow(
      expect.objectContaining({
        status: 409,
        details: { current: expect.objectContaining({ title: "New title" }) },
      }),
    );
    const command = { action: "start", expectedVersion: 2 };
    expect(
      (await as(assignee, () => tasks.action(task.id, command, "start-task")))
        .status,
    ).toBe("in_progress");
    expect(
      (await as(assignee, () => tasks.action(task.id, command, "start-task")))
        .version,
    ).toBe(3);
    await expect(() =>
      as(assignee, () =>
        tasks.action(
          task.id,
          { ...command, expectedVersion: 99 },
          "start-task",
        ),
      ),
    ).rejects.toThrow(
      expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }),
    );
    await db
      .prepare(
        "UPDATE project_members SET status='removed' WHERE project_id=? AND user_id=?",
      )
      .run(projectId, assignee);
    await expect(() =>
      as(assignee, () => tasks.action(task.id, command, "start-task")),
    ).rejects.toThrow(expect.objectContaining({ status: 404 }));
  });

  it("only accepts evidence from the linked requirement or safe external URLs", async () => {
    const insertRequirement = async (name: string) =>
      Number(
        (
          await db
            .prepare(
              "INSERT INTO requirements(requirement_no,name,type,priority,description,status,current_stage,proposed_at,created_at,updated_at,user_id,project_id) VALUES(?,?,'feature','P2','','not_started','analysis','2026-11-20','now','now',?,?)",
            )
            .run(name, name, owner, projectId)
        ).lastInsertRowid,
      );
    const requirementId = await insertRequirement("REQ-0001");
    const otherRequirement = await insertRequirement("REQ-0002");
    const insertFile = async (id: number) =>
      Number(
        (
          await db
            .prepare(
              "INSERT INTO artifact_nodes(requirement_id,node_type,name,relative_path,indexed_at,status,created_at,updated_at) VALUES(?,'file','proof.md','proof.md','now','normal','now','now')",
            )
            .run(id)
        ).lastInsertRowid,
      );
    const evidenceId = await insertFile(requirementId);
    const foreignEvidenceId = await insertFile(otherRequirement);
    const task = await as(owner, () =>
      tasks.create(projectId, { ...createInput, requirementId }),
    );
    await as(assignee, () =>
      tasks.action(task.id, { action: "start", expectedVersion: 1 }),
    );
    await expect(() =>
      as(assignee, () =>
        tasks.action(task.id, {
          action: "submit",
          expectedVersion: 2,
          evidence: [{ kind: "artifact_node", id: foreignEvidenceId }],
        }),
      ),
    ).rejects.toThrow(expect.objectContaining({ status: 400 }));
    await expect(() =>
      as(assignee, () =>
        tasks.action(task.id, {
          action: "submit",
          expectedVersion: 2,
          evidence: [{ kind: "external_link", url: "javascript:alert(1)" }],
        }),
      ),
    ).rejects.toThrow();
    const submitted = await as(assignee, () =>
      tasks.action(task.id, {
        action: "submit",
        expectedVersion: 2,
        evidence: [{ kind: "artifact_node", id: evidenceId }],
      }),
    );
    expect(submitted.submissions[0].evidence).toMatchObject([
      { kind: "artifact_node", id: evidenceId },
    ]);
  });

  it("keeps the linked requirement fixed after the first submission", async () => {
    const insertRequirement = async (name: string) =>
      Number(
        (
          await db
            .prepare(
              "INSERT INTO requirements(requirement_no,name,type,priority,description,status,current_stage,proposed_at,created_at,updated_at,user_id,project_id) VALUES(?,?,'feature','P2','','not_started','analysis','2026-11-20','now','now',?,?)",
            )
            .run(name, name, owner, projectId)
        ).lastInsertRowid,
      );
    const firstRequirement = await insertRequirement("REQ-0001");
    const secondRequirement = await insertRequirement("REQ-0002");
    const task = await as(owner, () =>
      tasks.create(projectId, {
        ...createInput,
        requirementId: firstRequirement,
      }),
    );
    await as(assignee, () =>
      tasks.action(task.id, { action: "start", expectedVersion: 1 }),
    );
    await as(assignee, () =>
      tasks.action(task.id, {
        action: "submit",
        expectedVersion: 2,
        summary: "Submitted against original requirement",
      }),
    );

    await expect(() =>
      as(owner, () =>
        tasks.update(task.id, {
          requirementId: secondRequirement,
          expectedVersion: 3,
        }),
      ),
    ).rejects.toThrow(
      expect.objectContaining({ code: "INVALID_TRANSITION", status: 409 }),
    );
  });
});
