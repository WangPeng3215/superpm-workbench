import { z } from "zod";
import {
  sopMcpSchema,
  sopCapabilityCheckSchema,
  sopEnvironmentIdSchema,
  type SopMcp,
  type SopCapabilityCheck,
  type SopCapabilityRequirement,
} from "./sop-capabilities.js";

const shortText = z.string().trim().min(1).max(500);
export const sopExecutionModes = ["ai_auto", "ai_review", "human"] as const;
export const sopExecutionModeSchema = z.enum(sopExecutionModes);
export type SopExecutionMode = (typeof sopExecutionModes)[number];
export const sopDeliveryFormats = [
  "text",
  "markdown",
  "html",
  "docx",
  "xlsx",
] as const;
export const sopDeliveryFormatSchema = z.enum(sopDeliveryFormats);
export type SopDeliveryFormat = (typeof sopDeliveryFormats)[number];
export const sopNodeIds = [
  "intake",
  "research-plan",
  "evidence",
  "solutions",
  "experiment",
  "scope",
  "prototype",
  "prd",
  "delivery",
  "acceptance",
  "release",
  "outcomes",
] as const;
export const sopNodeIdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, "节点标识格式无效");
export const sopWorkflowIdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
export const sopSkillIdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, "Skill 标识格式无效");
export const sopBranchSchema = z
  .object({
    source: z.enum(["output", "brief"]),
    operator: z.enum(["contains", "equals", "excludes"]),
    value: z.string().trim().max(200),
    otherwiseId: sopNodeIdSchema.or(z.literal("")),
    joinId: sopNodeIdSchema.optional(),
  })
  .strict();
export type SopBranch = z.infer<typeof sopBranchSchema>;

export const sopNodeSchema = z
  .object({
    id: sopNodeIdSchema,
    branch: sopBranchSchema.optional(),
    nextIds: z.array(sopNodeIdSchema).optional(),
    name: z.string().trim().max(500),
    goal: z.string().trim().max(500),
    prompt: z.string().max(10000),
    input: z.string().trim().max(5000),
    output: z.string().trim().max(5000),
    deliveryFormat: sopDeliveryFormatSchema,
    completion: z.string().trim().max(5000),
    questions: z.string().max(5000),
    skillIds: z
      .array(sopSkillIdSchema)
      .refine((ids) => new Set(ids).size === ids.length, "Skill 不能重复"),
    mcpIds: z
      .array(sopSkillIdSchema)
      .refine((ids) => new Set(ids).size === ids.length, "MCP 不能重复")
      .optional(),
    executionMode: sopExecutionModeSchema,
    skippable: z.boolean(),
  })
  .strict();
export type SopNode = z.infer<typeof sopNodeSchema> & { enabled?: boolean };
export const sopNodeSnapshotSchema = sopNodeSchema
  .extend({ enabled: z.boolean().optional() })
  .strict();
export const sopLegacyNodeSnapshotSchema = z
  .object({
    id: sopNodeIdSchema,
    name: shortText,
    goal: shortText,
    input: z.string().trim().min(1).max(5000),
    output: z.string().trim().min(1).max(5000),
    completion: z.string().trim().min(1).max(5000),
    questions: z.string().max(5000),
    skillIds: z
      .array(sopSkillIdSchema)
      .min(1)
      .max(5)
      .refine((ids) => new Set(ids).size === ids.length),
    enabled: z.boolean(),
    skippable: z.boolean(),
  })
  .strict();
export const sopLegacyDefinitionSnapshotSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().max(5000),
    nodes: z.array(sopLegacyNodeSnapshotSchema).length(12),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.nodes.some((item, index) => item.id !== sopNodeIds[index]))
      context.addIssue({ code: "custom", message: "历史标准流程节点顺序无效" });
  });

