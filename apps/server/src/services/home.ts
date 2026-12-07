import type Database from "better-sqlite3";
import {
  dailyTaskStatusLabels,
  homeDueSoonDays,
  homeDueSoonLimit,
  homeListLimit,
  homeQuerySchema,
  homeTodoLimit,
  statusLabels,
  type DailyTaskStatus,
  type HomeDailyTaskItem,
  type HomeOverview,
  type HomeRequirementItem,
  type HomeSection,
  type HomeTodoItem,
  type RequirementStatus,
} from "@superpm/shared";
import { addDays, businessDate, businessTimeZone } from "./business-time.js";
import { currentActor } from "./project-access.js";

interface DailyRow {
  id: number;
  title: string;
  status: DailyTaskStatus;
  plan_date: string;
  planned_start_at: string | null;
  planned_end_at: string | null;
  estimated_minutes: number;
  updated_at: string;
}
interface RequirementRow {
  id: number;
  name: string;
  requirement_no: string;
  priority: HomeRequirementItem["priority"];
  current_stage: HomeRequirementItem["currentStage"];
  status: RequirementStatus;
  updated_at: string;
  expected_at: string | null;
}
interface TodoRow {
  id: number;
  preview: string;
  updated_at: string;
}

function todoTitle(preview: string): string {
  const title = preview
    .split(/\r\n|\r|\n/)
    .filter((line) => !/^\s*(?:`{3,}|~{3,})/.test(line))
    .map((line) =>
      line
        .replace(
          /^\s*(?:#{1,6}\s+|>\s*|[-+*]\s+(?:\[[ xX]\]\s*)?|\d+[.)]\s+(?:\[[ xX]\]\s*)?)/,
          "",
        )
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/<[^>]*>/g, "")
        .replace(/[`*_~]/g, "")
        .trim(),
    )
    .find(Boolean);
  return title?.slice(0, 100) || "未命名Todo";
}

const validExpectedDate =
  "r.expected_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(r.expected_at,'+0 days')=r.expected_at";
const safeExpectedDate =
  "CASE WHEN " + validExpectedDate + " THEN r.expected_at ELSE NULL END";
const requirementSource =
  " FROM requirements r LEFT JOIN projects p ON p.id=r.project_id WHERE ";
// Read access alone does not make a requirement a personal responsibility.
// Project references remain valid only while the actor has active role membership.
const personalRequirementWhere =
  "r.deleted_at IS NULL AND ((r.project_id IS NULL AND r.user_id=@userId) OR (p.archived_at IS NULL AND p.status NOT IN ('closed','cancelled') AND EXISTS (SELECT 1 FROM project_members hm JOIN project_member_roles hr ON hr.project_id=hm.project_id AND hr.user_id=hm.user_id WHERE hm.project_id=p.id AND hm.user_id=@userId AND hm.status='active' AND (r.user_id=@userId OR r.assignee_user_id=@userId OR r.developer_user_id=@userId OR hr.role IN ('owner','product_owner')))))";

