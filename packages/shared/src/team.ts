import { z } from "zod";
import type { ProjectCapabilities, ProjectRole } from "./projects.js";

export const teamRoles = ["team_admin", "member"] as const;
export type TeamRole = (typeof teamRoles)[number];
export const teamRoleLabels: Record<TeamRole, string> = {
  team_admin: "团队管理员",
  member: "团队成员",
};
const version = z.number().int().positive();
const reason = z.string().trim().min(1, "请填写操作原因").max(2000);
const username = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{3,32}$/, "账号需为 3-32 位字母、数字、下划线或中划线");
const password = z.string().min(6, "密码至少 6 位").max(100);
export const teamUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(5000).optional(),
    expectedVersion: version,
  })
  .strict()
  .refine(
    (value) => value.name !== undefined || value.description !== undefined,
    "请提交需要更新的字段",
  );
export const teamUserListSchema = z
  .object({
    q: z.string().trim().max(100).default(""),
    status: z.enum(["active", "disabled", "all"]).default("all"),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
export const teamUserCreateSchema = z
  .object({
    username,
    displayName: z.string().trim().max(50).optional(),
    password,
    teamRole: z.enum(teamRoles).default("member"),
  })
  .strict();
export const teamUserUpdateSchema = z
  .object({
    displayName: z.string().trim().min(1).max(50),
    expectedVersion: version,
  })
  .strict();
export const teamUserRoleSchema = z
  .object({
    teamRole: z.enum(teamRoles),
    expectedVersion: version,
    reason,
  })
  .strict();
export const teamUserStatusSchema = z
  .object({
    status: z.enum(["active", "disabled"]),
    expectedVersion: version,
    reason,
  })
  .strict();
export const teamPasswordResetSchema = z
  .object({ password, expectedVersion: version, reason })
  .strict();
export const teamSessionRevokeSchema = z
  .object({ expectedVersion: version, reason })
  .strict();
export const teamTransferSchema = z
  .object({
    fromUserId: z.number().int().positive(),
    toUserId: z.number().int().positive(),
    expectedVersion: version,
    reason,
  })
  .strict()
  .refine(
    (value) => value.fromUserId !== value.toUserId,
    "责任接收人必须与原负责人不同",
  );
export const teamAuditListSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    action: z.string().trim().max(100).default(""),
    targetUserId: z.coerce.number().int().positive().optional(),
  })
  .strict();

export type TeamUpdate = z.input<typeof teamUpdateSchema>;
export type TeamUserCreate = z.input<typeof teamUserCreateSchema>;
export type TeamUserUpdate = z.input<typeof teamUserUpdateSchema>;
export type TeamUserRoleInput = z.input<typeof teamUserRoleSchema>;
export type TeamUserStatusInput = z.input<typeof teamUserStatusSchema>;
export type TeamPasswordReset = z.input<typeof teamPasswordResetSchema>;
export type TeamSessionRevoke = z.input<typeof teamSessionRevokeSchema>;
export type TeamResponsibilityTransfer = z.input<typeof teamTransferSchema>;
export type TeamUserListQuery = z.input<typeof teamUserListSchema>;
export type TeamAuditListQuery = z.input<typeof teamAuditListSchema>;
export interface TeamInfo {
  id: number;
  name: string;
  description: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface TeamUser {
  id: number;
  username: string;
  displayName: string;
  status: "active" | "disabled";
  teamRole: TeamRole;
  isAdmin: boolean;
  mustChangePassword: boolean;
  version: number;
  joinedAt: string;
  createdAt: string;
  updatedAt: string;
}
export interface TeamPage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
export type TeamUserListResult = TeamPage<TeamUser>;
export interface TeamRoleDefinition {
  id: "system_admin" | TeamRole | ProjectRole;
  label: string;
  scope: "system" | "team" | "project";
  permissions: string[];
}
export interface TeamPermissionPreview {
  userId: number;
  teamRole: TeamRole;
  isAdmin: boolean;
  management: {
    canManageTeam: boolean;
    canManageUsers: boolean;
    canManageSystemAdmins: boolean;
  };
  projects: {
    projectId: number;
    projectNo: string;
    roles: ProjectRole[];
    capabilities: ProjectCapabilities;
  }[];
}
export const teamResponsibilityTypes = [
  "project_owner",
  "project_product_owner",
  "requirement_assignee",
  "requirement_developer",
  "project_task_assignee",
  "project_task_confirmer",
  "delivery_acceptance_owner",
] as const;
export type TeamResponsibilityType = (typeof teamResponsibilityTypes)[number];
export interface TeamResponsibility {
  type: TeamResponsibilityType;
  id: number;
  version?: number;
}
export interface TeamTransferCandidate {
  userId: number;
  username: string;
  displayName: string;
  roles: ProjectRole[];
}
export interface TeamProjectImpact {
  projectId: number;
  projectNo: string;
  version: number;
  responsibilities: TeamResponsibility[];
  candidates: TeamTransferCandidate[];
}
export interface TeamUserImpact {
  userId: number;
  projects: TeamProjectImpact[];
}
export interface TeamTransferResult {
  projectId: number;
  version: number;
  transferred: TeamResponsibility[];
}
export interface TeamAuditEntry {
  id: number;
  teamId: number;
  actorUserId: number;
  actorNameSnapshot: string;
  action: string;
  targetUserId: number | null;
  reason: string;
  payload: Record<string, unknown>;
  createdAt: string;
}
export type TeamAuditListResult = TeamPage<TeamAuditEntry>;