const node = (
  id: SopNode["id"],
  name: string,
  skillIds: string[],
  input: string,
  output: string,
  completion: string,
  skippable = false,
): SopNode => ({
  id,
  name,
  goal: name,
  prompt: `${name}。${input}；产出：${output}；${completion}。`,
  skillIds,
  input,
  output,
  deliveryFormat: "markdown",
  executionMode: "ai_review",
  completion,
  questions:
    "优先补齐影响本阶段判断的关键信息；每轮最多三个问题。未知项明确记录，不编造证据。",
  skippable,
});
export const defaultSopNodes: SopNode[] = [
  node(
    "intake",
    "需求接收与澄清",
    ["grilling"],
    "原始想法、背景、用户、约束",
    "需求简报、目标用户、问题场景、信息缺口",
    "用户确认需求边界与工作目标",
  ),
  node(
    "research-plan",
    "用户研究准备",
    ["discovery-interview-prep"],
    "需求简报、待验证问题",
    "研究问题、对象、访谈提纲、资料收集计划",
    "研究计划已确认；实际材料已提交或已说明复用来源",
    true,
  ),
  node(
    "evidence",
    "证据综合与问题定义",
    ["research-synthesis", "problem-statement"],
    "真实访谈、反馈、工单或行为数据",
    "问题陈述、洞察、证据索引、假设与缺口",
    "结论可追溯到原始来源，证据不足处已标明",
  ),
  node(
    "solutions",
    "方案比较与风险假设",
    ["opportunity-solution-tree", "assumption-mapping"],
    "问题陈述与证据",
    "候选方案、取舍理由、风险假设及证据强弱",
    "用户确认优先验证的方案与高风险假设",
  ),
  node(
    "experiment",
    "小成本验证",
    ["pol-probe"],
    "高风险假设、可用实验条件",
    "实验方案、预设标准、真实结果与后续建议",
    "已有真实实验结果，或用户明确接受未验证风险",
    true,
  ),
  node(
    "scope",
    "排序、立项与范围确认",
    ["superpm-scope-decision", "prioritization-advisor", "launch-metrics"],
    "方案证据、成本、依赖与团队容量",
    "立项取舍、MVP 范围、范围外事项、负责人、成功指标",
    "范围、投入、负责人和指标基线/目标/来源/窗口获确认",
  ),
  node(
    "prototype",
    "交互设计与原型",
    ["ui-ux-pro-max"],
    "已确认范围、业务规则与参考资料",
    "用户流程、界面/原型及主要状态说明",
    "主流程、异常状态和权限表现已评审",
    true,
  ),
  node(
    "prd",
    "PRD 与验收标准",
    ["prd-development"],
    "前序结论、规则、指标和原型",
    "PRD、逐项验收标准、依赖与未决事项",
    "产品、技术、测试可据此开展工作",
  ),
  node(
    "delivery",
    "开发交接与跟进",
    ["superpm-delivery-followup"],
    "PRD、真实开发反馈与变更",
    "交接清单、实际进展、阻碍、变更和决策记录",
    "实际交付版本、范围与待测试说明已提供",
  ),
  node(
    "acceptance",
    "测试与业务验收",
    ["superpm-acceptance-review"],
    "验收标准、真实测试证据与缺陷记录",
    "逐项验收表、遗留风险、验收结论",
    "测试有证据；阻断项已解决或责任人明确接受",
  ),
  node(
    "release",
    "发布准备与上线确认",
    ["release-readiness"],
    "验收证据、发布与回退安排",
    "发布检查、实际上线记录、监控和回退信息",
    "具备发布条件，实际发布后已补齐上线证据",
  ),
  node(
    "outcomes",
    "效果复盘",
    ["launch-metrics"],
    "上线前指标方案与上线后真实数据",
    "预期/实际/差异假设/后续行动及负责人",
    "确认继续推广、优化、停止或补充观察",
  ),
];

const sopDefinitionDraftBaseSchema = z
  .object({
    name: z.string().trim().max(100),
    description: z.string().max(5000),
    nodes: z.array(sopNodeSchema),
  })
  .strict();
const sopDefinitionSnapshotBaseSchema = sopDefinitionDraftBaseSchema
  .extend({
    nodes: z.array(sopNodeSnapshotSchema),
  })
  .strict();
