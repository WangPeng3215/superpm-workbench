import { randomBytes, scryptSync } from "node:crypto";
import type { SqlDatabase } from "../db/database.js";
import { currentUserScope } from "../db/scope.js";
import { isUntrustedToolContext } from "./access-context.js";
import { DomainError } from "./domain-error.js";
import { capabilitiesFor } from "./project-access.js";
import type { ProjectRole } from "@superpm/shared";
import {
  teamUpdateSchema,
  teamUserListSchema,
  teamUserCreateSchema,
  teamUserUpdateSchema,
  teamUserRoleSchema,
  teamUserStatusSchema,
  teamPasswordResetSchema,
  teamSessionRevokeSchema,
  teamTransferSchema,
  teamAuditListSchema,
  type TeamInfo,
  type TeamUser,
  type TeamRole,
  type TeamRoleDefinition,
  type TeamUserListResult,
  type TeamPermissionPreview,
  type TeamUserImpact,
  type TeamProjectImpact,
  type TeamResponsibility,
  type TeamTransferCandidate,
  type TeamTransferResult,
  type TeamAuditEntry,
  type TeamAuditListResult,
} from "../../../../packages/shared/src/team.js";

const TEAM_ID = 1;
interface UserRow {
  id: number;
  username: string;
  display_name: string;
  status: "active" | "disabled";
  is_admin: number;
  must_change_password: number;
  version: number;
  auth_version: number;
  created_at: string;
  updated_at: string;
  role: TeamRole;
  joined_at: string;
}
interface Actor extends UserRow {
  isAdmin: boolean;
  canManage: boolean;
}
interface ProjectRow {
  id: number;
  project_no: string;
  owner_user_id: number;
  product_owner_user_id: number;
  version: number;
  status: string;
  archived_at: string | null;
}
interface ResponsibilityRow {
  id: number;
  version: number;
  assignee_user_id: number | null;
  developer_user_id: number | null;
}
interface TaskRow {
  id: number;
  version: number;
  assignee_user_id: number;
  confirmer_user_id: number;
}
interface DeliveryResponsibilityRow {
  id: number;
  version: number;
}
const userProjection =
  "u.id,u.username,u.display_name,u.status,u.is_admin,u.must_change_password,u.version,u.auth_version,u.created_at,u.updated_at,m.role,m.joined_at";
const userJoin =
  " FROM users u JOIN team_members m ON m.user_id=u.id AND m.team_id=1";
const now = () => new Date().toISOString();
function toUser(row: UserRow): TeamUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    status: row.status,
    isAdmin: row.is_admin === 1,
    teamRole: row.role,
    mustChangePassword: row.must_change_password === 1,
    version: row.version,
    joinedAt: row.joined_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
function requireVersion(input: unknown) {
  if (
    input &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    !("expectedVersion" in input)
  )
    throw new DomainError("VERSION_REQUIRED", "请携带最新版本后保存", 428);
  return input;
}
function assertVersion(actual: number, expected: number) {
  if (actual !== expected)
    throw new DomainError(
      "VERSION_CONFLICT",
      "记录已被更新，请刷新后重试",
      409,
      { currentVersion: actual },
    );
}
function passwordFields(password: string) {
  const salt = randomBytes(16).toString("hex");
  return { salt, hash: scryptSync(password, salt, 64).toString("hex") };
}
const roleDirectory: TeamRoleDefinition[] = [
  {
    id: "system_admin",
    label: "系统管理员",
    scope: "system",
    permissions: [
      "管理团队与账号",
      "恢复团队管理员",
      "管理系统管理员账号",
      "仅按个人归属和项目成员身份访问业务内容",
    ],
  },
  {
    id: "team_admin",
    label: "团队管理员",
    scope: "team",
    permissions: [
      "管理团队资料和普通账号",
      "分配内置团队角色",
      "紧急停用、重置口令和撤销会话",
      "有限责任交接与管理审计",
      "仅按个人归属和项目成员身份访问业务内容",
    ],
  },
  {
    id: "member",
    label: "团队成员",
    scope: "team",
    permissions: ["管理个人数据", "查看自己的有效权限", "按项目角色参与协作"],
  },
  {
    id: "owner",
    label: "项目负责人",
    scope: "project",
    permissions: [
      "管理项目与成员",
      "管理项目需求与任务",
      "确认交付范围与项目结项",
    ],
  },
  {
    id: "product_owner",
    label: "产品负责人",
    scope: "project",
    permissions: ["管理项目需求", "准备项目交付"],
  },
  {
    id: "contributor",
    label: "执行成员",
    scope: "project",
    permissions: ["查看所属项目", "按任务/资源单独授权参与协作"],
  },
  {
    id: "viewer",
    label: "只读成员",
    scope: "project",
    permissions: ["查看所属项目"],
  },
];

