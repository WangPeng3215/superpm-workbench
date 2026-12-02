import type { TeamResponsibilityType, TeamRole } from "@superpm/shared";
export type UserAction =
  "role" | "status" | "password" | "sessions" | "transfer";

export const teamRoleLabels: Record<TeamRole, string> = {
  team_admin: "团队管理员",
  member: "普通成员",
};
export const responsibilityLabels: Record<TeamResponsibilityType, string> = {
  project_owner: "项目负责人",
  project_product_owner: "产品负责人",
  requirement_assignee: "需求负责人",
  requirement_developer: "需求开发人员",
  project_task_assignee: "任务执行人",
  project_task_confirmer: "任务确认人",
  delivery_acceptance_owner: "交付验收负责人",
};
export const auditActionLabels: Record<string, string> = {
  team_updated: "更新团队信息",
  user_created: "创建人员",
  user_updated: "更新人员资料",
  team_role_changed: "分配团队角色",
  user_disabled: "停用账号",
  user_enabled: "启用账号",
  password_reset: "重置密码",
  sessions_revoked: "撤销会话",
  responsibilities_transferred: "交接项目责任",
};
export const capabilityLabels: Record<string, string> = {
  canEditProject: "编辑项目信息与负责人",
  canManageMembers: "管理项目成员",
  canManageRequirements: "管理项目需求",
  canManageProjectTasks: "管理项目任务",
  canPrepareDelivery: "准备交付版本",
  canConfirmScope: "确认交付范围",
  canCloseProject: "完成项目验收与结项",
};
export function formatTeamDate(value: string) {
  return new Date(value).toLocaleString("zh-CN");
}
