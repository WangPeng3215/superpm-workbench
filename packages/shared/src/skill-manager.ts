import { z } from "zod";
import { sopCapabilityIdSchema } from "./sop-capabilities.js";
export const skillHarnesses = [
  "Codex",
  "Qoder",
  "Claude Code",
  "dsh",
  "WorkBuddy",
] as const;
export type SkillHarness = (typeof skillHarnesses)[number];
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const deploymentSchema = z
  .object({
    id: sopCapabilityIdSchema,
    digest,
    harnesses: z.array(z.enum(skillHarnesses)).min(1).max(5),
  })
  .strict();
export const confirmDeploymentSchema = deploymentSchema.extend({
  expectedDigest: digest,
});
export type Deployment = z.infer<typeof deploymentSchema>;
export interface SkillTarget {
  directory: string;
  harnesses: SkillHarness[];
  shared: boolean;
  action: "create" | "update" | "unchanged" | "conflict";
  reason?: string;
}
export interface DeploymentPreview {
  digest: string;
  targets: SkillTarget[];
}
export interface SkillVersion {
  version: string;
  digest: string;
  createdAt: string;
}
export interface LocalSkill {
  directory: string;
  name: string;
  description: string;
  id: string;
  status: "new" | "registered" | "changed" | "error";
  error?: string;
  digest?: string;
  revision?: number;
  fileCount?: number;
  totalBytes?: number;
}