/** Account administration never grants business-content access or impersonates a user. */
export class TeamManagementService {
  constructor(private readonly db: SqlDatabase) {}

  async initialize(): Promise<void> {
    await this.db
      .transaction(async () => {
        const timestamp = now();
        await this.db
          .prepare(
            "INSERT INTO teams(id,name,description,version,created_at,updated_at) VALUES (1,'内部团队','',1,?,?) ON DUPLICATE KEY UPDATE id=id",
          )
          .run(timestamp, timestamp);
        await this.lockTeam();
        await this.db
          .prepare(
            "INSERT INTO team_members(team_id,user_id,role,version,joined_at,updated_at) SELECT 1,id,CASE WHEN is_admin=1 THEN 'team_admin' ELSE 'member' END,1,created_at,? FROM users WHERE id NOT IN (SELECT user_id FROM team_members WHERE team_id=1)",
          )
          .run(timestamp);
      })
      .immediate();
  }
  async getTeam(): Promise<TeamInfo> {
    await this.actor();
    return this.teamRow();
  }
  async updateTeam(input: unknown): Promise<TeamInfo> {
    const data = teamUpdateSchema.parse(requireVersion(input));
    return this.db
      .transaction(async () => {
        await this.lockTeam();
        const actor = await this.manager();
        const current = await this.teamRow();
        assertVersion(current.version, data.expectedVersion);
        await this.db
          .prepare(
            "UPDATE teams SET name=?,description=?,version=version+1,updated_at=? WHERE id=1 AND version=?",
          )
          .run(
            data.name ?? current.name,
            data.description ?? current.description,
            now(),
            data.expectedVersion,
          );
        await this.writeAudit(actor, "team_updated", null, "", {
          fields: Object.keys(data).filter((key) => key !== "expectedVersion"),
        });
        return this.teamRow();
      })
      .immediate();
  }
  async roles(): Promise<{ items: TeamRoleDefinition[] }> {
    await this.actor();
    return {
      items: roleDirectory.map((role) => ({
        ...role,
        permissions: [...role.permissions],
      })),
    };
  }
  async listUsers(input: unknown): Promise<TeamUserListResult> {
    await this.manager();
    const query = teamUserListSchema.parse(input);
    const filters = ["1=1"];
    const params: unknown[] = [];
    if (query.status !== "all") {
      filters.push("u.status=?");
      params.push(query.status);
    }
    if (query.q) {
      const q = "%" + query.q.replace(/[!%_]/g, "!$&") + "%";
      filters.push(
        "(u.username LIKE ? ESCAPE '!' OR u.display_name LIKE ? ESCAPE '!')",
      );
      params.push(q, q);
    }
    const where = " WHERE " + filters.join(" AND ");
    const count = await this.db
      .prepare("SELECT count(*) AS n" + userJoin + where)
      .get<{ n: number }>(...params);
    const rows = await this.db
      .prepare(
        "SELECT " +
          userProjection +
          userJoin +
          where +
          " ORDER BY u.id LIMIT ? OFFSET ?",
      )
      .all<UserRow>(
        ...params,
        query.pageSize,
        (query.page - 1) * query.pageSize,
      );
    return {
      items: rows.map(toUser),
      total: count!.n,
      page: query.page,
      pageSize: query.pageSize,
    };
  }
  async getUser(userId: number): Promise<TeamUser> {
    await this.manager();
    return toUser(await this.userRow(userId));
  }
  async createUser(input: unknown): Promise<TeamUser> {
    const data = teamUserCreateSchema.parse(input);
    if (data.username.toLowerCase() === "admin")
      throw new DomainError("CONFLICT", "该账号名为系统保留，请更换", 409);
    try {
      return await this.db
        .transaction(async () => {
          await this.lockTeam();
          const actor = await this.manager();
          const existing = await this.db
            .prepare("SELECT id FROM users WHERE LOWER(username)=LOWER(?)")
            .get(data.username);
          if (existing) throw new DomainError("CONFLICT", "该账号已存在", 409);
          const { salt, hash } = passwordFields(data.password);
          const timestamp = now();
          const result = await this.db
            .prepare(
              "INSERT INTO users(username,display_name,password_hash,password_salt,status,is_admin,must_change_password,auth_version,version,created_at,updated_at) VALUES (?,?,?,?,'active',0,1,1,1,?,?)",
            )
            .run(
              data.username,
              data.displayName || data.username,
              hash,
              salt,
              timestamp,
              timestamp,
            );
          const id = result.lastInsertRowid;
          await this.db
            .prepare(
              "INSERT INTO team_members(team_id,user_id,role,version,joined_at,updated_at) VALUES (1,?,?,1,?,?)",
            )
            .run(id, data.teamRole, timestamp, timestamp);
          await this.writeAudit(actor, "user_created", id, "", {
            username: data.username,
            teamRole: data.teamRole,
          });
          return toUser(await this.userRow(id));
        })
        .immediate();
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ER_DUP_ENTRY"
      )
        throw new DomainError("CONFLICT", "该账号已存在", 409);
      throw error;
    }
  }
  async updateUser(userId: number, input: unknown): Promise<TeamUser> {
    const data = teamUserUpdateSchema.parse(requireVersion(input));
    return this.mutateUser(userId, data.expectedVersion, async (actor, row) => {
      await this.updateAccount(userId, row.version, "display_name=?", [
        data.displayName,
      ]);
      await this.writeAudit(actor, "user_updated", userId, "", {
        before: { displayName: row.display_name },
        after: { displayName: data.displayName },
      });
    });
  }
  async changeRole(userId: number, input: unknown): Promise<TeamUser> {
    const data = teamUserRoleSchema.parse(requireVersion(input));
    return this.mutateUser(userId, data.expectedVersion, async (actor, row) => {
      if (
        row.role === "team_admin" &&
        data.teamRole !== "team_admin" &&
        row.status === "active"
      )
        await this.protectTeamAdministrator(actor);
      await this.db
        .prepare(
          "UPDATE team_members SET role=?,version=version+1,updated_at=? WHERE team_id=1 AND user_id=?",
        )
        .run(data.teamRole, now(), userId);
      await this.updateAccount(
        userId,
        row.version,
        "auth_version=auth_version+1",
        [],
      );
      await this.writeAudit(actor, "team_role_changed", userId, data.reason, {
        before: { teamRole: row.role },
        after: { teamRole: data.teamRole },
      });
    });
  }
  async changeStatus(userId: number, input: unknown): Promise<TeamUser> {
    const data = teamUserStatusSchema.parse(requireVersion(input));
    return this.mutateUser(userId, data.expectedVersion, async (actor, row) => {
      if (data.status === "disabled" && row.status === "active") {
        if (row.is_admin === 1) {
          const count = await this.db
            .prepare(
              "SELECT count(*) AS n FROM users WHERE is_admin=1 AND status='active'",
            )
            .get<{ n: number }>();
          if (count!.n <= 1)
            throw new DomainError(
              "LAST_SYSTEM_ADMIN",
              "不能停用最后一位可用系统管理员",
              409,
            );
        }
        if (row.role === "team_admin")
          await this.protectTeamAdministrator(actor);
      }
      // Emergency suspension revokes access immediately; outstanding responsibilities remain visible for handoff.
      await this.updateAccount(
        userId,
        row.version,
        "status=?,auth_version=auth_version+1",
        [data.status],
      );
      await this.writeAudit(
        actor,
        data.status === "disabled" ? "user_disabled" : "user_enabled",
        userId,
        data.reason,
        { before: { status: row.status }, after: { status: data.status } },
      );
    });
  }
  async resetPassword(userId: number, input: unknown): Promise<TeamUser> {
    const data = teamPasswordResetSchema.parse(requireVersion(input));
    return this.mutateUser(userId, data.expectedVersion, async (actor, row) => {
      const { salt, hash } = passwordFields(data.password);
      await this.updateAccount(
        userId,
        row.version,
        "password_hash=?,password_salt=?,must_change_password=1,auth_version=auth_version+1",
        [hash, salt],
      );
      await this.writeAudit(actor, "password_reset", userId, data.reason, {
        mustChangePassword: true,
        sessionsRevoked: true,
      });
    });
  }
  async revokeSessions(userId: number, input: unknown): Promise<TeamUser> {
    const data = teamSessionRevokeSchema.parse(requireVersion(input));
    return this.mutateUser(userId, data.expectedVersion, async (actor, row) => {
      await this.updateAccount(
        userId,
        row.version,
        "auth_version=auth_version+1",
        [],
      );
      await this.writeAudit(actor, "sessions_revoked", userId, data.reason, {
        sessionsRevoked: true,
      });
    });
  }
  async permissions(userId?: number): Promise<TeamPermissionPreview> {
    const actor = await this.actor();
    const targetId = userId ?? actor.id;
    if (targetId !== actor.id && !actor.canManage)
      throw new DomainError("FORBIDDEN", "只能查看自己的权限", 403);
    const target = await this.userRow(targetId);
    const active = target.status === "active";
    const rows = active
      ? await this.db
          .prepare(
            "SELECT p.id,p.project_no,p.status,p.archived_at,r.role FROM projects p JOIN project_members m ON m.project_id=p.id JOIN project_member_roles r ON r.project_id=m.project_id AND r.user_id=m.user_id WHERE m.user_id=? AND m.status='active' ORDER BY p.id,r.role",
          )
          .all<ProjectRow & { role: ProjectRole }>(targetId)
      : [];
    const projects = new Map<
      number,
      TeamPermissionPreview["projects"][number]
    >();
    for (const row of rows) {
      let item = projects.get(row.id);
      if (!item) {
        item = {
          projectId: row.id,
          projectNo: row.project_no,
          roles: [],
          capabilities: capabilitiesFor([]),
        };
        projects.set(row.id, item);
      }
      item.roles.push(row.role);
      item.capabilities = capabilitiesFor(
        item.roles,
        Boolean(row.archived_at) ||
          ["closed", "cancelled"].includes(row.status),
      );
    }
    return {
      userId: targetId,
      teamRole: target.role,
      isAdmin: target.is_admin === 1,
      management: {
        canManageTeam:
          active && (target.is_admin === 1 || target.role === "team_admin"),
        canManageUsers:
          active && (target.is_admin === 1 || target.role === "team_admin"),
        canManageSystemAdmins: active && target.is_admin === 1,
      },
      projects: [...projects.values()],
    };
  }
  async impact(userId: number): Promise<TeamUserImpact> {
    await this.manager();
    await this.userRow(userId);
    const rows = await this.db
      .prepare(
        "SELECT id,project_no,owner_user_id,product_owner_user_id,version,status,archived_at FROM projects WHERE owner_user_id=? OR product_owner_user_id=? OR id IN (SELECT project_id FROM project_member_roles WHERE user_id=? AND role IN ('owner','product_owner')) OR id IN (SELECT project_id FROM requirements WHERE deleted_at IS NULL AND status NOT IN ('completed','cancelled') AND (assignee_user_id=? OR developer_user_id=?)) OR id IN (SELECT project_id FROM project_tasks WHERE status NOT IN ('completed','cancelled') AND (assignee_user_id=? OR confirmer_user_id=?)) OR id IN (SELECT project_id FROM deliveries WHERE status IN ('planning','active','awaiting_acceptance') AND acceptance_owner_user_id=?) ORDER BY id",
      )
      .all<ProjectRow>(
        userId,
        userId,
        userId,
        userId,
        userId,
        userId,
        userId,
        userId,
      );
    const projects: TeamProjectImpact[] = [];
    for (const row of rows) {
      const responsibilities = await this.responsibilities(row, userId);
      if (responsibilities.length)
        projects.push({
          projectId: row.id,
          projectNo: row.project_no,
          version: row.version,
          responsibilities,
          candidates: (await this.candidates(row.id)).filter(
            (candidate) =>
              candidate.userId !== userId &&
              this.canReceiveResponsibilities(candidate, responsibilities),
          ),
        });
    }
    return { userId, projects };
  }
  async transferResponsibilities(
    projectId: number,
    input: unknown,
  ): Promise<TeamTransferResult> {
    const data = teamTransferSchema.parse(requireVersion(input));
    return this.db
      .transaction(async () => {
        await this.lockTeam();
        const actor = await this.manager();
        const project = await this.db
          .prepare(
            "SELECT id,project_no,owner_user_id,product_owner_user_id,version,status,archived_at FROM projects WHERE id=? FOR UPDATE",
          )
          .get<ProjectRow>(projectId);
        if (!project) throw new DomainError("NOT_FOUND", "项目不存在", 404);
        assertVersion(project.version, data.expectedVersion);
        await this.userRow(data.fromUserId, true);
        const target = await this.userRow(data.toUserId, true);
        const receivers = await this.candidates(projectId, true);
        const receiver = receivers.find(
          (candidate) => candidate.userId === target.id,
        );
        if (target.status !== "active" || !receiver)
          throw new DomainError(
            "INVALID_TRANSFER_TARGET",
            "接收人必须是已有的有效非只读项目成员",
            409,
          );
        // The project lock serializes handoffs; row locks protect concurrent responsibility edits.
        const requirements = await this.requirementResponsibilities(
          projectId,
          data.fromUserId,
          true,
        );
        const tasks = await this.taskResponsibilities(
          projectId,
          data.fromUserId,
          true,
        );
        const deliveries = await this.deliveryResponsibilities(
          projectId,
          data.fromUserId,
          true,
        );
        const roles = await this.db
          .prepare(
            "SELECT role FROM project_member_roles WHERE project_id=? AND user_id=? FOR UPDATE",
          )
          .all<{ role: ProjectRole }>(projectId, data.fromUserId);
        const transferred = this.collectResponsibilities(
          project,
          data.fromUserId,
          roles.map((row) => row.role),
          requirements,
          tasks,
          deliveries,
        );
        if (!transferred.length)
          throw new DomainError(
            "NO_RESPONSIBILITIES",
            "该成员已无待移交责任，请刷新后重试",
            409,
          );
        if (!this.canReceiveResponsibilities(receiver, transferred))
          throw new DomainError(
            "INVALID_TRANSFER_TARGET",
            "交付验收责任接收人必须具有项目负责人或产品负责人角色",
            409,
          );
        const timestamp = now();
        for (const role of ["owner", "product_owner"] as const) {
          const type =
            role === "owner" ? "project_owner" : "project_product_owner";
          if (
            transferred.some((responsibility) => responsibility.type === type)
          ) {
            await this.db
              .prepare(
                "INSERT INTO project_member_roles(project_id,user_id,role) VALUES (?,?,?) ON DUPLICATE KEY UPDATE role=role",
              )
              .run(projectId, data.toUserId, role);
            await this.db
              .prepare(
                "DELETE FROM project_member_roles WHERE project_id=? AND user_id=? AND role=?",
              )
              .run(projectId, data.fromUserId, role);
          }
        }
        const remainingRole = await this.db
          .prepare(
            "SELECT role FROM project_member_roles WHERE project_id=? AND user_id=? LIMIT 1",
          )
          .get(projectId, data.fromUserId);
        if (!remainingRole) {
          const membership = await this.db
            .prepare(
              "SELECT status FROM project_members WHERE project_id=? AND user_id=?",
            )
            .get<{ status: string }>(projectId, data.fromUserId);
          if (membership?.status === "active") {
            await this.db
              .prepare(
                "INSERT INTO project_member_roles(project_id,user_id,role) VALUES (?,?,'viewer')",
              )
              .run(projectId, data.fromUserId);
          }
        }
        for (const requirement of requirements) {
          const result = await this.db
            .prepare(
              "UPDATE requirements SET assignee_user_id=?,developer_user_id=?,version=version+1,updated_at=? WHERE id=? AND version=?",
            )
            .run(
              requirement.assignee_user_id === data.fromUserId
                ? data.toUserId
                : requirement.assignee_user_id,
              requirement.developer_user_id === data.fromUserId
                ? data.toUserId
                : requirement.developer_user_id,
              timestamp,
              requirement.id,
              requirement.version,
            );
          if (result.changes !== 1)
            throw new DomainError(
              "VERSION_CONFLICT",
              "需求已更新，请刷新后重试",
              409,
            );
        }
        for (const task of tasks) {
          const nextAssignee =
            task.assignee_user_id === data.fromUserId
              ? data.toUserId
              : task.assignee_user_id;
          const nextConfirmer =
            task.confirmer_user_id === data.fromUserId
              ? data.toUserId
              : task.confirmer_user_id;
          const result = await this.db
            .prepare(
              "UPDATE project_tasks SET assignee_user_id=?,confirmer_user_id=?,version=version+1,updated_at=? WHERE id=? AND version=?",
            )
            .run(nextAssignee, nextConfirmer, timestamp, task.id, task.version);
          if (result.changes !== 1)
            throw new DomainError(
              "VERSION_CONFLICT",
              "任务已更新，请刷新后重试",
              409,
            );
          await this.db
            .prepare(
              "INSERT INTO project_task_actions(task_id,action,actor_user_id,actor_name_snapshot,reason,payload_json,created_at) VALUES (?,'edit',?,?,?,?,?)",
            )
            .run(
              task.id,
              actor.id,
              actor.display_name || actor.username,
              data.reason,
              JSON.stringify({
                administrativeTransfer: true,
                fromUserId: data.fromUserId,
                toUserId: data.toUserId,
                assigneeUserId: {
                  before: task.assignee_user_id,
                  after: nextAssignee,
                },
                confirmerUserId: {
                  before: task.confirmer_user_id,
                  after: nextConfirmer,
                },
              }),
              timestamp,
            );
        }
        for (const delivery of deliveries) {
          const result = await this.db
            .prepare(
              "UPDATE deliveries SET acceptance_owner_user_id=?,version=version+1,updated_at=? WHERE id=? AND version=? AND acceptance_owner_user_id=?",
            )
            .run(
              data.toUserId,
              timestamp,
              delivery.id,
              delivery.version,
              data.fromUserId,
            );
          if (result.changes !== 1)
            throw new DomainError(
              "VERSION_CONFLICT",
              "交付已更新，请刷新后重试",
              409,
            );
        }
        const updated = await this.db
          .prepare(
            "UPDATE projects SET owner_user_id=?,product_owner_user_id=?,version=version+1,updated_at=? WHERE id=? AND version=?",
          )
          .run(
            project.owner_user_id === data.fromUserId
              ? data.toUserId
              : project.owner_user_id,
            project.product_owner_user_id === data.fromUserId
              ? data.toUserId
              : project.product_owner_user_id,
            timestamp,
            projectId,
            data.expectedVersion,
          );
        if (updated.changes !== 1)
          throw new DomainError(
            "VERSION_CONFLICT",
            "项目已更新，请刷新后重试",
            409,
          );
        const payload = {
          fromUserId: data.fromUserId,
          toUserId: data.toUserId,
          transferred,
        };
        await this.db
          .prepare(
            "INSERT INTO project_events(project_id,action,actor_user_id,actor_name_snapshot,payload,created_at) VALUES (?,'responsibilities_transferred',?,?,?,?)",
          )
          .run(
            projectId,
            actor.id,
            actor.display_name || actor.username,
            JSON.stringify(payload),
            timestamp,
          );
        await this.writeAudit(
          actor,
          "responsibilities_transferred",
          data.fromUserId,
          data.reason,
          { projectId, ...payload },
        );
        return { projectId, version: project.version + 1, transferred };
      })
      .immediate();
  }
  async audit(input: unknown): Promise<TeamAuditListResult> {
    await this.manager();
    const query = teamAuditListSchema.parse(input);
    const filters = ["team_id=1"];
    const params: unknown[] = [];
    if (query.action) {
      filters.push("action=?");
      params.push(query.action);
    }
    if (query.targetUserId !== undefined) {
      filters.push("target_user_id=?");
      params.push(query.targetUserId);
    }
    const where = " WHERE " + filters.join(" AND ");
    const count = await this.db
      .prepare("SELECT count(*) AS n FROM team_admin_audit" + where)
      .get<{ n: number }>(...params);
    const rows = await this.db
      .prepare(
        "SELECT id,team_id AS teamId,actor_user_id AS actorUserId,actor_name_snapshot AS actorNameSnapshot,action,target_user_id AS targetUserId,reason,payload_json AS payload,created_at AS createdAt FROM team_admin_audit" +
          where +
          " ORDER BY id DESC LIMIT ? OFFSET ?",
      )
      .all<Omit<TeamAuditEntry, "payload"> & { payload: string }>(
        ...params,
        query.pageSize,
        (query.page - 1) * query.pageSize,
      );
    return {
      items: rows.map((row) => ({
        ...row,
        payload: JSON.parse(row.payload) as Record<string, unknown>,
      })),
      total: count!.n,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  private async actor(): Promise<Actor> {
    const scope = currentUserScope();
    if (!scope || isUntrustedToolContext())
      throw new DomainError("UNAUTHORIZED", "团队操作需要可信账号身份", 401);
    const row = await this.userRow(scope.userId);
    if (row.status !== "active")
      throw new DomainError("UNAUTHORIZED", "账号已失效", 401);
    return {
      ...row,
      isAdmin: row.is_admin === 1,
      canManage: row.is_admin === 1 || row.role === "team_admin",
    };
  }
  private async manager(): Promise<Actor> {
    const actor = await this.actor();
    if (!actor.canManage)
      throw new DomainError("FORBIDDEN", "需要团队管理员权限", 403);
    return actor;
  }
  private async teamRow(): Promise<TeamInfo> {
    const row = await this.db
      .prepare(
        "SELECT id,name,description,version,created_at AS createdAt,updated_at AS updatedAt FROM teams WHERE id=1",
      )
      .get<TeamInfo>();
    if (!row) throw new DomainError("NOT_FOUND", "团队不存在", 404);
    return row;
  }
  private async lockTeam() {
    const row = await this.db
      .prepare("SELECT id FROM teams WHERE id=1 FOR UPDATE")
      .get();
    if (!row) throw new DomainError("NOT_FOUND", "团队不存在", 404);
  }
  private async userRow(userId: number, lock = false): Promise<UserRow> {
    const row = await this.db
      .prepare(
        "SELECT " +
          userProjection +
          userJoin +
          " WHERE u.id=?" +
          (lock ? " FOR UPDATE" : ""),
      )
      .get<UserRow>(userId);
    if (!row) throw new DomainError("NOT_FOUND", "团队账号不存在", 404);
    return row;
  }
  private async mutateUser(
    userId: number,
    expected: number,
    action: (actor: Actor, row: UserRow) => Promise<void>,
  ): Promise<TeamUser> {
    return this.db
      .transaction(async () => {
        await this.lockTeam();
        const actor = await this.manager();
        const row = await this.userRow(userId, true);
        if (row.is_admin === 1 && !actor.isAdmin)
          throw new DomainError(
            "FORBIDDEN",
            "只有系统管理员可以管理系统管理员账号",
            403,
          );
        assertVersion(row.version, expected);
        await action(actor, row);
        return toUser(await this.userRow(userId));
      })
      .immediate();
  }
  private async updateAccount(
    userId: number,
    expected: number,
    assignments: string,
    params: unknown[],
  ) {
    const result = await this.db
      .prepare(
        "UPDATE users SET " +
          assignments +
          ",version=version+1,updated_at=? WHERE id=? AND version=?",
      )
      .run(...params, now(), userId, expected);
    if (result.changes !== 1)
      throw new DomainError(
        "VERSION_CONFLICT",
        "账号已更新，请刷新后重试",
        409,
      );
  }
  private async protectTeamAdministrator(actor: Actor) {
    if (actor.isAdmin) return; // A system administrator retains a recovery route.
    const count = await this.db
      .prepare(
        "SELECT count(*) AS n FROM team_members m JOIN users u ON u.id=m.user_id WHERE m.team_id=1 AND m.role='team_admin' AND u.status='active'",
      )
      .get<{ n: number }>();
    if (count!.n <= 1)
      throw new DomainError(
        "LAST_TEAM_ADMIN",
        "不能移除最后一位可用团队管理员，请联系系统管理员",
        409,
      );
  }
  private async writeAudit(
    actor: Actor,
    action: string,
    targetUserId: number | null,
    reason: string,
    payload: Record<string, unknown>,
  ) {
    await this.db
      .prepare(
        "INSERT INTO team_admin_audit(team_id,actor_user_id,actor_name_snapshot,action,target_user_id,reason,payload_json,created_at) VALUES (1,?,?,?,?,?,?,?)",
      )
      .run(
        actor.id,
        actor.display_name || actor.username,
        action,
        targetUserId,
        reason,
        JSON.stringify(payload),
        now(),
      );
  }
  private async candidates(
    projectId: number,
    lock = false,
  ): Promise<TeamTransferCandidate[]> {
    const rows = await this.db
      .prepare(
        "SELECT u.id,u.username,u.display_name,r.role FROM users u JOIN team_members tm ON tm.user_id=u.id AND tm.team_id=1 JOIN project_members m ON m.user_id=u.id JOIN project_member_roles r ON r.project_id=m.project_id AND r.user_id=m.user_id WHERE m.project_id=? AND m.status='active' AND u.status='active' ORDER BY u.id,r.role" +
          (lock ? " FOR UPDATE" : ""),
      )
      .all<{
        id: number;
        username: string;
        display_name: string;
        role: ProjectRole;
      }>(projectId);
    const items = new Map<number, TeamTransferCandidate>();
    for (const row of rows) {
      let item = items.get(row.id);
      if (!item) {
        item = {
          userId: row.id,
          username: row.username,
          displayName: row.display_name,
          roles: [],
        };
        items.set(row.id, item);
      }
      item.roles.push(row.role);
    }
    return [...items.values()].filter((item) =>
      item.roles.some((role) => role !== "viewer"),
    );
  }
  private requirementResponsibilities(
    projectId: number,
    userId: number,
    lock = false,
  ) {
    return this.db
      .prepare(
        "SELECT id,version,assignee_user_id,developer_user_id FROM requirements WHERE project_id=? AND deleted_at IS NULL AND status NOT IN ('completed','cancelled') AND (assignee_user_id=? OR developer_user_id=?) ORDER BY id" +
          (lock ? " FOR UPDATE" : ""),
      )
      .all<ResponsibilityRow>(projectId, userId, userId);
  }
  private taskResponsibilities(
    projectId: number,
    userId: number,
    lock = false,
  ) {
    return this.db
      .prepare(
        "SELECT id,version,assignee_user_id,confirmer_user_id FROM project_tasks WHERE project_id=? AND status NOT IN ('completed','cancelled') AND (assignee_user_id=? OR confirmer_user_id=?) ORDER BY id" +
          (lock ? " FOR UPDATE" : ""),
      )
      .all<TaskRow>(projectId, userId, userId);
  }
  private deliveryResponsibilities(
    projectId: number,
    userId: number,
    lock = false,
  ) {
    return this.db
      .prepare(
        "SELECT id,version FROM deliveries WHERE project_id=? AND status IN ('planning','active','awaiting_acceptance') AND acceptance_owner_user_id=? ORDER BY id" +
          (lock ? " FOR UPDATE" : ""),
      )
      .all<DeliveryResponsibilityRow>(projectId, userId);
  }
  private canReceiveResponsibilities(
    candidate: TeamTransferCandidate,
    responsibilities: TeamResponsibility[],
  ) {
    if (
      !responsibilities.some(
        (item) => item.type === "delivery_acceptance_owner",
      )
    )
      return true;
    // A handoff may grant the receiving member a lead role in this same transaction.
    return (
      candidate.roles.some(
        (role) => role === "owner" || role === "product_owner",
      ) ||
      responsibilities.some(
        (item) =>
          item.type === "project_owner" ||
          item.type === "project_product_owner",
      )
    );
  }
  private async responsibilities(project: ProjectRow, userId: number) {
    const roles = await this.db
      .prepare(
        "SELECT role FROM project_member_roles WHERE project_id=? AND user_id=?",
      )
      .all<{ role: ProjectRole }>(project.id, userId);
    return this.collectResponsibilities(
      project,
      userId,
      roles.map((row) => row.role),
      await this.requirementResponsibilities(project.id, userId),
      await this.taskResponsibilities(project.id, userId),
      await this.deliveryResponsibilities(project.id, userId),
    );
  }
  private collectResponsibilities(
    project: ProjectRow,
    userId: number,
    roles: ProjectRole[],
    requirements: ResponsibilityRow[],
    tasks: TaskRow[],
    deliveries: DeliveryResponsibilityRow[],
  ): TeamResponsibility[] {
    const responsibilities: TeamResponsibility[] = [];
    if (project.owner_user_id === userId || roles.includes("owner"))
      responsibilities.push({
        type: "project_owner",
        id: project.id,
        version: project.version,
      });
    if (
      project.product_owner_user_id === userId ||
      roles.includes("product_owner")
    )
      responsibilities.push({
        type: "project_product_owner",
        id: project.id,
        version: project.version,
      });
    for (const row of requirements) {
      if (row.assignee_user_id === userId)
        responsibilities.push({
          type: "requirement_assignee",
          id: row.id,
          version: row.version,
        });
      if (row.developer_user_id === userId)
        responsibilities.push({
          type: "requirement_developer",
          id: row.id,
          version: row.version,
        });
    }
    for (const row of tasks) {
      if (row.assignee_user_id === userId)
        responsibilities.push({
          type: "project_task_assignee",
          id: row.id,
          version: row.version,
        });
      if (row.confirmer_user_id === userId)
        responsibilities.push({
          type: "project_task_confirmer",
          id: row.id,
          version: row.version,
        });
    }
    for (const row of deliveries)
      responsibilities.push({
        type: "delivery_acceptance_owner",
        id: row.id,
        version: row.version,
      });
    return responsibilities;
  }
}
