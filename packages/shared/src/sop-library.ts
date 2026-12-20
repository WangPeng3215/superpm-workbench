import { z } from "zod";
import {
  sopNodeSchema,
  sopGraph,
  sopDefinitionDraftSchema,
  type SopNode,
  type SopDefinitionInput,
} from "./sop.js";

export const SOP_CONFIG_MAX_BYTES = 2 * 1024 * 1024;
export const sopPortableNodeSchema = sopNodeSchema.omit({
  id: true,
  branch: true,
  nextIds: true,
});
export type SopPortableNode = z.infer<typeof sopPortableNodeSchema>;
const portableWorkflow = z
  .object({
    name: z.string().trim().max(100),
    description: z.string().max(5000),
    nodes: z.array(sopNodeSchema.omit({ id: true })),
  })
  .strict();
// Templates reference positions, never account-specific node IDs.
const slot = (i: number) => "step-" + (i + 1);
export const sopPortableWorkflowSchema = portableWorkflow.superRefine(
  ({ nodes }, ctx) => {
    sopGraph(
      nodes.map((n, i) => ({ ...n, id: slot(i) })),
      ctx,
    );
  },
);
function remapConnections(
  node: Pick<SopNode, "branch" | "nextIds">,
  ids: Map<string, string>,
) {
  const b = node.branch;
  const edges = node.nextIds
    ? { nextIds: node.nextIds.map((id) => ids.get(id)!) }
    : {};
  if (!b) return edges;
  return {
    ...edges,
    branch: {
      ...b,
      otherwiseId: b.otherwiseId ? ids.get(b.otherwiseId)! : "",
      ...(b.joinId ? { joinId: ids.get(b.joinId)! } : {}),
    },
  };
}
export type SopPortableWorkflow = z.infer<typeof sopPortableWorkflowSchema>;
const legacyPortableNodeSchema = sopPortableNodeSchema.omit({ mcpIds: true });
const legacyPortableWorkflowSchema = portableWorkflow
  .extend({ nodes: z.array(legacyPortableNodeSchema) })
  .strict();
const nodeConfigSchema = z
  .object({
    format: z.literal("superpm.sop-config"),
    formatVersion: z.literal(2),
    kind: z.literal("node"),
    content: sopPortableNodeSchema,
  })
  .strict();
const workflowConfigSchema = z
  .object({
    format: z.literal("superpm.sop-config"),
    formatVersion: z.literal(2),
    kind: z.literal("workflow"),
    content: sopPortableWorkflowSchema,
  })
  .strict();
export const sopConfigFileSchema = z
  .union([
    nodeConfigSchema,
    workflowConfigSchema,
    nodeConfigSchema
      .extend({
        formatVersion: z.literal(1),
        content: legacyPortableNodeSchema,
      })
      .strict(),
    workflowConfigSchema
      .extend({
        formatVersion: z.literal(1),
        content: legacyPortableWorkflowSchema,
      })
      .strict(),
  ])
  .superRefine((value, context) => {
    if (
      new TextEncoder().encode(JSON.stringify(value)).length >
      SOP_CONFIG_MAX_BYTES
    )
      context.addIssue({
        code: "custom",
        message: "SOP 配置文件不能超过 2 MiB",
      });
  });
export type SopConfigFile = z.infer<typeof sopConfigFileSchema>;
export type SopNodeConfigFile = Extract<SopConfigFile, { kind: "node" }>;
export type SopWorkflowConfigFile = Extract<
  SopConfigFile,
  { kind: "workflow" }
>;
const templateName = z.string().trim().min(1).max(100);
export const sopLibraryVersionSchema = z
  .object({ expectedVersion: z.number().int().positive() })
  .strict();
export const sopLibraryCreateSchema = z
  .object({
    name: templateName,
    description: z.string().max(5000).default(""),
    config: sopConfigFileSchema,
  })
  .strict();
