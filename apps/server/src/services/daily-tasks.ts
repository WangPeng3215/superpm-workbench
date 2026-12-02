import type Database from "../db/database.js";
import { requirementVisibilitySql } from "./requirement-access.js";
import {
  dailyLimitSeconds,
  dailyTaskCreateSchema,
  dailyTaskOrderSchema,
  dailyTaskUpdateSchema,
  dailyTimeEntryUpdateSchema,
  projectTaskDailyPlanSchema,
  type ActiveDailyTimer,
  type DailyTask,
  type DailyTaskActiveState,
  type DailyTaskCalendar,
  type DailyTaskCalendarDay,
  type DailyTaskDay,
  type DailyTaskStats,
  type DailyTaskStatus,
  type DailyTaskSummaryText,
  type DailyTimeEntry,
  type DailyTimeEntryEndReason,
  type DailyTimeEntryStatus,
  type ProjectTaskDailyPlanInput,
} from "@superpm/shared";
import { DomainError } from "./requirements.js";
import { ownerFilterSql } from "../db/scope.js";
import {
  addMonths,
  businessDate,
  businessDayEnd,
  businessDayStart,
  businessMonth,
  businessTimeZone,
  daysInMonth,
  monthDates,
  nextBusinessDayStart,
} from "./business-time.js";

interface TaskRow {
  id: number;
  user_id: number;
  title: string;
  description: string;
  plan_date: string;
  requirement_id: number | null;
  project_task_id: number | null;
  planned_start_at: string | null;
  planned_end_at: string | null;
  estimated_minutes: number;
  status: DailyTaskStatus;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  requirement_no: string | null;
  requirement_name: string | null;
}

interface TimeEntryRow {
  id: number;
  user_id: number;
  task_id: number;
  project_id: number | null;
  project_task_id: number | null;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number;
  status: DailyTimeEntryStatus;
  end_reason: DailyTimeEntryEndReason | null;
  created_at: string;
  updated_at: string;
}

interface ActiveTimerRow extends TimeEntryRow {
  task_title: string;
  task_plan_date: string;
}

export interface DailyTaskServiceOptions {
  now?: () => Date;
  projectTaskAccess?: (
    taskId: number,
    purpose: "plan" | "start",
  ) => Promise<{
    id: number;
    projectId: number;
    requirementId: number | null;
    assigneeUserId: number;
    version: number;
  }>;
}

