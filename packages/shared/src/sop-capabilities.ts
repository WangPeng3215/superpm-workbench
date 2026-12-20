import { z } from "zod";
import type { SopSkill } from "./sop.js";

export const SOP_SKILL_MAX_BYTES = 512 * 1024;
export const SOP_CAPABILITY_MAX_REQUIREMENTS = 500;
export const sopCapabilityIdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, "能力标识格式无效");
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const directory = z.string().trim().min(1).max(4000);
const serverKey = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, "serverKey 应为无凭据的连接标识");
const toolNames = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
  )
  .min(1)
  .max(200)
  .refine((names) => new Set(names).size === names.length, "工具名称不能重复");
export const sopCapabilityKinds = ["skill", "mcp"] as const;
export type SopCapabilityKind = (typeof sopCapabilityKinds)[number];
export const sopMcpSchema = z
  .object({
    id: sopCapabilityIdSchema,
    name: z.string(),
    description: z.string(),
    version: z.string(),
    digest,
    serverKey,
    toolNames,
  })
  .strict();
export type SopMcp = z.infer<typeof sopMcpSchema>;
export interface SopCapability {
  id: string;
  kind: SopCapabilityKind;
  name: string;
  description: string;
  version: string;
  revision: number;
  enabled: boolean;
  builtin: boolean;
  digest: string;
  createdAt?: string;
  updatedAt?: string;
  skill?: SopSkill;
  mcp?: SopMcp;
}
export const sopSkillPreviewSchema = z
  .object({
    directory,
    instructions: z.string().min(1),
    digest,
    fileCount: z.number().optional(),
    totalBytes: z.number().optional(),
  })
  .strict();
export type SopSkillPreview = z.infer<typeof sopSkillPreviewSchema>;
export const sopSkillPreviewInputSchema = z
  .object({ directory, capturePackage: z.boolean().optional() })
  .strict();
const metadata = {
  id: sopCapabilityIdSchema,
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).default(""),
  version: z.string().trim().min(1).max(100),
  enabled: z.boolean().default(true),
};
export const sopCapabilityCreateSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...metadata,
      kind: z.literal("skill"),
      directory,
      capturePackage: z.boolean().optional(),
      expectedDigest: digest,
    })
    .strict(),
  z
    .object({ ...metadata, kind: z.literal("mcp"), serverKey, toolNames })
    .strict(),
]);
export type SopCapabilityCreate = z.infer<typeof sopCapabilityCreateSchema>;
export const sopCapabilityUpdateSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    name: metadata.name.optional(),
    description: z.string().max(5000).optional(),
    version: metadata.version.optional(),
    enabled: z.boolean().optional(),
    directory: directory.optional(),
    capturePackage: z.boolean().optional(),
    expectedDigest: digest.optional(),
    serverKey: serverKey.optional(),
    toolNames: toolNames.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.capturePackage !== undefined && !value.directory)
      context.addIssue({ code: "custom", message: "需要提供目录" });
    if (Object.keys(value).length === 1)
      context.addIssue({ code: "custom", message: "请提供需要修改的能力内容" });
    if (
      (value.directory === undefined) !==
      (value.expectedDigest === undefined)
    )
      context.addIssue({
        code: "custom",
        message: "重新读取 Skill 需要目录和预览摘要",
      });
  });
export type SopCapabilityUpdate = z.infer<typeof sopCapabilityUpdateSchema>;
export const sopCapabilityRequirementSchema = z
  .object({
    kind: z.enum(sopCapabilityKinds),
    id: sopCapabilityIdSchema,
    digest,
  })
  .strict();
export type SopCapabilityRequirement = z.infer<
  typeof sopCapabilityRequirementSchema
>;
export const sopCapabilityCheckResultSchema = sopCapabilityRequirementSchema
  .extend({
    status: z.enum(["available", "unavailable"]),
    reason: z.string().trim().min(1).max(5000),
  })
  .strict();
export type SopCapabilityCheckResult = z.infer<
  typeof sopCapabilityCheckResultSchema
>;
export const sopEnvironmentIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:@ -]*$/,
    "environmentId 应为不含连接凭据的稳定环境标识",
  );
export const sopCapabilityReportSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    nodeId: sopCapabilityIdSchema,
    environmentId: sopEnvironmentIdSchema,
    results: z
      .array(sopCapabilityCheckResultSchema)
      .max(SOP_CAPABILITY_MAX_REQUIREMENTS),
  })
  .strict();
export type SopCapabilityReport = z.infer<typeof sopCapabilityReportSchema>;
export const sopHarnessCapabilityReportSchema = sopCapabilityReportSchema
  .extend({ runId: z.number().int().positive() })
  .strict();
export const sopCapabilityCheckSchema = z
  .object({
    nodeId: sopCapabilityIdSchema,
    environmentId: z.string(),
    checkedAt: z.string(),
    generation: z.number().int().nonnegative(),
    authorizationId: z.string().optional(),
    bindingId: z.number().int().positive().optional(),
    results: z.array(sopCapabilityCheckResultSchema),
  })
  .strict();
export type SopCapabilityCheck = z.infer<typeof sopCapabilityCheckSchema>;
export interface SopCapabilitySnapshot {
  skills: SopSkill[];
  mcps: SopMcp[];
}
