import { createHash, randomBytes, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
  defaultSopNodes,
  sopBranches,
  sopGraph,
  sopApproveSchema,
  sopDefinitionUpdateSchema,
  sopDefinitionInputSchema,
  sopDefinitionDraftSchema,
  sopDefinitionDraftSchemaForSkills,
  sopDefinitionPublishSchemaForSkills,
  sopWorkflowCreateSchema,
  sopWorkflowSaveSchema,
  sopWorkflowCopySchema,
  sopWorkflowIdSchema,
  sopWorkflowStatusUpdateSchema,
  sopFeedbackCreateSchema,
  sopFeedbackListSchema,
  sopInputSchema,
  sopLifecycleSchema,
  sopHarnessApproveSchema,
  sopHarnessBindingCreateSchema,
  sopHarnessBindingPermissionsSchema,
  sopRequirementSyncPreviewSchema,
  sopRequirementSyncConfirmSchema,
  type RequirementListQuery,
  sopHarnessInputSchema,
  sopHarnessLifecycleSchema,
  sopHarnessResumeSchema,
  sopHarnessReturnSchema,
  sopHarnessSkipSchema,
  sopHarnessStartSchema,
  sopHarnessWorkflowCreateSchema,
  sopHarnessWorkflowGetSchema,
  sopHarnessWorkflowListSchema,
  sopHarnessWorkflowUpdateSchema,
  sopSessionDecisionSchema,
  sopHarnessSubmitSchema,
  sopCapabilityReportSchema,
  sopHarnessCapabilityReportSchema,
  sopReturnSchema,
  sopRestorePublishedVersionSchema,
  sopSkipSchema,
  sopStartSchema,
  sopRunSchema,
  sopConfigFileSchema,
  instantiateSopWorkflow,
  sopSubmitSchema,
  sopVersionSchema,
  type SopDefinitionInput,
  type SopExecutionPackage,
  type SopOverview,
  type SopRun,
  type SopRunSummary,
  type SopHarnessBindingPermissions,
  type SopRequirementSyncPreview,
  type SopRequirementReference,
  type SopSkill,
  type SopStep,
  type SopSubmit,
  type SopTemplate,
  type SopHarnessBinding,
  type SopHarnessBindingIssued,
  type SopPublishedVersion,
  type SopPublishedVersionSummary,
  type SopFeedback,
  type SopFeedbackCreate,
  type SopWorkflowDetail,
  type SopWorkflowSummary,
  type SopWorkflowStatus,
  type SopWorkflowVersion,
  type SopWorkflowVersionSummary,
  type SopActionSource,
  type SopCapabilityReport,
  type SopCapabilityCheck,
  type SopCapabilityRequirement,
} from "@superpm/shared";
import { currentUserScope, type UserScope } from "../db/scope.js";
import {
  SopSessions,
  summarySession,
  type SessionColumns,
} from "./sop-sessions.js";
import { DomainError } from "./domain-error.js";
import { getSopSkills } from "./sop-skills.js";
import { SopLibraryService } from "./sop-library.js";
import {
  SopSkillManagerService,
  type SkillRoots,
} from "./sop-skill-manager.js";
import { SopCapabilityService } from "./sop-capabilities.js";
import { RequirementService } from "./requirements.js";
import { RequirementProgressService } from "./requirement-progress.js";
import { ArtifactService } from "./artifacts.js";
import { assertRequirementAccess } from "./requirement-access.js";
import { SopRequirementService } from "./sop-requirements.js";

interface TemplateRow {
  version: number;
  draft_json: string;
  published_json: string | null;
}
interface WorkflowRow extends TemplateRow {
  id: string;
  status: SopWorkflowStatus;
}
interface RunRow {
  document_json: string;
}
interface GrantRow {
  run_id: number;
  user_id: number;
  authorization_id?: number;
  harness_binding_id?: number | null;
}
interface HarnessBindingRow {
  id: number;
  user_id: number;
  expires_at: string;
  is_admin: number;
  can_execute: number;
  can_read_requirements: number;
  can_sync_memory: number;
  can_create_workflow: number;
  can_edit_workflow: number;
}
interface HarnessStartRow {
  request_hash: string;
  run_id: number;
}
interface HarnessResumeRow {
  request_hash: string;
  run_id: number;
}
interface PublishedVersionRow {
  version: number;
  published_at: string;
  definition_json: string;
}
interface FeedbackRow {
  id: number;
  user_id: number;
  run_id: number;
  sop_version: number;
  node_id: SopFeedback["nodeId"];
  type: SopFeedback["type"];
  reason: string;
  context: string;
  source_event_type: string | null;
  source_event_reason: string | null;
  source_event_created_at: string | null;
  created_at: string;
}
type SopHarnessRunMetadata = Pick<
  SopRun,
  | "title"
  | "status"
  | "currentNodeId"
  | "version"
  | "sopVersion"
  | "updatedAt"
  | "workflowId"
  | "workflowName"
>;
interface SopHarnessRunMetadataWithId extends SopHarnessRunMetadata {
  runId: number;
  requirement?: SopRun["requirement"];
}
interface RequirementSyncResult {
  operationId: string;
  requirementId: number;
  version: string;
  created: boolean;
}
interface RequirementSyncOperationRow {
  operation_id: string;
  user_id: number;
  run_id: number;
  binding_id: number;
  requirement_id: number;
  target_hash: string;
  node_id: string;
  revision: number;
  append_block: string | null;
  append_block_hash: string;
  expected_memory_version: string | null;
  status: "pending" | "completed" | "conflict" | "expired";
  idempotency_key: string;
  expires_at: string;
  result_json: string | null;
}
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function syncMarkers(runId: number, nodeId: string, revision: number) {
  const source = `sop-run:${runId}:node:${nodeId}:revision:${revision}`;
  return { start: `<!-- ${source} -->`, end: `<!-- /${source} -->` };
}
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Explicit ownership is mandatory even for administrators and local MCP callers. */
export class SopService {
  private readonly sessions: SopSessions;
  readonly library: SopLibraryService;
  readonly capabilities: SopCapabilityService;
  readonly skillManager: SopSkillManagerService;
  readonly requirementReads?: SopRequirementService;

  constructor(
    private readonly db: Database.Database,
    private readonly requirementServices?: {
      requirements: RequirementService;
      artifacts: ArtifactService;
      progress: RequirementProgressService;
    },
    options?: SkillRoots & { workspace: string },
    sessionId?: string,
  ) {
    this.sessions = new SopSessions(db, sessionId);
    this.capabilities = new SopCapabilityService(db, options?.workspace);
    this.skillManager = new SopSkillManagerService(
      db,
      this.capabilities,
      options,
    );
    this.library = new SopLibraryService(db, this);
    if (requirementServices)
      this.requirementReads = new SopRequirementService(
        requirementServices.requirements,
        requirementServices.artifacts,
        requirementServices.progress,
        (token) => this.requirementReadScopeForHarness(token),
      );
  }

  overview(): SopOverview {
    const userId = this.owner();
    this.expireSyncPreviews(userId);
    return {
      workflows: this.listWorkflows().workflows,
      template: this.template(userId),
      skills: this.capabilities
        .skillsForOwner(userId)
        .map(
          ({
            instructions: _instructions,
            resources: _resources,
            sourceDirectory: _sourceDirectory,
            originalDirectory: _originalDirectory,
            ...summary
          }) => summary,
        ),
      mcps: this.capabilities.mcpsForOwner(userId),
      runs: this.runSummaries(userId),
    };
  }

  listRunsForRequirement(requirementId: number): { runs: SopRunSummary[] } {
    const userId = this.owner();
    this.readableRequirement(requirementId);
    this.expireSyncPreviews(userId);
    return { runs: this.runSummaries(userId, requirementId) };
  }

  private readableRequirement(requirementId: number): SopRequirementReference {
    try {
      const row = assertRequirementAccess(this.db, requirementId);
      return {
        id: row.id,
        requirementNo: row.requirement_no as string,
        name: row.name as string,
      };
    } catch (error) {
      if (error instanceof DomainError && error.code === "NOT_FOUND")
        throw new DomainError("NOT_FOUND", "需求不存在", 404);
      throw error;
    }
  }

  private runSummaries(
    userId: number,
    requirementId?: number,
  ): SopRunSummary[] {
    const rows = this.db
      .prepare(
        `SELECT r.document_json,s.session_key,s.last_active_at,q.request_id,q.session_key AS request_key,q.expires_at
      FROM sop_runs r LEFT JOIN sop_run_sessions s ON s.run_id=r.id AND s.user_id=r.user_id
      LEFT JOIN sop_session_requests q ON q.run_id=r.id AND q.user_id=r.user_id AND q.expires_at>?
      WHERE r.user_id=?
      ${requirementId === undefined ? "" : "AND json_extract(document_json,'$.requirement.id')=?"}
      ORDER BY r.updated_at DESC,r.id DESC`,
      )
      .all(
        new Date().toISOString(),
        ...(requirementId === undefined ? [userId] : [userId, requirementId]),
      ) as (RunRow & SessionColumns)[];
    return rows.map(({ document_json, ...activity }) => {
      const run = this.normalizeRun(document_json, userId);
      const {
        id,
        title,
        status,
        currentNodeId,
        sopVersion,
        updatedAt,
        workflowId,
        workflowName,
        requirement,
      } = run;
      return {
        id,
        title,
        status,
        currentNodeId,
        sopVersion,
        updatedAt,
        workflowId,
        workflowName,
        ...summarySession(activity),
        currentNodeName:
          run.definition.nodes.find((node) => node.id === currentNodeId)
            ?.name ?? null,
        ...(requirement && { requirement }),
      };
    });
  }

  listWorkflows(): { workflows: SopWorkflowSummary[] } {
    const userId = this.owner();
    const rows = this.db
      .prepare(
        "SELECT id,status,version,draft_json,published_json FROM sop_workflows WHERE user_id=? ORDER BY updated_at DESC,id",
      )
      .all(userId) as WorkflowRow[];
    return {
      workflows: rows.map((row) => {
        const { template: _template, ...summary } = this.workflowFromRow(
          userId,
          row,
        );
        return summary;
      }),
    };
  }

  createWorkflow(input: unknown = {}): SopWorkflowDetail {
    const userId = this.owner();
    const parsed = sopWorkflowCreateSchema.parse(input);
    return this.insertWorkflow(userId, { ...parsed, nodes: [] });
  }

