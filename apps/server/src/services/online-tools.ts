import type Database from "../db/database.js";
import {
  onlineToolCreateSchema,
  onlineToolOrderSchema,
  onlineToolUpdateSchema,
  type OnlineTool,
  type OnlineToolCategory,
  type OnlineToolIconKey,
} from "@superpm/shared";
import { DomainError } from "./requirements.js";

interface OnlineToolRow {
  id: number;
  name: string;
  url: string;
  icon: string | null;
  category: string;
  description: string;
  enabled: number;
  is_favorite: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

const selectColumns = `id, name, url, icon, category, description, enabled,
  is_favorite, sort_order, created_at, updated_at`;

function toOnlineTool(row: OnlineToolRow): OnlineTool {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    icon: row.icon as OnlineToolIconKey | null,
    category: row.category as OnlineToolCategory,
    description: row.description,
    enabled: row.enabled === 1,
    isFavorite: row.is_favorite === 1,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class OnlineToolService {
  constructor(private readonly db: Database.Database) {}

  async list(): Promise<Awaited<OnlineTool[]>> {
    const rows = (await this.db
      .prepare(
        `SELECT ${selectColumns} FROM online_tools
         ORDER BY is_favorite DESC, sort_order ASC, id ASC`,
      )
      .all()) as OnlineToolRow[];
    return rows.map(toOnlineTool);
  }

  async favorites(): Promise<Awaited<OnlineTool[]>> {
    const rows = (await this.db
      .prepare(
        `SELECT ${selectColumns} FROM online_tools
         WHERE enabled = 1 AND is_favorite = 1
         ORDER BY sort_order ASC, id ASC`,
      )
      .all()) as OnlineToolRow[];
    return rows.map(toOnlineTool);
  }

  async get(id: number): Promise<Awaited<OnlineTool>> {
    return toOnlineTool(await this.row(id));
  }

  async create(input: unknown): Promise<Awaited<OnlineTool>> {
    const parsed = onlineToolCreateSchema.parse(input);
    await this.assertNameAvailable(parsed.name);
    const timestamp = new Date().toISOString();
    const id = await this.db
      .transaction(async () => {
        const next = (await this.db
          .prepare(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM online_tools",
          )
          .get()) as { next: number };
        const result = await this.db
          .prepare(
            `INSERT INTO online_tools
            (name, url, icon, category, description, enabled, is_favorite,
             sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            parsed.name,
            parsed.url,
            parsed.icon,
            parsed.category,
            parsed.description,
            parsed.enabled ? 1 : 0,
            parsed.isFavorite ? 1 : 0,
            next.next,
            timestamp,
            timestamp,
          );
        return Number(result.lastInsertRowid);
      })
      .immediate();
    return await this.get(id);
  }

  async update(id: number, input: unknown): Promise<Awaited<OnlineTool>> {
    const parsed = onlineToolUpdateSchema.parse(input);
    return await this.db
      .transaction(async () => {
        const existing = await this.row(id);
        if (parsed.name !== undefined && parsed.name !== existing.name)
          await this.assertNameAvailable(parsed.name, id);
        const assignments: string[] = [];
        const values: (string | number | null)[] = [];
        const set = (column: string, value: string | number | null) => {
          assignments.push(`${column} = ?`);
          values.push(value);
        };
        if (parsed.name !== undefined) set("name", parsed.name);
        if (parsed.url !== undefined) set("url", parsed.url);
        if (parsed.icon !== undefined) set("icon", parsed.icon);
        if (parsed.category !== undefined) set("category", parsed.category);
        if (parsed.description !== undefined)
          set("description", parsed.description);
        if (parsed.enabled !== undefined)
          set("enabled", parsed.enabled ? 1 : 0);
        if (parsed.isFavorite !== undefined)
          set("is_favorite", parsed.isFavorite ? 1 : 0);
        if (parsed.sortOrder !== undefined) set("sort_order", parsed.sortOrder);
        set("updated_at", new Date().toISOString());
        await this.db
          .prepare(
            `UPDATE online_tools SET ${assignments.join(", ")} WHERE id = ?`,
          )
          .run(...values, id);
        return await this.get(id);
      })
      .immediate();
  }

  async remove(id: number): Promise<Awaited<void>> {
    await this.row(id);
    await this.db.prepare("DELETE FROM online_tools WHERE id = ?").run(id);
  }

  async reorder(input: unknown): Promise<Awaited<{ ok: true }>> {
    const parsed = onlineToolOrderSchema.parse(input);
    await this.db
      .transaction(async () => {
        const statement = this.db.prepare(
          "SELECT id, is_favorite FROM online_tools WHERE id = ?",
        );
        for (const id of parsed.ids) {
          const row = (await statement.get(id)) as
            { id: number; is_favorite: number } | undefined;
          if (!row) throw new DomainError("NOT_FOUND", "工具不存在", 404);
          if (row.is_favorite !== 1)
            throw new DomainError(
              "VALIDATION_ERROR",
              "只能调整快捷工具箱中工具的排序",
            );
        }
        const update = this.db.prepare(
          "UPDATE online_tools SET sort_order = ?, updated_at = ? WHERE id = ?",
        );
        const timestamp = new Date().toISOString();
        await Promise.all(
          parsed.ids.map(
            async (id, index) => await update.run(index, timestamp, id),
          ),
        );
      })
      .immediate();
    return { ok: true };
  }

  private async row(id: number): Promise<Awaited<OnlineToolRow>> {
    const row = (await this.db
      .prepare(`SELECT ${selectColumns} FROM online_tools WHERE id = ?`)
      .get(id)) as OnlineToolRow | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "工具不存在", 404);
    return row;
  }

  private async assertNameAvailable(name: string, exceptId?: number) {
    const row = (await this.db
      .prepare("SELECT id FROM online_tools WHERE name = ?")
      .get(name)) as { id: number } | undefined;
    if (row && row.id !== exceptId)
      throw new DomainError("CONFLICT", "工具名称已存在，请换一个名称", 409);
  }
}
