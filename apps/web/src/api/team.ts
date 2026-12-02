import type {
  TeamAuditListQuery,
  TeamAuditListResult,
  TeamInfo,
  TeamPage,
  TeamPasswordReset,
  TeamPermissionPreview,
  TeamProjectImpact,
  TeamResponsibilityTransfer,
  TeamRoleDefinition,
  TeamSessionRevoke,
  TeamTransferResult,
  TeamUpdate,
  TeamUser,
  TeamUserCreate,
  TeamUserImpact,
  TeamUserListQuery,
  TeamUserRoleInput,
  TeamUserStatusInput,
  TeamUserUpdate,
} from "@superpm/shared";
import { request } from "./client";

function queryString(query: object) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  return params.toString();
}
const write = <T>(path: string, method: string, data: unknown) =>
  request<T>(path, { method, body: JSON.stringify(data) });

export const teamApi = {
  get: () => request<TeamInfo>("/team"),
  update: (data: TeamUpdate) => write<TeamInfo>("/team", "PATCH", data),
  roles: () => request<{ items: TeamRoleDefinition[] }>("/team/roles"),
  users: (query: TeamUserListQuery = {}) =>
    request<TeamPage<TeamUser>>(`/team/users?${queryString(query)}`),
  user: (id: number) => request<TeamUser>(`/team/users/${id}`),
  createUser: (data: TeamUserCreate) =>
    write<TeamUser>("/team/users", "POST", data),
  updateUser: (id: number, data: TeamUserUpdate) =>
    write<TeamUser>(`/team/users/${id}`, "PATCH", data),
  setRole: (id: number, data: TeamUserRoleInput) =>
    write<TeamUser>(`/team/users/${id}/role`, "PATCH", data),
  setStatus: (id: number, data: TeamUserStatusInput) =>
    write<TeamUser>(`/team/users/${id}/status`, "POST", data),
  resetPassword: (id: number, data: TeamPasswordReset) =>
    write<TeamUser>(`/team/users/${id}/reset-password`, "POST", data),
  revokeSessions: (id: number, data: TeamSessionRevoke) =>
    write<TeamUser>(`/team/users/${id}/revoke-sessions`, "POST", data),
  permissions: (id?: number) =>
    request<TeamPermissionPreview>(
      id === undefined ? "/team/permissions" : `/team/users/${id}/permissions`,
    ),
  impact: (id: number) => request<TeamUserImpact>(`/team/users/${id}/impact`),
  transfer: (
    projectId: TeamProjectImpact["projectId"],
    data: TeamResponsibilityTransfer,
  ) =>
    write<TeamTransferResult>(
      `/team/projects/${projectId}/transfer-responsibilities`,
      "POST",
      data,
    ),
  audit: (query: TeamAuditListQuery = {}) =>
    request<TeamAuditListResult>(`/team/audit?${queryString(query)}`),
};