  private validateHarnessDraft(
    userId: number,
    draft: SopDefinitionInput,
    partial = false,
  ) {
    if (draft.nodes.length) {
      const validate = partial
        ? sopDefinitionDraftSchemaForSkills
        : sopDefinitionPublishSchemaForSkills;
      const checked = validate(
        this.capabilities.skillsForOwner(userId).map((item) => item.id),
        this.capabilities.mcpsForOwner(userId).map((item) => item.id),
      ).safeParse(draft);
      if (!checked.success) {
        const issue = checked.error.issues[0]!;
        throw new DomainError(
          "INVALID_WORKFLOW",
          issue.path.join(".") + " " + issue.message,
          400,
        );
      }
    }
  }
  listWorkflowsForHarness(token: string, input: unknown) {
    const { keyword, page, pageSize } =
      sopHarnessWorkflowListSchema.parse(input);
    return this.db
      .transaction(() => {
        const { user_id: userId } = this.harnessBinding(
          token,
          "can_edit_workflow",
        );
        const filter =
          "FROM sop_workflows WHERE user_id=? AND (instr(lower(json_extract(draft_json,'$.name')),lower(?))>0 OR id=?)";
        const args = [userId, keyword, keyword];
        const { total } = this.db
          .prepare("SELECT COUNT(*) AS total " + filter)
          .get(...args) as { total: number };
        const workflows = this.db
          .prepare(
            `SELECT id AS workflowId,status,version AS draftVersion,json_extract(draft_json,'$.name') AS name,json_array_length(draft_json,'$.nodes') AS nodeCount,json_extract(published_json,'$.version') AS publishedVersion,updated_at AS updatedAt ${filter} ORDER BY updated_at DESC,id LIMIT ? OFFSET ?`,
          )
          .all(...args, pageSize, (page - 1) * pageSize);
        return { workflows, total, page, pageSize };
      })
      .immediate();
  }
  getWorkflowForHarness(token: string, input: unknown) {
    const { workflowId } = sopHarnessWorkflowGetSchema.parse(input);
    return this.db
      .transaction(() => {
        const { user_id: userId } = this.harnessBinding(
          token,
          "can_edit_workflow",
        );
        const { template, draftVersion, publishedVersion, status } =
          this.workflowForOwner(userId, workflowId);
        return {
          workflowId,
          draftVersion,
          publishedVersion,
          status,
          draft: template.draft,
          editPath: "/sop?workflowId=" + workflowId,
        };
      })
      .immediate();
  }
  updateWorkflowForHarness(token: string, input: unknown) {
    const {
      workflowId,
      expectedVersion,
      nodeChanges,
      nodes,
      name,
      description,
    } = sopHarnessWorkflowUpdateSchema.parse(input);
    this.assertNoCredentialDisclosure(token, input);
    return this.db
      .transaction(() => {
        const { user_id: userId } = this.harnessBinding(
          token,
          "can_edit_workflow",
        );
        const current = this.workflowForOwner(userId, workflowId);
        this.version(current.draftVersion, expectedVersion);
        if (nodes && nodeChanges)
          throw new DomainError(
            "INVALID_WORKFLOW",
            "局部修改和整体替换不能同时提交。",
          );
        const draft = current.template.draft;
        const before = JSON.stringify(draft);
        if (name !== undefined) draft.name = name;
        if (description !== undefined) draft.description = description;
        if (nodes) draft.nodes = nodes;
        if (nodeChanges) {
          const byId = new Map(draft.nodes.map((n) => [n.id, n]));
          for (const { id, branch, ...fields } of nodeChanges) {
            const node = byId.get(id);
            if (!node)
              throw new DomainError(
                "INVALID_WORKFLOW",
                "节点不存在或重复修改，请重新读取草稿。",
              );
            byId.delete(id);
            Object.assign(node, fields);
            if (branch === null) delete node.branch;
            else if (branch) node.branch = branch;
          }
        }
        if (
          name === undefined &&
          description === undefined &&
          !nodes &&
          !nodeChanges
        )
          throw new DomainError("INVALID_WORKFLOW", "请指定要修改的内容。");
        const changed = before !== JSON.stringify(draft);
        if (changed) {
          if (nodes || nodeChanges)
            this.validateHarnessDraft(
              userId,
              draft,
              !!nodeChanges &&
                !nodeChanges.some(
                  (n) => n.nextIds !== undefined || n.branch !== undefined,
                ),
            );
          this.updateWorkflow(userId, workflowId, expectedVersion, { draft });
        }
        return {
          workflowId,
          changed,
          name: draft.name,
          nodeCount: draft.nodes.length,
          draftVersion: expectedVersion + Number(changed),
          publishedVersion: current.publishedVersion,
          editPath: "/sop?workflowId=" + workflowId,
        };
      })
      .immediate();
  }
  createWorkflowForHarness(token: string, input: unknown) {
    const { idempotencyKey, ...draft } =
      sopHarnessWorkflowCreateSchema.parse(input);
    this.assertNoCredentialDisclosure(token, input);
    return this.db
      .transaction(() => {
        const binding = this.harnessBinding(token, "can_create_workflow");
        const userId = binding.user_id;
        const requestHash = hash(JSON.stringify(draft));
        const previous = this.db
          .prepare(
            "SELECT workflow_id,request_hash FROM sop_workflow_create_requests WHERE binding_id=? AND user_id=? AND idempotency_key=?",
          )
          .get(binding.id, userId, idempotencyKey) as
          { workflow_id: string; request_hash: string } | undefined;
        if (previous && previous.request_hash !== requestHash)
          throw new DomainError(
            "IDEMPOTENCY_CONFLICT",
            "创建请求标识已用于不同内容",
            409,
          );
        let workflowId = previous?.workflow_id;
        if (!workflowId) {
          this.validateHarnessDraft(userId, draft);
          workflowId = this.insertWorkflow(userId, draft).id;
          this.db
            .prepare(
              "INSERT INTO sop_workflow_create_requests(binding_id,user_id,idempotency_key,request_hash,workflow_id) VALUES(?,?,?,?,?)",
            )
            .run(binding.id, userId, idempotencyKey, requestHash, workflowId);
        }
        return {
          workflowId,
          name: draft.name,
          nodeCount: draft.nodes.length,
          created: !previous,
          editPath: "/sop?workflowId=" + encodeURIComponent(workflowId),
        };
      })
      .immediate();
  }

  createWorkflowFromConfig(input: unknown): SopWorkflowDetail {
    const userId = this.owner();
    const config = sopConfigFileSchema.parse(input);
    if (config.kind !== "workflow")
      throw new DomainError(
        "VALIDATION_ERROR",
        "仅工作流配置可以创建工作流草稿",
      );
    const draft = instantiateSopWorkflow(config.content, randomUUID);
    return this.db
      .transaction(() => this.insertWorkflow(userId, draft))
      .immediate();
  }

  getWorkflow(workflowId: string): SopWorkflowDetail {
    return this.workflowForOwner(this.owner(), workflowId);
  }

  saveWorkflow(workflowId: string, input: unknown): SopWorkflowDetail {
    const userId = this.owner();
    const parsed = sopWorkflowSaveSchema.parse(input);
    const definition = this.draftDefinition(parsed.definition);
    return this.db
      .transaction(() => {
        this.workflowForOwner(userId, workflowId);
        this.updateWorkflow(userId, workflowId, parsed.expectedVersion, {
          draft: definition,
        });
        return this.workflowForOwner(userId, workflowId);
      })
      .immediate();
  }

  publishWorkflow(workflowId: string, input: unknown): SopWorkflowDetail {
    const userId = this.owner();
    const parsed = sopVersionSchema.parse(input);
    return this.db
      .transaction(() =>
        this.publishWorkflowForOwner(
          userId,
          workflowId,
          parsed.expectedVersion,
        ),
      )
      .immediate();
  }

  copyWorkflow(workflowId: string, input: unknown = {}): SopWorkflowDetail {
    const userId = this.owner();
    const parsed = sopWorkflowCopySchema.parse(input);
    return this.db
      .transaction(() => {
        const source = this.workflowForOwner(userId, workflowId);
        const draft = this.editableDefinition(source.template.draft);
        if (parsed.name !== undefined) draft.name = parsed.name;
        return this.insertWorkflow(userId, draft);
      })
      .immediate();
  }

  setWorkflowStatus(workflowId: string, input: unknown): SopWorkflowDetail {
    const userId = this.owner();
    const parsed = sopWorkflowStatusUpdateSchema.parse(input);
    return this.db
      .transaction(() => {
        this.workflowForOwner(userId, workflowId);
        this.updateWorkflow(userId, workflowId, parsed.expectedVersion, {
          status: parsed.status,
        });
        return this.workflowForOwner(userId, workflowId);
      })
      .immediate();
  }

  deleteWorkflow(workflowId: string, input: unknown): void {
    const userId = this.owner();
    const parsed = sopVersionSchema.parse(input);
    this.db
      .transaction(() => {
        const workflow = this.workflowForOwner(userId, workflowId);
        this.version(workflow.draftVersion, parsed.expectedVersion);
        const history = this.db
          .prepare(
            "SELECT version FROM sop_workflow_versions WHERE user_id=? AND workflow_id=? LIMIT 1",
          )
          .get(userId, workflowId);
        if (workflow.runCount > 0 || workflow.template.published || history)
          throw new DomainError(
            "WORKFLOW_IN_USE",
            "工作流已有发布历史或运行记录，请停用以保留记录",
            409,
          );
        const result = this.db
          .prepare(
            "DELETE FROM sop_workflows WHERE user_id=? AND id=? AND version=?",
          )
          .run(userId, workflowId, parsed.expectedVersion);
        if (result.changes !== 1) this.conflict();
      })
      .immediate();
  }

  listWorkflowVersions(workflowId: string): {
    versions: SopWorkflowVersionSummary[];
  } {
    const userId = this.owner();
    this.workflowForOwner(userId, workflowId);
    const rows = this.db
      .prepare(
        "SELECT version,published_at FROM sop_workflow_versions WHERE user_id=? AND workflow_id=? ORDER BY version DESC",
      )
      .all(userId, workflowId) as Pick<
      PublishedVersionRow,
      "version" | "published_at"
    >[];
    return {
      versions: rows.map((row) => ({
        workflowId,
        version: row.version,
        publishedAt: row.published_at,
      })),
    };
  }

  getWorkflowVersion(workflowId: string, version: number): SopWorkflowVersion {
    return this.workflowVersionForOwner(this.owner(), workflowId, version);
  }

  restoreWorkflowVersion(
    workflowId: string,
    version: number,
    input: unknown,
  ): SopWorkflowDetail {
    const userId = this.owner();
    const parsed = sopRestorePublishedVersionSchema.parse(input);
    return this.db
      .transaction(() => {
        const workflow = this.workflowForOwner(userId, workflowId);
        this.version(workflow.draftVersion, parsed.expectedVersion);
        const snapshot = this.workflowVersionForOwner(
          userId,
          workflowId,
          version,
        );
        this.updateWorkflow(userId, workflowId, parsed.expectedVersion, {
          draft: this.draftDefinition(
            this.editableDefinition(snapshot.definition),
          ),
        });
        return this.workflowForOwner(userId, workflowId);
      })
      .immediate();
  }

