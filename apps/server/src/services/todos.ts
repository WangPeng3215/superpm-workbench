import type Database from "better-sqlite3";
import {
  todoEntryCreateSchema,
  todoEntryQuerySchema,
  todoEntryUpdateSchema,
  type TodoEntry,
  type TodoEntrySummary,
} from "@superpm/shared";
import { currentUserScope } from "../db/scope.js";
import { DomainError } from "./requirements.js";

interface TodoEntryMetadataRow {
  id: number;
  is_completed: number;
  version: number;
  created_at: string;
  updated_at: string;
}
interface TodoEntryRow extends TodoEntryMetadataRow {
  content: string;
}
interface TodoEntrySummaryRow extends TodoEntryMetadataRow {
  preview: string;
}

/** Every query explicitly scopes raw storage to the authenticated owner, including admins. */
export class TodoService {
  constructor(private readonly db: Database.Database) {}

  list(input: unknown = {}): TodoEntrySummary[] {
    const userId = this.owner();
    const { q } = todoEntryQuerySchema.parse(input);
    const columns =
      "id,substr(content,1,500) AS preview,is_completed,version,created_at,updated_at";
    const rows = (
      q
        ? this.db
            .prepare(
              "SELECT " +
                columns +
                " FROM todo_entries WHERE user_id=? AND content LIKE ? ESCAPE '\\' ORDER BY updated_at DESC,id DESC",
            )
            .all(userId, "%" + q.replace(/[\\%_]/g, "\\$&") + "%")
        : this.db
            .prepare(
              "SELECT " +
                columns +
                " FROM todo_entries WHERE user_id=? ORDER BY updated_at DESC,id DESC",
            )
            .all(userId)
    ) as TodoEntrySummaryRow[];
    return rows.map((row) => ({ ...this.metadata(row), preview: row.preview }));
  }

  get(id: number): TodoEntry {
    return this.entry(this.entryRow(id, this.owner()));
  }

  create(input: unknown): TodoEntry {
    const userId = this.owner();
    const parsed = todoEntryCreateSchema.parse(input);
    const timestamp = new Date().toISOString();
    const result = this.db
      .prepare(
        "INSERT INTO todo_entries(user_id,content,is_completed,version,created_at,updated_at) VALUES (?,?,0,1,?,?)",
      )
      .run(userId, parsed.content, timestamp, timestamp);
    return this.entry(this.entryRow(Number(result.lastInsertRowid), userId));
  }

  update(id: number, input: unknown): TodoEntry {
    const userId = this.owner();
    const parsed = todoEntryUpdateSchema.parse(input);
    return this.db
      .transaction(() => {
        const existing = this.entryRow(id, userId);
        if (existing.version !== parsed.expectedVersion) this.conflict();
        const result = this.db
          .prepare(
            "UPDATE todo_entries SET content=?,is_completed=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=?",
          )
          .run(
            parsed.content ?? existing.content,
            parsed.isCompleted === undefined
              ? existing.is_completed
              : Number(parsed.isCompleted),
            new Date().toISOString(),
            id,
            userId,
            parsed.expectedVersion,
          );
        if (result.changes !== 1) this.conflict();
        return this.entry(this.entryRow(id, userId));
      })
      .immediate();
  }

  remove(id: number): void {
    const userId = this.owner();
    const result = this.db
      .prepare("DELETE FROM todo_entries WHERE id=? AND user_id=?")
      .run(id, userId);
    if (result.changes !== 1)
      throw new DomainError("NOT_FOUND", "待办不存在", 404);
  }

  private entryRow(id: number, userId: number): TodoEntryRow {
    const row = this.db
      .prepare(
        "SELECT id,content,is_completed,version,created_at,updated_at FROM todo_entries WHERE id=? AND user_id=?",
      )
      .get(id, userId) as TodoEntryRow | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "待办不存在", 404);
    return row;
  }

  private metadata(row: TodoEntryMetadataRow): Omit<TodoEntry, "content"> {
    return {
      id: row.id,
      isCompleted: Boolean(row.is_completed),
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private entry(row: TodoEntryRow): TodoEntry {
    return { ...this.metadata(row), content: row.content };
  }

  private conflict(): never {
    throw new DomainError(
      "VERSION_CONFLICT",
      "待办已在其他位置更新，本地内容尚未保存，请载入最新版本后重试",
      409,
    );
  }

  private owner(): number {
    const scope = currentUserScope();
    if (!scope || !Number.isSafeInteger(scope.userId) || scope.userId <= 0)
      throw new DomainError("UNAUTHORIZED", "请先登录", 401);
    return scope.userId;
  }
}
