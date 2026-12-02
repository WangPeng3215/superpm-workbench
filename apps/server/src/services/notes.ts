import type Database from "../db/database.js";
import { ownerFilterSql } from "../db/scope.js";
import {
  noteCreateSchema,
  noteListSchema,
  noteQuerySchema,
  noteSearchSchema,
  noteUpdateSchema,
  type Note,
  type NoteColor,
  type NoteConvertedTask,
  type NoteConvertResult,
  type NoteQueryResult,
  type NoteSummary,
  type NoteType,
} from "@superpm/shared";
import { DomainError } from "./requirements.js";
import { businessDate } from "./business-time.js";
import type { DailyTaskService } from "./daily-tasks.js";

interface NoteRow {
  id: number;
  title: string;
  content: string;
  type: NoteType;
  color: NoteColor;
  is_pinned: number;
  is_archived: number;
  converted_task_id: number | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  task_title: string | null;
  task_plan_date: string | null;
  task_deleted_at: string | null;
}

export interface NoteServiceOptions {
  now?: () => Date;
}

const selectColumns = `n.id, n.title, n.content, n.type, n.color, n.is_pinned,
  n.is_archived, n.converted_task_id, n.created_at, n.updated_at, n.archived_at,
  t.title AS task_title, t.plan_date AS task_plan_date, t.deleted_at AS task_deleted_at`;

// 联查目标任务属于多表语句，隔离条件显式书写：关联行必须与便签同属一人
const fromClause = `FROM notes n
  LEFT JOIN daily_tasks t ON t.id = n.converted_task_id AND t.user_id = n.user_id`;

function taskTitleFallback(title: string, content: string) {
  const heading = title.trim();
  if (heading) return heading.slice(0, 200);
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine?.slice(0, 200) || "便签任务";
}

const NOTE_PREVIEW_CHARS = 120;

function notePreview(content: string): string {
  const text = content.replace(/\s+/g, " ").trim();
  return text.length > NOTE_PREVIEW_CHARS
    ? `${text.slice(0, NOTE_PREVIEW_CHARS)}…`
    : text;
}

function convertedTaskOf(row: NoteRow): NoteConvertedTask | null {
  return row.converted_task_id !== null && row.task_title !== null
    ? {
        id: row.converted_task_id,
        title: row.task_title,
        planDate: row.task_plan_date ?? "",
        exists: row.task_deleted_at === null,
      }
    : null;
}