  createHarnessBinding(input: unknown): SopHarnessBindingIssued {
    const userId = this.owner();
    const parsed = sopHarnessBindingCreateSchema.parse(input);
    const now = new Date();
    const createdAt = now.toISOString();
    const expiresAt = new Date(
      now.getTime() + parsed.expiresInDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    const permissions: SopHarnessBindingPermissions = parsed.permissions ?? {
      execute: true,
      requirementRead: false,
      memorySync: false,
    };
    const harnessToken = "sop_harness_" + randomBytes(32).toString("base64url");
    const result = this.db
      .prepare(
        "INSERT INTO sop_harness_bindings(user_id,name,scope,token_hash,created_at,expires_at,can_execute,can_read_requirements,can_sync_memory,can_create_workflow,can_edit_workflow) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        userId,
        parsed.name,
        "sop:execute",
        hash(harnessToken),
        createdAt,
        expiresAt,
        Number(permissions.execute),
        Number(permissions.requirementRead),
        Number(permissions.memorySync),
        Number(permissions.workflowCreate ?? false),
        Number(permissions.workflowEdit ?? false),
      );
    return {
      id: Number(result.lastInsertRowid),
      name: parsed.name,
      scope: "sop:execute",
      permissions,
      createdAt,
      expiresAt,
      revokedAt: null,
      lastUsedAt: null,
      harnessToken,
    };
  }

  listHarnessBindings(): { bindings: SopHarnessBinding[] } {
    const userId = this.owner();
    const rows = this.db
      .prepare(
        "SELECT id,name,scope,can_execute,can_read_requirements,can_sync_memory,can_create_workflow,can_edit_workflow,created_at,expires_at,revoked_at,last_used_at FROM sop_harness_bindings WHERE user_id=? ORDER BY created_at DESC,id DESC",
      )
      .all(userId) as {
      id: number;
      name: string;
      scope: "sop:execute";
      can_execute: number;
      can_read_requirements: number;
      can_sync_memory: number;
      can_create_workflow: number;
      can_edit_workflow: number;
      created_at: string;
      expires_at: string;
      revoked_at: string | null;
      last_used_at: string | null;
    }[];
    return {
      bindings: rows.map((row) => ({
        id: row.id,
        name: row.name,
        scope: row.scope,
        permissions: {
          execute: Boolean(row.can_execute),
          requirementRead: Boolean(row.can_read_requirements),
          memorySync: Boolean(row.can_sync_memory),
          ...(row.can_create_workflow && { workflowCreate: true }),
          ...(row.can_edit_workflow && { workflowEdit: true }),
        },
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        revokedAt: row.revoked_at,
        lastUsedAt: row.last_used_at,
      })),
    };
  }

  updateHarnessBindingPermissions(
    id: number,
    input: unknown,
  ): SopHarnessBinding {
    const userId = this.owner();
    const permissions = sopHarnessBindingPermissionsSchema.parse(input);
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new DomainError("VALIDATION_ERROR", "Harness 授权 ID 无效");
    const changed = this.db
      .prepare(
        `UPDATE sop_harness_bindings SET can_execute=?,can_read_requirements=?,can_sync_memory=?,can_create_workflow=?,can_edit_workflow=?
        WHERE id=? AND user_id=? AND revoked_at IS NULL AND expires_at>? AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='active')`,
      )
      .run(
        Number(permissions.execute),
        Number(permissions.requirementRead),
        Number(permissions.memorySync),
        Number(permissions.workflowCreate ?? false),
        Number(permissions.workflowEdit ?? false),
        id,
        userId,
        new Date().toISOString(),
        userId,
      );
    if (changed.changes !== 1)
      throw new DomainError("NOT_FOUND", "Harness 授权不存在", 404);
    return this.listHarnessBindings().bindings.find((item) => item.id === id)!;
  }

  revokeHarnessBinding(id: number): void {
    const userId = this.owner();
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new DomainError("VALIDATION_ERROR", "Harness 授权 ID 无效");
    this.db
      .transaction(() => {
        const row = this.db
          .prepare(
            "SELECT id FROM sop_harness_bindings WHERE id=? AND user_id=?",
          )
          .get(id, userId);
        if (!row) throw new DomainError("NOT_FOUND", "Harness 授权不存在", 404);
        const revokedAt = new Date().toISOString();
        this.db
          .prepare(
            "UPDATE sop_harness_bindings SET revoked_at=COALESCE(revoked_at,?) WHERE id=? AND user_id=?",
          )
          .run(revokedAt, id, userId);
        this.db
          .prepare(
            "UPDATE sop_execution_grants SET revoked_at=COALESCE(revoked_at,?) WHERE harness_binding_id=? AND user_id=? AND revoked_at IS NULL",
          )
          .run(revokedAt, id, userId);
      })
      .immediate();
  }

  /** Compatibility endpoints always address legacy-<owner>; custom workflows need an ID. */
  saveDefinition(input: unknown): SopTemplate {
    const userId = this.owner();
    const parsed = sopDefinitionUpdateSchema.parse(input);
    this.draftDefinition(this.editableDefinition(parsed.definition));
    return this.db
      .transaction(() => {
        const workflowId = this.ensureLegacyWorkflow(userId);
        this.updateWorkflow(userId, workflowId, parsed.expectedVersion, {
          draft: parsed.definition,
        });
        return this.template(userId);
      })
      .immediate();
  }

  publish(input: unknown): SopTemplate {
    const userId = this.owner();
    const parsed = sopVersionSchema.parse(input);
    return this.db
      .transaction(() => {
        const workflowId = this.ensureLegacyWorkflow(userId);
        this.publishWorkflowForOwner(
          userId,
          workflowId,
          parsed.expectedVersion,
          true,
        );
        return this.template(userId);
      })
      .immediate();
  }

  listPublishedVersions(): { versions: SopPublishedVersionSummary[] } {
    const userId = this.owner();
    this.db.transaction(() => this.ensureLegacyWorkflow(userId)).immediate();
    return {
      versions: this.listWorkflowVersions(`legacy-${userId}`).versions.map(
        ({ workflowId: _workflowId, ...version }) => version,
      ),
    };
  }

  getPublishedVersion(version: number): SopPublishedVersion {
    const userId = this.owner();
    this.db.transaction(() => this.ensureLegacyWorkflow(userId)).immediate();
    const { workflowId: _workflowId, ...snapshot } =
      this.workflowVersionForOwner(userId, `legacy-${userId}`, version);
    return snapshot;
  }

  restorePublishedVersion(version: number, input: unknown): SopTemplate {
    const userId = this.owner();
    const parsed = sopRestorePublishedVersionSchema.parse(input);
    return this.db
      .transaction(() => {
        const workflowId = this.ensureLegacyWorkflow(userId);
        const workflow = this.workflowForOwner(userId, workflowId);
        this.version(workflow.draftVersion, parsed.expectedVersion);
        const snapshot = this.workflowVersionForOwner(
          userId,
          workflowId,
          version,
        );
        this.updateWorkflow(userId, workflowId, parsed.expectedVersion, {
          draft: copy(snapshot.definition),
        });
        return this.template(userId);
      })
      .immediate();
  }
  start(input: unknown): SopRun {
    const userId = this.owner();
    const parsed = sopStartSchema.parse(input);
    return this.db
      .transaction(() => this.createRun(userId, parsed))
      .immediate();
  }

  startHarnessExecution(
    token: string,
    input: unknown,
  ): SopHarnessRunMetadataWithId {
    const parsed = sopHarnessStartSchema.parse(input);
    return this.db
      .transaction(() => {
        const binding = this.harnessBinding(token);
        let requirement: SopRequirementReference | undefined;
        if (parsed.requirementId !== undefined) {
          if (!this.requirementReads) this.unauthorized();
          requirement = this.requirementReads.referenceForHarness(
            token,
            parsed.requirementId,
          );
        }
        const request = {
          workflowId: parsed.workflowId ?? `legacy-${binding.user_id}`,
          title: parsed.title,
          brief: parsed.brief,
          expectedSopVersion: parsed.expectedSopVersion,
          startNodeId: parsed.startNodeId,
          requirementId: parsed.requirementId,
          idempotencyKey: parsed.idempotencyKey,
        };
        this.assertNoCredentialDisclosure(token, request);
        const requestHash = hash(JSON.stringify(request));
        const previous = this.db
          .prepare(
            "SELECT request_hash,run_id FROM sop_harness_start_idempotency WHERE binding_id=? AND user_id=? AND idempotency_key=?",
          )
          .get(binding.id, binding.user_id, parsed.idempotencyKey) as
          HarnessStartRow | undefined;
        if (previous) {
          const run = this.run(previous.run_id, binding.user_id);
          const legacyHash =
            parsed.workflowId === undefined &&
            parsed.startNodeId === undefined &&
            parsed.requirementId === undefined
              ? hash(
                  JSON.stringify({
                    title: parsed.title,
                    brief: parsed.brief,
                    expectedSopVersion: parsed.expectedSopVersion,
                    idempotencyKey: parsed.idempotencyKey,
                  }),
                )
              : null;
          if (
            previous.request_hash !== requestHash &&
            !(
              run.workflowId === `legacy-${binding.user_id}` &&
              previous.request_hash === legacyHash
            )
          )
            throw new DomainError(
              "IDEMPOTENCY_CONFLICT",
              "此请求标识已用于不同内容",
              409,
            );
          this.sessions.check(binding, run.id);
          return this.harnessMetadata(run);
        }
        const run = this.createRun(binding.user_id, parsed, requirement);
        this.sessions.bind(binding, run.id);
        if (run.status === "active") this.issueHarnessGrant(binding, run.id);
        this.db
          .prepare(
            "INSERT INTO sop_harness_start_idempotency(binding_id,user_id,idempotency_key,request_hash,run_id,created_at) VALUES (?,?,?,?,?,?)",
          )
          .run(
            binding.id,
            binding.user_id,
            parsed.idempotencyKey,
            requestHash,
            run.id,
            new Date().toISOString(),
          );
        return this.harnessMetadata(run);
      })
      .immediate();
  }

  resumeHarnessExecution(
    token: string,
    input: unknown,
  ): SopHarnessRunMetadataWithId {
    const parsed = sopHarnessResumeSchema.parse(input);
    return this.db
      .transaction(() => {
        const binding = this.harnessBinding(token);
        const request = {
          runId: parsed.runId,
          expectedVersion: parsed.expectedVersion,
          idempotencyKey: parsed.idempotencyKey,
        };
        this.assertNoCredentialDisclosure(token, request);
        const requestHash = hash(JSON.stringify(request));
        const previous = this.db
          .prepare(
            "SELECT request_hash,run_id FROM sop_harness_resume_idempotency WHERE binding_id=? AND user_id=? AND idempotency_key=?",
          )
          .get(binding.id, binding.user_id, parsed.idempotencyKey) as
          HarnessResumeRow | undefined;
        if (previous) {
          if (previous.request_hash !== requestHash)
            throw new DomainError(
              "IDEMPOTENCY_CONFLICT",
              "此请求标识已用于不同内容",
              409,
            );
          this.sessions.check(binding, previous.run_id);
          return this.harnessMetadata(
            this.run(previous.run_id, binding.user_id),
          );
        }
        const run = this.run(parsed.runId, binding.user_id);
        this.version(run.version, parsed.expectedVersion);
        if (run.status !== "paused") this.inactive();
        this.sessions.check(binding, run.id);
        this.sessions.bind(binding, run.id);
        this.revoke(run.id, binding.user_id);
        run.status = "active";
        this.event(run, "resume", "已恢复");
        this.write(run, binding.user_id);
        this.issueHarnessGrant(binding, run.id);
        this.db
          .prepare(
            "INSERT INTO sop_harness_resume_idempotency(binding_id,user_id,idempotency_key,request_hash,run_id,created_at) VALUES (?,?,?,?,?,?)",
          )
          .run(
            binding.id,
            binding.user_id,
            parsed.idempotencyKey,
            requestHash,
            run.id,
            new Date().toISOString(),
          );
        return this.harnessMetadata(run);
      })
      .immediate();
  }

  getRun(id: number): SopRun {
    const userId = this.owner();
    this.expireSyncPreviews(userId);
    return { ...this.run(id, userId), ...this.sessions.info(userId, id) };
  }

  currentHarnessSession(token: string) {
    return this.db
      .transaction(() => {
        const binding = this.harnessBinding(token);
        const { label, runId } = this.sessions.current(binding);
        if (!runId) return { label, run: null };
        this.harnessAuthorization(token, runId);
        return {
          label,
          run: this.harnessMetadata(this.run(runId, binding.user_id)),
        };
      })
      .immediate();
  }
  requestSessionTakeover(token: string, runId: number) {
    return this.db
      .transaction(() => {
        const binding = this.harnessBinding(token);
        const run = this.run(runId, binding.user_id);
        if (run.status !== "active" && run.status !== "paused") this.inactive();
        return this.sessions.request(binding, runId, run.status === "paused");
      })
      .immediate();
  }
  decideSessionTakeover(id: number, input: unknown) {
    const parsed = sopSessionDecisionSchema.parse(input);
    return this.mutate(id, parsed.expectedVersion, (run, user) => {
      if (run.status !== "active" && run.status !== "paused") this.inactive();
      const bindingId = this.sessions.decide(
        user,
        id,
        parsed.requestId,
        parsed.approve,
      );
      if (bindingId) {
        const binding = this.db
          .prepare(
            "SELECT * FROM sop_harness_bindings WHERE id=? AND user_id=? AND can_execute=1 AND scope='sop:execute' AND revoked_at IS NULL AND expires_at>?",
          )
          .get(bindingId, user, new Date().toISOString()) as
          HarnessBindingRow | undefined;
        if (!binding) this.unauthorized();
        this.revoke(id, user);
        if (run.status === "active") this.issueHarnessGrant(binding, id);
      }
      this.event(
        run,
        "session_transfer",
        bindingId
          ? "已确认接管，执行会话更新为" +
              this.sessions.info(user, id).session!.label
          : "已拒绝会话接管",
      );
    });
  }
  private expireSyncPreviews(userId: number) {
    this.db
      .prepare(
        `UPDATE sop_requirement_sync_operations SET status='expired', append_block=NULL
      WHERE user_id=? AND status='pending' AND expires_at<=?`,
      )
      .run(userId, new Date().toISOString());
  }

  private syncTarget(
    userId: number,
    runId: number,
    bindingId: number,
    requirementId: number,
    nodeId: string,
    revision: number,
  ) {
    const run = this.run(runId, userId);
    this.requireOwnerBinding(userId, bindingId, "can_sync_memory");
    if (run.requirement?.id !== requirementId || !this.requirementServices)
      throw new DomainError("NOT_FOUND", "需求不存在", 404);
    const step = run.steps.find((item) => item.nodeId === nodeId);
    const submission = step?.submissions.find(
      (item) => item.revision === revision,
    );
    if (
      step?.status !== "approved" ||
      step.acceptedRevision !== revision ||
      step.revision !== revision ||
      submission?.status !== "review" ||
      !submission.content.trim()
    )
      throw new DomainError(
        "APPROVAL_CONFLICT",
        "仅能同步当前已确认且有交付物的修订，请刷新运行",
        409,
      );
    const target = this.readableRequirement(requirementId);
    const artifacts = this.requirementServices.artifacts;
    const memory = artifacts.readWritableMemory(requirementId);
    return { target, memory, artifacts };
  }

  previewRequirementSync(
    runId: number,
    input: unknown,
  ): SopRequirementSyncPreview {
    const userId = this.owner();
    const {
      bindingId,
      requirementId,
      nodeId,
      revision,
      content,
      idempotencyKey,
    } = sopRequirementSyncPreviewSchema.parse(input);
    if (/sop_harness_[A-Za-z0-9_-]{43}/.test(JSON.stringify(input)))
      throw new DomainError(
        "EXECUTION_CREDENTIAL_DISCLOSURE",
        "同步内容不得包含 Harness 凭据",
        400,
      );
    if (/<!--\s*\/?sop-run:/i.test(content))
      throw new DomainError(
        "VALIDATION_ERROR",
        "结论中不能包含其他 SOP 同步标记",
      );
    this.expireSyncPreviews(userId);
    return this.db
      .transaction(() => {
        const { target, memory } = this.syncTarget(
          userId,
          runId,
          bindingId,
          requirementId,
          nodeId,
          revision,
        );
        const { start, end } = syncMarkers(runId, nodeId, revision);
        const appendBlock = `${start}\n### SOP 运行 #${runId} · ${nodeId} · 修订 r${revision}\n\n${content}\n${end}`;
        const targetHash = hash(JSON.stringify(target));
        const digest = hash(appendBlock);
        const previous = this.db
          .prepare(
            `SELECT * FROM sop_requirement_sync_operations WHERE user_id=? AND idempotency_key=?`,
          )
          .get(userId, idempotencyKey) as
          RequirementSyncOperationRow | undefined;
        if (
          previous &&
          (previous.run_id !== runId ||
            previous.binding_id !== bindingId ||
            previous.requirement_id !== requirementId ||
            previous.node_id !== nodeId ||
            previous.revision !== revision ||
            previous.target_hash !== targetHash ||
            previous.append_block_hash !== digest ||
            previous.status !== "pending")
        )
          throw new DomainError(
            "IDEMPOTENCY_CONFLICT",
            "预览标识已使用，请重新预览",
            409,
          );
        const operationId = previous?.operation_id ?? randomUUID();
        const expiresAt =
          previous?.expires_at ??
          new Date(Date.now() + 5 * 60_000).toISOString();
        const expectedVersion = previous
          ? previous.expected_memory_version
          : memory.version;
        if (!previous)
          this.db
            .prepare(
              `INSERT INTO sop_requirement_sync_operations
        (operation_id,user_id,run_id,binding_id,requirement_id,target_hash,node_id,revision,append_block,append_block_hash,
          expected_memory_version,status,idempotency_key,expires_at,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?)`,
            )
            .run(
              operationId,
              userId,
              runId,
              bindingId,
              requirementId,
              targetHash,
              nodeId,
              revision,
              appendBlock,
              digest,
              expectedVersion,
              idempotencyKey,
              expiresAt,
              new Date().toISOString(),
            );
        return {
          operationId,
          runId,
          bindingId,
          requirementId,
          nodeId,
          revision,
          target,
          memoryExists: expectedVersion !== null,
          expectedVersion,
          appendBlock,
          expiresAt,
        };
      })
      .immediate();
  }

  // Even if someone removed both markers, a completed receipt prevents a second append.
  private hasSyncedBlock(
    op: RequirementSyncOperationRow,
    content: string,
  ): boolean {
    const { start, end } = syncMarkers(op.run_id, op.node_id, op.revision);
    const from = content.indexOf(start);
    const to = content.indexOf(end);
    const prior =
      op.status === "completed"
        ? op
        : (this.db
            .prepare(
              `SELECT append_block_hash FROM sop_requirement_sync_operations
      WHERE user_id=? AND run_id=? AND requirement_id=? AND node_id=? AND revision=? AND status='completed' LIMIT 1`,
            )
            .get(
              op.user_id,
              op.run_id,
              op.requirement_id,
              op.node_id,
              op.revision,
            ) as
            Pick<RequirementSyncOperationRow, "append_block_hash"> | undefined);
    if (!prior && from === -1 && to === -1) return false;
    if (
      from < 0 ||
      to <= from ||
      content.lastIndexOf(start) !== from ||
      content.lastIndexOf(end) !== to ||
      (prior && prior.append_block_hash !== op.append_block_hash) ||
      hash(content.slice(from, to + end.length)) !== op.append_block_hash
    )
      throw new DomainError(
        "VERSION_CONFLICT",
        "此来源的标记或结论已变化，请核对需求记忆",
        409,
      );
    return true;
  }

  confirmRequirementSync(runId: number, input: unknown): RequirementSyncResult {
    const userId = this.owner();
    const { operationId } = sopRequirementSyncConfirmSchema.parse(input);
    this.expireSyncPreviews(userId);
    // Commit the file index with the append. If receipt persistence fails, a retry
    // can still resolve a newly initialized workspace and recognize the exact block.
    let receipt: RequirementSyncResult;
    try {
      receipt = this.db
        .transaction(() => {
          const op = this.db
            .prepare(
              `SELECT * FROM sop_requirement_sync_operations
          WHERE user_id=? AND run_id=? AND operation_id=?`,
            )
            .get(userId, runId, operationId) as
            RequirementSyncOperationRow | undefined;
          if (!op) throw new DomainError("NOT_FOUND", "同步预览不存在", 404);
          if (
            op.status === "expired" ||
            (op.status === "pending" &&
              op.expires_at <= new Date().toISOString())
          )
            throw new DomainError(
              "PREVIEW_EXPIRED",
              "同步预览已过期，请重新预览",
              409,
            );
          const { target, memory, artifacts } = this.syncTarget(
            userId,
            runId,
            op.binding_id,
            op.requirement_id,
            op.node_id,
            op.revision,
          );
          const block = op.append_block;
          const requirementId = op.requirement_id;
          if (op.status === "completed" && op.result_json) {
            this.hasSyncedBlock(op, memory.content);
            return JSON.parse(op.result_json) as RequirementSyncResult;
          }
          if (
            op.status !== "pending" ||
            !block ||
            hash(block) !== op.append_block_hash ||
            hash(JSON.stringify(target)) !== op.target_hash
          )
            throw new DomainError(
              "VERSION_CONFLICT",
              "目标需求或预览已变化，请重新预览",
              409,
            );
          if (this.hasSyncedBlock(op, memory.content) && memory.version)
            return {
              operationId,
              requirementId,
              version: memory.version,
              created: op.expected_memory_version === null,
            };
          if (memory.version !== op.expected_memory_version)
            throw new DomainError(
              "VERSION_CONFLICT",
              "需求记忆已变化，请重新预览",
              409,
            );
          const result = artifacts.updateMemory(requirementId, {
            mode: "append",
            content: block,
            ...(op.expected_memory_version !== null && {
              expectedVersion: op.expected_memory_version,
            }),
          });
          return {
            operationId,
            requirementId,
            version: result.version,
            created: result.created,
          };
        })
        .immediate();
    } catch (error) {
      if (
        error instanceof DomainError &&
        [
          "CONFLICT",
          "VERSION_CONFLICT",
          "VERSION_REQUIRED",
          "APPROVAL_CONFLICT",
          "PREVIEW_EXPIRED",
          "FORBIDDEN",
          "PROJECT_READ_ONLY",
          "NOT_FOUND",
        ].includes(error.code)
      )
        this.db
          .prepare(
            `UPDATE sop_requirement_sync_operations SET status=?,append_block=NULL
          WHERE user_id=? AND run_id=? AND operation_id=? AND status='pending'`,
          )
          .run(
            error.code === "PREVIEW_EXPIRED" ? "expired" : "conflict",
            userId,
            runId,
            operationId,
          );
      throw error;
    }
    this.db
      .prepare(
        `UPDATE sop_requirement_sync_operations SET status='completed',append_block=NULL,confirmed_at=?,result_json=?
      WHERE user_id=? AND operation_id=? AND status='pending'`,
      )
      .run(
        new Date().toISOString(),
        JSON.stringify(receipt),
        userId,
        operationId,
      );
    return receipt;
  }

  createFeedback(id: number, input: unknown): SopFeedback {
    const parsed = sopFeedbackCreateSchema.parse(input);
    const userId = this.owner();
    return this.db
      .transaction(() => {
        const run = this.run(id, userId);
        if (!run.definition.nodes.some((node) => node.id === parsed.nodeId))
          throw new DomainError("VALIDATION_ERROR", "SOP 节点无效");
        return this.insertFeedback(run, userId, parsed, null);
      })
      .immediate();
  }

  listFeedback(input: unknown = {}): {
    items: SopFeedback[];
    counts: Record<string, number>;
  } {
    const parsed = sopFeedbackListSchema.parse(input);
    const userId = this.owner();
    const clauses = ["f.user_id=?"];
    const values: unknown[] = [userId];
    if (parsed.type) {
      clauses.push("f.type=?");
      values.push(parsed.type);
    }
    if (parsed.runId) {
      clauses.push("f.run_id=?");
      values.push(parsed.runId);
    }
    if (parsed.nodeId) {
      clauses.push("f.node_id=?");
      values.push(parsed.nodeId);
    }
    if (parsed.sopVersion) {
      clauses.push("f.sop_version=?");
      values.push(parsed.sopVersion);
    }
    if (parsed.from) {
      clauses.push("f.created_at>=?");
      values.push(parsed.from);
    }
    if (parsed.to) {
      clauses.push("f.created_at<=?");
      values.push(parsed.to);
    }
    const rows = this.db
      .prepare(
        `SELECT f.id,f.user_id,f.run_id,f.sop_version,f.node_id,f.type,f.reason,f.context,f.source_event_type,f.source_event_reason,f.source_event_created_at,f.created_at,r.document_json FROM sop_feedback f JOIN sop_runs r ON r.id=f.run_id AND r.user_id=f.user_id WHERE ${clauses.join(" AND ")} ORDER BY f.created_at DESC,f.id DESC`,
      )
      .all(...values) as (FeedbackRow & RunRow)[];
    const snapshots = new Map<number, SopRun>();
    const items = rows.flatMap((row) => {
      let run = snapshots.get(row.run_id);
      if (!run) {
        run = this.normalizeRun(row.document_json, userId);
        snapshots.set(row.run_id, run);
      }
      if (parsed.workflowId && run.workflowId !== parsed.workflowId) return [];
      return [this.feedbackFromRow(row, run)];
    });
    const counts: Record<string, number> = {};
    for (const item of items) counts[item.type] = (counts[item.type] ?? 0) + 1;
    return { items, counts };
  }

  exportFeedback(input: unknown = {}): string {
    const { items } = this.listFeedback(input);
    return JSON.stringify(
      { exportedAt: new Date().toISOString(), items },
      null,
      2,
    );
  }

  addInput(id: number, input: unknown): SopRun {
    const parsed = sopInputSchema.parse(input);
    return this.mutate(id, parsed.expectedVersion, (run, userId) => {
      const step = this.activeStep(run);
      step.inputs.push({
        content: parsed.content,
        createdAt: new Date().toISOString(),
      });
      step.status = this.nodeWorkingStatus(run, step.nodeId);
      this.event(run, "input", "已补充资料");
      this.feedback(
        run,
        userId,
        "missing_context",
        parsed.content,
        parsed.content,
      );
    });
  }

  approve(id: number, input: unknown): SopRun {
    const parsed = sopApproveSchema.parse(input);
    return this.mutate(id, parsed.expectedVersion, (run, userId) => {
      this.confirmRun(run, userId, parsed, "user_management");
    });
  }

  returnTo(id: number, input: unknown): SopRun {
    const parsed = sopReturnSchema.parse(input);
    return this.mutate(id, parsed.expectedVersion, (run, userId) => {
      if (run.status !== "active" && run.status !== "completed")
        this.inactive();
      const targetIndex = run.definition.nodes.findIndex(
        (node) => node.id === parsed.nodeId,
      );
      const currentIndex = run.currentNodeId
        ? run.steps.findIndex((step) => step.nodeId === run.currentNodeId)
        : run.steps.length - 1;
      if (
        targetIndex < 0 ||
        targetIndex > currentIndex ||
        run.steps[targetIndex].status === "not_started" ||
        run.steps[targetIndex].branchExcluded ||
        run.definition.nodes[targetIndex].enabled === false
      )
        throw new DomainError(
          "INVALID_TRANSITION",
          "只能退回已开始且启用的节点",
          409,
        );
      for (let index = targetIndex; index < run.steps.length; index++) {
        delete run.steps[index].branchExcluded;
        run.steps[index].acceptedRevision = null;
        run.steps[index].status =
          index === targetIndex
            ? this.nodeWorkingStatus(run, run.steps[index].nodeId)
            : "pending";
      }
      run.currentNodeId = parsed.nodeId;
      run.status = "active";
      this.event(run, "returned", parsed.reason);
      this.feedback(run, userId, "rejection", parsed.reason, parsed.reason);
    });
  }

  skip(id: number, input: unknown): SopRun {
    const parsed = sopSkipSchema.parse(input);
    return this.mutate(id, parsed.expectedVersion, (run, userId) => {
      const step = this.activeStep(run);
      const node = run.definition.nodes.find(
        (item) => item.id === step.nodeId,
      )!;
      if (!node.skippable)
        throw new DomainError(
          "INVALID_TRANSITION",
          "此节点为必需节点，不能跳过",
          409,
        );
      step.status = "skipped";
      step.acceptedRevision = null;
      this.event(run, "skipped", parsed.reason);
      this.feedback(run, userId, "skip", parsed.reason, parsed.reason);
      this.advance(run, run.steps.indexOf(step) + 1);
    });
  }

  lifecycle(id: number, input: unknown): SopRun {
    const parsed = sopLifecycleSchema.parse(input);
    return this.mutate(id, parsed.expectedVersion, (run, userId) => {
      if (parsed.action === "resume") {
        if (run.status !== "paused") this.inactive();
        run.status = "active";
      } else {
        if (run.status !== "active" && run.status !== "paused") this.inactive();
        if (parsed.action === "pause" && run.status !== "active")
          this.inactive();
        run.status = parsed.action === "pause" ? "paused" : "cancelled";
        this.revoke(id, userId);
      }
      this.event(
        run,
        parsed.action,
        { pause: "已暂停", resume: "已恢复", cancel: "已取消" }[parsed.action],
      );
    });
  }

  grant(id: number): { executionToken: string; expiresAt: string } {
    const userId = this.owner();
    return this.db
      .transaction(() => {
        this.activeStep(this.run(id, userId));
        this.revoke(id, userId);
        const executionToken = "sop_" + randomBytes(32).toString("base64url");
        const timestamp = new Date();
        const expiresAt = new Date(
          timestamp.getTime() + 24 * 60 * 60 * 1000,
        ).toISOString();
        this.db
          .prepare(
            "INSERT INTO sop_execution_grants(token_hash,run_id,user_id,expires_at,created_at) VALUES (?,?,?,?,?)",
          )
          .run(
            hash(executionToken),
            id,
            userId,
            expiresAt,
            timestamp.toISOString(),
          );
        return { executionToken, expiresAt };
      })
      .immediate();
  }

  addInputExecution(token: string, input: unknown): SopRun {
    const parsed = sopInputSchema.parse(input);
    this.assertNoCredentialDisclosure(token, parsed);
    return this.tokenMutate(token, parsed.expectedVersion, (run) => {
      const step = this.activeStep(run);
      step.inputs.push({
        content: parsed.content,
        createdAt: new Date().toISOString(),
      });
      step.status = this.nodeWorkingStatus(run, step.nodeId);
      this.event(run, "input", "已补充资料");
    });
  }

  approveExecution(token: string, input: unknown): SopRun {
    const parsed = sopApproveSchema.parse(input);
    this.assertNoCredentialDisclosure(token, parsed);
    return this.tokenMutate(token, parsed.expectedVersion, (run, userId) => {
      this.confirmRun(run, userId, parsed, "user_harness");
    });
  }

  skipExecution(token: string, input: unknown): SopRun {
    const parsed = sopSkipSchema.parse(input);
    this.assertNoCredentialDisclosure(token, parsed);
    return this.tokenMutate(token, parsed.expectedVersion, (run) => {
      const step = this.activeStep(run);
      const node = run.definition.nodes.find(
        (item) => item.id === step.nodeId,
      )!;
      if (!node.skippable)
        throw new DomainError(
          "INVALID_TRANSITION",
          "此节点为必需节点，不能跳过",
          409,
        );
      step.status = "skipped";
      step.acceptedRevision = null;
      this.event(run, "skipped", parsed.reason);
      this.advance(run, run.steps.indexOf(step) + 1);
    });
  }

  returnExecution(token: string, input: unknown): SopRun {
    const parsed = sopReturnSchema.parse(input);
    this.assertNoCredentialDisclosure(token, parsed);
    return this.tokenMutate(token, parsed.expectedVersion, (run) => {
      if (run.status !== "active" && run.status !== "completed")
        this.inactive();
      const targetIndex = run.definition.nodes.findIndex(
        (node) => node.id === parsed.nodeId,
      );
      const currentIndex = run.currentNodeId
        ? run.steps.findIndex((step) => step.nodeId === run.currentNodeId)
        : run.steps.length - 1;
      if (
        targetIndex < 0 ||
        targetIndex > currentIndex ||
        run.steps[targetIndex].status === "not_started" ||
        run.steps[targetIndex].branchExcluded ||
        run.definition.nodes[targetIndex].enabled === false
      )
        throw new DomainError(
          "INVALID_TRANSITION",
          "只能退回已开始且启用的节点",
          409,
        );
      for (let index = targetIndex; index < run.steps.length; index++) {
        delete run.steps[index].branchExcluded;
        run.steps[index].acceptedRevision = null;
        run.steps[index].status =
          index === targetIndex
            ? this.nodeWorkingStatus(run, run.steps[index].nodeId)
            : "pending";
      }
      run.currentNodeId = parsed.nodeId;
      run.status = "active";
      this.event(run, "returned", parsed.reason);
    });
  }

  lifecycleExecution(token: string, input: unknown): SopRun {
    const parsed = sopLifecycleSchema.parse(input);
    this.assertNoCredentialDisclosure(token, parsed);
    return this.tokenMutate(token, parsed.expectedVersion, (run, userId) => {
      if (parsed.action === "resume")
        throw new DomainError(
          "INVALID_TRANSITION",
          "暂停后的执行凭据已失效，请由管理面恢复并重新签发凭据",
          409,
        );
      if (run.status !== "active") this.inactive();
      run.status = parsed.action === "pause" ? "paused" : "cancelled";
      this.event(
        run,
        parsed.action,
        { pause: "已暂停", cancel: "已取消" }[parsed.action],
      );
      this.revoke(run.id, userId);
    });
  }

  addInputExecutionForHarness(token: string, input: unknown): SopRun {
    const parsed = sopHarnessInputSchema.parse(input);
    const { runId, ...action } = parsed;
    this.assertNoCredentialDisclosure(token, action);
    return this.harnessMutate(
      token,
      runId,
      action.expectedVersion,
      (run, userId) => {
        const step = this.activeStep(run);
        step.inputs.push({
          content: action.content,
          createdAt: new Date().toISOString(),
        });
        step.status = this.nodeWorkingStatus(run, step.nodeId);
        this.event(run, "input", "已补充资料");
        this.feedback(
          run,
          userId,
          "missing_context",
          action.content,
          action.content,
        );
      },
    );
  }

  approveExecutionForHarness(token: string, input: unknown): SopRun {
    const parsed = sopHarnessApproveSchema.parse(input);
    const { runId, ...action } = parsed;
    this.assertNoCredentialDisclosure(token, action);
    return this.harnessMutate(
      token,
      runId,
      action.expectedVersion,
      (run, userId) => {
        this.confirmRun(run, userId, action, "user_harness");
      },
    );
  }

  skipExecutionForHarness(token: string, input: unknown): SopRun {
    const parsed = sopHarnessSkipSchema.parse(input);
    const { runId, ...action } = parsed;
    this.assertNoCredentialDisclosure(token, action);
    return this.harnessMutate(
      token,
      runId,
      action.expectedVersion,
      (run, userId) => {
        const step = this.activeStep(run);
        const node = run.definition.nodes.find(
          (item) => item.id === step.nodeId,
        )!;
        if (!node.skippable)
          throw new DomainError(
            "INVALID_TRANSITION",
            "此节点为必需节点，不能跳过",
            409,
          );
        step.status = "skipped";
        step.acceptedRevision = null;
        this.event(run, "skipped", action.reason);
        this.feedback(run, userId, "skip", action.reason, action.reason);
        this.advance(run, run.steps.indexOf(step) + 1);
      },
    );
  }

  returnExecutionForHarness(token: string, input: unknown): SopRun {
    const parsed = sopHarnessReturnSchema.parse(input);
    const { runId, ...action } = parsed;
    this.assertNoCredentialDisclosure(token, action);
    return this.harnessMutate(
      token,
      runId,
      action.expectedVersion,
      (run, userId) => {
        if (run.status !== "active" && run.status !== "completed")
          this.inactive();
        const targetIndex = run.definition.nodes.findIndex(
          (node) => node.id === action.nodeId,
        );
        const currentIndex = run.currentNodeId
          ? run.steps.findIndex((step) => step.nodeId === run.currentNodeId)
          : run.steps.length - 1;
        if (
          targetIndex < 0 ||
          targetIndex > currentIndex ||
          run.steps[targetIndex].status === "not_started" ||
          run.steps[targetIndex].branchExcluded ||
          run.definition.nodes[targetIndex].enabled === false
        )
          throw new DomainError(
            "INVALID_TRANSITION",
            "只能退回已开始且启用的节点",
            409,
          );
        for (let index = targetIndex; index < run.steps.length; index++) {
          delete run.steps[index].branchExcluded;
          run.steps[index].acceptedRevision = null;
          run.steps[index].status =
            index === targetIndex
              ? this.nodeWorkingStatus(run, run.steps[index].nodeId)
              : "pending";
        }
        run.currentNodeId = action.nodeId;
        run.status = "active";
        this.event(run, "returned", action.reason);
        this.feedback(run, userId, "rejection", action.reason, action.reason);
      },
    );
  }

  lifecycleExecutionForHarness(token: string, input: unknown): SopRun {
    const parsed = sopHarnessLifecycleSchema.parse(input);
    return this.harnessMutate(
      token,
      parsed.runId,
      parsed.expectedVersion,
      (run, userId) => {
        if (parsed.action === "pause" && run.status !== "active")
          this.inactive();
        if (
          parsed.action === "cancel" &&
          run.status !== "active" &&
          run.status !== "paused"
        )
          this.inactive();
        run.status = parsed.action === "pause" ? "paused" : "cancelled";
        this.event(
          run,
          parsed.action,
          parsed.action === "pause" ? "已暂停" : "已取消",
        );
        this.revoke(run.id, userId);
      },
    );
  }

  submitExecutionForHarness(token: string, input: unknown): SopRun {
    const parsed = sopHarnessSubmitSchema.parse(input);
    const { runId, ...submission } = parsed;
    this.assertNoCredentialDisclosure(token, submission);
    return this.db
      .transaction(() => {
        const grant = this.harnessAuthorization(token, runId, true);
        return this.submitAuthorized(grant, submission, "user_harness", token);
      })
      .immediate();
  }

  reportCapabilitiesForHarness(token: string, input: unknown): SopRun {
    const { runId, ...report } = sopHarnessCapabilityReportSchema.parse(input);
    this.assertNoCredentialDisclosure(token, report);
    return this.db
      .transaction(() =>
        this.reportCapabilitiesAuthorized(
          this.harnessAuthorization(token, runId, true),
          report,
        ),
      )
      .immediate();
  }

  reportCapabilitiesExecution(token: string, input: unknown): SopRun {
    const report = sopCapabilityReportSchema.parse(input);
    this.assertNoCredentialDisclosure(token, report);
    return this.db
      .transaction(() =>
        this.reportCapabilitiesAuthorized(this.authorization(token), report),
      )
      .immediate();
  }

  private reportCapabilitiesAuthorized(
    grant: GrantRow,
    report: SopCapabilityReport,
  ): SopRun {
    const run = this.run(grant.run_id, grant.user_id);
    const step = this.activeStep(run);
    this.version(run.version, report.expectedVersion);
    if (run.currentNodeId !== report.nodeId)
      throw new DomainError(
        "NODE_CONFLICT",
        "执行节点已变更，请重新读取执行包",
        409,
      );
    const requirements = this.capabilityRequirements(run);
    const keys = report.results.map((result) => `${result.kind}:${result.id}`);
    if (
      !requirements.length ||
      report.results.length !== requirements.length ||
      new Set(keys).size !== keys.length ||
      requirements.some(
        (requirement) =>
          !report.results.some(
            (result) =>
              result.kind === requirement.kind &&
              result.id === requirement.id &&
              result.digest === requirement.digest,
          ),
      )
    )
      throw new DomainError(
        "CAPABILITY_CHECK_MISMATCH",
        "能力检查必须完整匹配当前节点全部冻结要求与摘要",
        409,
      );
    const available = report.results.every(
      (result) => result.status === "available",
    );
    const check: SopCapabilityCheck = {
      nodeId: report.nodeId,
      environmentId: report.environmentId,
      checkedAt: new Date().toISOString(),
      generation: this.capabilityGeneration(run),
      authorizationId: this.authorizationId(grant),
      ...(grant.harness_binding_id
        ? { bindingId: grant.harness_binding_id }
        : {}),
      results: copy(report.results),
    };
    (run.capabilityChecks ??= []).push(check);
    if (!available) step.status = "waiting_external";
    else if (step.status === "waiting_external")
      step.status = this.nodeWorkingStatus(run, step.nodeId);
    this.event(
      run,
      "capabilities_checked",
      `${report.environmentId}：${available ? "能力可用" : "等待外部能力"}`,
      report.nodeId,
      "user_harness",
    );
    this.write(run, grant.user_id);
    return run;
  }

  revokeGrants(id: number): void {
    const userId = this.owner();
    this.run(id, userId);
    this.revoke(id, userId);
  }

  getExecution(token: string): SopExecutionPackage {
    const grant = this.authorization(token);
    return this.executionPackage(grant);
  }

  getExecutionForHarness(token: string, runId: number): SopExecutionPackage {
    return this.db
      .transaction(() => {
        const grant = this.harnessAuthorization(token, runId);
        return this.executionPackage(grant);
      })
      .immediate();
  }

  private executionPackage(grant: GrantRow): SopExecutionPackage {
    const run = this.run(grant.run_id, grant.user_id);
    const step = this.activeStep(run);
    const node = run.definition.nodes.find(
      (item) => item.id === run.currentNodeId,
    )!;
    const {
      skills,
      mcps,
      capabilityChecks: _capabilityChecks,
      ...executionRun
    } = run;
    const requirements = this.capabilityRequirements(run);
    const capabilityCheck = this.latestCapabilityCheck(run, grant);
    return {
      run: executionRun,
      node,
      step,
      skills: skills.filter((skill) => node.skillIds.includes(skill.id)),
      ...(mcps
        ? { mcps: mcps.filter((mcp) => node.mcpIds?.includes(mcp.id)) }
        : {}),
      ...(requirements.length
        ? {
            capabilityRequirements: requirements,
            ...(capabilityCheck ? { capabilityCheck } : {}),
          }
        : {}),
      acceptedArtifacts: run.steps
        .filter(
          (item) =>
            item.status === "approved" && item.acceptedRevision !== null,
        )
        .map((item) => {
          const submission = item.submissions.find(
            (value) => value.revision === item.acceptedRevision,
          )!;
          return {
            nodeId: item.nodeId,
            content: submission.content,
            revision: submission.revision,
          };
        }),
      allowedActions: [
        "submit",
        "input",
        "return",
        "pause",
        "cancel",
        ...(requirements.length ? ["check_capabilities" as const] : []),
        ...(node.skippable ? ["skip" as const] : []),
        ...(step.status === "review" ? ["confirm" as const] : []),
      ],
      instruction:
        this.executionInstruction(node.executionMode) +
        (requirements.length
          ? "当前节点含外部能力：先读取冻结 Skill 正文，再检查源目录、依赖、资源以及 MCP 指定工具实际可用，调用 superpm_sop_check_capabilities 逐项上报。不可用时直接上报原因并等待，不伪造 Skill 已读回执；review 必须使用本授权、本节点轮次及相同 environmentId 的最新通过报告。登记存在不代表连接或执行成功。"
          : ""),
    };
  }

  submitExecution(token: string, input: unknown): SopRun {
    const parsed = sopSubmitSchema.parse(input);
    this.assertNoCredentialDisclosure(token, parsed);
    return this.db
      .transaction(() => {
        const grant = this.authorization(token);
        return this.submitAuthorized(grant, parsed, "user_harness", token);
      })
      .immediate();
  }

  submit(id: number, input: unknown): SopRun {
    const parsed = sopSubmitSchema.parse(input);
    const userId = this.owner();
    return this.db
      .transaction(() =>
        this.submitAuthorized(
          { run_id: id, user_id: userId },
          parsed,
          "user_management",
        ),
      )
      .immediate();
  }

  private submitAuthorized(
    grant: GrantRow,
    parsed: SopSubmit,
    source: SopActionSource,
    credential?: string,
  ): SopRun {
    if (credential) this.assertNoCredentialDisclosure(credential, parsed);
    const run = this.run(grant.run_id, grant.user_id);
    const serializedRequest = JSON.stringify(
      source === "user_harness" ? parsed : { ...parsed, source },
    );
    const requestHash = hash(serializedRequest);
    const previous = this.db
      .prepare(
        "SELECT request_hash,response_json FROM sop_submissions WHERE run_id=? AND user_id=? AND idempotency_key=?",
      )
      .get(run.id, grant.user_id, parsed.idempotencyKey) as
      { request_hash: string; response_json: string } | undefined;
    if (previous) {
      if (previous.request_hash !== requestHash)
        throw new DomainError(
          "IDEMPOTENCY_CONFLICT",
          "此请求标识已用于不同内容",
          409,
        );
      return this.normalizeRun(previous.response_json, grant.user_id);
    }
    const step = this.activeStep(run);
    this.version(run.version, parsed.expectedVersion);
    if (run.currentNodeId !== parsed.nodeId)
      throw new DomainError(
        "NODE_CONFLICT",
        "执行节点已变更，请重新读取执行包",
        409,
      );
    const node = run.definition.nodes.find(
      (item) => item.id === run.currentNodeId,
    )!;
    if (
      node.executionMode === "human" &&
      parsed.status === "review" &&
      !parsed.resultSource?.trim()
    )
      throw new DomainError(
        "USER_RESULT_REQUIRED",
        "人工执行节点须提交用户提供的实际结果并说明来源",
        409,
      );
    if (parsed.status === "review" && this.capabilityRequirements(run).length) {
      const check = this.latestCapabilityCheck(run, grant);
      if (
        !parsed.environmentId ||
        !check ||
        check.environmentId !== parsed.environmentId ||
        check.results.some((result) => result.status !== "available")
      )
        throw new DomainError(
          "CAPABILITY_CHECK_REQUIRED",
          "请先在当前授权环境完整检查当前节点能力，并使用相同 environmentId 提交",
          409,
        );
    }
    const receipts = parsed.skillReceipts;
    if (
      receipts.length !== node.skillIds.length ||
      new Set(receipts.map((item) => item.id)).size !== receipts.length ||
      node.skillIds.some(
        (id) =>
          !receipts.some(
            (receipt) =>
              receipt.id === id &&
              receipt.digest ===
                run.skills.find((skill) => skill.id === id)?.digest,
          ),
      )
    )
      throw new DomainError(
        "SKILL_RECEIPT_MISMATCH",
        "必须读取当前节点全部冻结 Skill，并提供匹配的摘要凭据",
        409,
      );
    const timestamp = new Date().toISOString();
    const submission = {
      revision: step.revision + 1,
      content: parsed.content,
      ...(parsed.resultSource ? { resultSource: parsed.resultSource } : {}),
      ...(parsed.environmentId ? { environmentId: parsed.environmentId } : {}),
      source,
      status: parsed.status,
      skillReceipts: parsed.skillReceipts,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: timestamp,
    };
    step.revision = submission.revision;
    step.submissions.push(submission);
    step.status = parsed.status;
    step.acceptedRevision = null;
    this.event(
      run,
      "submitted",
      `已提交成果版本 ${submission.revision}`,
      run.currentNodeId,
      source,
    );
    this.write(run, grant.user_id);
    this.db
      .prepare(
        "INSERT INTO sop_submissions(run_id,user_id,node_id,revision,content,request_hash,idempotency_key,submission_json,response_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        run.id,
        grant.user_id,
        parsed.nodeId,
        submission.revision,
        submission.content,
        requestHash,
        parsed.idempotencyKey,
        JSON.stringify(submission),
        JSON.stringify(run),
        timestamp,
      );
    return run;
  }

  private createRun(
    userId: number,
    input: {
      workflowId?: string;
      title: string;
      brief: string;
      expectedSopVersion?: number;
      startNodeId?: string;
    },
    requirement?: SopRequirementReference,
  ): SopRun {
    const workflowId = input.workflowId ?? `legacy-${userId}`;
    const canonical = this.db
      .prepare("SELECT id FROM sop_workflows WHERE user_id=? AND id=?")
      .get(userId, workflowId);
    const workflow =
      input.workflowId !== undefined || canonical
        ? this.workflowForOwner(userId, workflowId)
        : null;
    if (workflow?.status === "inactive")
      throw new DomainError(
        "WORKFLOW_INACTIVE",
        "工作流已停用，不能创建新运行",
        409,
      );
    const published = workflow
      ? workflow.template.published
      : this.template(userId).published;
    if (!published)
      throw new DomainError("SOP_NOT_PUBLISHED", "请先发布 SOP 模板", 409);
    if (input.expectedSopVersion !== undefined)
      this.version(published.version, input.expectedSopVersion);
    const definition = copy(published.definition);
    if (definition.nodes.some((n) => n.nextIds !== undefined)) {
      definition.nodes = sopGraph(definition.nodes).order;
    }
    const startIndex =
      input.startNodeId === undefined
        ? 0
        : definition.nodes.findIndex((node) => node.id === input.startNodeId);
    if (
      startIndex < 0 ||
      (input.startNodeId !== undefined &&
        definition.nodes[startIndex].enabled === false)
    )
      throw new DomainError(
        "INVALID_TRANSITION",
        "启动节点必须存在且启用",
        409,
      );
    const timestamp = new Date().toISOString();
    const capabilities = this.capabilities.publicationSnapshot(
      userId,
      workflowId,
      published.version,
    );
    const run: SopRun = {
      id: 0,
      workflowId,
      workflowName: published.definition.name,
      ...(requirement && { requirement }),
      title: input.title,
      brief: input.brief,
      version: 1,
      sopVersion: published.version,
      status: "active",
      definition,
      skills: capabilities
        ? copy(capabilities.skills)
        : this.skillsFor(published.definition),
      ...(capabilities &&
      (capabilities.mcps.length ||
        capabilities.skills.some((skill) => skill.origin === "local_directory"))
        ? { mcps: copy(capabilities.mcps), capabilityChecks: [] }
        : {}),
      currentNodeId: null,
      steps: definition.nodes.map((node, index) => ({
        nodeId: node.id,
        status: index < startIndex ? "not_started" : "pending",
        revision: 0,
        acceptedRevision: null,
        submissions: [],
        inputs: [],
      })),
      events: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.advance(run, startIndex);
    this.event(run, "started", "SOP 已启动");
    const result = this.db
      .prepare(
        "INSERT INTO sop_runs(user_id,version,status,document_json,created_at,updated_at) VALUES (?,1,?,?,?,?)",
      )
      .run(userId, run.status, JSON.stringify(run), timestamp, timestamp);
    run.id = Number(result.lastInsertRowid);
    this.db
      .prepare("UPDATE sop_runs SET document_json=? WHERE id=? AND user_id=?")
      .run(JSON.stringify(run), run.id, userId);
    return run;
  }

  private harnessBinding(
    token: string,
    capability:
      | "can_edit_workflow"
      | "can_create_workflow"
      | "can_execute"
      | "can_read_requirements" = "can_execute",
  ): HarnessBindingRow {
    if (
      typeof token !== "string" ||
      !/^sop_harness_[A-Za-z0-9_-]{43}$/.test(token)
    )
      this.unauthorized();
    const now = new Date().toISOString();
    const binding = this.db
      .prepare(
        "SELECT b.id,b.user_id,u.is_admin,b.expires_at,b.can_execute,b.can_read_requirements,b.can_sync_memory,b.can_create_workflow,b.can_edit_workflow FROM sop_harness_bindings b JOIN users u ON u.id=b.user_id WHERE b.token_hash=? AND b.scope='sop:execute' AND b.revoked_at IS NULL AND b.expires_at>? AND u.status='active'",
      )
      .get(hash(token), now) as HarnessBindingRow | undefined;
    if (
      binding &&
      capability === "can_create_workflow" &&
      !binding.can_create_workflow
    )
      throw new DomainError(
        "WORKFLOW_CREATE_FORBIDDEN",
        "请在 SOP 实验室的「更多操作 → Harness 授权」中开启「SOP 创建」。",
        403,
      );
    if (
      binding &&
      capability === "can_edit_workflow" &&
      !binding.can_edit_workflow
    )
      throw new DomainError(
        "WORKFLOW_EDIT_FORBIDDEN",
        "请在 SOP 实验室的「更多操作 → Harness 授权」中开启「SOP 修改」。",
        403,
      );
    if (!binding?.[capability]) this.unauthorized();
    this.db
      .prepare(
        "UPDATE sop_harness_bindings SET last_used_at=? WHERE id=? AND user_id=? AND revoked_at IS NULL AND expires_at>?",
      )
      .run(now, binding.id, binding.user_id, now);
    return binding;
  }

  private requirementReadScopeForHarness(token: string): UserScope {
    const binding = this.harnessBinding(token, "can_read_requirements");
    return { userId: binding.user_id, isAdmin: binding.is_admin === 1 };
  }

  private requireOwnerBinding(
    userId: number,
    bindingId: number,
    capability: "can_read_requirements" | "can_sync_memory",
  ) {
    const binding = this.db
      .prepare(
        `SELECT can_read_requirements,can_sync_memory
      FROM sop_harness_bindings WHERE id=? AND user_id=? AND scope='sop:execute'
      AND revoked_at IS NULL AND expires_at>?`,
      )
      .get(bindingId, userId, new Date().toISOString()) as
      | Pick<HarnessBindingRow, "can_read_requirements" | "can_sync_memory">
      | undefined;
    if (!binding?.[capability])
      throw new DomainError(
        "FORBIDDEN",
        "当前 Harness 授权无效或缺少所需权限",
        403,
      );
  }

  listHarnessRequirements(
    bindingId: number,
    query: Pick<RequirementListQuery, "q" | "page" | "pageSize">,
  ) {
    const userId = this.owner();
    this.requireOwnerBinding(userId, bindingId, "can_read_requirements");
    if (!this.requirementServices) this.unauthorized();
    const { items, total, page, pageSize } =
      this.requirementServices.requirements.list(query);
    return {
      items: items.map(({ id, requirementNo, name }) => ({
        id,
        requirementNo,
        name,
      })),
      total,
      page,
      pageSize,
    };
  }

  private harnessAuthorization(
    token: string,
    runId: number,
    claim = false,
  ): GrantRow {
    const binding = this.harnessBinding(token);
    const grant = this.db
      .prepare(
        "SELECT g.rowid AS authorization_id,g.run_id,g.user_id,g.harness_binding_id FROM sop_execution_grants g JOIN sop_runs r ON r.id=g.run_id AND r.user_id=g.user_id JOIN users u ON u.id=g.user_id WHERE g.harness_binding_id=? AND g.run_id=? AND g.user_id=? AND g.revoked_at IS NULL AND g.expires_at>? AND r.status='active' AND u.status='active' ORDER BY g.rowid DESC LIMIT 1",
      )
      .get(binding.id, runId, binding.user_id, new Date().toISOString()) as
      GrantRow | undefined;
    if (!grant) this.unauthorized();
    this.sessions.check(binding, runId, claim);
    return grant;
  }

  private issueHarnessGrant(binding: HarnessBindingRow, runId: number): void {
    const now = new Date().toISOString();
    const internalToken = "sop_" + randomBytes(32).toString("base64url");
    this.db
      .prepare(
        "INSERT INTO sop_execution_grants(token_hash,run_id,user_id,expires_at,created_at,harness_binding_id) VALUES (?,?,?,?,?,?)",
      )
      .run(
        hash(internalToken),
        runId,
        binding.user_id,
        binding.expires_at,
        now,
        binding.id,
      );
  }

  private harnessMutate(
    token: string,
    runId: number,
    expectedVersion: number,
    fn: (run: SopRun, userId: number) => void,
  ): SopRun {
    return this.db
      .transaction(() => {
        const grant = this.harnessAuthorization(token, runId, true);
        const run = this.run(runId, grant.user_id);
        this.version(run.version, expectedVersion);
        fn(run, grant.user_id);
        this.write(run, grant.user_id);
        return run;
      })
      .immediate();
  }

  private harnessMetadata(run: SopRun): SopHarnessRunMetadataWithId {
    return {
      runId: run.id,
      ...(run.requirement && { requirement: run.requirement }),
      workflowId: run.workflowId,
      workflowName: run.workflowName,
      title: run.title,
      status: run.status,
      currentNodeId: run.currentNodeId,
      version: run.version,
      sopVersion: run.sopVersion,
      updatedAt: run.updatedAt,
    };
  }

  private template(userId: number): SopTemplate {
    const workflowId = "legacy-" + userId;
    const canonical = this.db
      .prepare(
        "SELECT id,status,version,draft_json,published_json FROM sop_workflows WHERE user_id=? AND id=?",
      )
      .get(userId, workflowId) as WorkflowRow | undefined;
    if (canonical) return { ...this.templateFromRow(canonical), workflowId };
    const legacy = this.db
      .prepare(
        "SELECT version,draft_json,published_json FROM sop_templates WHERE user_id=?",
      )
      .get(userId) as TemplateRow | undefined;
    return {
      workflowId,
      ...(legacy
        ? this.templateFromRow(legacy)
        : { version: 1, draft: this.legacyStarter(), published: null }),
    };
  }

  private legacyStarter(): SopDefinitionInput {
    return {
      name: "产品工作 SOP",
      description: "从需求澄清到效果复盘的 12 阶段产品工作流",
      nodes: copy(defaultSopNodes),
    };
  }

  /** Explicit legacy operations alone materialize this adapter; source rows stay archival. */
  private ensureLegacyWorkflow(userId: number): string {
    const workflowId = "legacy-" + userId;
    if (
      this.db
        .prepare("SELECT id FROM sop_workflows WHERE user_id=? AND id=?")
        .get(userId, workflowId)
    )
      return workflowId;
    const source = this.db
      .prepare(
        "SELECT version,draft_json,published_json FROM sop_templates WHERE user_id=?",
      )
      .get(userId) as TemplateRow | undefined;
    const timestamp = new Date().toISOString();
    this.db
      .prepare(
        "INSERT OR IGNORE INTO sop_workflows(id,user_id,status,version,draft_json,published_json,created_at,updated_at) VALUES (?,?,'active',?,?,?,?,?)",
      )
      .run(
        workflowId,
        userId,
        source?.version ?? 1,
        source?.draft_json ?? JSON.stringify(this.legacyStarter()),
        source?.published_json ?? null,
        timestamp,
        timestamp,
      );
    const history = this.db
      .prepare(
        "SELECT version,published_at,definition_json FROM sop_template_versions WHERE user_id=? ORDER BY version",
      )
      .all(userId) as PublishedVersionRow[];
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO sop_workflow_versions(user_id,workflow_id,version,published_at,definition_json) VALUES (?,?,?,?,?)",
    );
    for (const row of history)
      insert.run(
        userId,
        workflowId,
        row.version,
        row.published_at,
        row.definition_json,
      );
    if (source?.published_json) {
      const published = JSON.parse(source.published_json) as NonNullable<
        SopTemplate["published"]
      >;
      insert.run(
        userId,
        workflowId,
        published.version,
        published.publishedAt,
        JSON.stringify(published.definition),
      );
    }
    return workflowId;
  }

  private templateFromRow(row: TemplateRow): SopTemplate {
    const published = row.published_json
      ? (JSON.parse(row.published_json) as NonNullable<
          SopTemplate["published"]
        >)
      : null;
    return {
      version: row.version,
      draft: sopDefinitionInputSchema.parse(JSON.parse(row.draft_json)),
      published: published
        ? {
            ...published,
            definition: sopDefinitionInputSchema.parse(published.definition),
          }
        : null,
    };
  }

  /** Canonical lookup for authenticated management and binding-owned run creation. */
  private workflowForOwner(
    userId: number,
    workflowId: string,
  ): SopWorkflowDetail {
    sopWorkflowIdSchema.parse(workflowId);
    const row = this.db
      .prepare(
        "SELECT id,status,version,draft_json,published_json FROM sop_workflows WHERE user_id=? AND id=?",
      )
      .get(userId, workflowId) as WorkflowRow | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "工作流不存在", 404);
    return this.workflowFromRow(userId, row);
  }

