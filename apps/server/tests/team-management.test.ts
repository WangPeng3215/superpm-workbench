import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scryptSync } from "node:crypto";
import { runAsUser } from "../src/db/scope.js";
import type { SqlDatabase } from "../src/db/database.js";
import { TeamManagementService } from "../src/services/team-management.js";
import { DeliveryService } from "../src/services/deliveries.js";
import { ProjectService } from "../src/services/projects.js";
import {
  teamUserCreateSchema,
  teamUserStatusSchema,
} from "../../../packages/shared/src/team.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";

describe("team administration contracts", () => {
  it("rejects attempts to grant system administrator through account creation", async () => {
    expect(
      teamUserCreateSchema.safeParse({
        username: "teammate",
        password: "secret123",
        isAdmin: true,
      }).success,
    ).toBe(false);
  });

  it("requires versions and a reason for emergency account suspension", async () => {
    expect(teamUserStatusSchema.safeParse({ status: "disabled" }).success).toBe(
      false,
    );
    expect(
      teamUserStatusSchema.safeParse({
        status: "disabled",
        expectedVersion: 1,
        reason: "紧急冻结",
      }).success,
    ).toBe(true);
  });
});

describe.skipIf(!mysqlTestEnabled)("team management on real MySQL", () => {
  let db: SqlDatabase;
  let service: TeamManagementService;
  let adminId: number;
  const now = "2026-11-21T10:00:00.000Z";
  const as = <T>(userId: number, action: () => T) =>
    runAsUser({ userId, isAdmin: userId === adminId }, action);
  const admin = <T>(action: () => T) => as(adminId, action);
  async function seed(username: string, isAdmin = false) {
    const result = await db
      .prepare(
        "INSERT INTO users(username,display_name,password_hash,password_salt,status,is_admin,created_at,updated_at) VALUES (?,?,?,?,'active',?,?,?)",
      )
      .run(username, username, "unused", "unused", isAdmin ? 1 : 0, now, now);
    return result.lastInsertRowid;
  }
  async function account(
    username: string,
    teamRole: "member" | "team_admin" = "member",
  ) {
    return admin(() =>
      service.createUser({ username, password: "secret123", teamRole }),
    );
  }
  async function project(fromId: number, toId: number) {
    const result = await db
      .prepare(
        "INSERT INTO projects(project_no,name,owner_user_id,product_owner_user_id,created_by,created_at,updated_at) VALUES ('PRJ-0001','项目正文不可见',?,?,?,?,?)",
      )
      .run(fromId, fromId, fromId, now, now);
    const projectId = result.lastInsertRowid;
    for (const [id, roles] of [
      [fromId, ["owner", "product_owner"]],
      [toId, ["contributor"]],
    ] as const) {
      await db
        .prepare(
          "INSERT INTO project_members(project_id,user_id,status,joined_at) VALUES (?,?,'active',?)",
        )
        .run(projectId, id, now);
      for (const role of roles)
        await db
          .prepare(
            "INSERT INTO project_member_roles(project_id,user_id,role) VALUES (?,?,?)",
          )
          .run(projectId, id, role);
    }
    const requirement = await db
      .prepare(
        "INSERT INTO requirements(requirement_no,name,type,priority,description,status,current_stage,proposed_at,created_at,updated_at,user_id,project_id,assignee_user_id,developer_user_id) VALUES ('REQ-0001','私密需求标题','feature','medium','私密需求正文','in_progress','requirement','2026-11-21',?,?,?,?,?,?)",
      )
      .run(now, now, fromId, projectId, fromId, fromId);
    const task = await db
      .prepare(
        "INSERT INTO project_tasks(project_id,title,description,type,assignee_user_id,confirmer_user_id,status,created_by,created_at,updated_at) VALUES (?,'私密任务标题','私密任务正文','other',?,?,'pending',?,?,?)",
      )
      .run(projectId, fromId, fromId, fromId, now, now);
    return {
      projectId,
      requirementId: requirement.lastInsertRowid,
      taskId: task.lastInsertRowid,
    };
  }
  async function delivery(
    projectId: number,
    ownerId: number,
    status = "awaiting_acceptance",
  ) {
    const result = await db
      .prepare(
        "INSERT INTO deliveries(project_id,name,status,version,acceptance_owner_user_id,created_by,created_at,updated_at) VALUES (?,'私密交付正文',?,3,?,?,?,?)",
      )
      .run(projectId, status, ownerId, ownerId, now, now);
    return result.lastInsertRowid;
  }
  async function pendingAcceptance(
    projectId: number,
    requirementId: number,
    ownerId: number,
  ) {
    const deliveryId = await delivery(projectId, ownerId);
    const scope = await db
      .prepare(
        "INSERT INTO delivery_scope_versions(delivery_id,scope_version,confirmed_by,confirmed_at) VALUES (?,1,?,?)",
      )
      .run(deliveryId, ownerId, now);
    const scopeVersionId = scope.lastInsertRowid;
    const item = await db
      .prepare(
        "INSERT INTO delivery_scope_items(scope_version_id,requirement_id,requirement_no,requirement_name,requirement_version) VALUES (?,?,'REQ-0001','私密验收范围',1)",
      )
      .run(scopeVersionId, requirementId);
    await db
      .prepare("UPDATE deliveries SET current_scope_version_id=? WHERE id=?")
      .run(scopeVersionId, deliveryId);
    const round = await db
      .prepare(
        "INSERT INTO delivery_acceptance_rounds(delivery_id,scope_version_id,round_no,delivery_version,status,submitted_by,submitted_at) VALUES (?,?,1,3,'pending',?,?)",
      )
      .run(deliveryId, scopeVersionId, ownerId, now);
    return {
      deliveryId,
      scopeVersionId,
      scopeItemId: item.lastInsertRowid,
      roundId: round.lastInsertRowid,
    };
  }
  beforeEach(async () => {
    db = await createMysqlTestDatabase();
    adminId = await seed("admin", true);
    service = new TeamManagementService(db);
    await service.initialize();
  }, 30000);
  afterEach(async () => {
    if (db) await db.close();
  }, 30000);

  it("creates hashed accounts without leaking credentials or creating a login session", async () => {
    const user = await account("alice");
    expect(user).toMatchObject({
      username: "alice",
      teamRole: "member",
      isAdmin: false,
      mustChangePassword: true,
      version: 1,
    });
    expect(JSON.stringify(user)).not.toMatch(
      /secret123|passwordHash|token|password_salt/,
    );
    const stored = await db
      .prepare("SELECT password_hash,password_salt FROM users WHERE id=?")
      .get<{ password_hash: string; password_salt: string }>(user.id);
    expect(stored!.password_hash).toBe(
      scryptSync("secret123", stored!.password_salt, 64).toString("hex"),
    );
    const sessions = await db
      .prepare("SELECT count(*) AS n FROM auth_sessions WHERE user_id=?")
      .get<{ n: number }>(user.id);
    expect(sessions!.n).toBe(0);
    const audit = await admin(() => service.audit({ targetUserId: user.id }));
    expect(audit.items[0]).toMatchObject({
      action: "user_created",
      targetUserId: user.id,
    });
    expect(JSON.stringify(audit)).not.toContain("secret123");
  });
  it("rejects ordinary members managing accounts but allows their own permission explanation", async () => {
    const user = await account("alice");
    await expect(
      as(user.id, () => service.listUsers({})),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    const preview = await as(user.id, () => service.permissions());
    expect(preview.management.canManageUsers).toBe(false);
    await expect(
      as(user.id, () => service.permissions(adminId)),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("uses strict input and optimistic versions for profile and role updates", async () => {
    const user = await account("alice");
    const changed = await admin(() =>
      service.updateUser(user.id, {
        displayName: "新名称",
        expectedVersion: user.version,
      }),
    );
    expect(changed).toMatchObject({ displayName: "新名称", version: 2 });
    await expect(
      admin(() =>
        service.changeRole(user.id, {
          teamRole: "team_admin",
          expectedVersion: 1,
          reason: "授权",
        }),
      ),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    const role = await admin(() =>
      service.changeRole(user.id, {
        teamRole: "team_admin",
        expectedVersion: 2,
        reason: "授权",
      }),
    );
    expect(role.teamRole).toBe("team_admin");
    const row = await db
      .prepare("SELECT auth_version FROM users WHERE id=?")
      .get<{ auth_version: number }>(user.id);
    expect(row!.auth_version).toBe(2);
    await expect(
      admin(() =>
        service.changeStatus(user.id, { status: "disabled", reason: "冻结" }),
      ),
    ).rejects.toMatchObject({ code: "VERSION_REQUIRED", status: 428 });
  });
  it("protects the final system administrator and prevents team admins from managing system admins", async () => {
    const teammate = await account("manager", "team_admin");
    await expect(
      as(teammate.id, () =>
        service.changeStatus(adminId, {
          status: "disabled",
          expectedVersion: 1,
          reason: "冻结",
        }),
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      admin(() =>
        service.changeStatus(adminId, {
          status: "disabled",
          expectedVersion: 1,
          reason: "冻结",
        }),
      ),
    ).rejects.toMatchObject({ code: "LAST_SYSTEM_ADMIN", status: 409 });
    const current = await admin(() => service.getUser(adminId));
    await admin(() =>
      service.changeRole(adminId, {
        teamRole: "member",
        expectedVersion: current.version,
        reason: "由团队管理员负责",
      }),
    );
    await expect(
      as(teammate.id, () =>
        service.changeRole(teammate.id, {
          teamRole: "member",
          expectedVersion: teammate.version,
          reason: "撤回",
        }),
      ),
    ).rejects.toMatchObject({ code: "LAST_TEAM_ADMIN", status: 409 });
  });
  it("emergency suspension revokes the sole project owner's access without deleting responsibility history", async () => {
    const source = await account("source");
    const target = await account("target");
    const ids = await project(source.id, target.id);
    const disabled = await admin(() =>
      service.changeStatus(source.id, {
        status: "disabled",
        expectedVersion: source.version,
        reason: "紧急冻结",
      }),
    );
    expect(disabled.status).toBe("disabled");
    expect(
      (await db
        .prepare("SELECT owner_user_id FROM projects WHERE id=?")
        .get<{ owner_user_id: number }>(ids.projectId))!.owner_user_id,
    ).toBe(source.id);
    expect(
      (await db
        .prepare("SELECT auth_version FROM users WHERE id=?")
        .get<{ auth_version: number }>(source.id))!.auth_version,
    ).toBe(2);
    await admin(() =>
      service.changeStatus(source.id, {
        status: "active",
        expectedVersion: disabled.version,
        reason: "恢复",
      }),
    );
    expect(
      (await db
        .prepare("SELECT auth_version FROM users WHERE id=?")
        .get<{ auth_version: number }>(source.id))!.auth_version,
    ).toBe(3);
  });
  it("resets passwords and revokes every session without logging the new password", async () => {
    const user = await account("alice");
    const reset = await admin(() =>
      service.resetPassword(user.id, {
        password: "new-secret123",
        expectedVersion: 1,
        reason: "遗失口令",
      }),
    );
    expect(reset.mustChangePassword).toBe(true);
    const revoked = await admin(() =>
      service.revokeSessions(user.id, {
        expectedVersion: reset.version,
        reason: "撤销访问",
      }),
    );
    expect(revoked.version).toBe(3);
    const row = await db
      .prepare(
        "SELECT auth_version,password_salt,password_hash FROM users WHERE id=?",
      )
      .get<{
        auth_version: number;
        password_hash: string;
        password_salt: string;
      }>(user.id);
    expect(row!.auth_version).toBe(3);
    expect(row!.password_hash).toBe(
      scryptSync("new-secret123", row!.password_salt, 64).toString("hex"),
    );
    expect(JSON.stringify(await admin(() => service.audit({})))).not.toContain(
      "new-secret123",
    );
  });
  it("exposes only responsibility identifiers and transfers every unfinished responsibility atomically", async () => {
    const source = await account("source");
    const target = await account("target");
    const ids = await project(source.id, target.id);
    await admin(() =>
      service.changeStatus(source.id, {
        status: "disabled",
        expectedVersion: 1,
        reason: "紧急冻结",
      }),
    );
    const preview = await admin(() => service.impact(source.id));
    expect(preview.projects[0].responsibilities).toHaveLength(6);
    expect(JSON.stringify(preview)).not.toMatch(/项目正文|私密需求|私密任务/);
    const result = await admin(() =>
      service.transferResponsibilities(ids.projectId, {
        fromUserId: source.id,
        toUserId: target.id,
        expectedVersion: 1,
        reason: "离职交接",
      }),
    );
    expect(result.transferred).toHaveLength(6);
    expect(result.version).toBe(2);
    expect(
      await db
        .prepare(
          "SELECT owner_user_id,product_owner_user_id FROM projects WHERE id=?",
        )
        .get(ids.projectId),
    ).toMatchObject({
      owner_user_id: target.id,
      product_owner_user_id: target.id,
    });
    expect(
      await db
        .prepare(
          "SELECT assignee_user_id,developer_user_id,user_id FROM requirements WHERE id=?",
        )
        .get(ids.requirementId),
    ).toMatchObject({
      assignee_user_id: target.id,
      developer_user_id: target.id,
      user_id: source.id,
    });
    expect(
      await db
        .prepare(
          "SELECT assignee_user_id,confirmer_user_id,created_by FROM project_tasks WHERE id=?",
        )
        .get(ids.taskId),
    ).toMatchObject({
      assignee_user_id: target.id,
      confirmer_user_id: target.id,
      created_by: source.id,
    });
    expect(
      (await db
        .prepare(
          "SELECT count(*) AS n FROM project_members WHERE project_id=? AND user_id=?",
        )
        .get<{ n: number }>(ids.projectId, adminId))!.n,
    ).toBe(0);
    expect(
      await db
        .prepare(
          "SELECT role FROM project_member_roles WHERE project_id=? AND user_id=?",
        )
        .all(ids.projectId, source.id),
    ).toEqual([{ role: "viewer" }]);
    expect(
      (await admin(() => service.impact(source.id))).projects,
    ).toHaveLength(0);
    const audit = await admin(() =>
      service.audit({ action: "responsibilities_transferred" }),
    );
    expect(audit.items).toHaveLength(1);
  });
  it("rejects nonmember and viewer receivers and stale transfers without partial changes", async () => {
    const source = await account("source");
    const target = await account("target");
    const outsider = await account("outsider");
    const ids = await project(source.id, target.id);
    const transfer = (toUserId: number, expectedVersion = 1) =>
      admin(() =>
        service.transferResponsibilities(ids.projectId, {
          fromUserId: source.id,
          toUserId,
          expectedVersion,
          reason: "交接",
        }),
      );
    await expect(transfer(outsider.id)).rejects.toMatchObject({
      code: "INVALID_TRANSFER_TARGET",
      status: 409,
    });
    await db
      .prepare(
        "UPDATE project_member_roles SET role='viewer' WHERE project_id=? AND user_id=?",
      )
      .run(ids.projectId, target.id);
    await expect(transfer(target.id)).rejects.toMatchObject({
      code: "INVALID_TRANSFER_TARGET",
    });
    await db
      .prepare(
        "UPDATE project_member_roles SET role='contributor' WHERE project_id=? AND user_id=?",
      )
      .run(ids.projectId, target.id);
    await expect(transfer(target.id, 2)).rejects.toMatchObject({
      code: "VERSION_CONFLICT",
    });
    expect(
      await db
        .prepare("SELECT assignee_user_id,version FROM requirements WHERE id=?")
        .get(ids.requirementId),
    ).toMatchObject({ assignee_user_id: source.id, version: 1 });
    expect(
      (
        await admin(() =>
          service.audit({ action: "responsibilities_transferred" }),
        )
      ).items,
    ).toHaveLength(0);
  });
  it("hands pending delivery acceptance to the new project lead after emergency suspension", async () => {
    const source = await account("source");
    const target = await account("target");
    const ids = await project(source.id, target.id);
    const acceptance = await pendingAcceptance(
      ids.projectId,
      ids.requirementId,
      source.id,
    );
    const acceptedId = await delivery(ids.projectId, source.id, "accepted");
    const cancelledId = await delivery(ids.projectId, source.id, "cancelled");
    await admin(() =>
      service.changeStatus(source.id, {
        status: "disabled",
        expectedVersion: source.version,
        reason: "紧急冻结",
      }),
    );
    const preview = await admin(() => service.impact(source.id));
    expect(preview.projects[0].responsibilities).toContainEqual({
      type: "delivery_acceptance_owner",
      id: acceptance.deliveryId,
      version: 3,
    });
    expect(preview.projects[0].responsibilities).toHaveLength(7);
    expect(preview.projects[0].candidates.map((item) => item.userId)).toContain(
      target.id,
    );
    expect(JSON.stringify(preview)).not.toMatch(/私密交付|私密验收/);
    const result = await admin(() =>
      service.transferResponsibilities(ids.projectId, {
        fromUserId: source.id,
        toUserId: target.id,
        expectedVersion: 1,
        reason: "离职交接",
      }),
    );
    expect(result.transferred).toContainEqual({
      type: "delivery_acceptance_owner",
      id: acceptance.deliveryId,
      version: 3,
    });
    expect(
      await db
        .prepare(
          "SELECT acceptance_owner_user_id,version,created_by FROM deliveries WHERE id=?",
        )
        .get(acceptance.deliveryId),
    ).toEqual({
      acceptance_owner_user_id: target.id,
      version: 4,
      created_by: source.id,
    });
    for (const id of [acceptedId, cancelledId])
      expect(
        await db
          .prepare(
            "SELECT acceptance_owner_user_id,version FROM deliveries WHERE id=?",
          )
          .get(id),
      ).toEqual({ acceptance_owner_user_id: source.id, version: 3 });
    expect(
      await db
        .prepare(
          "SELECT status,delivery_version,submitted_by FROM delivery_acceptance_rounds WHERE id=?",
        )
        .get(acceptance.roundId),
    ).toEqual({
      status: "pending",
      delivery_version: 3,
      submitted_by: source.id,
    });
    const overview = await as(target.id, () =>
      new ProjectService(db).overview(ids.projectId),
    );
    expect(overview.myActions.items).toContainEqual(
      expect.objectContaining({
        id: acceptance.deliveryId,
        kind: "delivery",
        action: "accept",
      }),
    );
    const completed = await as(target.id, () =>
      new DeliveryService(db).recordAcceptanceResults(acceptance.roundId, {
        expectedVersion: 4,
        scopeVersionId: acceptance.scopeVersionId,
        results: [{ scopeItemId: acceptance.scopeItemId, result: "passed" }],
      }),
    );
    expect(completed.status).toBe("passed");
    expect(
      await db
        .prepare(
          "SELECT completed_by,submitted_by,delivery_version FROM delivery_acceptance_rounds WHERE id=?",
        )
        .get(acceptance.roundId),
    ).toEqual({
      completed_by: target.id,
      submitted_by: source.id,
      delivery_version: 3,
    });
    const event = await db
      .prepare(
        "SELECT payload FROM project_events WHERE project_id=? AND action='responsibilities_transferred'",
      )
      .get<{ payload: string }>(ids.projectId);
    expect(JSON.parse(event!.payload).transferred).toEqual(result.transferred);
    const audit = await admin(() =>
      service.audit({ action: "responsibilities_transferred" }),
    );
    expect(audit.items[0].payload.transferred).toEqual(result.transferred);
  });
  it("requires an owner or product owner to receive delivery-only responsibility", async () => {
    const source = await account("source");
    const target = await account("target");
    const contributor = await account("contributor");
    const ids = await project(source.id, target.id);
    const deliveryId = await delivery(ids.projectId, source.id, "active");
    await db
      .prepare(
        "UPDATE projects SET owner_user_id=?,product_owner_user_id=? WHERE id=?",
      )
      .run(target.id, target.id, ids.projectId);
    await db
      .prepare(
        "DELETE FROM project_member_roles WHERE project_id=? AND user_id=?",
      )
      .run(ids.projectId, source.id);
    await db
      .prepare(
        "INSERT INTO project_member_roles(project_id,user_id,role) VALUES (?,?,'contributor'),(?,?,'owner')",
      )
      .run(ids.projectId, source.id, ids.projectId, target.id);
    await db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,status,joined_at) VALUES (?,?,'active',?)",
      )
      .run(ids.projectId, contributor.id, now);
    await db
      .prepare(
        "INSERT INTO project_member_roles(project_id,user_id,role) VALUES (?,?,'contributor')",
      )
      .run(ids.projectId, contributor.id);
    await db
      .prepare(
        "UPDATE requirements SET assignee_user_id=?,developer_user_id=? WHERE id=?",
      )
      .run(target.id, target.id, ids.requirementId);
    await db
      .prepare(
        "UPDATE project_tasks SET assignee_user_id=?,confirmer_user_id=? WHERE id=?",
      )
      .run(target.id, target.id, ids.taskId);
    const preview = await admin(() => service.impact(source.id));
    expect(preview.projects[0].responsibilities).toEqual([
      { type: "delivery_acceptance_owner", id: deliveryId, version: 3 },
    ]);
    expect(preview.projects[0].candidates.map((item) => item.userId)).toEqual([
      target.id,
    ]);
    await expect(
      admin(() =>
        service.transferResponsibilities(ids.projectId, {
          fromUserId: source.id,
          toUserId: contributor.id,
          expectedVersion: 1,
          reason: "交接",
        }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_TRANSFER_TARGET", status: 409 });
    expect(
      await db
        .prepare(
          "SELECT acceptance_owner_user_id,version FROM deliveries WHERE id=?",
        )
        .get(deliveryId),
    ).toEqual({ acceptance_owner_user_id: source.id, version: 3 });
    const result = await admin(() =>
      service.transferResponsibilities(ids.projectId, {
        fromUserId: source.id,
        toUserId: target.id,
        expectedVersion: 1,
        reason: "交接",
      }),
    );
    expect(result.transferred).toEqual(preview.projects[0].responsibilities);
    expect((await admin(() => service.impact(source.id))).projects).toEqual([]);
  });
  it("rolls delivery handoff and project role changes back when audit writing fails", async () => {
    const source = await account("source");
    const target = await account("target");
    const ids = await project(source.id, target.id);
    const deliveryId = await delivery(ids.projectId, source.id, "planning");
    await db.exec(
      "CREATE TRIGGER team_test_handoff_audit_failure BEFORE INSERT ON team_admin_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='audit blocked'",
    );
    await expect(
      admin(() =>
        service.transferResponsibilities(ids.projectId, {
          fromUserId: source.id,
          toUserId: target.id,
          expectedVersion: 1,
          reason: "交接",
        }),
      ),
    ).rejects.toThrow("audit blocked");
    expect(
      await db
        .prepare(
          "SELECT acceptance_owner_user_id,version FROM deliveries WHERE id=?",
        )
        .get(deliveryId),
    ).toEqual({ acceptance_owner_user_id: source.id, version: 3 });
    expect(
      await db
        .prepare(
          "SELECT owner_user_id,product_owner_user_id,version FROM projects WHERE id=?",
        )
        .get(ids.projectId),
    ).toEqual({
      owner_user_id: source.id,
      product_owner_user_id: source.id,
      version: 1,
    });
    expect(
      await db
        .prepare(
          "SELECT role FROM project_member_roles WHERE project_id=? AND user_id=? ORDER BY role",
        )
        .all(ids.projectId, target.id),
    ).toEqual([{ role: "contributor" }]);
    expect(
      await db
        .prepare(
          "SELECT id FROM project_events WHERE project_id=? AND action='responsibilities_transferred'",
        )
        .all(ids.projectId),
    ).toEqual([]);
  });
  it("keeps a former lead operable until delivery acceptance responsibility has been handed off", async () => {
    const source = await account("source");
    const target = await account("target");
    const ids = await project(source.id, target.id);
    const deliveryId = await delivery(ids.projectId, source.id, "active");
    await db
      .prepare(
        "UPDATE requirements SET assignee_user_id=?,developer_user_id=? WHERE id=?",
      )
      .run(target.id, target.id, ids.requirementId);
    await db
      .prepare(
        "UPDATE project_tasks SET assignee_user_id=?,confirmer_user_id=? WHERE id=?",
      )
      .run(target.id, target.id, ids.taskId);
    const projects = new ProjectService(db);
    const membership = await as(source.id, () =>
      projects.writeMember(ids.projectId, {
        userId: target.id,
        roles: ["owner", "product_owner"],
        expectedVersion: 1,
      }),
    );
    const leads = await as(source.id, () =>
      projects.leads(ids.projectId, {
        ownerUserId: target.id,
        productOwnerUserId: target.id,
        expectedVersion: membership.project.version,
      }),
    );
    await expect(
      as(target.id, () =>
        projects.removeMember(ids.projectId, source.id, {
          expectedVersion: leads.project.version,
        }),
      ),
    ).rejects.toMatchObject({
      code: "RESPONSIBILITY_TRANSFER_REQUIRED",
      details: {
        obligations: [{ type: "delivery_acceptance_owner", id: deliveryId }],
      },
    });
    await expect(
      as(target.id, () =>
        projects.writeMember(ids.projectId, {
          userId: source.id,
          roles: ["viewer"],
          expectedVersion: leads.project.version,
        }),
      ),
    ).rejects.toMatchObject({ code: "RESPONSIBILITY_TRANSFER_REQUIRED" });
    expect(
      await db
        .prepare(
          "SELECT acceptance_owner_user_id,version FROM deliveries WHERE id=?",
        )
        .get(deliveryId),
    ).toEqual({ acceptance_owner_user_id: source.id, version: 3 });
    const handoff = await admin(() =>
      service.transferResponsibilities(ids.projectId, {
        fromUserId: source.id,
        toUserId: target.id,
        expectedVersion: leads.project.version,
        reason: "完成遗留验收交接",
      }),
    );
    await as(target.id, () =>
      projects.removeMember(ids.projectId, source.id, {
        expectedVersion: handoff.version,
      }),
    );
    expect(
      await db
        .prepare(
          "SELECT status FROM project_members WHERE project_id=? AND user_id=?",
        )
        .get(ids.projectId, source.id),
    ).toEqual({ status: "removed" });
    expect(
      await db
        .prepare(
          "SELECT acceptance_owner_user_id,version FROM deliveries WHERE id=?",
        )
        .get(deliveryId),
    ).toEqual({ acceptance_owner_user_id: target.id, version: 4 });
  });
  it("rolls account creation back when its audit cannot be written", async () => {
    await db.exec(
      "CREATE TRIGGER team_test_audit_failure BEFORE INSERT ON team_admin_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='audit blocked'",
    );
    await expect(account("rollback")).rejects.toThrow("audit blocked");
    const row = await db
      .prepare("SELECT id FROM users WHERE username='rollback'")
      .get();
    expect(row).toBeUndefined();
  });

  it("serializes concurrent attempts to disable the final system administrators", async () => {
    const secondId = await seed("secondadmin", true);
    await service.initialize();
    const attempts = await Promise.allSettled([
      admin(() =>
        service.changeStatus(adminId, {
          status: "disabled",
          expectedVersion: 1,
          reason: "并发冻结",
        }),
      ),
      as(secondId, () =>
        service.changeStatus(secondId, {
          status: "disabled",
          expectedVersion: 1,
          reason: "并发冻结",
        }),
      ),
    ]);
    expect(
      attempts.filter((attempt) => attempt.status === "fulfilled"),
    ).toHaveLength(1);
    const failure = attempts.find(
      (attempt) => attempt.status === "rejected",
    ) as PromiseRejectedResult;
    expect(failure.reason).toMatchObject({ code: "LAST_SYSTEM_ADMIN" });
    expect(
      (await db
        .prepare(
          "SELECT count(*) AS n FROM users WHERE status='active' AND is_admin=1",
        )
        .get<{ n: number }>())!.n,
    ).toBe(1);
  });

  it("serializes final team-admin demotions and lets a system administrator restore administration", async () => {
    const first = await account("managerone", "team_admin");
    const second = await account("managertwo", "team_admin");
    await admin(() =>
      service.changeRole(adminId, {
        teamRole: "member",
        expectedVersion: 1,
        reason: "团队自治",
      }),
    );
    const attempts = await Promise.allSettled([
      as(first.id, () =>
        service.changeRole(first.id, {
          teamRole: "member",
          expectedVersion: 1,
          reason: "并发撤回",
        }),
      ),
      as(second.id, () =>
        service.changeRole(second.id, {
          teamRole: "member",
          expectedVersion: 1,
          reason: "并发撤回",
        }),
      ),
    ]);
    expect(
      attempts.filter((attempt) => attempt.status === "fulfilled"),
    ).toHaveLength(1);
    const failure = attempts.find(
      (attempt) => attempt.status === "rejected",
    ) as PromiseRejectedResult;
    expect(failure.reason).toMatchObject({ code: "LAST_TEAM_ADMIN" });
    const last = (await admin(() => service.listUsers({}))).items.find(
      (user) => user.teamRole === "team_admin",
    )!;
    const frozen = await admin(() =>
      service.changeStatus(last.id, {
        status: "disabled",
        expectedVersion: last.version,
        reason: "管理员安全恢复",
      }),
    );
    const restored = await admin(() =>
      service.changeStatus(last.id, {
        status: "active",
        expectedVersion: frozen.version,
        reason: "确认身份后恢复",
      }),
    );
    expect(restored).toMatchObject({
      status: "active",
      teamRole: "team_admin",
    });
    expect(
      (await as(restored.id, () => service.permissions())).management
        .canManageUsers,
    ).toBe(true);
  });
});