/** Read-only personal view; never use the admin-wide scoped personal-data proxy. */
export class HomeService {
  constructor(
    private readonly db: Database.Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  overview(input: unknown = {}): HomeOverview {
    const actor = currentActor(this.db);
    const query = homeQuerySchema.parse(input);
    const todayDate = businessDate(this.now());
    const date = query.date ?? todayDate;
    const args = { userId: actor.id, date };
    const stats = this.db
      .prepare(
        "SELECT COUNT(*) AS total, COALESCE(SUM(status='completed'),0) AS completedCount, COALESCE(SUM(estimated_minutes),0) AS estimatedMinutes FROM daily_tasks WHERE user_id=@userId AND plan_date=@date AND deleted_at IS NULL",
      )
      .get(args) as {
      total: number;
      completedCount: number;
      estimatedMinutes: number;
    };
    const todayRows = this.db
      .prepare(
        "SELECT id,title,status,plan_date,planned_start_at,planned_end_at,estimated_minutes,updated_at FROM daily_tasks WHERE user_id=@userId AND plan_date=@date AND deleted_at IS NULL ORDER BY sort_order,id LIMIT " +
          homeListLimit,
      )
      .all(args) as DailyRow[];
    const dueSoon = this.requirementSection(
      personalRequirementWhere +
        " AND r.status NOT IN ('completed','cancelled','paused') AND (" +
        validExpectedDate +
        ") AND r.expected_at<=@throughDate",
      { userId: actor.id, throughDate: addDays(date, homeDueSoonDays) },
      safeExpectedDate + ",r.updated_at,r.id",
      homeDueSoonLimit,
    );
    for (const item of dueSoon.items)
      item.reason =
        item.date! < date
          ? "需求已逾期"
          : item.date === date
            ? "需求今日到期"
            : "需求即将到期";
    const inProgress = this.requirementSection(
      personalRequirementWhere + " AND r.status='in_progress'",
      { userId: actor.id },
      "r.updated_at DESC,r.id",
      homeListLimit,
    );
    return {
      date,
      todayDate,
      timezone: businessTimeZone,
      today: { ...stats, items: todayRows.map((row) => this.dailyItem(row)) },
      dueSoon,
      inProgress,
      todos: this.todoSection(actor.id),
    };
  }

  private todoSection(userId: number): HomeSection<HomeTodoItem> {
    const { total } = this.db
      .prepare(
        "SELECT COUNT(*) AS total FROM todo_entries WHERE user_id=? AND is_completed=0",
      )
      .get(userId) as { total: number };
    const rows = this.db
      .prepare(
        "SELECT id,substr(content,1,500) AS preview,updated_at FROM todo_entries WHERE user_id=? AND is_completed=0 ORDER BY updated_at DESC,id DESC LIMIT " +
          homeTodoLimit,
      )
      .all(userId) as TodoRow[];
    return {
      total,
      items: rows.map((row) => ({
        key: `todo:${row.id}`,
        id: row.id,
        kind: "todo",
        title: todoTitle(row.preview),
        link: `/notes?kind=todo&item=${row.id}`,
        status: "in_progress",
        statusLabel: "进行中",
        preview: row.preview,
        context: null,
        date: null,
        plannedStartAt: null,
        plannedEndAt: null,
        updatedAt: row.updated_at,
        reason: null,
      })),
    };
  }

  private requirementSection(
    where: string,
    args: { userId: number; throughDate?: string },
    orderBy: string,
    limit: number,
  ): HomeSection<HomeRequirementItem> {
    const { total } = this.db
      .prepare("SELECT COUNT(*) AS total" + requirementSource + where)
      .get(args) as { total: number };
    const rows = this.db
      .prepare(
        "SELECT r.id,r.name,r.requirement_no,r.priority,r.current_stage,r.status,r.updated_at," +
          safeExpectedDate +
          " AS expected_at" +
          requirementSource +
          where +
          " ORDER BY " +
          orderBy +
          " LIMIT " +
          limit,
      )
      .all(args) as RequirementRow[];
    return { total, items: rows.map((row) => this.requirementItem(row)) };
  }

  private dailyItem(row: DailyRow): HomeDailyTaskItem {
    return {
      key: `daily_task:${row.id}`,
      id: row.id,
      kind: "daily_task",
      title: row.title,
      link: `/tasks?date=${row.plan_date}&task=${row.id}`,
      status: row.status,
      statusLabel: dailyTaskStatusLabels[row.status],
      context: null,
      date: row.plan_date,
      plannedStartAt: row.planned_start_at,
      plannedEndAt: row.planned_end_at,
      estimatedMinutes: row.estimated_minutes,
      updatedAt: row.updated_at,
      reason: null,
    };
  }

  private requirementItem(row: RequirementRow): HomeRequirementItem {
    return {
      key: `requirement:${row.id}`,
      id: row.id,
      kind: "requirement",
      title: row.name,
      link: `/requirements/${row.id}`,
      status: row.status,
      statusLabel: statusLabels[row.status],
      context: row.requirement_no,
      requirementNo: row.requirement_no,
      priority: row.priority,
      currentStage: row.current_stage,
      date: row.expected_at,
      plannedStartAt: null,
      plannedEndAt: null,
      updatedAt: row.updated_at,
      reason: null,
    };
  }
}
