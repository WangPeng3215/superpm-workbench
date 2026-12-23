import {
  sopDefinitionDraftSchema,
  sopDefinitionPublishSchemaForSkills,
  type SopDefinitionInput,
  type SopNode,
  type SopRun,
  type SopSkillSummary,
  type SopMcp,
} from "@superpm/shared";

export interface DefinitionIssue {
  message: string;
  nodeIndex?: number;
  field?: string;
}
export interface SopDefinitionDiffChange {
  field:
    | "name"
    | "goal"
    | "prompt"
    | "deliveryFormat"
    | "executionMode"
    | "input"
    | "output"
    | "completion"
    | "questions"
    | "skillIds"
    | "mcpIds"
    | "enabled"
    | "nextIds"
    | "branch"
    | "skippable";
  label: string;
  oldValue: string | string[] | boolean;
  newValue: string | string[] | boolean;
}
export interface SopDefinitionNodeDiff {
  nodeId: SopNode["id"];
  oldName: string;
  newName: string;
  kind: "added" | "removed" | "existing";
  moved: boolean;
  oldIndex: number | null;
  newIndex: number | null;
  changes: SopDefinitionDiffChange[];
}
const diffFields = [
  ["name", "节点名称"],
  ["goal", "节点目标"],
  ["prompt", "执行提示词"],
  ["deliveryFormat", "交付格式"],
  ["executionMode", "执行方式"],
  ["input", "所需输入"],
  ["output", "预期输出"],
  ["completion", "完成条件"],
  ["questions", "追问策略"],
  ["skillIds", "调用 Skill"],
  ["mcpIds", "调用 MCP"],
  ["enabled", "启用状态"],
  ["skippable", "可跳过"],
  ["nextIds", "后续连线"],
  ["branch", "分支条件"],
] as const;

function compareField(node: SopNode, field: SopDefinitionDiffChange["field"]) {
  if (field === "enabled") return node.enabled ?? true;
  if (field === "mcpIds") return node.mcpIds ?? [];
  if (field === "nextIds") return node.nextIds ?? "按顺序连接";
  if (field === "branch") {
    const b = node.branch;
    if (!b) return "无分支条件";
    const op = { contains: "包含", equals: "等于", excludes: "不包含" }[
      b.operator
    ];
    return (
      (b.source === "brief" ? "任务描述" : "已确认产物") +
      op +
      "「" +
      b.value +
      "」" +
      "，否则转到 " +
      b.otherwiseId +
      (b.joinId ? "，汇合于 " + b.joinId : "")
    );
  }
  return node[field];
}
export function diffSopDefinitions(
  oldDefinition: SopDefinitionInput,
  newDefinition: SopDefinitionInput,
): SopDefinitionNodeDiff[] {
  const oldNodes = new Map(
    oldDefinition.nodes.map((node, index) => [node.id, { node, index }]),
  );
  const newNodes = new Map(
    newDefinition.nodes.map((node, index) => [node.id, { node, index }]),
  );
  const ids = [...newNodes.keys(), ...oldNodes.keys()].filter(
    (id, index, all) => all.indexOf(id) === index,
  );
  return ids.map((nodeId) => {
    const old = oldNodes.get(nodeId);
    const next = newNodes.get(nodeId);
    const oldNode = old?.node;
    const newNode = next?.node;
    const changes =
      !oldNode || !newNode
        ? []
        : diffFields.flatMap(([field, label]) => {
            // New definitions omit the legacy enabled flag; absent means participating in the ordered flow.
            const oldValue = compareField(oldNode, field);
            const newValue = compareField(newNode, field);
            return JSON.stringify(oldValue) === JSON.stringify(newValue)
              ? []
              : [{ field, label, oldValue, newValue }];
          });
    return {
      nodeId,
      oldName: oldNode?.name ?? "（新增节点）",
      newName: newNode?.name ?? "（已删除节点）",
      changes,
      kind: !old ? "added" : !next ? "removed" : "existing",
      oldIndex: old?.index ?? null,
      newIndex: next?.index ?? null,
      moved: Boolean(old && next && old.index !== next.index),
    };
  });
}
export const cloneDefinition = (
  value: SopDefinitionInput,
): SopDefinitionInput => JSON.parse(JSON.stringify(value));