  private workflowFromRow(userId: number, row: WorkflowRow): SopWorkflowDetail {
    const template = { ...this.templateFromRow(row), workflowId: row.id };
    // Management edits normalize legacy drafts; frozen publications retain enabled.
    template.draft = this.editableDefinition(template.draft);
    const runs = this.db
      .prepare(
        "SELECT count(*) AS run_count,max(created_at) AS last_run_at FROM sop_runs WHERE user_id=? AND COALESCE(json_extract(document_json,'$.workflowId'),?)=?",
      )
      .get(userId, "legacy-" + userId, row.id) as {
      run_count: number;
      last_run_at: string | null;
    };
    return {
      id: row.id,
      name: template.draft.name,
      description: template.draft.description,
      status: row.status,
      draftVersion: template.version,
      publishedVersion: template.published?.version ?? null,
      nodeCount: template.draft.nodes.length,
      runCount: runs.run_count,
      lastRunAt: runs.last_run_at,
      template,
    };
  }

  private workflowVersionForOwner(
    userId: number,
    workflowId: string,
    version: number,
  ): SopWorkflowVersion {
    this.workflowForOwner(userId, workflowId);
    if (!Number.isSafeInteger(version) || version <= 0)
      throw new DomainError("VALIDATION_ERROR", "SOP 版本无效");
    const row = this.db
      .prepare(
        "SELECT version,published_at,definition_json FROM sop_workflow_versions WHERE user_id=? AND workflow_id=? AND version=?",
      )
      .get(userId, workflowId, version) as PublishedVersionRow | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "已发布工作流版本不存在", 404);
    return {
      workflowId,
      version: row.version,
      publishedAt: row.published_at,
      definition: sopDefinitionInputSchema.parse(
        JSON.parse(row.definition_json),
      ),
    };
  }

  private insertWorkflow(
    userId: number,
    draft: SopDefinitionInput,
  ): SopWorkflowDetail {
    const workflowId = randomUUID();
    const timestamp = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO sop_workflows(id,user_id,status,version,draft_json,published_json,created_at,updated_at) VALUES (?,?,'active',1,?,NULL,?,?)",
      )
      .run(workflowId, userId, JSON.stringify(draft), timestamp, timestamp);
    return this.workflowForOwner(userId, workflowId);
  }

  private updateWorkflow(
    userId: number,
    workflowId: string,
    expectedVersion: number,
    changes: {
      draft?: SopDefinitionInput;
      published?: NonNullable<SopTemplate["published"]>;
      status?: SopWorkflowStatus;
    },
  ): void {
    const fields = ["version=version+1", "updated_at=?"];
    const values: (string | number)[] = [new Date().toISOString()];
    if (changes.draft !== undefined) {
      fields.push("draft_json=?");
      values.push(JSON.stringify(changes.draft));
    }
    if (changes.published !== undefined) {
      fields.push("published_json=?");
      values.push(JSON.stringify(changes.published));
    }
    if (changes.status !== undefined) {
      fields.push("status=?");
      values.push(changes.status);
    }
    const result = this.db
      .prepare(
        "UPDATE sop_workflows SET " +
          fields.join(",") +
          " WHERE user_id=? AND id=? AND version=?",
      )
      .run(...values, userId, workflowId, expectedVersion);
    if (result.changes !== 1) this.conflict();
  }

  private publishWorkflowForOwner(
    userId: number,
    workflowId: string,
    expectedVersion: number,
    legacy = false,
  ): SopWorkflowDetail {
    const workflow = this.workflowForOwner(userId, workflowId);
    this.version(workflow.draftVersion, expectedVersion);
    if (workflow.status !== "active")
      throw new DomainError("WORKFLOW_INACTIVE", "请先启用工作流再发布", 409);
    const draft = legacy
      ? this.template(userId).draft
      : workflow.template.draft;
    const definition = sopDefinitionPublishSchemaForSkills(
      this.capabilities.skillsForOwner(userId).map((skill) => skill.id),
    ).parse(legacy ? this.editableDefinition(draft) : draft);
    const published = {
      version: expectedVersion + 1,
      publishedAt: new Date().toISOString(),
      definition: legacy ? draft : definition,
    };
    this.capabilities.freezePublication(
      userId,
      workflowId,
      published.version,
      definition,
    );
    this.updateWorkflow(userId, workflowId, expectedVersion, { published });
    this.db
      .prepare(
        "INSERT INTO sop_workflow_versions(user_id,workflow_id,version,published_at,definition_json) VALUES (?,?,?,?,?)",
      )
      .run(
        userId,
        workflowId,
        published.version,
        published.publishedAt,
        JSON.stringify(published.definition),
      );
    return this.workflowForOwner(userId, workflowId);
  }

  private editableDefinition(
    definition: SopDefinitionInput,
  ): SopDefinitionInput {
    return {
      ...copy(definition),
      nodes: definition.nodes.map(({ enabled: _enabled, ...node }) =>
        copy(node),
      ),
    };
  }

  private draftDefinition(input: unknown): SopDefinitionInput {
    // Missing catalog dependencies remain editable; publication/execution validate them.
    return sopDefinitionDraftSchema.parse(input);
  }

  private skillsFor(definition: SopDefinitionInput): SopSkill[] {
    const catalog = getSopSkills();
    const ids = [...new Set(definition.nodes.flatMap((node) => node.skillIds))];
    return ids.map((id) => {
      const skill = catalog.find((item) => item.id === id);
      if (
        !skill ||
        !skill.instructions.trim() ||
        !/^[a-f0-9]{64}$/.test(skill.digest)
      )
        throw new DomainError(
          "INVALID_SKILL",
          "模板包含不可用的 Skill，请检查节点配置",
          400,
        );
      return copy(skill);
    });
  }
  private capabilityGeneration(run: SopRun): number {
    return run.events.filter((event) => event.type === "returned").length;
  }
  private authorizationId(grant: GrantRow): string | undefined {
    return grant.authorization_id === undefined
      ? undefined
      : `grant:${grant.authorization_id}`;
  }
  private capabilityRequirements(run: SopRun): SopCapabilityRequirement[] {
    const node = run.definition.nodes.find(
      (item) => item.id === run.currentNodeId,
    );
    if (!node) return [];
    return [
      ...run.skills
        .filter(
          (skill) =>
            node.skillIds.includes(skill.id) &&
            skill.origin === "local_directory",
        )
        .map(({ id, digest }) => ({ kind: "skill" as const, id, digest })),
      ...(run.mcps ?? [])
        .filter((mcp) => node.mcpIds?.includes(mcp.id))
        .map(({ id, digest }) => ({ kind: "mcp" as const, id, digest })),
    ];
  }
  private latestCapabilityCheck(
    run: SopRun,
    grant: GrantRow,
  ): SopCapabilityCheck | undefined {
    const authorizationId = this.authorizationId(grant);
    if (!authorizationId) return undefined;
    return [...(run.capabilityChecks ?? [])]
      .reverse()
      .find(
        (check) =>
          check.nodeId === run.currentNodeId &&
          check.generation === this.capabilityGeneration(run) &&
          check.authorizationId === authorizationId &&
          check.bindingId === (grant.harness_binding_id ?? undefined),
      );
  }
  private run(id: number, userId: number): SopRun {
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new DomainError("VALIDATION_ERROR", "SOP ID 无效");
    const row = this.db
      .prepare("SELECT document_json FROM sop_runs WHERE id=? AND user_id=?")
      .get(id, userId) as RunRow | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "SOP 运行不存在", 404);
    return this.normalizeRun(row.document_json, userId);
  }
  private normalizeRun(document: string, userId: number): SopRun {
    const run = sopRunSchema.parse(JSON.parse(document));
    return {
      ...run,
      workflowId: run.workflowId ?? `legacy-${userId}`,
      workflowName: run.workflowName ?? run.definition.name,
    };
  }
  private mutate(
    id: number,
    expectedVersion: number,
    fn: (run: SopRun, userId: number) => void,
  ): SopRun {
    const userId = this.owner();
    return this.db
      .transaction(() => {
        const run = this.run(id, userId);
        this.version(run.version, expectedVersion);
        const wasCompleted = run.status === "completed";
        fn(run, userId);
        if (wasCompleted && run.status === "active")
          this.db
            .prepare(
              "DELETE FROM sop_run_sessions WHERE user_id=? AND run_id=?",
            )
            .run(userId, id);
        this.write(run, userId);
        return { ...run, ...this.sessions.info(userId, id) };
      })
      .immediate();
  }
  private tokenMutate(
    token: string,
    expectedVersion: number,
    fn: (run: SopRun, userId: number) => void,
  ): SopRun {
    return this.db
      .transaction(() => {
        const grant = this.authorization(token);
        const run = this.run(grant.run_id, grant.user_id);
        this.version(run.version, expectedVersion);
        fn(run, grant.user_id);
        this.write(run, grant.user_id);
        return run;
      })
      .immediate();
  }
  private assertNoCredentialDisclosure(token: string, input: unknown): void {
    if (JSON.stringify(input).includes(token))
      throw new DomainError(
        "EXECUTION_CREDENTIAL_DISCLOSURE",
        "提交内容不得包含执行凭据，请移除后重试",
        400,
      );
  }
  private write(run: SopRun, userId: number): void {
    if (run.status === "completed" || run.status === "cancelled")
      this.sessions.clearRequest(userId, run.id);
    const expectedVersion = run.version;
    run.version += 1;
    run.updatedAt = new Date().toISOString();
    const result = this.db
      .prepare(
        "UPDATE sop_runs SET version=?,status=?,document_json=?,updated_at=? WHERE id=? AND user_id=? AND version=?",
      )
      .run(
        run.version,
        run.status,
        JSON.stringify(run),
        run.updatedAt,
        run.id,
        userId,
        expectedVersion,
      );
    if (result.changes !== 1) this.conflict();
  }
  private matchesBranch(run: SopRun, index: number) {
    const branch = run.definition.nodes[index].branch!;
    const step = run.steps[index];
    const input =
      branch.source === "brief"
        ? run.brief
        : step.submissions.find((s) => s.revision === step.acceptedRevision)
            ?.content;
    if (input === undefined) return false;
    if (branch.operator === "equals") return input.trim() === branch.value;
    return branch.operator === "contains"
      ? input.includes(branch.value)
      : !input.includes(branch.value);
  }
  private advance(run: SopRun, start: number): void {
    // Explicit starts enter the selected path directly. All completion and skip
    // entry points share the same routing, including after a return.
    const nodes = run.definition.nodes;
    if (nodes.some((n) => n.nextIds !== undefined)) {
      // Runs are frozen in topological order. A join activates once if any
      // incoming edge was taken. A return resets the suffix before replay.
      const { incoming } = sopGraph(nodes);
      const indices = new Map(nodes.map((n, i) => [n.id, i]));
      const active = (source: string, target: string) => {
        const i = indices.get(source)!;
        const step = run.steps[i];
        if (step.branchExcluded || step.status === "not_started") return false;
        const b = nodes[i].branch;
        return !b || this.matchesBranch(run, i) === (target !== b.otherwiseId);
      };
      if (run.currentNodeId && start > 0 && nodes[start - 1].branch) {
        const prev = nodes[start - 1];
        const target = prev.nextIds!.find((id) => active(prev.id, id));
        this.event(
          run,
          "branch",
          (target === prev.branch!.otherwiseId ? "否则" : "成立") +
            " → " +
            nodes[indices.get(target!)!].name,
          prev.id,
        );
      }
      while (
        run.currentNodeId &&
        start < nodes.length &&
        !incoming
          .get(nodes[start].id)!
          .some((id) => active(id, nodes[start].id))
      ) {
        run.steps[start].status = "skipped";
        run.steps[start].branchExcluded = true;
        start++;
      }
    } else if (run.currentNodeId && start > 0) {
      const previous = run.steps[start - 1];
      let next = start;
      for (const { index, otherwise, join, branch } of sopBranches(
        run.definition.nodes,
      )) {
        if (start === index + 1) {
          const matched = this.matchesBranch(run, index);
          if (!matched) next = otherwise;
          this.event(
            run,
            "branch",
            (branch.source === "output" && previous.acceptedRevision === null
              ? "无已确认产物，"
              : "") +
              (matched ? "条件成立" : "走否则路径") +
              " → " +
              run.definition.nodes[next].name,
            previous.nodeId,
          );
          break;
        }
        if (start === otherwise) {
          next = join;
          break;
        }
      }
      for (; start < next; start++) {
        run.steps[start].status = "skipped";
        run.steps[start].branchExcluded = true;
      }
    }
    for (let index = start; index < run.steps.length; index++) {
      const node = run.definition.nodes[index];
      if (node.enabled === false) {
        run.steps[index].status = "skipped";
        this.event(run, "skipped", "模板已关闭此可选节点", node.id);
        continue;
      }
      run.currentNodeId = node.id;
      run.steps[index].status = this.nodeWorkingStatus(run, node.id);
      return;
    }
    run.currentNodeId = null;
    run.status = "completed";
    this.event(run, "completed", "全部节点已完成");
  }
  private nodeWorkingStatus(
    run: SopRun,
    nodeId: string,
  ): "working" | "waiting_external" {
    return run.definition.nodes.find((node) => node.id === nodeId)
      ?.executionMode === "human"
      ? "waiting_external"
      : "working";
  }
  private activeStep(run: SopRun): SopStep {
    if (run.status !== "active" || !run.currentNodeId) this.inactive();
    return run.steps.find((item) => item.nodeId === run.currentNodeId)!;
  }
  private event(
    run: SopRun,
    type: string,
    reason: string,
    nodeId: string | null = run.currentNodeId,
    source?: SopActionSource,
  ): void {
    run.events.push({
      type,
      nodeId,
      reason,
      ...(source ? { source } : {}),
      createdAt: new Date().toISOString(),
    });
  }
  private confirmRun(
    run: SopRun,
    userId: number,
    input: { revision: number; reason?: string },
    requestedSource: "user_harness" | "user_management",
  ): void {
    const step = this.activeStep(run);
    if (step.status !== "review" || step.revision !== input.revision)
      throw new DomainError(
        "APPROVAL_CONFLICT",
        "仅可确认当前待审成果的最新版本",
        409,
      );
    const node = run.definition.nodes.find((item) => item.id === step.nodeId)!;
    if (
      requestedSource === "user_harness" &&
      node.executionMode !== "ai_auto" &&
      !input.reason?.trim()
    )
      throw new DomainError(
        "USER_CONFIRMATION_REQUIRED",
        "此节点需要用户明确确认，请提供用户确认说明",
        409,
      );
    step.status = "approved";
    step.acceptedRevision = input.revision;
    const source =
      requestedSource === "user_harness" && node.executionMode === "ai_auto"
        ? "workflow_auto"
        : requestedSource;
    this.event(
      run,
      "approved",
      input.reason ?? `已确认成果版本 ${input.revision}`,
      step.nodeId,
      source,
    );
    this.advance(run, run.steps.indexOf(step) + 1);
    if (run.status === "completed") this.revoke(run.id, userId);
  }
  private executionInstruction(
    mode: SopDefinitionInput["nodes"][number]["executionMode"],
  ): string {
    const instruction =
      "读取当前节点全部冻结 Skill 正文及资源，按节点提示词、输入、交付格式和完成条件只处理当前节点。零 Skill 节点使用原生能力，提交空回执；其余节点回传全部 Skill 精确 digest。缺少资料时提问或等待实际结果，不编造用户输入、证据或测试结果。not_started 节点尚未执行、没有产出。waiting_input、waiting_external 提交均不代表完成，不得确认或推进。执行令牌属于凭证，不写入成果或日志。";
    return (
      instruction +
      (mode === "ai_auto"
        ? "当前为 AI 自动执行：Harness 根据完成条件自行检查，通过后提交 review，再显式调用 confirm；superPM 不解释自然语言完成条件。"
        : mode === "human"
          ? "当前为人工执行：等待用户提供实际结果，Harness 不代替用户完成工作。用户提供结果后提交 review 并在 resultSource 说明实际来源，再等待用户明确确认；confirm 必须传入用户确认 reason，无需再次网页确认。"
          : "当前为 AI 执行后人工确认：提交 review 后等待用户明确确认；Harness 转发确认时必须传入用户确认 reason，无需再次网页确认。")
    );
  }
  private feedback(
    run: SopRun,
    userId: number,
    type: SopFeedback["type"],
    reason: string,
    context: string,
  ): void {
    const source = run.events.at(-1);
    const nodeId = (
      source?.nodeId &&
      run.definition.nodes.some((node) => node.id === source.nodeId)
        ? source.nodeId
        : (run.currentNodeId ?? "intake")
    ) as SopFeedback["nodeId"];
    this.insertFeedback(
      run,
      userId,
      { nodeId, type, reason, context },
      source ?? null,
    );
  }
  private insertFeedback(
    run: SopRun,
    userId: number,
    input: SopFeedbackCreate,
    source: SopRun["events"][number] | null,
  ): SopFeedback {
    const createdAt = new Date().toISOString();
    const result = this.db
      .prepare(
        "INSERT INTO sop_feedback(user_id,run_id,sop_version,node_id,type,reason,context,source_event_type,source_event_reason,source_event_created_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        userId,
        run.id,
        run.sopVersion,
        input.nodeId,
        input.type,
        input.reason,
        input.context,
        source?.type ?? null,
        source?.reason ?? null,
        source?.createdAt ?? null,
        createdAt,
      );
    return {
      id: Number(result.lastInsertRowid),
      runId: run.id,
      workflowId: run.workflowId,
      workflowName: run.workflowName ?? run.definition.name,
      sopVersion: run.sopVersion,
      nodeId: input.nodeId,
      nodeName:
        run.definition.nodes.find((node) => node.id === input.nodeId)?.name ??
        input.nodeId,
      type: input.type,
      reason: input.reason,
      context: input.context,
      sourceEventType: source?.type ?? null,
      sourceEventReason: source?.reason ?? null,
      sourceEventCreatedAt: source?.createdAt ?? null,
      createdAt,
    };
  }
  private feedbackFromRow(row: FeedbackRow, run: SopRun): SopFeedback {
    return {
      id: row.id,
      runId: row.run_id,
      workflowId: run.workflowId,
      workflowName: run.workflowName ?? run.definition.name,
      sopVersion: row.sop_version,
      nodeId: row.node_id,
      nodeName:
        run.definition.nodes.find((node) => node.id === row.node_id)?.name ??
        row.node_id,
      type: row.type,
      reason: row.reason,
      context: row.context,
      sourceEventType: row.source_event_type,
      sourceEventReason: row.source_event_reason,
      sourceEventCreatedAt: row.source_event_created_at,
      createdAt: row.created_at,
    };
  }
  private revoke(id: number, userId: number): void {
    this.db
      .prepare(
        "UPDATE sop_execution_grants SET revoked_at=? WHERE run_id=? AND user_id=? AND revoked_at IS NULL",
      )
      .run(new Date().toISOString(), id, userId);
  }
  private authorization(token: string): GrantRow {
    if (typeof token !== "string" || !/^sop_[A-Za-z0-9_-]{43}$/.test(token))
      this.unauthorized();
    const grant = this.db
      .prepare(
        "SELECT g.rowid AS authorization_id,g.run_id,g.user_id,g.harness_binding_id FROM sop_execution_grants g JOIN users u ON u.id=g.user_id JOIN sop_runs r ON r.id=g.run_id AND r.user_id=g.user_id WHERE g.token_hash=? AND g.revoked_at IS NULL AND g.expires_at>? AND u.status='active' AND r.status='active'",
      )
      .get(hash(token), new Date().toISOString()) as GrantRow | undefined;
    if (!grant) this.unauthorized();
    return grant;
  }
  private owner(): number {
    const scope = currentUserScope();
    if (!scope || !Number.isSafeInteger(scope.userId) || scope.userId <= 0)
      this.unauthorized();
    const user = this.db
      .prepare("SELECT id FROM users WHERE id=? AND status='active'")
      .get(scope.userId);
    if (!user) this.unauthorized();
    return scope.userId;
  }
  private version(actual: number, expected: number): void {
    if (actual !== expected) this.conflict();
  }
  private conflict(): never {
    throw new DomainError(
      "VERSION_CONFLICT",
      "SOP 已在其他位置更新，请载入最新版本后重试",
      409,
    );
  }
  private inactive(): never {
    throw new DomainError(
      "INVALID_TRANSITION",
      "当前 SOP 状态不允许此操作",
      409,
    );
  }
  private unauthorized(): never {
    throw new DomainError(
      "UNAUTHORIZED",
      "登录或 SOP 执行授权无效或已过期",
      401,
    );
  }
}
