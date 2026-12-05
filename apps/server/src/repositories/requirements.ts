import {
  and,
  asc,
  desc,
  eq,
  isNull,
  inArray,
  gte,
  lte,
  sql,
  type SQL,
} from "drizzle-orm";
import { dateFields } from "@superpm/shared";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import type Database from "better-sqlite3";
import type {
  RequirementCreateParsed,
  RequirementListParsed,
} from "@superpm/shared";
import { requirements, stageHistory, requirementAudit } from "../db/schema.js";
import { currentUserScope } from "../db/scope.js";
import { isUntrustedToolContext } from "../services/access-context.js";
import { decodeDescription, encodeDescription } from "./description.js";

type MutableFields = Partial<RequirementCreateParsed> & { pinned?: boolean };
function decodeRequirement(row: typeof requirements.$inferSelect) {
  return {
    ...row,
    description: decodeDescription(row.description),
    descriptionHtml: row.descriptionHtml ?? "",
  };
}

/**
 * 归属过滤条件：drizzle 生成的语句无法被数据库代理改写，
 * 因此仓储层必须自己带 user_id 条件（开发文档 §3「后端无论通过什么入口都无法越权」）。
 * 超管与系统身份（迁移、种子、MCP、测试）不加过滤。
 */
function ownerFilter() {
  const scope = currentUserScope();
  if (!scope || isUntrustedToolContext()) return isNull(requirements.projectId);
  if (scope.isAdmin) return undefined;
  return sql`((${requirements.projectId} IS NULL AND ${requirements.userId} = ${scope.userId}) OR (${requirements.projectId} IS NOT NULL AND EXISTS (SELECT 1 FROM project_members pm JOIN users u ON u.id=pm.user_id WHERE pm.project_id=${requirements.projectId} AND pm.user_id=${scope.userId} AND pm.status='active' AND u.status='active')))`;
}

