import {
  blob,
  integer,
  sqliteTable,
  text,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import type {
  DailyTaskStatus,
  DailyTimeEntryEndReason,
  DailyTimeEntryStatus,
  IssueType,
  ProjectTaskAction,
  ProjectTaskStatus,
  ProjectTaskType,
  Requirement,
  RequirementFile,
  Stage,
} from "@superpm/shared";
export const requirements = sqliteTable("requirements", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  requirementNo: text("requirement_no").notNull().unique(),
  pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
  name: text("name").notNull(),
  type: text("type").$type<Requirement["type"]>().notNull(),
  priority: text("priority").$type<Requirement["priority"]>().notNull(),
  description: text("description").notNull(),
  descriptionHtml: text("description_html").notNull().default(""),
  status: text("status").$type<Requirement["status"]>().notNull(),
  currentStage: text("current_stage").$type<Stage>().notNull(),
  parentId: integer("parent_id").references(
    (): AnySQLiteColumn => requirements.id,
  ),
  proposedAt: text("proposed_at").notNull(),
  expectedAt: text("expected_at"),
  startedAt: text("started_at"),
  completedAt: text("completed_at"),
  plannedReleaseAt: text("planned_release_at"),
  releasedAt: text("released_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  // 归属用户（迁移 0020）：数据隔离与超管可见性的依据
  userId: integer("user_id").notNull().default(0),
  projectId: integer("project_id"),
  assigneeUserId: integer("assignee_user_id"),
  developerUserId: integer("developer_user_id"),
  acceptanceCriteria: text("acceptance_criteria").notNull().default(""),
  version: integer("version").notNull().default(1),
});
export const stageHistory = sqliteTable("requirement_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  requirementId: integer("requirement_id")
    .notNull()
    .references(() => requirements.id),
  fromStage: text("from_stage").$type<Stage>().notNull(),
  toStage: text("to_stage").$type<Stage>().notNull(),
  actor: text("actor").notNull(),
  actorUserId: integer("actor_user_id"),
  note: text("note").notNull(),
  createdAt: text("created_at").notNull(),
  userId: integer("user_id").notNull().default(0),
});
export const requirementFiles = sqliteTable("requirement_files", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  version: integer("version").notNull().default(1),
  requirementId: integer("requirement_id")
    .notNull()
    .references(() => requirements.id),
  phase: text("phase").$type<Stage>().notNull(),
  category: text("category").$type<RequirementFile["category"]>().notNull(),
  name: text("name").notNull(),
  fileName: text("file_name").notNull(),
  // 过渡列：语义已由 resource_type/status 承接，阶段 9 清理迁移中移除
  kind: text("kind").notNull().default("file"),
  linkUrl: text("link_url"),
  isFinal: integer("is_final", { mode: "boolean" }).notNull().default(false),
  resourceType: text("resource_type")
    .$type<"file" | "link" | "text">()
    .notNull()
    .default("file"),
  storageType: text("storage_type")
    .$type<"local" | "database" | "external">()
    .notNull()
    .default("local"),
  relativePath: text("relative_path"),
  textContent: text("text_content"),
  mimeType: text("mime_type"),
  // 数据库列名为 description；JS 标识符加前缀避免与需求表同名概念混淆
  assetDescription: text("description"),
  // 数据库列名为 status（与 requirements.status 无冲突，分属不同表）
  assetStatus: text("status")
    .$type<"draft" | "final" | "archived" | "missing">()
    .notNull()
    .default("draft"),
  isDeleted: integer("is_deleted", { mode: "boolean" })
    .notNull()
    .default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
// 问题表：stage 为产生阶段，所有需求阶段均可记录
export const issues = sqliteTable("issues", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  version: integer("version").notNull().default(1),
  requirementId: integer("requirement_id")
    .notNull()
    .references(() => requirements.id),
  stage: text("stage").$type<Stage>().notNull(),
  issueKey: text("issue_key"),
  title: text("title").notNull(),
  // 描述列：迁移 0009 起正文唯一权威存储为工作区 md 文件（requirements/{rid}/issues/{id}.md），两列仅存量兼容
  description: text("description").notNull().default(""),
  descriptionHtml: text("description_html").notNull().default(""),
  issueType: text("issue_type").$type<IssueType>(),
  // 库内列默认值仍为历史值 'open'（SQLite 低成本改默认需重建表），业务层写入始终显式指定状态
  status: text("status")
    .$type<"pending" | "to_confirm" | "processing" | "resolved" | "wont_fix">()
    .notNull()
    .default("pending"),
  solution: text("solution"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  resolvedAt: text("resolved_at"),
  // closed 状态已退役；closed_at 列仅为存量兼容保留，不再写入
  closedAt: text("closed_at"),
  isDeleted: integer("is_deleted", { mode: "boolean" })
    .notNull()
    .default(false),
});
// 问题处理记录：追加式历史，禁止更新/删除
export const issueActivities = sqliteTable("issue_activities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  issueId: integer("issue_id")
    .notNull()
    .references(() => issues.id),
  activityType: text("activity_type")
    .$type<"comment" | "solution" | "status_change" | "system">()
    .notNull(),
  content: text("content").notNull().default(""),
  oldStatus: text("old_status"),
  newStatus: text("new_status"),
  actorType: text("actor_type").$type<"user" | "ai" | "system">(),
  actorName: text("actor_name"),
  createdAt: text("created_at").notNull(),
});
// 问题与产出物关联：同问题同产出物唯一，删除实体仅清索引行不碰物理文件
export const issueAssets = sqliteTable("issue_assets", {
  issueId: integer("issue_id")
    .notNull()
    .references(() => issues.id),
  assetId: integer("asset_id")
    .notNull()
    .references(() => requirementFiles.id),
  relationType: text("relation_type")
    .$type<"evidence" | "solution_material" | "reference" | "other">()
    .notNull()
    .default("reference"),
  createdAt: text("created_at").notNull(),
});
// 问题与知识库节点关联（迁移 0008）：issue_assets 的替代表，文件夹与文件均可关联；
// artifact_nodes 为硬删除，节点移除时关联行级联清理
export const issueArtifactLinks = sqliteTable("issue_artifact_links", {
  issueId: integer("issue_id")
    .notNull()
    .references(() => issues.id),
  artifactId: integer("artifact_id")
    .notNull()
    .references(() => artifactNodes.id),
  relationType: text("relation_type")
    .$type<"evidence" | "solution_material" | "reference" | "other">()
    .notNull()
    .default("reference"),
  createdAt: text("created_at").notNull(),
});
// 本地登录用户：密码用 scrypt 派生密钥存储，盐值独立成列
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  displayName: text("display_name").notNull(),
  passwordHash: text("password_hash").notNull(),
  passwordSalt: text("password_salt").notNull(),
  // active 正常 / disabled 停用（迁移 0020）：停用账号无法登录，其数据仍保留
  status: text("status")
    .$type<"active" | "disabled">()
    .notNull()
    .default("active"),
  // 超管：可查看全部用户数据；admin 账号在迁移中置 1
  isAdmin: integer("is_admin", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
// 应用级元数据：认证签名密钥等键值对
export const appMeta = sqliteTable("app_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
// 需求知识库：文件/目录索引（迁移 0007）；磁盘是文件存在性的依据，本表只存元数据
export const artifactNodes = sqliteTable("artifact_nodes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  version: integer("version").notNull().default(1),
  requirementId: integer("requirement_id")
    .notNull()
    .references(() => requirements.id),
  // 空 = 挂在需求根目录
  parentId: integer("parent_id").references(
    (): AnySQLiteColumn => artifactNodes.id,
  ),
  nodeType: text("node_type").$type<"folder" | "file">().notNull(),
  name: text("name").notNull(),
  // 相对需求根目录、正斜杠分隔；(requirement_id, relative_path) 唯一
  relativePath: text("relative_path").notNull(),
  extension: text("extension"),
  mimeType: text("mime_type"),
  sizeBytes: integer("size_bytes"),
  modifiedAt: text("modified_at"),
  indexedAt: text("indexed_at").notNull(),
  contentHash: text("content_hash"),
  status: text("status")
    .$type<"normal" | "missing" | "external_changed" | "conflict">()
    .notNull()
    .default("normal"),
  isFinal: integer("is_final", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
// 需求知识库：外部链接（迁移 0007）；只存 SQLite 记录，不在磁盘创建同名文件
export const artifactLinks = sqliteTable("artifact_links", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  version: integer("version").notNull().default(1),
  requirementId: integer("requirement_id")
    .notNull()
    .references(() => requirements.id),
  folderNodeId: integer("folder_node_id").references(() => artifactNodes.id),
  name: text("name").notNull(),
  url: text("url").notNull(),
  description: text("description"),
  isFinal: integer("is_final", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
export const requirementAudit = sqliteTable("requirement_audit", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  requirementId: integer("requirement_id")
    .notNull()
    .references(() => requirements.id),
  action: text("action").notNull(),
  actorUserId: integer("actor_user_id"),
  payload: text("payload").notNull(),
  createdAt: text("created_at").notNull(),
  userId: integer("user_id").notNull().default(0),
});
// M3 受控写入：一次性确认令牌（只存哈希）与追加式审计。
export const mcpWriteConfirmations = sqliteTable("mcp_write_confirmations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tokenHash: text("token_hash").notNull().unique(),
  tool: text("tool").notNull(),
  requirementId: integer("requirement_id").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  paramsHash: text("params_hash").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  createdAt: text("created_at").notNull(),
});
export const mcpAudit = sqliteTable("mcp_audit", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tool: text("tool").notNull(),
  requirementId: integer("requirement_id"),
  targetType: text("target_type"),
  targetId: text("target_id"),
  paramsHash: text("params_hash").notNull(),
  idempotencyKey: text("idempotency_key").unique(),
  confirmationId: integer("confirmation_id").references(
    () => mcpWriteConfirmations.id,
  ),
  actorName: text("actor_name"),
  outcome: text("outcome").$type<"prepared" | "success" | "error">().notNull(),
  errorCode: text("error_code"),
  resultSummary: text("result_summary"),
  createdAt: text("created_at").notNull(),
});
// 每日任务：plan_date 为计划归属日期，实际工时另按工时记录的开始日期统计
export const dailyTasks = sqliteTable("daily_tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  planDate: text("plan_date").notNull(),
  requirementId: integer("requirement_id").references(() => requirements.id),
  projectTaskId: integer("project_task_id"),
  plannedStartAt: text("planned_start_at"),
  plannedEndAt: text("planned_end_at"),
  estimatedMinutes: integer("estimated_minutes").notNull(),
  status: text("status").$type<DailyTaskStatus>().notNull().default("pending"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
});
// 工时记录：全实例最多一条 active；duration_seconds 由后端按时间区间计算
export const dailyTimeEntries = sqliteTable("daily_time_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: integer("task_id")
    .notNull()
    .references(() => dailyTasks.id),
  projectId: integer("project_id"),
  projectTaskId: integer("project_task_id"),
  startedAt: text("started_at").notNull(),
  endedAt: text("ended_at"),
  durationSeconds: integer("duration_seconds").notNull().default(0),
  status: text("status")
    .$type<DailyTimeEntryStatus>()
    .notNull()
    .default("active"),
  endReason: text("end_reason").$type<DailyTimeEntryEndReason>(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
// 项目共享任务；授权始终由 active 项目成员关系判断，不使用个人 user_id 列。
export const projectTasks = sqliteTable("project_tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull(),
  requirementId: integer("requirement_id"),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  type: text("type").$type<ProjectTaskType>().notNull(),
  assigneeUserId: integer("assignee_user_id").notNull(),
  confirmerUserId: integer("confirmer_user_id").notNull(),
  dueDate: text("due_date"),
  status: text("status")
    .$type<ProjectTaskStatus>()
    .notNull()
    .default("pending"),
  previousStatus: text("previous_status").$type<ProjectTaskStatus>(),
  version: integer("version").notNull().default(1),
  createdBy: integer("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
export const projectTaskSubmissions = sqliteTable("project_task_submissions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: integer("task_id")
    .notNull()
    .references(() => projectTasks.id),
  submittedBy: integer("submitted_by").notNull(),
  summary: text("summary").notNull().default(""),
  evidenceJson: text("evidence_json").notNull().default("[]"),
  createdAt: text("created_at").notNull(),
});
export const projectTaskReviews = sqliteTable("project_task_reviews", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  submissionId: integer("submission_id")
    .notNull()
    .unique()
    .references(() => projectTaskSubmissions.id),
  reviewerUserId: integer("reviewer_user_id").notNull(),
  result: text("result").$type<"approved" | "returned">().notNull(),
  reason: text("reason").notNull().default(""),
  createdAt: text("created_at").notNull(),
});
export const projectTaskActions = sqliteTable("project_task_actions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: integer("task_id")
    .notNull()
    .references(() => projectTasks.id),
  action: text("action")
    .$type<ProjectTaskAction | "created" | "edit">()
    .notNull(),
  actorUserId: integer("actor_user_id").notNull(),
  actorNameSnapshot: text("actor_name_snapshot").notNull(),
  reason: text("reason").notNull().default(""),
  payloadJson: text("payload_json").notNull().default("{}"),
  createdAt: text("created_at").notNull(),
});
export const deliveryAcceptanceRounds = sqliteTable(
  "delivery_acceptance_rounds",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    deliveryId: integer("delivery_id").notNull(),
    scopeVersionId: integer("scope_version_id").notNull(),
    roundNo: integer("round_no").notNull(),
    deliveryVersion: integer("delivery_version").notNull(),
    status: text("status")
      .$type<"pending" | "passed" | "failed" | "superseded">()
      .notNull(),
    deliveryNotes: text("delivery_notes").notNull().default(""),
    submittedBy: integer("submitted_by").notNull(),
    submittedAt: text("submitted_at").notNull(),
    completedBy: integer("completed_by"),
    completedAt: text("completed_at"),
  },
);
export const deliveryAcceptanceEvidence = sqliteTable(
  "delivery_acceptance_evidence",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    roundId: integer("round_id")
      .notNull()
      .references(() => deliveryAcceptanceRounds.id),
    kind: text("kind").$type<"text" | "url" | "file">().notNull(),
    sourceKind: text("source_kind")
      .$type<"manual" | "external_url" | "requirement_file">()
      .notNull(),
    sourceResourceId: integer("source_resource_id"),
    label: text("label").notNull(),
    content: text("content"),
    url: text("url"),
    mimeType: text("mime_type"),
    snapshotContent: blob("snapshot_content", { mode: "buffer" }),
    immutable: integer("immutable", { mode: "boolean" })
      .notNull()
      .default(false),
    contentHash: text("content_hash"),
    createdBy: integer("created_by").notNull(),
    createdAt: text("created_at").notNull(),
  },
);
export const deliveryAcceptanceItems = sqliteTable(
  "delivery_acceptance_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    roundId: integer("round_id")
      .notNull()
      .references(() => deliveryAcceptanceRounds.id),
    scopeItemId: integer("scope_item_id").notNull(),
    requirementId: integer("requirement_id").notNull(),
    requirementNo: text("requirement_no").notNull(),
    requirementName: text("requirement_name").notNull(),
    acceptanceCriteria: text("acceptance_criteria").notNull().default(""),
    result: text("result").$type<"passed" | "failed">().notNull(),
    reason: text("reason").notNull().default(""),
    recordedBy: integer("recorded_by").notNull(),
    recordedAt: text("recorded_at").notNull(),
  },
);
// 手动修正审计：只追加
export const dailyTimeEntryAudits = sqliteTable("daily_time_entry_audits", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  entryId: integer("entry_id")
    .notNull()
    .references(() => dailyTimeEntries.id),
  beforeStartedAt: text("before_started_at").notNull(),
  beforeEndedAt: text("before_ended_at"),
  afterStartedAt: text("after_started_at").notNull(),
  afterEndedAt: text("after_ended_at"),
  reason: text("reason").notNull().default(""),
  createdAt: text("created_at").notNull(),
});