export function definitionIssues(
  value: SopDefinitionInput,
  skills: SopSkillSummary[],
  mode: "draft" | "publish" = "publish",
  mcps: SopMcp[] = [],
): DefinitionIssue[] {
  const schema =
    mode === "draft"
      ? sopDefinitionDraftSchema
      : sopDefinitionPublishSchemaForSkills(skills.map((skill) => skill.id));
  const normalized = {
    ...value,
    nodes: value.nodes.map(({ enabled: _enabled, ...node }) => node),
  };
  const parsed = schema.safeParse(normalized);
  const issues: DefinitionIssue[] = parsed.success
    ? []
    : parsed.error.issues.map((issue) => ({
        message: issue.message,
        ...(issue.path[0] === "nodes" && typeof issue.path[1] === "number"
          ? {
              nodeIndex: Number(issue.path[1]),
              field: String(issue.path[2] ?? ""),
            }
          : { field: String(issue.path[0] ?? "") }),
      }));
  if (mode === "publish") {
    const available = new Set(mcps.map((mcp) => mcp.id));
    value.nodes.forEach((node, nodeIndex) => {
      for (const id of node.mcpIds ?? []) {
        if (!available.has(id))
          issues.push({
            nodeIndex,
            field: "mcpIds",
            message: `MCP 不可用或已停用：${id}`,
          });
      }
    });
  }
  return issues;
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const draftKey = (
  accountId: number,
  workflowId: string | number,
  version?: number,
) =>
  typeof workflowId === "number"
    ? `superpm.sop.definition.${accountId}.v${workflowId}`
    : `superpm.sop.definition.${accountId}.${encodeURIComponent(workflowId)}.v${version}`;
export function readDefinitionDraft(
  storage: DraftStorage,
  accountId: number,
  workflowId: string | number,
  version?: number,
): SopDefinitionInput | null {
  try {
    const raw = storage.getItem(draftKey(accountId, workflowId, version));
    if (!raw) return null;
    // A draft may contain temporarily empty required fields; validate its shape, not publish readiness.
    const value = JSON.parse(raw) as SopDefinitionInput;
    if (!value || !Array.isArray(value.nodes)) return null;
    const parsed = sopDefinitionDraftSchema.safeParse({
      ...value,
      nodes: value.nodes.map(({ enabled: _enabled, ...node }) => node),
    });
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
export function saveDefinitionDraft(
  storage: DraftStorage,
  accountId: number,
  version: number,
  definition: SopDefinitionInput,
): boolean;
export function saveDefinitionDraft(
  storage: DraftStorage,
  accountId: number,
  workflowId: string,
  version: number,
  definition: SopDefinitionInput,
): boolean;
export function saveDefinitionDraft(
  storage: DraftStorage,
  accountId: number,
  workflowId: string | number,
  versionOrDefinition: number | SopDefinitionInput,
  definition?: SopDefinitionInput,
) {
  try {
    storage.setItem(
      draftKey(
        accountId,
        workflowId,
        typeof versionOrDefinition === "number"
          ? versionOrDefinition
          : undefined,
      ),
      JSON.stringify(definition ?? versionOrDefinition),
    );
    return true;
  } catch {
    return false;
  }
}
export function removeDefinitionDraft(
  storage: DraftStorage,
  accountId: number,
  workflowId: string | number,
  version?: number,
) {
  try {
    storage.removeItem(draftKey(accountId, workflowId, version));
  } catch {
    /* Storage is optional. */
  }
}

export const runStatusLabels: Record<SopRun["status"], string> = {
  active: "进行中",
  paused: "已暂停",
  completed: "已完成",
  cancelled: "已取消",
};
export function formatSopDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("zh-CN", { hour12: false });
}

// Run continuation guidance contains identifiers only; Harness credentials stay local.
export function executionPrompt(runId: number, nodeName?: string) {
  return `请在当前 Agent Harness 中继续 superPM SOP 运行，runId: ${runId}。
请读取并遵循 superpm-sop Skill。${nodeName ? `当前节点：${nodeName}。` : ""}身份授权只从当前 Harness 的本机安全配置获取；不要向用户索取、放入提示词或工具参数、输出或记录授权密钥。
若支持 sop.execution.current，先核对本会话的运行和关联需求。若与目标不符，停止并提示用户核实。换会话时经用户明确授权调用 sop.execution.takeover，等待用户在运行详情确认后再继续。
1. 使用 runId 调用 SOP Harness 工具读取当前状态、节点、固定版本 Skill、资源、前序已确认产物和真实输入；如果该运行已暂停，先通过 Harness 恢复。
2. 完整阅读当前节点要求的每个固定 Skill 及其资源，严格按目标、输入、输出和完成条件执行。缺少资料时最多提出三个关键问题；需要访谈、开发、测试、上线或效果数据时等待真实材料，禁止编造结果。
3. 使用 runId 提交当前节点成果或补充资料；版本冲突时重新读取当前状态，不覆盖较新内容。
4. 按当前节点 executionMode 推进：ai_auto 完成自评后提交并确认；ai_review 提交后等待用户明确确认并记录 reason；human 等待用户提供实际结果，以 resultSource 保留来源，提交后等待用户明确确认。跳过、退回、暂停或取消按授权执行，无需再次网页确认。`;
}