// A decision owns two contiguous, non-empty paths. The join is exclusive.
export function sopBranches(
  nodes: readonly SopNode[],
  context?: z.RefinementCtx,
) {
  if (nodes.some((n) => n.nextIds !== undefined)) return [];
  const indices = new Map(nodes.map((node, i) => [node.id, i]));
  const ranges: {
    index: number;
    otherwise: number;
    join: number;
    branch: SopBranch;
  }[] = [];
  nodes.forEach(({ branch }, index) => {
    if (!branch) return;
    const otherwise = indices.get(branch.otherwiseId) ?? -1;
    const join =
      branch.joinId === undefined
        ? nodes.length
        : (indices.get(branch.joinId) ?? -1);
    const message =
      index < (ranges.at(-1)?.join ?? 0)
        ? "分支不可嵌套或交叉，请在汇合后再添加条件"
        : otherwise <= index + 1 || join <= otherwise
          ? "请重新选择否则路径和汇合点，两条路径至少各有一个节点"
          : "";
    if (message)
      context?.addIssue({
        code: "custom",
        path: ["nodes", index, "branch"],
        message,
      });
    else ranges.push({ index, otherwise, join, branch });
  });
  return ranges;
}
// Only legacy definitions derive edges from array order. An empty list means no output.
export function sopGraph(
  nodes: readonly SopNode[],
  ctx?: z.RefinementCtx,
  publish = false,
) {
  const explicit = nodes.some((n) => n.nextIds !== undefined);
  const outgoing = new Map<string, string[]>();
  const incoming = new Map(nodes.map((n) => [n.id, [] as string[]]));
  const issue = (index: number, message: string, field = "nextIds") =>
    ctx?.addIssue({ code: "custom", path: ["nodes", index, field], message });
  if (!explicit) {
    nodes.forEach((n, i) =>
      outgoing.set(n.id, i + 1 < nodes.length ? [nodes[i + 1]!.id] : []),
    );
    for (const { index, otherwise, join } of sopBranches(nodes, ctx)) {
      outgoing.get(nodes[index]!.id)!.push(nodes[otherwise]!.id);
      outgoing.set(
        nodes[otherwise - 1]!.id,
        join < nodes.length ? [nodes[join]!.id] : [],
      );
    }
  }
  nodes.forEach((n, i) => {
    if (explicit && !n.nextIds) issue(i, "节点缺少连线配置");
    const targets = explicit ? (n.nextIds ?? []) : outgoing.get(n.id)!;
    outgoing.set(n.id, targets);
    if (new Set(targets).size !== targets.length) issue(i, "不能重复连线");
    for (const id of targets) {
      const sources = incoming.get(id);
      if (!sources) issue(i, "连线目标不存在");
      else sources.push(n.id);
    }
    if (explicit && n.branch) {
      if (
        n.branch.joinId ||
        (n.branch.otherwiseId && !targets.includes(n.branch.otherwiseId))
      )
        issue(i, "请检查否则连线", "branch");
      if (publish && (targets.length !== 2 || !n.branch.otherwiseId))
        issue(i, "条件节点需要两条出线，请指定否则路径", "branch");
    }
  });
  const roots = nodes.filter((n) => !incoming.get(n.id)?.length);
  if (publish && explicit && roots.length > 1)
    nodes.forEach((n, i) => {
      if (n !== roots[0] && !incoming.get(n.id)?.length)
        issue(i, "存在多个入口，请将独立节点连入工作流");
    });
  const order = [...roots];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const remaining = new Map(
    Array.from(incoming, ([id, list]) => [id, list.length]),
  );
  for (let i = 0; i < order.length; i++) {
    for (const target of outgoing.get(order[i]!.id) ?? []) {
      const count = (remaining.get(target) ?? 0) - 1;
      remaining.set(target, count);
      if (count === 0) order.push(byId.get(target)!);
    }
  }
  const cyclic = order.length !== nodes.length;
  if (cyclic)
    issue(
      nodes.findIndex((n) => remaining.get(n.id)! > 0),
      "连线不能形成循环",
    );
  return { outgoing, incoming, roots, order, cyclic, explicit };
}
const makeDefinitionDraftSchema = (
  availableSkillIds?: readonly string[],
  availableMcpIds?: readonly string[],
) => {
  const catalog = availableSkillIds ? new Set(availableSkillIds) : null;
  const mcpCatalog = availableMcpIds ? new Set(availableMcpIds) : null;
  return sopDefinitionDraftBaseSchema.superRefine((value, context) => {
    sopGraph(value.nodes, context);
    const ids = new Set<string>();
    value.nodes.forEach((item, index) => {
      if (ids.has(item.id))
        context.addIssue({
          code: "custom",
          path: ["nodes", index, "id"],
          message: "节点标识不能重复",
        });
      ids.add(item.id);
      if (catalog)
        item.skillIds.forEach((skillId, skillIndex) => {
          if (!catalog.has(skillId))
            context.addIssue({
              code: "custom",
              path: ["nodes", index, "skillIds", skillIndex],
              message: `Skill「${skillId}」不在当前目录中`,
            });
        });
      if (mcpCatalog)
        (item.mcpIds ?? []).forEach((mcpId, mcpIndex) => {
          if (!mcpCatalog.has(mcpId))
            context.addIssue({
              code: "custom",
              path: ["nodes", index, "mcpIds", mcpIndex],
              message: "MCP「" + mcpId + "」不在当前目录中",
            });
        });
    });
  });
};
export const sopDefinitionDraftSchema = makeDefinitionDraftSchema();
export const sopDefinitionDraftSchemaForSkills = (
  availableSkillIds: readonly string[],
  availableMcpIds?: readonly string[],
) => makeDefinitionDraftSchema(availableSkillIds, availableMcpIds);
const validatePublishDefinition = (
  value: z.infer<typeof sopDefinitionDraftBaseSchema>,
  context: z.RefinementCtx,
) => {
  if (value.nodes.some((n) => n.nextIds !== undefined))
    sopGraph(value.nodes, context, true);
  if (!value.name.trim())
    context.addIssue({
      code: "custom",
      path: ["name"],
      message: "工作流名称不能为空",
    });
  if (value.nodes.length === 0)
    context.addIssue({
      code: "custom",
      path: ["nodes"],
      message: "至少需要一个节点",
    });
  value.nodes.forEach((item, index) => {
    if (item.branch && !item.branch.value.trim())
      context.addIssue({
        code: "custom",
        path: ["nodes", index, "branch"],
        message: "请填写分支判断值",
      });
    for (const field of [
      "name",
      "goal",
      "prompt",
      "input",
      "output",
      "completion",
    ] as const)
      if (!item[field].trim())
        context.addIssue({
          code: "custom",
          path: ["nodes", index, field],
          message: "发布前必须填写此字段",
        });
  });
};
export const sopDefinitionPublishSchema =
  makeDefinitionDraftSchema().superRefine(validatePublishDefinition);