function toNoteSummary(row: NoteRow): NoteSummary {
  return {
    id: row.id,
    title: row.title,
    preview: notePreview(row.content),
    contentLength: row.content.length,
    type: row.type,
    color: row.color,
    isPinned: row.is_pinned === 1,
    isArchived: row.is_archived === 1,
    convertedTaskId: row.converted_task_id,
    convertedTask: convertedTaskOf(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
  };
}

function toNote(row: NoteRow): Note {
  const { preview, contentLength, ...summary } = toNoteSummary(row);
  return { ...summary, content: row.content };
}

export class NoteService {
  private readonly now: () => Date;

  constructor(
    private readonly db: Database.Database,
    private readonly dailyTasks: DailyTaskService,
    options: NoteServiceOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  async list(input: unknown): Promise<Awaited<Note[]>> {
    const query = noteListSchema.parse(input);
    const owner = ownerFilterSql("n");
    const rows = (await this.db
      .prepare(
        `SELECT ${selectColumns} ${fromClause}
         WHERE n.is_archived = ?${owner.sql}
         ORDER BY n.is_pinned DESC, n.created_at DESC, n.id DESC`,
      )
      .all(
        ...([query.archived ? 1 : 0, ...owner.params] as number[]),
      )) as NoteRow[];
    return rows.map(toNote);
  }

  /** MCP 分页列表：关键词只匹配标题，默认排除归档，返回不含正文的摘要投影。 */
  async query(input: unknown): Promise<Awaited<NoteQueryResult>> {
    return await this.paginate(noteQuerySchema.parse(input), false);
  }

  /** MCP 全文检索：关键词同时匹配标题与正文，默认排除归档。 */
  async search(input: unknown): Promise<Awaited<NoteQueryResult>> {
    return await this.paginate(noteSearchSchema.parse(input), true);
  }

  private async paginate(
    query: {
      q: string;
      type?: NoteType;
      isPinned?: boolean;
      isArchived: boolean | "all";
      page: number;
      pageSize: number;
    },
    searchContent: boolean,
  ): Promise<Awaited<NoteQueryResult>> {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (query.q) {
      const pattern = `%${query.q.replace(/[!%_]/g, "!$&")}%`;
      if (searchContent) {
        clauses.push(
          "(n.title LIKE ? ESCAPE '!' OR n.content LIKE ? ESCAPE '!')",
        );
        params.push(pattern, pattern);
      } else {
        clauses.push("n.title LIKE ? ESCAPE '!'");
        params.push(pattern);
      }
    }
    if (query.type) {
      clauses.push("n.type = ?");
      params.push(query.type);
    }
    if (query.isPinned !== undefined) {
      clauses.push("n.is_pinned = ?");
      params.push(query.isPinned ? 1 : 0);
    }
    if (query.isArchived !== "all") {
      clauses.push("n.is_archived = ?");
      params.push(query.isArchived ? 1 : 0);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const owner = ownerFilterSql("n");
    const scopedWhere = where
      ? `${where}${owner.sql}`
      : `WHERE 1=1${owner.sql}`;
    const scopedParams = [...params, ...owner.params];
    const total = (
      (await this.db
        .prepare(`SELECT COUNT(*) AS count FROM notes n ${scopedWhere}`)
        .get(...scopedParams)) as { count: number }
    ).count;
    const offset = (query.page - 1) * query.pageSize;
    const rows = (await this.db
      .prepare(
        `SELECT ${selectColumns} ${fromClause} ${scopedWhere}
         ORDER BY n.is_pinned DESC, n.created_at DESC, n.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...scopedParams, query.pageSize, offset)) as NoteRow[];
    return {
      items: rows.map(toNoteSummary),
      total,
      page: query.page,
      pageSize: query.pageSize,
      hasMore: offset + rows.length < total,
    };
  }

  async get(id: number): Promise<Awaited<Note>> {
    return toNote(await this.row(id));
  }

  async create(input: unknown): Promise<Awaited<Note>> {
    const parsed = noteCreateSchema.parse(input);
    const timestamp = this.now().toISOString();
    const result = await this.db
      .prepare(
        `INSERT INTO notes
          (title, content, type, color, is_pinned, is_archived, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        parsed.title,
        parsed.content,
        parsed.type,
        parsed.color,
        parsed.isPinned ? 1 : 0,
        timestamp,
        timestamp,
      );
    return await this.get(Number(result.lastInsertRowid));
  }

  async update(id: number, input: unknown): Promise<Awaited<Note>> {
    const parsed = noteUpdateSchema.parse(input);
    return await this.db
      .transaction(async () => {
        await this.row(id);
        const assignments: string[] = [];
        const values: (string | number | null)[] = [];
        const set = (column: string, value: string | number | null) => {
          assignments.push(`${column} = ?`);
          values.push(value);
        };
        if (parsed.title !== undefined) set("title", parsed.title);
        if (parsed.content !== undefined) set("content", parsed.content);
        if (parsed.type !== undefined) set("type", parsed.type);
        if (parsed.color !== undefined) set("color", parsed.color);
        if (parsed.isPinned !== undefined)
          set("is_pinned", parsed.isPinned ? 1 : 0);
        const timestamp = this.now().toISOString();
        if (parsed.isArchived !== undefined) {
          set("is_archived", parsed.isArchived ? 1 : 0);
          set("archived_at", parsed.isArchived ? timestamp : null);
        }
        set("updated_at", timestamp);
        await this.db
          .prepare(`UPDATE notes SET ${assignments.join(", ")} WHERE id = ?`)
          .run(...values, id);
        return await this.get(id);
      })
      .immediate();
  }

  async remove(id: number): Promise<Awaited<void>> {
    await this.row(id);
    await this.db.prepare("DELETE FROM notes WHERE id = ?").run(id);
  }

  /** 重复转换在目标仍存在时返回原任务，不重复创建；目标任务被删后可再次转换。 */
  async convert(id: number): Promise<Awaited<NoteConvertResult>> {
    return await this.db
      .transaction(async () => {
        const note = await this.get(id);
        if (note.convertedTask?.exists)
          return {
            note,
            task: {
              id: note.convertedTask.id,
              title: note.convertedTask.title,
              planDate: note.convertedTask.planDate,
            },
            created: false,
          };
        const task = await this.dailyTasks.create({
          title: taskTitleFallback(note.title, note.content),
          description: note.content.slice(0, 4000),
          planDate: businessDate(this.now()),
          estimatedMinutes: 30,
        });
        await this.db
          .prepare(
            "UPDATE notes SET converted_task_id = ?, updated_at = ? WHERE id = ?",
          )
          .run(task.id, this.now().toISOString(), id);
        return {
          note: await this.get(id),
          task: { id: task.id, title: task.title, planDate: task.planDate },
          created: true,
        };
      })
      .immediate();
  }

  private async row(id: number): Promise<Awaited<NoteRow>> {
    const owner = ownerFilterSql("n");
    const row = (await this.db
      .prepare(
        `SELECT ${selectColumns} ${fromClause} WHERE n.id = ?${owner.sql}`,
      )
      .get(...([id, ...owner.params] as number[]))) as NoteRow | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "便签不存在", 404);
    return row;
  }
}