export const sopLibraryUpdateSchema = sopLibraryVersionSchema
  .extend({
    name: templateName.optional(),
    description: z.string().max(5000).optional(),
    config: sopConfigFileSchema.optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.name !== undefined ||
      value.description !== undefined ||
      value.config !== undefined,
    "请提供需要修改的模板内容",
  );
export type SopLibraryCreate = z.infer<typeof sopLibraryCreateSchema>;
export type SopLibraryUpdate = z.infer<typeof sopLibraryUpdateSchema>;
export interface SopLibraryTemplateSummary {
  id: string;
  kind: SopConfigFile["kind"];
  name: string;
  description: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface SopLibraryTemplate extends SopLibraryTemplateSummary {
  config: SopConfigFile;
}
export interface SopConfigPreview {
  config: SopConfigFile;
  missingSkills: { nodeIndex: number; missingSkillIds: string[] }[];
  missingMcps?: { nodeIndex: number; missingMcpIds: string[] }[];
}

/** Construct exports from known editable fields; never serialize a container object. */
export function toSopNodeConfig(node: SopNode): SopNodeConfigFile {
  const content = sopPortableNodeSchema.parse({
    name: node.name,
    goal: node.goal,
    prompt: node.prompt,
    input: node.input,
    output: node.output,
    deliveryFormat: node.deliveryFormat,
    completion: node.completion,
    questions: node.questions,
    skillIds: node.skillIds,
    ...(node.mcpIds === undefined ? {} : { mcpIds: node.mcpIds }),
    executionMode: node.executionMode,
    skippable: node.skippable,
  });
  return sopConfigFileSchema.parse({
    format: "superpm.sop-config",
    formatVersion: 2,
    kind: "node",
    content,
  }) as SopNodeConfigFile;
}
export function toSopWorkflowConfig(
  definition: SopDefinitionInput,
): SopWorkflowConfigFile {
  const ids = new Map(definition.nodes.map((n, i) => [n.id, slot(i)]));
  const config = sopConfigFileSchema.parse({
    format: "superpm.sop-config",
    formatVersion: 2,
    kind: "workflow",
    content: {
      name: definition.name,
      description: definition.description,
      nodes: definition.nodes.map((node) => ({
        ...toSopNodeConfig(node).content,
        ...remapConnections(node, ids),
      })),
    },
  });
  return config as SopWorkflowConfigFile;
}
export function instantiateSopWorkflow(
  content: SopPortableWorkflow,
  createId: () => string,
): SopDefinitionInput {
  const parsed = sopPortableWorkflowSchema.parse(content);
  const ids = new Map(parsed.nodes.map((_, i) => [slot(i), createId()]));
  return sopDefinitionDraftSchema.parse({
    ...parsed,
    nodes: parsed.nodes.map((node, i) => ({
      ...node,
      id: ids.get(slot(i)),
      ...remapConnections(node, ids),
    })),
  });
}
export function getSopMissingSkills(
  config: SopConfigFile,
  availableIds: readonly string[],
): SopConfigPreview["missingSkills"] {
  const catalog = new Set(availableIds);
  const nodes =
    config.kind === "node" ? [config.content] : config.content.nodes;
  return nodes.flatMap((node, nodeIndex) => {
    const missingSkillIds = node.skillIds.filter((id) => !catalog.has(id));
    return missingSkillIds.length ? [{ nodeIndex, missingSkillIds }] : [];
  });
}
export function getSopMissingMcps(
  config: SopConfigFile,
  availableIds: readonly string[],
): NonNullable<SopConfigPreview["missingMcps"]> {
  const catalog = new Set(availableIds);
  const nodes =
    config.kind === "node" ? [config.content] : config.content.nodes;
  return nodes.flatMap((node, nodeIndex) => {
    const missingMcpIds = ((node as SopPortableNode).mcpIds ?? []).filter(
      (id) => !catalog.has(id),
    );
    return missingMcpIds.length ? [{ nodeIndex, missingMcpIds }] : [];
  });
}