export const sopDefinitionPublishSchemaForSkills = (
  availableSkillIds: readonly string[],
  availableMcpIds?: readonly string[],
) =>
  makeDefinitionDraftSchema(availableSkillIds, availableMcpIds).superRefine(
    validatePublishDefinition,
  );
const normalizeLegacyDefinition = (value: unknown): unknown => {
  const legacy = sopLegacyDefinitionSnapshotSchema.safeParse(value);
  if (!legacy.success) return value;
  return {
    ...legacy.data,
    nodes: legacy.data.nodes.map((node) => ({
      ...node,
      prompt: `${node.name}。${node.input}；产出：${node.output}；${node.completion}。`,
      deliveryFormat: "markdown",
      executionMode: "ai_review",
    })),
  };
};
// Compatibility reader normalizes frozen pre-custom-workflow definitions to the dynamic contract.
export const sopDefinitionInputSchema = z.preprocess(
  normalizeLegacyDefinition,
  sopDefinitionSnapshotBaseSchema.superRefine((value, context) => {
    sopGraph(value.nodes, context);
    const ids = new Set<string>();
    value.nodes.forEach((item, index) => {
      if (ids.has(item.id))
        context.addIssue({
          code: "custom",
          path: ["nodes", index, "id"],
          message: "节点标识不能重复",
        });
      ids.add(item.id);
    });
  }),
);
export type SopDefinitionInput = z.infer<typeof sopDefinitionInputSchema>;
export const sopDefinitionUpdateSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    definition: sopDefinitionInputSchema,
  })
  .strict();
export const sopVersionSchema = z
  .object({ expectedVersion: z.number().int().positive() })
  .strict();
export const sopStartSchema = z
  .object({
    workflowId: sopWorkflowIdSchema.optional(),
    title: z.string().trim().min(1).max(200),
    brief: z.string().trim().min(1).max(50000),
    expectedSopVersion: z.number().int().positive().optional(),
    startNodeId: sopNodeIdSchema.optional(),
  })
  .strict();
const sopHarnessId = z.number().int().positive();
const sopHarnessIdempotencyKey = z.string().trim().min(8).max(120);
export const sopHarnessBindingPermissionsSchema = z
  .object({
    execute: z.boolean(),
    requirementRead: z.boolean(),
    memorySync: z.boolean(),
    workflowCreate: z.boolean().optional(),
    workflowEdit: z.boolean().optional(),
  })
  .strict();
export type SopHarnessBindingPermissions = z.infer<
  typeof sopHarnessBindingPermissionsSchema
