import { z } from "zod";

/** Cross-Harness preferences shared by one superPM installation. */
export const userPreferenceFields = {
  requirementAnalysisSkill: z.string().trim().min(1).max(200).nullable(),
  prototypeDesignSkill: z.string().trim().min(1).max(200).nullable(),
  referencePrototypeSkill: z.string().trim().min(1).max(200).nullable(),
  prdSkill: z.string().trim().min(1).max(200).nullable(),
  mindMapTool: z.string().trim().min(1).max(200).nullable(),
  flowchartTool: z.string().trim().min(1).max(200).nullable(),
  prdTemplate: z.string().max(100_000).nullable(),
};

export const userPreferencesSchema = z.object(userPreferenceFields).strict();

export const defaultUserPreferences = userPreferencesSchema.parse({
  requirementAnalysisSkill: null,
  prototypeDesignSkill: null,
  referencePrototypeSkill: null,
  prdSkill: null,
  mindMapTool: null,
  flowchartTool: null,
  prdTemplate: null,
});

export const userPreferencesUpdateSchema = z
  .object(userPreferenceFields)
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, "请提交需要更新的偏好");

export type UserPreferences = z.infer<typeof userPreferencesSchema>;
export type UserPreferencesUpdate = z.infer<
  typeof userPreferencesUpdateSchema
>;