export const todoLists = sqliteTable("todo_lists", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  title: text("title").notNull(),
  isPinned: integer("is_pinned", { mode: "boolean" }).notNull().default(false),
  isArchived: integer("is_archived", { mode: "boolean" })
    .notNull()
    .default(false),
  version: integer("version").notNull().default(1),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  archivedAt: text("archived_at"),
});

export const todoItems = sqliteTable("todo_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  listId: integer("list_id").references(() => todoLists.id, {
    onDelete: "set null",
  }),
  title: text("title").notNull(),
  notes: text("notes").notNull().default(""),
  dueDate: text("due_date"),
  isImportant: integer("is_important", { mode: "boolean" })
    .notNull()
    .default(false),
  isCompleted: integer("is_completed", { mode: "boolean" })
    .notNull()
    .default(false),
  completedAt: text("completed_at"),
  sortOrder: integer("sort_order").notNull().default(0),
  version: integer("version").notNull().default(1),
  scheduledTaskId: integer("scheduled_task_id").references(
    () => dailyTasks.id,
    { onDelete: "set null" },
  ),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const todoDocuments = sqliteTable("todo_documents", {
  userId: integer("user_id").primaryKey(),
  content: text("content").notNull().default(""),
  version: integer("version").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const todoEntries = sqliteTable("todo_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  content: text("content").notNull(),
  isCompleted: integer("is_completed", { mode: "boolean" })
    .notNull()
    .default(false),
  version: integer("version").notNull().default(1),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