>;
export const sopHarnessBindingCreateSchema = z
  .object({
    permissions: sopHarnessBindingPermissionsSchema.optional(),
    name: z.string().trim().min(1).max(100),
    expiresInDays: z.number().int().min(1).max(365).default(90),
  })
  .strict();
const sopRequirementReferenceSchema = z
  .object({
    id: sopHarnessId,
    requirementNo: z.string().min(1),
    name: z.string().min(1),
  })
  .strict();
export type SopRequirementReference = z.infer<
  typeof sopRequirementReferenceSchema
>;
export const sopHarnessBindingSchema = z
  .object({
    id: sopHarnessId,
    name: z.string(),
    scope: z.literal("sop:execute"),
    permissions: sopHarnessBindingPermissionsSchema.default({
      execute: true,
      requirementRead: false,
      memorySync: false,
    }),
    createdAt: z.string(),
    expiresAt: z.string(),
    revokedAt: z.string().nullable(),
    lastUsedAt: z.string().nullable(),
  })
  .strict();
export const sopHarnessBindingIssuedSchema = sopHarnessBindingSchema
  .extend({
    harnessToken: z.string().regex(/^sop_harness_[A-Za-z0-9_-]{43}$/),
  })
  .strict();
export type SopHarnessBinding = z.infer<typeof sopHarnessBindingSchema>;
export type SopHarnessBindingIssued = z.infer<
  typeof sopHarnessBindingIssuedSchema
>;
export const sopHarnessStartSchema = z
  .object({
    workflowId: sopWorkflowIdSchema.optional(),
    title: z.string().trim().min(1).max(200),
    brief: z.string().trim().min(1).max(50000),
    expectedSopVersion: z.number().int().positive().optional(),
    startNodeId: sopNodeIdSchema.optional(),
    requirementId: sopHarnessId.optional(),
    idempotencyKey: sopHarnessIdempotencyKey,
  })
  .strict();
export const sopRequirementSyncPreviewSchema = z
  .object({
    bindingId: sopHarnessId,
    requirementId: sopHarnessId,
    nodeId: sopNodeIdSchema,
    revision: z.number().int().positive(),
    content: z.string().trim().min(1).max(100000),
    // SQLite length(TEXT) counts code points and stops at NUL.
    idempotencyKey: z
      .string()
      .trim()
      .refine((key) => {
        const length = Array.from(key).length;
        return !key.includes("\0") && length >= 8 && length <= 120;
      }),
  })
  .strict();
export const sopRequirementSyncConfirmSchema = z
  .object({
    operationId: z.string().trim().min(8).max(120),
  })
  .strict();
export const sopHarnessResumeSchema = z
  .object({
    runId: sopHarnessId,
    expectedVersion: z.number().int().positive(),
    idempotencyKey: sopHarnessIdempotencyKey,
  })
  .strict();
export const sopHarnessGetSchema = z.object({ runId: sopHarnessId }).strict();
export const sopReceiptSchema = z
  .object({
    id: z.string().min(1).max(100),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export const sopSubmitSchema = z
  .object({
    nodeId: sopNodeIdSchema,
    expectedVersion: z.number().int().positive(),
    content: z.string().trim().min(1).max(100000),
    resultSource: z.string().trim().min(1).max(5000).optional(),
    environmentId: sopEnvironmentIdSchema.optional(),
    status: z.enum(["waiting_input", "waiting_external", "review"]),
    skillReceipts: z.array(sopReceiptSchema),
    idempotencyKey: z.string().min(8).max(120),
  })
  .strict();
export const sopSubmitSchemaForNode = (
  node: Pick<SopNode, "id" | "skillIds">,
) =>
  sopSubmitSchema.superRefine((value, context) => {
    const receipts = value.skillReceipts.map((receipt) => receipt.id);
    if (value.nodeId !== node.id)
      context.addIssue({
        code: "custom",
        path: ["nodeId"],
        message: "提交节点不匹配",
      });
    if (
      receipts.length !== node.skillIds.length ||
      new Set(receipts).size !== receipts.length ||
      node.skillIds.some((id) => !receipts.includes(id))
    )
      context.addIssue({
        code: "custom",
        path: ["skillReceipts"],
        message: "Skill 回执必须与节点配置一致",
      });
  });
export type SopSubmit = z.infer<typeof sopSubmitSchema>;
export const sopInputSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    content: z.string().trim().min(1).max(50000),
  })
  .strict();
export const sopApproveSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    revision: z.number().int().positive(),
    reason: z.string().trim().min(1).max(5000).optional(),
  })
  .strict();
