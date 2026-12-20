import type Database from "better-sqlite3";
import { requirementVisibilitySql } from "./requirement-access.js";
import { randomUUID } from "node:crypto";
import { detectImageType } from "./image-type.js";
import { currentUserScope, ownerFilterSql } from "../db/scope.js";
import {
  meetingCreateSchema,
  meetingListSchema,
  meetingQuerySchema,
  meetingSearchSchema,
  meetingUpdateSchema,
  type Meeting,
  type MeetingRequirementRef,
  type MeetingSummary,
  type MeetingType,
  type MeetingQueryResult,
} from "@superpm/shared";
import { DomainError } from "./requirements.js";

interface MeetingRow {
  id: number;
  title: string;
  meeting_type: string;
  meeting_time: string;
  content_html: string;
  created_at: string;
  updated_at: string;
}

interface MeetingRequirementRow {
  meeting_id: number;
  id: number;
  requirement_no: string;
  name: string;
}

const selectColumns = `id, title, meeting_type, meeting_time, content_html,
  created_at, updated_at`;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

// 列表摘要只保留纯文本，避免把整段富文本传给列表接口。
function htmlSummary(html: string, maxLength = 120): string {
  const text = html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

export class MeetingService {
  constructor(private readonly db: Database.Database) {}

  list(input: unknown): MeetingSummary[] {
    const query = meetingListSchema.parse(input);
    const clauses: string[] = [];
    const params: string[] = [];
    if (query.q) {
      clauses.push("title LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLike(query.q)}%`);
    }
    if (query.type) {
      clauses.push("meeting_type = ?");
      params.push(query.type);
    }
    const rows = this.db
      .prepare(
        `SELECT ${selectColumns} FROM meetings
         ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
         ORDER BY meeting_time DESC, id DESC`,
      )
      .all(...params) as MeetingRow[];
    const refs = this.requirementsFor(rows.map((row) => row.id));
    return rows.map((row) => this.summary(row, refs.get(row.id) ?? []));
  }

  /** MCP 分页列表：关键词只匹配标题，返回摘要投影。 */
  query(input: unknown): MeetingQueryResult {
    return this.paginate(meetingQuerySchema.parse(input), false);
  }

  /** MCP 全文检索：关键词同时匹配标题与富文本正文，返回摘要投影。 */
  search(input: unknown): MeetingQueryResult {
    return this.paginate(meetingSearchSchema.parse(input), true);
  }

  private paginate(
    query: {
      q: string;
      type?: MeetingType;
      startTime?: string;
      endTime?: string;
      page: number;
      pageSize: number;
    },
    searchContent: boolean,
  ): MeetingQueryResult {
    const clauses: string[] = [];
    const params: string[] = [];
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`;
      if (searchContent) {
        clauses.push(
          "(title LIKE ? ESCAPE '\\' OR content_html LIKE ? ESCAPE '\\')",
        );
        params.push(pattern, pattern);
      } else {
        clauses.push("title LIKE ? ESCAPE '\\'");
        params.push(pattern);
      }
    }
    if (query.type) {
      clauses.push("meeting_type = ?");
      params.push(query.type);
    }
    if (query.startTime) {
      clauses.push("meeting_time >= ?");
      params.push(query.startTime);
    }
    if (query.endTime) {
      clauses.push("meeting_time <= ?");
      params.push(query.endTime);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const total = (
      this.db
        .prepare(`SELECT COUNT(*) AS count FROM meetings ${where}`)
        .get(...params) as { count: number }
    ).count;
    const offset = (query.page - 1) * query.pageSize;
    const rows = this.db
      .prepare(
        `SELECT ${selectColumns} FROM meetings ${where}
         ORDER BY meeting_time DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, query.pageSize, offset) as MeetingRow[];
    const refs = this.requirementsFor(rows.map((row) => row.id));
    return {
      items: rows.map((row) => this.summary(row, refs.get(row.id) ?? [])),
      total,
      page: query.page,
      pageSize: query.pageSize,
      hasMore: offset + rows.length < total,
    };
  }

  uploadImage(data: string, meetingId?: number) {
    const buffer = Buffer.from(data, "base64");
    if (!buffer.length || buffer.length > 5 * 1024 * 1024)
      throw new DomainError("VALIDATION_ERROR", "图片大小应为 1 字节至 5 MB");
    const type = detectImageType(buffer);
    if (!type)
      throw new DomainError(
        "VALIDATION_ERROR",
        "仅支持 PNG、JPEG、GIF 和 WebP 图片",
      );

    // 管理员代编辑时，图片也应归会议所有者。
    let userId = currentUserScope()?.userId;
    if (meetingId !== undefined) {
      const owner = ownerFilterSql("m");
      const row = this.db
        .prepare(`SELECT m.user_id FROM meetings m WHERE m.id = ? ${owner.sql}`)
        .get(meetingId, ...owner.params) as { user_id: number } | undefined;
      if (!row) throw new DomainError("NOT_FOUND", "会议记录不存在", 404);
      userId = row.user_id;
    }
    if (!userId) throw new DomainError("UNAUTHORIZED", "请先登录", 401);
    const id = randomUUID();
    // 新建会议可先上传。后续上传时清理超过一周且没有正文引用的图片。
    this.db
      .prepare(
        `DELETE FROM meeting_images
      WHERE user_id = ? AND created_at < datetime('now', '-7 days')
        AND NOT EXISTS (SELECT 1 FROM meetings m WHERE m.user_id = meeting_images.user_id
          AND instr(m.content_html, meeting_images.id) > 0)`,
      )
      .run(userId);
    this.db
      .prepare(
        "INSERT INTO meeting_images (id, user_id, mime, data) VALUES (?, ?, ?, ?)",
      )
      .run(id, userId, type.mime, buffer);
    return { src: `/api/meetings/images/${id}` };
  }

  image(id: string) {
    const image = this.db
      .prepare("SELECT mime, data FROM meeting_images WHERE id = ?")
      .get(id) as { mime: string; data: Buffer } | undefined;
    if (!image) throw new DomainError("NOT_FOUND", "会议图片不存在", 404);
    return image;
  }

  get(id: number): Meeting {
    const row = this.row(id);
    const refs = this.requirementsFor([id]).get(id) ?? [];
    return { ...this.summary(row, refs), contentHtml: row.content_html };
  }

  create(input: unknown): Meeting {
    const parsed = meetingCreateSchema.parse(input);
    const id = this.db.transaction(() => {
      this.assertRequirements(parsed.requirementIds);
      const timestamp = new Date().toISOString();
      const result = this.db
        .prepare(
          `INSERT INTO meetings
            (title, meeting_type, meeting_time, content_html, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          parsed.title,
          parsed.type,
          parsed.meetingTime,
          parsed.contentHtml,
          timestamp,
          timestamp,
        );
      const meetingId = Number(result.lastInsertRowid);
      this.replaceRequirements(meetingId, parsed.requirementIds, timestamp);
      return meetingId;
    })();
    return this.get(id);
  }

  update(id: number, input: unknown): Meeting {
    const parsed = meetingUpdateSchema.parse(input);
    this.db.transaction(() => {
      this.row(id);
      // 实时保存会频繁提交完整快照：关联需求没变时不重建关联表，避免无谓写入
      let nextRequirementIds: number[] | null = null;
      if (
        parsed.requirementIds !== undefined &&
        !this.sameRequirements(id, parsed.requirementIds)
      ) {
        this.assertRequirements(parsed.requirementIds);
        nextRequirementIds = parsed.requirementIds;
      }
      const assignments: string[] = [];
      const values: (string | number)[] = [];
      const set = (column: string, value: string | number) => {
        assignments.push(`${column} = ?`);
        values.push(value);
      };
      if (parsed.title !== undefined) set("title", parsed.title);
      if (parsed.type !== undefined) set("meeting_type", parsed.type);
      if (parsed.meetingTime !== undefined)
        set("meeting_time", parsed.meetingTime);
      if (parsed.contentHtml !== undefined)
        set("content_html", parsed.contentHtml);
      const timestamp = new Date().toISOString();
      set("updated_at", timestamp);
      this.db
        .prepare(`UPDATE meetings SET ${assignments.join(", ")} WHERE id = ?`)
        .run(...values, id);
      if (nextRequirementIds)
        this.replaceRequirements(id, nextRequirementIds, timestamp);
    })();
    return this.get(id);
  }

  remove(id: number): void {
    this.row(id);
    this.db.prepare("DELETE FROM meetings WHERE id = ?").run(id);
  }

  private row(id: number): MeetingRow {
    const row = this.db
      .prepare(`SELECT ${selectColumns} FROM meetings WHERE id = ?`)
      .get(id) as MeetingRow | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "会议记录不存在", 404);
    return row;
  }

  private summary(
    row: MeetingRow,
    requirements: MeetingRequirementRef[],
  ): MeetingSummary {
    return {
      id: row.id,
      title: row.title,
      type: row.meeting_type as MeetingType,
      meetingTime: row.meeting_time,
      summary: htmlSummary(row.content_html),
      requirementCount: requirements.length,
      requirements,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private requirementsFor(
    meetingIds: number[],
  ): Map<number, MeetingRequirementRef[]> {
    const map = new Map<number, MeetingRequirementRef[]>(
      meetingIds.map((id) => [id, []]),
    );
    if (!meetingIds.length) return map;
    const placeholders = meetingIds.map(() => "?").join(", ");
    const owner = ownerFilterSql("mr");
    const rows = this.db
      .prepare(
        `SELECT mr.meeting_id, r.id, r.requirement_no, r.name
         FROM meeting_requirements mr
         JOIN requirements r ON r.id = mr.requirement_id AND (${requirementVisibilitySql("r")})
         WHERE mr.meeting_id IN (${placeholders}) AND r.deleted_at IS NULL${owner.sql}
         ORDER BY mr.created_at ASC, r.id ASC`,
      )
      .all(
        ...([...meetingIds, ...owner.params] as number[]),
      ) as MeetingRequirementRow[];
    for (const row of rows) {
      map.get(row.meeting_id)?.push({
        id: row.id,
        requirementNo: row.requirement_no,
        name: row.name,
      });
    }
    return map;
  }

  private assertRequirements(ids: number[]) {
    if (!ids.length) return;
    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT r.id FROM requirements r
         WHERE r.deleted_at IS NULL AND r.id IN (${placeholders}) AND (${requirementVisibilitySql("r")})`,
      )
      .all(...ids) as { id: number }[];
    if (rows.length !== ids.length)
      throw new DomainError(
        "VALIDATION_ERROR",
        "关联的需求不存在或已被删除，请重新选择",
      );
  }

  /** 关联需求是否与库中一致（按集合比较，不关心存储顺序） */
  private sameRequirements(meetingId: number, ids: number[]): boolean {
    const rows = this.db
      .prepare(
        "SELECT requirement_id FROM meeting_requirements WHERE meeting_id = ?",
      )
      .all(meetingId) as { requirement_id: number }[];
    if (rows.length !== ids.length) return false;
    const current = new Set(rows.map((row) => row.requirement_id));
    return ids.every((id) => current.has(id));
  }

  private replaceRequirements(
    meetingId: number,
    ids: number[],
    timestamp: string,
  ) {
    this.db
      .prepare("DELETE FROM meeting_requirements WHERE meeting_id = ?")
      .run(meetingId);
    const insert = this.db.prepare(
      `INSERT INTO meeting_requirements (meeting_id, requirement_id, created_at)
       VALUES (?, ?, ?)`,
    );
    for (const requirementId of ids)
      insert.run(meetingId, requirementId, timestamp);
  }
}
