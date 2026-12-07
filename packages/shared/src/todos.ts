import { z } from "zod";

export const todoContentMaxLength = 100_000;
const content = z
  .string()
  .max(todoContentMaxLength, "待办内容最多100000字")
  .refine((value) => value.trim().length > 0, "请输入待办内容");

export const todoEntryCreateSchema = z.object({ content }).strict();
export const todoEntryUpdateSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    content: content.optional(),
    isCompleted: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) => value.content !== undefined || value.isCompleted !== undefined,
    "请提交需要更新的字段",
  );
export const todoEntryQuerySchema = z
  .object({ q: z.string().trim().max(200).default("") })
  .strict();

export type TodoEntryCreate = z.input<typeof todoEntryCreateSchema>;
export type TodoEntryUpdate = z.input<typeof todoEntryUpdateSchema>;
export type TodoEntryQuery = z.input<typeof todoEntryQuerySchema>;

/** 每条待办保存完整 Markdown 原文；账号归属由可信会话决定。 */
export interface TodoEntry {
  id: number;
  content: string;
  isCompleted: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** 列表只返回摘要，查看和编辑前读取完整正文。 */
export interface TodoEntrySummary extends Omit<TodoEntry, "content"> {
  preview: string;
}