export const sopReturnSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    nodeId: sopNodeIdSchema,
    reason: z.string().trim().min(1).max(5000),
  })
  .strict();
export const sopLifecycleSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    action: z.enum(["pause", "resume", "cancel"]),
  })
  .strict();
export const sopSkipSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    reason: z.string().trim().min(1).max(5000),
  })
  .strict();

export const sopHarnessSubmitSchema = sopSubmitSchema
  .extend({ runId: sopHarnessId })
  .strict();
export const sopHarnessInputSchema = sopInputSchema
  .extend({ runId: sopHarnessId })
  .strict();
export const sopHarnessApproveSchema = sopApproveSchema
  .extend({ runId: sopHarnessId })
  .strict();
export const sopHarnessReturnSchema = sopReturnSchema
  .extend({ runId: sopHarnessId })
  .strict();
export const sopHarnessSkipSchema = sopSkipSchema
  .extend({ runId: sopHarnessId })
  .strict();
export const sopHarnessLifecycleSchema = z
  .object({
    runId: sopHarnessId,
    expectedVersion: z.number().int().positive(),
    action: z.enum(["pause", "cancel"]),
  })
  .strict();
export const sopRestorePublishedVersionSchema = z
  .object({ expectedVersion: z.number().int().positive() })
  .strict();
export const sopFeedbackTypes = [
  "repeat",
  "rejection",
  "missing_context",
  "prompt_change",
  "skill_change",
  "skip",
] as const;
export type SopFeedbackType = (typeof sopFeedbackTypes)[number];
export const sopFeedbackTypeLabels: Record<SopFeedbackType, string> = {
  repeat: "重复执行",
  rejection: "退回修改",
  missing_context: "缺少上下文",
  prompt_change: "提示词调整",
  skill_change: "Skill 调整",
  skip: "跳过节点",
};
export const sopFeedbackCreateSchema = z
  .object({
    nodeId: sopNodeIdSchema,
    type: z.enum(sopFeedbackTypes),
    reason: z.string().trim().min(1).max(5000),
    context: z.string().trim().min(1).max(20000),
  })
  .strict();
export const sopFeedbackListSchema = z
  .object({
    workflowId: sopWorkflowIdSchema.optional(),
    type: z.enum(sopFeedbackTypes).optional(),
    runId: z.coerce.number().int().positive().optional(),
    nodeId: sopNodeIdSchema.optional(),
    sopVersion: z.coerce.number().int().positive().optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export type SopFeedbackCreate = z.infer<typeof sopFeedbackCreateSchema>;
export type SopFeedbackList = z.infer<typeof sopFeedbackListSchema>;
export interface SopFeedback {
  id: number;
  runId: number;
  workflowId?: string;
  workflowName?: string;
  sopVersion: number;
  nodeId: SopNode["id"];
  nodeName?: string;
  type: SopFeedbackType;
  reason: string;
  context: string;
  sourceEventType: string | null;
  sourceEventReason: string | null;
  sourceEventCreatedAt: string | null;
  createdAt: string;
}

export interface SopSkill {
  id: string;
  name: string;
  version: string;
  digest: string;
  source: string;
  instructions: string;
  resources: { path: string; content: string; encoding?: "utf8" | "base64" }[];
  originalDirectory?: string;
  packageDigest?: string;
  delivery: "managed" | "local";
  origin?: "local_directory";
  sourceDirectory?: string;
}
export type SopSkillSummary = Omit<
  SopSkill,
  "instructions" | "resources" | "sourceDirectory" | "originalDirectory"
>;
export interface SopTemplate {
  workflowId?: string;
  version: number;
  draft: SopDefinitionInput;
  published: {
    version: number;
    definition: SopDefinitionInput;
    publishedAt: string;
  } | null;
}
export const sopWorkflowStatuses = ["active", "inactive"] as const;
export const sopWorkflowStatusSchema = z.enum(sopWorkflowStatuses);
export type SopWorkflowStatus = (typeof sopWorkflowStatuses)[number];
export const sopWorkflowCreateSchema = z
  .object({
    name: z.string().trim().max(100).default(""),
    description: z.string().max(5000).default(""),
  })
  .strict();
export const sopHarnessWorkflowCreateSchema = sopWorkflowCreateSchema
  .extend({
    name: z.string().trim().min(1).max(100),
    idempotencyKey: sopHarnessIdempotencyKey,
    nodes: z
      .array(
        sopNodeSchema.extend({
          name: shortText,
          questions: sopNodeSchema.shape.questions.default(""),
          deliveryFormat: sopDeliveryFormatSchema.default("markdown"),
          executionMode: sopExecutionModeSchema.default("ai_review"),
          skippable: z.boolean().default(false),
          skillIds: sopNodeSchema.shape.skillIds.default([]),
        }),
      )
      .max(200)
      .default([]),
  })
  .strict();
export const sopHarnessWorkflowListSchema = z
  .object({
    keyword: z.string().trim().max(100).default(""),
    page: z.number().int().min(1).max(1000000).default(1),
    pageSize: z.number().int().min(1).max(100).default(20),
  })
  .strict();
export const sopHarnessWorkflowGetSchema = z
  .object({ workflowId: sopWorkflowIdSchema })
  .strict();
export const sopHarnessWorkflowUpdateSchema = sopHarnessWorkflowGetSchema
  .extend({
    expectedVersion: sopHarnessId,
    name: sopHarnessWorkflowCreateSchema.shape.name.optional(),
    description: z.string().max(5000).optional(),
    nodeChanges: z
      .array(
        sopNodeSchema.partial().extend({
          id: sopNodeIdSchema,
          branch: sopBranchSchema.nullable().optional(),
          name: shortText.optional(),
        }),
      )
      .min(1)
      .max(200)
      .optional(),
    nodes: sopHarnessWorkflowCreateSchema.shape.nodes
      .removeDefault()
      .min(1)
      .optional(),
  })
  .strict();
export const sopWorkflowSaveSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    definition: sopDefinitionDraftSchema,
  })
  .strict();