/** 新增行时的归属值；系统身份落 0，只有超管可见 */
function ownerValue(): number {
  return isUntrustedToolContext() ? 0 : (currentUserScope()?.userId ?? 0);
}
export class RequirementsRepository {
  private readonly orm: BetterSQLite3Database;
  constructor(db: Database.Database) {
    this.orm = drizzle(db);
  }
  get(id: number) {
    const row = this.orm
      .select()
      .from(requirements)
      .where(
        and(
          eq(requirements.id, id),
          isNull(requirements.deletedAt),
          ownerFilter(),
        ),
      )
      .get();
    return row ? decodeRequirement(row) : undefined;
  }
  children(id: number) {
    return this.orm
      .select()
      .from(requirements)
      .where(
        and(
          eq(requirements.parentId, id),
          isNull(requirements.deletedAt),
          ownerFilter(),
        ),
      )
      .orderBy(asc(requirements.id))
      .all()
      .map(decodeRequirement);
  }
  references(ids: number[]) {
    if (!ids.length) return [];
    return this.orm
      .select({
        id: requirements.id,
        requirementNo: requirements.requirementNo,
        name: requirements.name,
        deletedAt: requirements.deletedAt,
      })
      .from(requirements)
      .where(and(inArray(requirements.id, ids), ownerFilter()))
      .all();
  }
  insert(data: RequirementCreateParsed) {
    const last = this.orm
      .select({ id: requirements.id, number: requirements.requirementNo })
      .from(requirements)
      .orderBy(desc(requirements.id))
      .limit(1)
      .get();
    const next = last ? Number(last.number.slice(4)) + 1 : 1;
    const now = new Date().toISOString();
    const row = this.orm
      .insert(requirements)
      .values({
        ...data,
        description: encodeDescription(data.description),
        descriptionHtml: data.descriptionHtml,
        requirementNo: `REQ-${String(next).padStart(4, "0")}`,
        createdAt: now,
        updatedAt: now,
        userId: ownerValue(),
      })
      .returning()
      .get();
    return decodeRequirement(row);
  }
  update(id: number, patch: MutableFields, expectedVersion?: number) {
    const contentChanged = Object.keys(patch).some((key) => key !== "pinned");
    const storagePatch =
      patch.description === undefined
        ? patch
        : { ...patch, description: encodeDescription(patch.description) };
    const row = this.orm
      .update(requirements)
      .set(
        contentChanged
          ? {
              ...storagePatch,
              updatedAt: new Date().toISOString(),
              version: sql`${requirements.version} + 1`,
            }
          : { ...storagePatch, version: sql`${requirements.version} + 1` },
      )
      .where(
        and(
          eq(requirements.id, id),
          ownerFilter(),
          expectedVersion === undefined
            ? undefined
            : eq(requirements.version, expectedVersion),
        ),
      )
      .returning()
      .get();
    return row ? decodeRequirement(row) : undefined;
  }
  softDelete(id: number, expectedVersion?: number) {
    const now = new Date().toISOString();
    this.orm
      .update(requirements)
      .set({
        deletedAt: now,
        updatedAt: now,
        version: sql`${requirements.version} + 1`,
      })
      .where(
        and(
          eq(requirements.id, id),
          ownerFilter(),
          expectedVersion === undefined
            ? undefined
            : eq(requirements.version, expectedVersion),
        ),
      )
      .run();
  }
  list(query: RequirementListParsed) {
    // Determine matching IDs first; grouping happens before pagination, so a
    // matching child can bring its parent onto a page without being orphaned.
    const filters: SQL[] = [isNull(requirements.deletedAt)];
    const owner = ownerFilter();
    if (owner) filters.push(owner);
    if (query.projectId !== undefined)
      filters.push(eq(requirements.projectId, query.projectId));
    if (query.unassigned) filters.push(isNull(requirements.projectId));
    for (const key of ["type", "priority", "status", "currentStage"] as const) {
      if (query[key]) filters.push(eq(requirements[key], query[key]!));
    }
    for (const key of dateFields) {
      const from = query[`${key}From`];
      const to = query[`${key}To`];
      if (from) filters.push(gte(requirements[key], from));
      if (to) filters.push(lte(requirements[key], to));
    }
    const candidates = this.orm
      .select()
      .from(requirements)
      .where(and(...filters))
      .all();
    const matched = candidates.filter(
      (item) =>
        !query.q ||
        `${item.requirementNo} ${item.name}`
          .toLocaleLowerCase()
          .includes(query.q.toLocaleLowerCase()),
    );
    const rootIds = [
      ...new Set(matched.map((item) => item.parentId ?? item.id)),
    ];
    if (!rootIds.length)
      return {
        items: [],
        total: 0,
        matchedCount: 0,
        page: query.page,
        pageSize: query.pageSize,
      };
    const order = query.sortOrder === "asc" ? asc : desc;
    const sortColumn =
      query.sortBy === "requirementNo"
        ? sql`cast(substr(${requirements.requirementNo}, 5) as integer)`
        : requirements[query.sortBy];
    const orderBy = [
      desc(requirements.pinned),
      order(sortColumn),
      asc(requirements.id),
    ];
    const roots = this.orm
      .select()
      .from(requirements)
      .where(
        and(
          inArray(requirements.id, rootIds),
          isNull(requirements.deletedAt),
          ownerFilter(),
        ),
      )
      .orderBy(...orderBy)
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)
      .all();
    const matchedIds = new Set(matched.map((item) => item.id));
    const pageIds = roots.map((item) => item.id);
    const children = pageIds.length
      ? this.orm
          .select()
          .from(requirements)
          .where(
            and(
              inArray(requirements.parentId, pageIds),
              isNull(requirements.deletedAt),
              ownerFilter(),
            ),
          )
          .orderBy(...orderBy)
          .all()
      : [];
    const items = roots.map((root) => ({
      ...decodeRequirement(root),
      children: children
        .filter(
          (child) =>
            child.parentId === root.id &&
            (matchedIds.has(root.id) || matchedIds.has(child.id)),
        )
        .map(decodeRequirement),
    }));
    return {
      items,
      total: rootIds.length,
      matchedCount: matched.length,
      page: query.page,
      pageSize: query.pageSize,
    };
  }
  history(id: number) {
    return this.orm
      .select()
      .from(stageHistory)
      .where(and(eq(stageHistory.requirementId, id)))
      .orderBy(asc(stageHistory.id))
      .all();
  }
  addHistory(record: typeof stageHistory.$inferInsert) {
    this.orm
      .insert(stageHistory)
      .values({
        ...record,
        userId: record.userId ?? ownerValue(),
        actorUserId: currentUserScope()?.userId ?? null,
      })
      .run();
  }
  audit(id: number, action: string, payload: unknown) {
    this.orm
      .insert(requirementAudit)
      .values({
        requirementId: id,
        action,
        actorUserId: currentUserScope()?.userId ?? null,
        payload: JSON.stringify(payload),
        createdAt: new Date().toISOString(),
        userId: ownerValue(),
      })
      .run();
  }
}
