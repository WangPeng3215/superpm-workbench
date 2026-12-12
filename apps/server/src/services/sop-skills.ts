import { createHash } from "node:crypto";
import type { SopSkill } from "@superpm/shared";
import catalog from "../sop/catalog.json";

/** Hash exact UTF-8 instructions and ordinally sorted resource paths/content. */
export function sopSkillDigest(
  skill: Pick<SopSkill, "instructions" | "resources">,
): string {
  const resources = [...skill.resources].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  return createHash("sha256")
    .update(JSON.stringify({ instructions: skill.instructions, resources }))
    .digest("hex");
}

/** Managed bodies are bundled by esbuild; this never reads a global skill or downloads content. */
export function getSopSkills(): SopSkill[] {
  const skills = structuredClone(catalog) as SopSkill[];
  for (const skill of skills) {
    if (skill.digest !== sopSkillDigest(skill))
      throw new Error(`SOP Skill package digest mismatch: ${skill.id}`);
  }
  return skills;
}
