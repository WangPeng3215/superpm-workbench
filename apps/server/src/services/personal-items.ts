import type Database from "better-sqlite3";
import {
  personalItemCreateSchema,
  personalItemQuerySchema,
  personalItemUpdateSchema,
  type PersonalItem,
  type PersonalItemKind,
  type PersonalItemSummary,
} from "@superpm/shared";
import { currentUserScope } from "../db/scope.js";
import { DomainError } from "./requirements.js";

interface ItemMetadataRow {
  id: number;
  kind: PersonalItemKind;
  title: string;
  is_completed: number | null;
  version: number;
  created_at: string;
  updated_at: string;
}
interface ItemRow extends ItemMetadataRow {
  content: string;
}
interface ItemSummaryRow extends ItemMetadataRow {
  preview: string;
}

/** One collection over the original rows. Kind + id is the stable identity. */
export class PersonalItemService {
  constructor(private readonly db: Database.Database) {}

  list(input: unknown = {}): PersonalItemSummary[] {
    const userId = this.owner();
    const { q } = personalItemQuerySchema.parse(input);
    const pattern = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
    const todoSearch = q ? " AND content LIKE ? ESCAPE '\\'" : "";
    const noteSearch = q
      ? " AND (title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')"
      : "";
    const rows = this.db
      .prepare(
        "SELECT id,'todo' AS kind,'' AS title,substr(content,1,500) AS preview,is_completed,version,created_at,updated_at FROM todo_entries WHERE user_id=?" +
          todoSearch +
          " UNION ALL SELECT id,'note' AS kind,title,substr(content,1,500) AS preview,NULL AS is_completed,version,created_at,updated_at FROM notes WHERE user_id=?" +
          noteSearch +
          " ORDER BY updated_at DESC,id DESC,kind ASC",
      )
      .all(
        ...(q ? [userId, pattern, userId, pattern, pattern] : [userId, userId]),
      ) as ItemSummaryRow[];
    return rows.map((row) => ({ ...this.metadata(row), preview: row.preview }));
  }

  get(kind: PersonalItemKind, id: number): PersonalItem {
    return this.item(this.row(kind, id, this.owner()));
  }

  create(input: unknown): PersonalItem {
    const userId = this.owner();
    const parsed = personalItemCreateSchema.parse(input);
    const timestamp = new Date().toISOString();
    const statement =
      parsed.kind === "note"
        ? this.db.prepare(
            "INSERT INTO notes(user_id,title,content,created_at,updated_at) VALUES (?,'',?,?,?)",
          )
        : this.db.prepare(
            "INSERT INTO todo_entries(user_id,content,created_at,updated_at) VALUES (?,?,?,?)",
          );
    const result = statement.run(userId, parsed.content, timestamp, timestamp);
    return this.item(
      this.row(parsed.kind, Number(result.lastInsertRowid), userId),
    );
  }

  update(kind: PersonalItemKind, id: number, input: unknown): PersonalItem {
    const userId = this.owner();
    const parsed = personalItemUpdateSchema.parse(input);
    return this.db
      .transaction(() => {
        const existing = this.row(kind, id, userId);
        if (kind === "note" && parsed.status !== undefined)
          throw new DomainError("INVALID_INPUT", "便签没有待办状态", 400);
        if (existing.version !== parsed.expectedVersion) this.conflict();
        const timestamp = new Date().toISOString();
        const result =
          kind === "note"
            ? this.db
                .prepare(
                  "UPDATE notes SET content=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=?",
                )
                .run(
                  parsed.content ?? existing.content,
                  timestamp,
                  id,
                  userId,
                  parsed.expectedVersion,
                )
            : this.db
                .prepare(
                  "UPDATE todo_entries SET content=?,is_completed=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=?",
                )
                .run(
                  parsed.content ?? existing.content,
                  parsed.status === undefined
                    ? existing.is_completed
                    : Number(parsed.status === "completed"),
                  timestamp,
                  id,
                  userId,
                  parsed.expectedVersion,
                );
        if (result.changes !== 1) this.conflict();
        return this.item(this.row(kind, id, userId));
      })
      .immediate();
  }

  remove(kind: PersonalItemKind, id: number): void {
    const userId = this.owner();
    const result =
      kind === "note"
        ? this.db
            .prepare("DELETE FROM notes WHERE id=? AND user_id=?")
            .run(id, userId)
        : this.db
            .prepare("DELETE FROM todo_entries WHERE id=? AND user_id=?")
            .run(id, userId);
    if (result.changes !== 1) this.notFound();
  }

  private row(kind: PersonalItemKind, id: number, userId: number): ItemRow {
    const row =
      kind === "note"
        ? this.db
            .prepare(
              "SELECT id,'note' AS kind,title,content,NULL AS is_completed,version,created_at,updated_at FROM notes WHERE id=? AND user_id=?",
            )
            .get(id, userId)
        : this.db
            .prepare(
              "SELECT id,'todo' AS kind,'' AS title,content,is_completed,version,created_at,updated_at FROM todo_entries WHERE id=? AND user_id=?",
            )
            .get(id, userId);
    if (!row) this.notFound();
    return row as ItemRow;
  }

  private metadata(row: ItemMetadataRow): Omit<PersonalItem, "content"> {
    return {
      id: row.id,
      kind: row.kind,
      title: row.title,
      status:
        row.kind === "note"
          ? null
          : row.is_completed
            ? "completed"
            : "in_progress",
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
  private item(row: ItemRow): PersonalItem {
    return { ...this.metadata(row), content: row.content };
  }
  private notFound(): never {
    throw new DomainError("NOT_FOUND", "便签或待办不存在", 404);
  }
  private conflict(): never {
    throw new DomainError(
      "VERSION_CONFLICT",
      "内容已在其他位置更新，本地内容尚未保存，请载入最新版本后重试",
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
