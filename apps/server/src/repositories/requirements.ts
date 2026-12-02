import {
  dateFields,
  type RequirementCreateParsed,
  type RequirementListParsed,
} from "@superpm/shared";
import type Database from "../db/database.js";
import type { requirements, stageHistory } from "../db/schema.js";
import { currentUserScope } from "../db/scope.js";
import { requirementVisibilitySql } from "../services/requirement-access.js";
import { decodeDescription, encodeDescription } from "./description.js";

type RequirementRow = typeof requirements.$inferSelect;
type MutableFields = Partial<RequirementCreateParsed> & { pinned?: boolean };
const columns: Record<keyof RequirementRow, string> = {
  id: "id",
  requirementNo: "requirement_no",
  pinned: "pinned",
  name: "name",
  type: "type",
  priority: "priority",
  description: "description",
  descriptionHtml: "description_html",
  status: "status",
  currentStage: "current_stage",
  parentId: "parent_id",
  proposedAt: "proposed_at",
  expectedAt: "expected_at",
  startedAt: "started_at",
  completedAt: "completed_at",
  plannedReleaseAt: "planned_release_at",
  releasedAt: "released_at",
  createdAt: "created_at",
  updatedAt: "updated_at",
  deletedAt: "deleted_at",
  userId: "user_id",
  projectId: "project_id",
  assigneeUserId: "assignee_user_id",
  developerUserId: "developer_user_id",
  acceptanceCriteria: "acceptance_criteria",
  version: "version",
};
const selectColumns = Object.entries(columns)
  .map(([name, column]) => "r." + column + " AS " + name)
  .join(",");
function decode(row: RequirementRow): RequirementRow {
  return {
    ...row,
    pinned: Boolean(row.pinned),
    description: decodeDescription(row.description),
    descriptionHtml: row.descriptionHtml ?? "",
  };
}
const ownerValue = () => currentUserScope()?.userId ?? 0;