export const sopWorkflowCopySchema = z
  .object({ name: z.string().trim().max(100).optional() })
  .strict();
export const sopWorkflowStatusUpdateSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    status: sopWorkflowStatusSchema,
  })
  .strict();
export interface SopWorkflowSummary {
  id: string;
  name: string;
  description: string;
  status: SopWorkflowStatus;
  draftVersion: number;
  publishedVersion: number | null;
  nodeCount: number;
  runCount: number;
  lastRunAt: string | null;
}
export interface SopWorkflowDetail extends SopWorkflowSummary {
  template: SopWorkflowTemplate;
}
export interface SopWorkflowTemplate {
  workflowId: string;
  version: number;
  draft: SopDefinitionInput;
  published: {
    version: number;
    definition: SopDefinitionInput;
    publishedAt: string;
  } | null;
}
export interface SopPublishedVersionSummary {
  version: number;
  publishedAt: string;
}
export interface SopPublishedVersion extends SopPublishedVersionSummary {
  definition: SopDefinitionInput;
}
export interface SopWorkflowVersionSummary extends SopPublishedVersionSummary {
  workflowId: string;
}
export interface SopWorkflowVersion extends SopWorkflowVersionSummary {
  definition: SopDefinitionInput;
}
export type SopStepStatus =
  | "not_started"
  | "pending"
  | "working"
  | "waiting_input"
  | "waiting_external"
  | "review"
  | "approved"
  | "skipped";
export const sopStepStatusLabels: Record<SopStepStatus, string> = {
  not_started: "未执行",
  pending: "未开始",
  working: "处理中",
  waiting_input: "等待补充",
  waiting_external: "等待实际结果",
  review: "待确认",
  approved: "已确认",
  skipped: "已跳过",
};
export interface SopSubmission {
  revision: number;
  content: string;
  resultSource?: string;
  source?: SopActionSource;
  status: "waiting_input" | "waiting_external" | "review";
  skillReceipts: z.infer<typeof sopReceiptSchema>[];
  idempotencyKey: string;
  createdAt: string;
}
export interface SopStep {
  branchExcluded?: boolean;
  nodeId: SopNode["id"];
  status: SopStepStatus;
  revision: number;
  acceptedRevision: number | null;
  submissions: SopSubmission[];
  inputs: { content: string; createdAt: string }[];
}
export interface SopRequirementSyncPreview {
  operationId: string;
  runId: number;
  bindingId: number;
  requirementId: number;
  nodeId: SopNode["id"];
  revision: number;
  target: SopRequirementReference;
  memoryExists: boolean;
  expectedVersion: string | null;
  appendBlock: string;
  expiresAt: string;
}
export interface SopSessionInfo {
  session?: { label: string; lastActiveAt: string };
  takeover?: { requestId: string; label: string; expiresAt: string };
}
export const sopSessionDecisionSchema = z
  .object({
    requestId: z.string().uuid(),
    expectedVersion: sopHarnessId,
    approve: z.boolean(),
  })
  .strict();
