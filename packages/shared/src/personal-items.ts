import { z } from "zod";

export const personalItemKinds = ["note", "todo"] as const;
export const personalItemStatuses = ["in_progress", "completed"] as const;
export type PersonalItemKind = (typeof personalItemKinds)[number];
export type PersonalItemStatus = (typeof personalItemStatuses)[number];
export const personalItemContentMaxLength = 100_000;

const content = z
  .string()
  .max(personalItemContentMaxLength, "内容最多100000字")
  .refine((value) => value.trim().length > 0, "请输入内容");

export const personalItemCreateSchema = z
  .object({ kind: z.enum(personalItemKinds), content })
  .strict();
export const personalItemUpdateSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    content: content.optional(),
    status: z.enum(personalItemStatuses).optional(),
  })
  .strict()
  .refine(
    (value) => value.content !== undefined || value.status !== undefined,
    "请提交需要更新的字段",
  );
export const personalItemQuerySchema = z
  .object({ q: z.string().trim().max(200).default("") })
  .strict();

export type PersonalItemCreate = z.input<typeof personalItemCreateSchema>;
export type PersonalItemUpdate = z.input<typeof personalItemUpdateSchema>;
export type PersonalItemQuery = z.input<typeof personalItemQuerySchema>;

/** kind and id together identify the one canonical database row. */
export interface PersonalItem {
  id: number;
  kind: PersonalItemKind;
  /** Existing note titles are preserved separately from Markdown content. */
  title: string;
  content: string;
  status: PersonalItemStatus | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** Full Markdown is loaded before editing; list previews are never saved. */
export interface PersonalItemSummary extends Omit<PersonalItem, "content"> {
  preview: string;
}