/** One SQL protocol for the runtime; SQLite is only used by the explicit importer. */
export class RequirementsRepository {
  constructor(private readonly db: Database.Database) {}
  private async rows(where: string, params: unknown[] = [], suffix = "") {
    return (
      await this.db
        .prepare(
          "SELECT " +
            selectColumns +
            " FROM requirements r WHERE " +
            where +
            " AND (" +
            requirementVisibilitySql("r") +
            ") " +
            suffix,
        )
        .all<RequirementRow>(...params)
    ).map(decode);
  }
  async get(id: number) {
    return (await this.rows("r.id=? AND r.deleted_at IS NULL", [id]))[0];
  }
  async children(id: number) {
    return await this.rows(
      "r.parent_id=? AND r.deleted_at IS NULL",
      [id],
      "ORDER BY r.id",
    );
  }
  async references(ids: number[]) {
    if (!ids.length) return [];
    return (
      await this.rows("r.id IN (" + ids.map(() => "?").join(",") + ")", ids)
    ).map((r) => ({
      id: r.id,
      requirementNo: r.requirementNo,
      name: r.name,
      deletedAt: r.deletedAt,
    }));
  }
  async insert(data: RequirementCreateParsed) {
    return await this.db.transaction(async () => {
      await this.db
        .prepare(
          "INSERT INTO app_sequences(name,value) VALUES ('requirements',0) ON DUPLICATE KEY UPDATE name=name",
        )
        .run();
      const seq = await this.db
        .prepare(
          "SELECT value FROM app_sequences WHERE name='requirements' FOR UPDATE",
        )
        .get<{ value: number }>();
      const next = Number(seq!.value) + 1;
      await this.db
        .prepare("UPDATE app_sequences SET value=? WHERE name='requirements'")
        .run(next);
      const now = new Date().toISOString();
      const values = {
        ...data,
        description: encodeDescription(data.description),
        requirementNo: "REQ-" + String(next).padStart(4, "0"),
        createdAt: now,
        updatedAt: now,
        userId: ownerValue(),
      };
      const keys = Object.keys(values) as (keyof typeof values)[];
      const result = await this.db
        .prepare(
          "INSERT INTO requirements (" +
            keys.map((k) => columns[k as keyof RequirementRow]).join(",") +
            ") VALUES (" +
            keys.map(() => "?").join(",") +
            ")",
        )
        .run(
          ...keys.map((k) =>
            typeof values[k] === "boolean" ? Number(values[k]) : values[k],
          ),
        );
      return (await this.get(Number(result.lastInsertRowid)))!;
    })();
  }
  async update(id: number, patch: MutableFields, expectedVersion?: number) {
    const contentChanged = Object.keys(patch).some((k) => k !== "pinned");
    const values: Record<string, unknown> = { ...patch };
    if (patch.description !== undefined)
      values.description = encodeDescription(patch.description);
    if (contentChanged) values.updatedAt = new Date().toISOString();
    const keys = Object.keys(values);
    const result = await this.db
      .prepare(
        "UPDATE requirements r SET " +
          keys
            .map((k) => columns[k as keyof RequirementRow] + "=?")
            .concat("version=version+1")
            .join(",") +
          " WHERE r.id=? AND (" +
          requirementVisibilitySql("r") +
          ")" +
          (expectedVersion === undefined ? "" : " AND version=?"),
      )
      .run(
        ...keys.map((k) =>
          typeof values[k] === "boolean" ? Number(values[k]) : values[k],
        ),
        id,
        ...(expectedVersion === undefined ? [] : [expectedVersion]),
      );
    return result.changes ? await this.get(id) : undefined;
  }
  async softDelete(id: number, expectedVersion?: number) {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        "UPDATE requirements r SET deleted_at=?,updated_at=?,version=version+1 WHERE r.id=? AND (" +
          requirementVisibilitySql("r") +
          ")" +
          (expectedVersion === undefined ? "" : " AND version=?"),
      )
      .run(
        now,
        now,
        id,
        ...(expectedVersion === undefined ? [] : [expectedVersion]),
      );
  }
  async list(query: RequirementListParsed) {
    const where = ["r.deleted_at IS NULL"];
    const params: unknown[] = [];
    if (query.projectId !== undefined) {
      where.push("r.project_id=?");
      params.push(query.projectId);
    }
    if (query.unassigned) where.push("r.project_id IS NULL");
    for (const key of ["type", "priority", "status", "currentStage"] as const)
      if (query[key]) {
        where.push("r." + columns[key] + "=?");
        params.push(query[key]);
      }
    for (const key of dateFields)
      for (const [bound, op] of [
        ["From", ">="],
        ["To", "<="],
      ] as const) {
        const value = query[(key + bound) as keyof typeof query];
        if (value) {
          where.push("r." + columns[key] + op + "?");
          params.push(value);
        }
      }
    const matched = (await this.rows(where.join(" AND "), params)).filter(
      (r) =>
        !query.q ||
        (r.requirementNo + " " + r.name)
          .toLocaleLowerCase()
          .includes(query.q.toLocaleLowerCase()),
    );
    const rootIds = [...new Set(matched.map((r) => r.parentId ?? r.id))];
    if (!rootIds.length)
      return {
        items: [],
        total: 0,
        matchedCount: 0,
        page: query.page,
        pageSize: query.pageSize,
      };
    const sort =
      query.sortBy === "requirementNo"
        ? "CAST(SUBSTRING(r.requirement_no,5) AS UNSIGNED)"
        : "r." + columns[query.sortBy as keyof RequirementRow];
    const order =
      " ORDER BY r.pinned DESC," +
      sort +
      (query.sortOrder === "asc" ? " ASC" : " DESC") +
      ",r.id ASC";
    const roots = await this.rows(
      "r.id IN (" +
        rootIds.map(() => "?").join(",") +
        ") AND r.deleted_at IS NULL",
      rootIds,
      order +
        " LIMIT " +
        query.pageSize +
        " OFFSET " +
        (query.page - 1) * query.pageSize,
    );
    const pageIds = roots.map((r) => r.id);
    const children = pageIds.length
      ? await this.rows(
          "r.parent_id IN (" +
            pageIds.map(() => "?").join(",") +
            ") AND r.deleted_at IS NULL",
          pageIds,
          order,
        )
      : [];
    const matchedIds = new Set(matched.map((r) => r.id));
    return {
      items: roots.map((root) => ({
        ...root,
        children: children.filter(
          (child) =>
            child.parentId === root.id &&
            (matchedIds.has(root.id) || matchedIds.has(child.id)),
        ),
      })),
      total: rootIds.length,
      matchedCount: matched.length,
      page: query.page,
      pageSize: query.pageSize,
    };
  }
  async history(id: number) {
    return await this.db
      .prepare(
        "SELECT id,requirement_id AS requirementId,from_stage AS fromStage,to_stage AS toStage,actor,actor_user_id AS actorUserId,note,created_at AS createdAt,user_id AS userId FROM requirement_history WHERE requirement_id=? ORDER BY id",
      )
      .all<typeof stageHistory.$inferSelect>(id);
  }
  async addHistory(record: typeof stageHistory.$inferInsert) {
    await this.db
      .prepare(
        "INSERT INTO requirement_history(requirement_id,from_stage,to_stage,actor,actor_user_id,note,created_at,user_id) VALUES (?,?,?,?,?,?,?,?)",
      )
      .run(
        record.requirementId,
        record.fromStage,
        record.toStage,
        record.actor,
        currentUserScope()?.userId ?? null,
        record.note,
        record.createdAt,
        record.userId ?? ownerValue(),
      );
  }
  async audit(id: number, action: string, payload: unknown) {
    await this.db
      .prepare(
        "INSERT INTO requirement_audit(requirement_id,action,actor_user_id,payload,created_at,user_id) VALUES (?,?,?,?,?,?)",
      )
      .run(
        id,
        action,
        currentUserScope()?.userId ?? null,
        JSON.stringify(payload),
        new Date().toISOString(),
        ownerValue(),
      );
  }
}