export interface SopRun extends SopSessionInfo {
  id: number;
  requirement?: SopRequirementReference;
  workflowId?: string;
  workflowName?: string;
  title: string;
  brief: string;
  version: number;
  sopVersion: number;
  status: "active" | "paused" | "completed" | "cancelled";
  definition: SopDefinitionInput;
  skills: SopSkill[];
  mcps?: SopMcp[];
  capabilityChecks?: SopCapabilityCheck[];
  currentNodeId: SopNode["id"] | null;
  steps: SopStep[];
  events: {
    type: string;
    nodeId: string | null;
    reason: string;
    source?: SopActionSource;
    createdAt: string;
  }[];
  createdAt: string;
  updatedAt: string;
}
export interface SopRunSummary extends SopSessionInfo {
  id: number;
  requirement?: SopRequirementReference;
  workflowId?: string;
  workflowName?: string;
  title: string;
  status: SopRun["status"];
  currentNodeId: SopRun["currentNodeId"];
  currentNodeName?: string | null;
  sopVersion: number;
  updatedAt: string;
}
export interface SopOverview {
  workflows: SopWorkflowSummary[];
  template: SopTemplate;
  skills: SopSkillSummary[];
  mcps?: SopMcp[];
  runs: SopRunSummary[];
}
export interface SopExecutionPackage {
  run: Omit<SopRun, "skills">;
  node: SopNode | null;
  step: SopStep | null;
  skills: SopSkill[];
  mcps?: SopMcp[];
  capabilityRequirements?: SopCapabilityRequirement[];
  capabilityCheck?: SopCapabilityCheck;
  acceptedArtifacts: { nodeId: string; content: string; revision: number }[];
  allowedActions: SopExecutionAction[];
  instruction: string;
}
export type SopActionSource =
  "workflow_auto" | "user_harness" | "user_management";
export type SopExecutionAction =
  | "submit"
  | "input"
  | "confirm"
  | "return"
  | "skip"
  | "pause"
  | "cancel"
  | "check_capabilities";

export const sopSkillSnapshotSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    version: z.string(),
    digest: z.string(),
    source: z.string(),
    instructions: z.string(),
    resources: z.array(
      z.object({ path: z.string(), content: z.string() }).passthrough(),
    ),
    delivery: z.enum(["managed", "local"]),
  })
  .passthrough();
const sopStepSchema = z
  .object({
    branchExcluded: z.boolean().optional(),
    nodeId: sopNodeIdSchema,
    status: z.enum([
      "not_started",
      "pending",
      "working",
      "waiting_input",
      "waiting_external",
      "review",
      "approved",
      "skipped",
    ]),
    revision: z.number().int(),
    acceptedRevision: z.number().int().nullable(),
    submissions: z.array(
      z
        .object({
          revision: z.number().int(),
          content: z.string(),
          status: z.enum(["waiting_input", "waiting_external", "review"]),
          skillReceipts: z.array(sopReceiptSchema),
          idempotencyKey: z.string(),
          createdAt: z.string(),
        })
        .passthrough(),
    ),
    inputs: z.array(
      z.object({ content: z.string(), createdAt: z.string() }).passthrough(),
    ),
  })
  .passthrough();
export const sopRunSchema = z
  .object({
    requirement: sopRequirementReferenceSchema.optional(),
    id: z.number().int().positive(),
    workflowId: z.string().optional(),
    workflowName: z.string().optional(),
    title: z.string(),
    brief: z.string(),
    version: z.number().int(),
    sopVersion: z.number().int(),
    status: z.enum(["active", "paused", "completed", "cancelled"]),
    definition: sopDefinitionInputSchema,
    skills: z.array(sopSkillSnapshotSchema),
    mcps: z.array(sopMcpSchema).optional(),
    capabilityChecks: z.array(sopCapabilityCheckSchema).optional(),
    currentNodeId: sopNodeIdSchema.nullable(),
    steps: z.array(sopStepSchema),
    events: z.array(
      z
        .object({
          type: z.string(),
          nodeId: z.string().nullable(),
          reason: z.string(),
          createdAt: z.string(),
        })
        .passthrough(),
    ),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough();