function toTimeEntry(row: TimeEntryRow): DailyTimeEntry {
  return {
    id: row.id,
    taskId: row.task_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    durationSeconds: row.duration_seconds,
    status: row.status,
    endReason: row.end_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatHours(seconds: number) {
  return (seconds / 3600).toFixed(1);
}

function floorSeconds(milliseconds: number) {
  return Math.max(0, Math.floor(milliseconds / 1000));
}

export class DailyTaskService {
  private readonly now: () => Date;
  private readonly projectTaskAccess?: DailyTaskServiceOptions["projectTaskAccess"];

  constructor(
    private readonly db: Database.Database,
    options: DailyTaskServiceOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.projectTaskAccess = options.projectTaskAccess;
  }

  async planProjectTask(
    taskId: number,
    input: unknown,
  ): Promise<Awaited<DailyTask>> {
    const parsed = projectTaskDailyPlanSchema.parse(input);
    if (!this.projectTaskAccess)
      throw new DomainError(
        "PROJECT_TASKS_UNAVAILABLE",
        "项目任务安排暂不可用",
        503,
      );
    return await this.transaction(async () => {
      const source = await this.projectTaskAccess!(taskId, "plan");
      if (source.version !== parsed.expectedVersion)
        throw new DomainError(
          "VERSION_CONFLICT",
          "项目任务已更新，请刷新后重新安排",
          409,
        );
      const existing = (await this.db
        .prepare(
          "SELECT id FROM daily_tasks WHERE project_task_id=? AND plan_date=? AND deleted_at IS NULL",
        )
        .get(taskId, parsed.date)) as { id: number } | undefined;
      if (existing) return await this.getTask(existing.id);
      const projectTask = (await this.db
        .prepare(
          "SELECT title,description FROM project_tasks WHERE id=? AND project_id=?",
        )
        .get(taskId, source.projectId)) as
        { title: string; description: string } | undefined;
      if (!projectTask)
        throw new DomainError("NOT_FOUND", "项目任务不存在", 404);
      const timestamp = this.now().toISOString();
      const sortOrder = (
        (await this.db
          .prepare(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM daily_tasks WHERE plan_date=? AND deleted_at IS NULL",
          )
          .get(parsed.date)) as { next: number }
      ).next;
      const result = await this.db
        .prepare(
          `INSERT INTO daily_tasks
            (title,description,plan_date,requirement_id,project_task_id,planned_start_at,planned_end_at,estimated_minutes,status,sort_order,created_at,updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        )
        .run(
          projectTask.title,
          projectTask.description,
          parsed.date,
          source.requirementId,
          taskId,
          parsed.plannedStartAt ?? null,
          parsed.plannedEndAt ?? null,
          parsed.estimatedMinutes,
          sortOrder,
          timestamp,
          timestamp,
        );
      return await this.getTask(Number(result.lastInsertRowid));
    });
  }

  async create(input: unknown) {
    const parsed = dailyTaskCreateSchema.parse(input);
    await this.assertRequirement(parsed.requirementId ?? null);
    this.assertPlannedRange(parsed.plannedStartAt, parsed.plannedEndAt);
    const timestamp = this.now().toISOString();
    const id = await this.transaction(async () => {
      const sortOrder =
        parsed.sortOrder ??
        ((
          (await this.db
            .prepare(
              "SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM daily_tasks WHERE plan_date = ? AND deleted_at IS NULL",
            )
            .get(parsed.planDate)) as { next: number }
        ).next as number);
      const result = await this.db
        .prepare(
          `INSERT INTO daily_tasks
            (title, description, plan_date, requirement_id, planned_start_at, planned_end_at,
             estimated_minutes, status, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        )
        .run(
          parsed.title,
          parsed.description,
          parsed.planDate,
          parsed.requirementId ?? null,
          parsed.plannedStartAt ?? null,
          parsed.plannedEndAt ?? null,
          parsed.estimatedMinutes,
          sortOrder,
          timestamp,
          timestamp,
        );
      return Number(result.lastInsertRowid);
    });
    return await this.getTask(id);
  }

  async update(id: number, input: unknown) {
    const parsed = dailyTaskUpdateSchema.parse(input);
    return await this.transaction(async () => {
      const existing = await this.taskRow(id);
      if (!existing) throw new DomainError("NOT_FOUND", "任务不存在", 404);
      const active = await this.activeRowForTask(id);
      if (active && parsed.status && parsed.status !== "in_progress")
        throw new DomainError(
          "CONFLICT",
          "任务正在计时，请先结束计时再修改状态",
          409,
        );
      if (!active && parsed.status === "in_progress")
        throw new DomainError("CONFLICT", "请通过开始计时进入进行中状态", 409);
      const nextRequirementId =
        parsed.requirementId === undefined
          ? existing.requirement_id
          : parsed.requirementId;
      await this.assertRequirement(nextRequirementId);
      const nextStart =
        parsed.plannedStartAt === undefined
          ? existing.planned_start_at
          : parsed.plannedStartAt;
      const nextEnd =
        parsed.plannedEndAt === undefined
          ? existing.planned_end_at
          : parsed.plannedEndAt;
      this.assertPlannedRange(nextStart, nextEnd);
      const assignments: string[] = [];
      const values: unknown[] = [];
      const columns: [keyof typeof parsed, string][] = [
        ["title", "title"],
        ["description", "description"],
        ["planDate", "plan_date"],
        ["requirementId", "requirement_id"],
        ["plannedStartAt", "planned_start_at"],
        ["plannedEndAt", "planned_end_at"],
        ["estimatedMinutes", "estimated_minutes"],
        ["status", "status"],
        ["sortOrder", "sort_order"],
      ];
      for (const [key, column] of columns) {
        if (parsed[key] === undefined) continue;
        assignments.push(`${column} = ?`);
        values.push(parsed[key] ?? null);
      }
      if (!assignments.length)
        throw new DomainError("VALIDATION_ERROR", "请提交需要更新的字段");
      assignments.push("updated_at = ?");
      values.push(this.now().toISOString(), id);
      await this.db
        .prepare(
          `UPDATE daily_tasks SET ${assignments.join(", ")} WHERE id = ?`,
        )
        .run(...values);
      return await this.getTask(id);
    });
  }

  async remove(id: number) {
    return await this.transaction(async () => {
      const existing = await this.taskRow(id);
      if (!existing) throw new DomainError("NOT_FOUND", "任务不存在", 404);
      if (await this.activeRowForTask(id))
        throw new DomainError(
          "CONFLICT",
          "任务正在计时，请先结束计时再删除",
          409,
        );
      const entryCount = (
        (await this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM daily_time_entries WHERE task_id = ?",
          )
          .get(id)) as { count: number }
      ).count;
      if (entryCount > 0) {
        const timestamp = this.now().toISOString();
        await this.db
          .prepare(
            "UPDATE daily_tasks SET deleted_at = ?, updated_at = ? WHERE id = ?",
          )
          .run(timestamp, timestamp, id);
        return { archived: true };
      }
      await this.db.prepare("DELETE FROM daily_tasks WHERE id = ?").run(id);
      return { archived: false };
    });
  }

  async reorder(input: unknown) {
    const parsed = dailyTaskOrderSchema.parse(input);
    return await this.transaction(async () => {
      const rows = (await this.db
        .prepare(
          "SELECT id FROM daily_tasks WHERE plan_date = ? AND deleted_at IS NULL ORDER BY sort_order, id",
        )
        .all(parsed.date)) as { id: number }[];
      const current = rows.map((row) => row.id).sort((a, b) => a - b);
      const requested = [...parsed.ids].sort((a, b) => a - b);
      if (
        current.length !== requested.length ||
        current.some((id, index) => id !== requested[index])
      )
        throw new DomainError(
          "CONFLICT",
          "排序列表与当日任务不一致，请刷新后重试",
          409,
        );
      const update = this.db.prepare(
        "UPDATE daily_tasks SET sort_order = ?, updated_at = ? WHERE id = ?",
      );
      const timestamp = this.now().toISOString();
      await Promise.all(
        parsed.ids.map(
          async (id, index) => await update.run(index, timestamp, id),
        ),
      );
      return { ok: true };
    });
  }

  async listTaskEntries(taskId: number) {
    await this.taskRowOrThrow(taskId);
    return (
      (await this.db
        .prepare(
          "SELECT * FROM daily_time_entries WHERE task_id = ? ORDER BY started_at DESC, id DESC",
        )
        .all(taskId)) as TimeEntryRow[]
    ).map(toTimeEntry);
  }

  async day(date?: string): Promise<Awaited<DailyTaskDay>> {
    const now = this.now();
    await this.reconcile(now);
    return await this.buildDay(date ?? businessDate(now), now);
  }

  today() {
    return businessDate(this.now());
  }

  currentMonth() {
    return businessMonth(this.now());
  }

  async activeState(): Promise<Awaited<DailyTaskActiveState>> {
    const now = this.now();
    await this.reconcile(now);
    return {
      today: businessDate(now),
      timezone: businessTimeZone,
      activeTimer: await this.activeTimer(now),
    };
  }

  async calendar(month: string): Promise<Awaited<DailyTaskCalendar>> {
    const now = this.now();
    await this.reconcile(now);
    const firstDate = `${month}-01`;
    const nextMonth = addMonths(month, 1);
    const rangeStart = businessDayStart(firstDate);
    const rangeEnd = businessDayStart(`${nextMonth}-01`);
    const taskRows = (await this.db
      .prepare(
        `SELECT plan_date AS plan_date,
                COUNT(*) AS task_count,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_count
         FROM daily_tasks
         WHERE plan_date >= ? AND plan_date <= ? AND deleted_at IS NULL
         GROUP BY plan_date`,
      )
      .all(
        firstDate,
        `${month}-${String(daysInMonth(month)).padStart(2, "0")}`,
      )) as {
      plan_date: string;
      task_count: number;
      completed_count: number;
    }[];
    const entries = (await this.db
      .prepare(
        "SELECT * FROM daily_time_entries WHERE started_at >= ? AND started_at < ?",
      )
      .all(rangeStart.toISOString(), rangeEnd.toISOString())) as TimeEntryRow[];
    const byDate = new Map<
      string,
      { actualSeconds: number; hasActive: boolean }
    >();
    for (const entry of entries) {
      const date = businessDate(new Date(entry.started_at));
      const item = byDate.get(date) ?? { actualSeconds: 0, hasActive: false };
      if (entry.status === "active") {
        item.hasActive = true;
        item.actualSeconds += await this.elapsedSeconds(entry, now);
      } else {
        item.actualSeconds += entry.duration_seconds;
      }
      byDate.set(date, item);
    }
    const taskByDate = new Map(taskRows.map((row) => [row.plan_date, row]));
    const days: DailyTaskCalendarDay[] = monthDates(month).map((date) => {
      const task = taskByDate.get(date);
      const entry = byDate.get(date);
      return {
        date,
        taskCount: task?.task_count ?? 0,
        completedCount: Number(task?.completed_count ?? 0),
        actualSeconds: entry?.actualSeconds ?? 0,
        hasActive: entry?.hasActive ?? false,
      };
    });
    return {
      month,
      today: businessDate(now),
      timezone: businessTimeZone,
      days,
    };
  }

  async summaryText(date: string): Promise<Awaited<DailyTaskSummaryText>> {
    const now = this.now();
    await this.reconcile(now);
    const day = await this.buildDay(date, now);
    return { date, text: day.summaryText };
  }

  async start(taskId: number): Promise<Awaited<DailyTaskActiveState>> {
    const now = this.now();
    await this.reconcile(now);
    await this.transaction(async () => {
      const task = await this.taskRowOrThrow(taskId);
      const projectTask =
        task.project_task_id === null
          ? null
          : await this.requireProjectTaskAccess(task.project_task_id, "start");
      const active = await this.activeRow();
      if (active)
        throw new DomainError(
          "CONFLICT",
          `“${await this.activeTaskTitle(active)}”正在计时，请先结束当前计时`,
          409,
        );
      const today = businessDate(now);
      if (now.getTime() >= businessDayEnd(today).getTime())
        throw new DomainError("CONFLICT", "今天 18:00 后不能开始新的计时", 409);
      const usedSeconds = await this.completedSecondsForDate(
        today,
        task.user_id,
      );
      if (usedSeconds >= dailyLimitSeconds)
        throw new DomainError(
          "CONFLICT",
          "今日实际工时已达 8 小时上限，不能继续计时",
          409,
        );
      const timestamp = now.toISOString();
      await this.db
        .prepare(
          `INSERT INTO daily_time_entries
            (task_id, project_id, project_task_id, started_at, ended_at, duration_seconds, status, end_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, 0, 'active', NULL, ?, ?)`,
        )
        .run(
          task.id,
          projectTask?.projectId ?? null,
          projectTask?.id ?? null,
          timestamp,
          timestamp,
          timestamp,
        );
      await this.db
        .prepare(
          "UPDATE daily_tasks SET status = 'in_progress', updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        )
        .run(timestamp, task.id);
    });
    return await this.activeState();
  }

  async stop(taskId: number): Promise<Awaited<DailyTaskActiveState>> {
    const now = this.now();
    await this.reconcile(now);
    await this.transaction(async () => {
      const task = await this.taskRowOrThrow(taskId);
      const active = await this.activeRow();
      if (!active) return;
      if (active.task_id !== task.id)
        throw new DomainError(
          "CONFLICT",
          `“${await this.activeTaskTitle(active)}”正在计时，请先结束该任务`,
          409,
        );
      const boundary = await this.activeBoundary(active);
      const endedAt =
        now.getTime() >= boundary.endAt.getTime() ? boundary.endAt : now;
      const endReason =
        now.getTime() >= boundary.endAt.getTime()
          ? boundary.endReason
          : "manual";
      await this.closeEntry(active, endedAt, endReason, now);
    });
    return await this.activeState();
  }

  async updateTimeEntry(entryId: number, input: unknown) {
    const parsed = dailyTimeEntryUpdateSchema.parse(input);
    const now = this.now();
    return await this.transaction(async () => {
      const entry = (await this.db
        .prepare("SELECT * FROM daily_time_entries WHERE id = ?")
        .get(entryId)) as TimeEntryRow | undefined;
      if (!entry) throw new DomainError("NOT_FOUND", "工时记录不存在", 404);
      if (entry.status !== "completed")
        throw new DomainError(
          "CONFLICT",
          "进行中的计时不能直接修正，请先结束计时",
          409,
        );
      const startedAt = new Date(parsed.startedAt);
      const endedAt = new Date(parsed.endedAt);
      if (Number.isNaN(startedAt.getTime()) || Number.isNaN(endedAt.getTime()))
        throw new DomainError("VALIDATION_ERROR", "工时时间无效");
      if (endedAt.getTime() <= startedAt.getTime())
        throw new DomainError("VALIDATION_ERROR", "结束时间必须晚于开始时间");
      const date = businessDate(startedAt);
      if (date !== businessDate(endedAt))
        throw new DomainError("VALIDATION_ERROR", "单条工时记录不能跨自然日");
      if (date !== businessDate(new Date(entry.started_at)))
        throw new DomainError("VALIDATION_ERROR", "不能把工时记录改到其他日期");
      if (endedAt.getTime() > businessDayEnd(date).getTime())
        throw new DomainError(
          "VALIDATION_ERROR",
          "工时结束时间不能晚于当天 18:00",
        );
      if (startedAt.getTime() < businessDayStart(date).getTime())
        throw new DomainError(
          "VALIDATION_ERROR",
          "工时开始时间不能早于当天 00:00",
        );
      const dayStart = businessDayStart(date).toISOString();
      const dayEnd = nextBusinessDayStart(date).toISOString();
      const others = (await this.db
        .prepare(
          `SELECT * FROM daily_time_entries
           WHERE status IN ('completed', 'active') AND id <> ?
             AND started_at >= ? AND started_at < ? AND user_id = ?`,
        )
        .all(entry.id, dayStart, dayEnd, entry.user_id)) as TimeEntryRow[];
      for (const other of others) {
        const otherStart = new Date(other.started_at).getTime();
        const otherEnd =
          other.status === "active"
            ? (await this.activeBoundary(other)).endAt.getTime()
            : other.ended_at
              ? new Date(other.ended_at).getTime()
              : otherStart + other.duration_seconds * 1000;
        if (startedAt.getTime() < otherEnd && endedAt.getTime() > otherStart)
          throw new DomainError(
            "CONFLICT",
            "该时间区间与其他工时记录重叠",
            409,
          );
      }
      const durationSeconds = floorSeconds(
        endedAt.getTime() - startedAt.getTime(),
      );
      let usedSeconds = durationSeconds;
      for (const other of others)
        usedSeconds +=
          other.status === "active"
            ? await this.elapsedSeconds(other, now)
            : other.duration_seconds;
      if (usedSeconds > dailyLimitSeconds)
        throw new DomainError(
          "CONFLICT",
          "修正后当日实际工时将超过 8 小时上限",
          409,
        );
      const timestamp = now.toISOString();
      await this.db
        .prepare(
          `UPDATE daily_time_entries
           SET started_at = ?, ended_at = ?, duration_seconds = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          startedAt.toISOString(),
          endedAt.toISOString(),
          durationSeconds,
          timestamp,
          entry.id,
        );
      await this.db
        .prepare(
          `INSERT INTO daily_time_entry_audits
            (entry_id, before_started_at, before_ended_at, after_started_at, after_ended_at, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entry.id,
          entry.started_at,
          entry.ended_at,
          startedAt.toISOString(),
          endedAt.toISOString(),
          parsed.reason,
          timestamp,
        );
      const updated = (await this.db
        .prepare("SELECT * FROM daily_time_entries WHERE id = ?")
        .get(entryId)) as TimeEntryRow;
      return {
        entry: toTimeEntry(updated),
        day: await this.buildDay(date, now),
      };
    });
  }

  /** 关闭已到 18:00 或当日 8 小时上限的活动计时；可重复调用。 */
  async reconcile(now = this.now()) {
    // 多用户下可能同时存在多条活动计时：系统身份（定时补偿）一次扫全部，
    // 请求作用域内只看得到本人的那一条，行为与改造前一致。
    const closed: number[] = [];
    for (const active of await this.activeRows()) {
      const boundary = await this.activeBoundary(active);
      if (now.getTime() < boundary.endAt.getTime()) continue;
      await this.transaction(async () => {
        // 重新读取，避免并发关闭重复写入
        const current = await this.activeRowById(active.id);
        if (!current || current.status !== "active") return;
        await this.closeEntry(current, boundary.endAt, boundary.endReason, now);
      });
      closed.push(active.id);
    }
    return closed;
  }

  /** 全部活动计时（当前作用域内）；系统身份下即全库 */
  private async activeRows(): Promise<Awaited<ActiveTimerRow[]>> {
    const owner = ownerFilterSql("e");
    return (await this.db
      .prepare(
        `SELECT e.*, t.title AS task_title, t.plan_date AS task_plan_date
         FROM daily_time_entries e
         JOIN daily_tasks t ON t.id = e.task_id AND t.user_id = e.user_id
         WHERE e.status = 'active'${owner.sql}
         ORDER BY e.id`,
      )
      .all(...owner.params)) as ActiveTimerRow[];
  }

  private async activeRowById(
    id: number,
  ): Promise<Awaited<TimeEntryRow | undefined>> {
    return (await this.db
      .prepare("SELECT * FROM daily_time_entries WHERE id = ?")
      .get(id)) as TimeEntryRow | undefined;
  }

  private async closeEntry(
    row: ActiveTimerRow | TimeEntryRow,
    endedAt: Date,
    reason: DailyTimeEntryEndReason,
    now: Date,
  ) {
    const startedAt = new Date(row.started_at);
    const durationSeconds = floorSeconds(
      endedAt.getTime() - startedAt.getTime(),
    );
    const timestamp = now.toISOString();
    await this.db
      .prepare(
        `UPDATE daily_time_entries
         SET ended_at = ?, duration_seconds = ?, status = 'completed', end_reason = ?, updated_at = ?
         WHERE id = ? AND status = 'active'`,
      )
      .run(endedAt.toISOString(), durationSeconds, reason, timestamp, row.id);
    await this.db
      .prepare(
        "UPDATE daily_tasks SET status = 'completed', updated_at = ? WHERE id = ? AND deleted_at IS NULL",
      )
      .run(timestamp, row.task_id);
  }

  private async buildDay(
    date: string,
    now: Date,
  ): Promise<Awaited<DailyTaskDay>> {
    // 关联需求是多表联查，隔离条件必须显式书写（代理只在单表语句上自动追加）
    const owner = ownerFilterSql("t");
    const taskRows = (await this.db
      .prepare(
        `SELECT t.*, r.requirement_no AS requirement_no, r.name AS requirement_name
         FROM daily_tasks t
         LEFT JOIN requirements r ON r.id = t.requirement_id AND r.deleted_at IS NULL AND (${requirementVisibilitySql("r")})
         WHERE t.plan_date = ? AND t.deleted_at IS NULL${owner.sql}
         ORDER BY t.sort_order, t.id`,
      )
      .all(date, ...owner.params)) as TaskRow[];
    const rangeStart = businessDayStart(date).toISOString();
    const rangeEnd = nextBusinessDayStart(date).toISOString();
    const entryRows = (await this.db
      .prepare(
        `SELECT * FROM daily_time_entries
         WHERE started_at >= ? AND started_at < ?
         ORDER BY started_at DESC, id DESC`,
      )
      .all(rangeStart, rangeEnd)) as TimeEntryRow[];
    const active = await this.activeRow();
    return {
      date,
      today: businessDate(now),
      timezone: businessTimeZone,
      tasks: await Promise.all(
        taskRows.map(
          async (row) => await this.toTask(row, entryRows, active, now),
        ),
      ),
      stats: await this.stats(taskRows, entryRows, active, now),
      activeTimer: await this.toActiveTimer(active, now),
      summaryText: await this.buildSummary(date, taskRows, entryRows),
    };
  }

  private async toTask(
    row: TaskRow,
    allEntries: TimeEntryRow[],
    active: ActiveTimerRow | null,
    now: Date,
  ): Promise<DailyTask> {
    const entries = allEntries.filter((entry) => entry.task_id === row.id);
    let actualSeconds = 0;
    for (const entry of entries)
      actualSeconds +=
        entry.status === "completed"
          ? entry.duration_seconds
          : entry.id === active?.id
            ? await this.elapsedSeconds(entry, now)
            : 0;
    actualSeconds = Math.min(actualSeconds, dailyLimitSeconds);
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      planDate: row.plan_date,
      requirementId: row.requirement_id,
      projectTaskId: row.project_task_id,
      requirement:
        row.requirement_id !== null && row.requirement_no
          ? {
              id: row.requirement_id,
              requirementNo: row.requirement_no,
              name: row.requirement_name ?? "",
            }
          : null,
      plannedStartAt: row.planned_start_at,
      plannedEndAt: row.planned_end_at,
      estimatedMinutes: row.estimated_minutes,
      status: row.status,
      sortOrder: row.sort_order,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
      actualSeconds,
      timeEntries: entries.map(toTimeEntry),
    };
  }

  private async stats(
    tasks: TaskRow[],
    entries: TimeEntryRow[],
    active: ActiveTimerRow | null,
    now: Date,
  ): Promise<Awaited<DailyTaskStats>> {
    const plannedMinutes = tasks.reduce(
      (sum, task) => sum + task.estimated_minutes,
      0,
    );
    let actualSeconds = 0;
    for (const entry of entries) {
      if (entry.status === "completed") actualSeconds += entry.duration_seconds;
      else if (entry.id === active?.id)
        actualSeconds += await this.elapsedSeconds(entry, now);
    }
    actualSeconds = Math.min(actualSeconds, dailyLimitSeconds);
    return {
      totalCount: tasks.length,
      completedCount: tasks.filter((task) => task.status === "completed")
        .length,
      plannedMinutes,
      actualSeconds,
      remainingSeconds: Math.max(0, dailyLimitSeconds - actualSeconds),
      dailyLimitSeconds,
      percent:
        plannedMinutes > 0
          ? Math.min(
              100,
              Math.floor((actualSeconds / (plannedMinutes * 60)) * 100),
            )
          : 0,
    };
  }

  private async toActiveTimer(
    active: ActiveTimerRow | null,
    now: Date,
  ): Promise<Awaited<ActiveDailyTimer | null>> {
    if (!active) return null;
    const boundary = await this.activeBoundary(active);
    return {
      id: active.id,
      taskId: active.task_id,
      taskTitle: active.task_title,
      taskPlanDate: active.task_plan_date,
      startedAt: active.started_at,
      elapsedSeconds: await this.elapsedSeconds(active, now),
      autoEndAt: boundary.endAt.toISOString(),
    };
  }

  private async activeTimer(now: Date) {
    return await this.toActiveTimer(await this.activeRow(), now);
  }

  private async elapsedSeconds(entry: TimeEntryRow, now: Date) {
    const startedAt = new Date(entry.started_at).getTime();
    const boundary = (await this.activeBoundary(entry)).endAt.getTime();
    const end = Math.min(now.getTime(), boundary);
    return floorSeconds(end - startedAt);
  }

  /** Current actual seconds, using the same limits as the personal timer. */
  async worklogSeconds(
    entry: Pick<
      TimeEntryRow,
      "id" | "user_id" | "started_at" | "duration_seconds" | "status"
    >,
    now = this.now(),
  ) {
    return entry.status === "completed"
      ? entry.duration_seconds
      : await this.elapsedSeconds(entry as TimeEntryRow, now);
  }

  /**
   * 活动计时的结束边界：18:00 与“当日剩余额度用完的时刻”取较早者。
   * 结束原因按先到达的边界判定。
   */
  private async activeBoundary(entry: TimeEntryRow) {
    const startedAt = new Date(entry.started_at);
    const date = businessDate(startedAt);
    const dayEnd = businessDayEnd(date);
    const usedSeconds = await this.completedSecondsForDate(
      date,
      entry.user_id,
      entry.id,
    );
    const limitAt = new Date(
      startedAt.getTime() + Math.max(0, dailyLimitSeconds - usedSeconds) * 1000,
    );
    const endAt = dayEnd.getTime() <= limitAt.getTime() ? dayEnd : limitAt;
    return {
      endAt: new Date(Math.max(startedAt.getTime(), endAt.getTime())),
      endReason:
        dayEnd.getTime() <= limitAt.getTime()
          ? ("auto_18_00" as const)
          : ("daily_limit" as const),
    };
  }

  private async completedSecondsForDate(
    date: string,
    userId: number,
    excludeEntryId?: number,
  ) {
    const rows = (await this.db
      .prepare(
        `SELECT COALESCE(SUM(duration_seconds), 0) AS total
         FROM daily_time_entries
         WHERE status = 'completed'
           AND started_at >= ? AND started_at < ? AND user_id = ?
           AND id <> ?`,
      )
      .get(
        businessDayStart(date).toISOString(),
        nextBusinessDayStart(date).toISOString(),
        userId,
        excludeEntryId ?? 0,
      )) as { total: number };
    return Number(rows.total);
  }

  private async buildSummary(
    date: string,
    tasks: TaskRow[],
    entries: TimeEntryRow[],
  ) {
    const completedByTask = new Map<number, number>();
    let actualSeconds = 0;
    for (const entry of entries)
      if (entry.status === "completed") {
        actualSeconds += entry.duration_seconds;
        completedByTask.set(
          entry.task_id,
          (completedByTask.get(entry.task_id) ?? 0) + entry.duration_seconds,
        );
      }
    const liveIds = new Set(tasks.map((task) => task.id));
    const archivedIds = [...completedByTask.keys()].filter(
      (id) => !liveIds.has(id),
    );
    const archivedTitles = new Map<number, string>();
    if (archivedIds.length) {
      const placeholders = archivedIds.map(() => "?").join(", ");
      const rows = (await this.db
        .prepare(
          `SELECT id, title FROM daily_tasks WHERE id IN (${placeholders})`,
        )
        .all(...archivedIds)) as { id: number; title: string }[];
      for (const row of rows) archivedTitles.set(row.id, row.title);
    }
    const completed: { title: string; seconds: number }[] = [];
    const unfinished: { title: string }[] = [];
    for (const task of tasks) {
      if (task.status === "completed")
        completed.push({
          title: task.title,
          seconds: completedByTask.get(task.id) ?? 0,
        });
      else unfinished.push({ title: task.title });
    }
    for (const id of archivedIds)
      completed.push({
        title: archivedTitles.get(id) ?? `已归档任务 #${id}`,
        seconds: completedByTask.get(id) ?? 0,
      });
    const lines = [`【每日工作总结】${date}`, "", "一、已完成工作"];
    if (completed.length)
      completed.forEach((item, index) =>
        lines.push(
          `${index + 1}. ${item.title}（${formatHours(item.seconds)} 小时）`,
        ),
      );
    else lines.push("（无）");
    lines.push("", "二、未完成工作");
    if (unfinished.length)
      unfinished.forEach((item, index) =>
        lines.push(`${index + 1}. ${item.title}`),
      );
    else lines.push("（无）");
    lines.push(
      "",
      "三、工时统计",
      `实际工作时长：${formatHours(actualSeconds)} 小时`,
    );
    return lines.join("\n");
  }

  private async activeRow(): Promise<Awaited<ActiveTimerRow | null>> {
    const owner = ownerFilterSql("e");
    const row = (await this.db
      .prepare(
        `SELECT e.*, t.title AS task_title, t.plan_date AS task_plan_date
         FROM daily_time_entries e
         JOIN daily_tasks t ON t.id = e.task_id AND t.user_id = e.user_id
         WHERE e.status = 'active'${owner.sql}
         LIMIT 1`,
      )
      .get(...owner.params)) as ActiveTimerRow | undefined;
    return row ?? null;
  }

  private async activeRowForTask(taskId: number) {
    return (await this.db
      .prepare(
        "SELECT * FROM daily_time_entries WHERE task_id = ? AND status = 'active'",
      )
      .get(taskId)) as TimeEntryRow | undefined;
  }

  private async activeTaskTitle(row: TimeEntryRow) {
    const task = (await this.db
      .prepare("SELECT title FROM daily_tasks WHERE id = ?")
      .get(row.task_id)) as { title: string } | undefined;
    return task?.title ?? "其他任务";
  }

  private async taskRow(id: number) {
    return (await this.db
      .prepare("SELECT * FROM daily_tasks WHERE id = ? AND deleted_at IS NULL")
      .get(id)) as TaskRow | undefined;
  }

  private async taskRowOrThrow(id: number) {
    const row = await this.taskRow(id);
    if (!row) throw new DomainError("NOT_FOUND", "任务不存在", 404);
    return row;
  }

  private async getTask(id: number) {
    const owner = ownerFilterSql("t");
    const row = (await this.db
      .prepare(
        `SELECT t.*, r.requirement_no AS requirement_no, r.name AS requirement_name
         FROM daily_tasks t
         LEFT JOIN requirements r ON r.id = t.requirement_id AND r.deleted_at IS NULL AND (${requirementVisibilitySql("r")})
         WHERE t.id = ? AND t.deleted_at IS NULL${owner.sql}`,
      )
      .get(id, ...owner.params)) as TaskRow | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "任务不存在", 404);
    const entries = (await this.db
      .prepare(
        "SELECT * FROM daily_time_entries WHERE task_id = ? ORDER BY started_at DESC, id DESC",
      )
      .all(id)) as TimeEntryRow[];
    return await this.toTask(row, entries, await this.activeRow(), this.now());
  }

  private async assertRequirement(requirementId: number | null) {
    if (requirementId === null || requirementId === undefined) return;
    const row = await this.db
      .prepare(
        `SELECT r.id FROM requirements r WHERE r.id = ? AND r.deleted_at IS NULL AND (${requirementVisibilitySql("r")})`,
      )
      .get(requirementId);
    if (!row)
      throw new DomainError("VALIDATION_ERROR", "关联需求不存在或已删除");
  }

  private async requireProjectTaskAccess(
    taskId: number,
    purpose: "plan" | "start",
  ) {
    if (!this.projectTaskAccess)
      throw new DomainError(
        "PROJECT_TASKS_UNAVAILABLE",
        "项目任务权限校验暂不可用",
        503,
      );
    return await this.projectTaskAccess(taskId, purpose);
  }

  private assertPlannedRange(
    start: string | null | undefined,
    end: string | null | undefined,
  ) {
    if (start && end && start >= end)
      throw new DomainError("VALIDATION_ERROR", "计划结束时间必须晚于开始时间");
  }

  private async transaction<T>(fn: () => T) {
    return await this.db.transaction(fn).immediate();
  }
}
