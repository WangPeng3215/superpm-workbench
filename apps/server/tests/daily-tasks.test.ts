import { describe, openTestDatabase } from "./mysql-legacy-helper.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import type Database from "../src/db/database.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  dailyLimitSeconds,
  type DailyTask,
  type DailyTaskDay,
} from "@superpm/shared";

import {
  createScopedDatabase,
  runAsSystem,
  runAsUser,
} from "../src/db/scope.js";
import { DailyTaskService } from "../src/services/daily-tasks.js";
import {
  businessDate,
  businessDayEnd,
  zonedDateTime,
} from "../src/services/business-time.js";

const DATE = "2026-10-24";

describe("daily task service", () => {
  let directory: string;
  let db: Database.Database;
  let now: Date;
  let service: DailyTaskService;

  const createService = () => new DailyTaskService(db, { now: () => now });
  const createTask = async (
    title: string,
    overrides: Record<string, unknown> = {},
  ) =>
    (await service.create({
      title,
      planDate: DATE,
      estimatedMinutes: 60,
      ...overrides,
    })) as DailyTask;
  const insertCompletedEntry = async (
    taskId: number,
    start: string,
    end: string,
  ) => {
    const startedAt = zonedDateTime(DATE, start);
    const endedAt = zonedDateTime(DATE, end);
    const duration = Math.floor(
      (endedAt.getTime() - startedAt.getTime()) / 1000,
    );
    const timestamp = now.toISOString();
    await db
      .prepare(
        `INSERT INTO daily_time_entries
        (task_id, started_at, ended_at, duration_seconds, status, end_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'completed', 'manual', ?, ?)`,
      )
      .run(
        taskId,
        startedAt.toISOString(),
        endedAt.toISOString(),
        duration,
        timestamp,
        timestamp,
      );
  };
  const entryRows = async () =>
    (await db
      .prepare("SELECT * FROM daily_time_entries ORDER BY id")
      .all()) as {
      id: number;
      status: string;
      duration_seconds: number;
      ended_at: string | null;
      end_reason: string | null;
    }[];

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-daily-"));
    db = await openTestDatabase(join(directory, "test.sqlite"));

    now = zonedDateTime(DATE, "09:00:00");
    service = createService();
  });

  afterEach(async () => {
    await db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("creates, lists and orders tasks for a plan date", async () => {
    const first = await createTask("任务一", {
      plannedStartAt: "09:00",
      plannedEndAt: "10:00",
      description: "补充说明",
    });
    const second = await createTask("任务二", { estimatedMinutes: 30 });
    expect(first.status).toBe("pending");
    expect(first.sortOrder).toBe(0);
    expect(second.sortOrder).toBe(1);
    let day = (await service.day(DATE)) as DailyTaskDay;
    expect(day.tasks.map((task) => task.title)).toEqual(["任务一", "任务二"]);
    expect(day.stats).toMatchObject({
      totalCount: 2,
      completedCount: 0,
      plannedMinutes: 90,
      percent: 0,
    });
    await service.reorder({ date: DATE, ids: [second.id, first.id] });
    day = await service.day(DATE);
    expect(day.tasks.map((task) => task.title)).toEqual(["任务二", "任务一"]);
    const updated = (await service.update(first.id, {
      title: "任务一（改）",
      estimatedMinutes: 90,
    })) as DailyTask;
    expect(updated).toMatchObject({
      title: "任务一（改）",
      estimatedMinutes: 90,
      status: "pending",
    });
  });

  it("rejects invalid task input and mismatched ordering", async () => {
    await expect(() => createTask(" ", {})).rejects.toThrowError(/任务名称/);
    await expect(() =>
      createTask("任务", { estimatedMinutes: 45 }),
    ).rejects.toThrowError(/0.5 小时/);
    await expect(() =>
      createTask("任务", {
        plannedStartAt: "10:00",
        plannedEndAt: "09:00",
      }),
    ).rejects.toThrowError(/结束时间/);
    const task = await createTask("任务");
    await expect(() =>
      service.reorder({ date: DATE, ids: [task.id, task.id] }),
    ).rejects.toThrowError(/排序列表/);
  });

  it("links a live requirement and drops the link when it is deleted", async () => {
    const timestamp = now.toISOString();
    const requirementId = Number(
      (
        await db
          .prepare(
            `INSERT INTO requirements
            (requirement_no, name, type, priority, description, description_html,
             status, current_stage, proposed_at, created_at, updated_at)
           VALUES ('REQ-0001', '关联需求', 'feature', 'medium', '', '',
             'draft', 'analysis', '2026-10-01', ?, ?)`,
          )
          .run(timestamp, timestamp)
      ).lastInsertRowid,
    );
    const task = await createTask("关联任务", { requirementId });
    expect(task.requirement).toMatchObject({
      id: requirementId,
      requirementNo: "REQ-0001",
      name: "关联需求",
    });
    await db
      .prepare("UPDATE requirements SET deleted_at = ? WHERE id = ?")
      .run(timestamp, requirementId);
    expect((await service.day(DATE)).tasks[0].requirement).toBeNull();
  });

  it("keeps one active timer and restores it after reload", async () => {
    const first = await createTask("任务一");
    const second = await createTask("任务二");
    await service.start(first.id);
    await expect(() => service.start(second.id)).rejects.toThrowError(
      /正在计时/,
    );
    now = zonedDateTime(DATE, "09:10:00");
    const active = await service.activeState();
    expect(active.activeTimer).toMatchObject({
      taskId: first.id,
      taskTitle: "任务一",
      elapsedSeconds: 600,
    });
    expect((await service.day(DATE)).tasks[0].status).toBe("in_progress");
    await service.stop(first.id);
    expect((await service.activeState()).activeTimer).toBeNull();
    expect((await service.day(DATE)).tasks[0].status).toBe("completed");
    // 重复结束按幂等处理
    expect((await service.stop(first.id)).activeTimer).toBeNull();
    await service.start(second.id);
    expect((await service.activeState()).activeTimer?.taskId).toBe(second.id);
  });

  it("ends the timer at 18:00 and completes the task", async () => {
    const task = await createTask("任务");
    now = zonedDateTime(DATE, "17:50:00");
    await service.start(task.id);
    now = zonedDateTime(DATE, "18:10:00");
    const day = await service.day(DATE);
    expect(day.activeTimer).toBeNull();
    expect(day.tasks[0].status).toBe("completed");
    expect(day.tasks[0].actualSeconds).toBe(600);
    const [entry] = await entryRows();
    expect(entry).toMatchObject({
      status: "completed",
      end_reason: "auto_18_00",
      ended_at: businessDayEnd(DATE).toISOString(),
      duration_seconds: 600,
    });
    expect(await service.reconcile()).toEqual([]);
    expect(await entryRows()).toHaveLength(1);
  });

  it.each(["09:00:00", "17:00:00"])(
    "records a manual stop before the automatic boundary when starting at %s",
    async (start) => {
      const task = await createTask("手动结束");
      now = zonedDateTime(DATE, start);
      await service.start(task.id);
      now = new Date(now.getTime() + 600_000);
      await service.stop(task.id);
      expect((await service.listTaskEntries(task.id))[0]).toMatchObject({
        endedAt: now.toISOString(),
        durationSeconds: 600,
        endReason: "manual",
      });
    },
  );

  it("records the automatic reason on a stop at the boundary", async () => {
    const task = await createTask("准点结束");
    now = zonedDateTime(DATE, "17:50:00");
    await service.start(task.id);
    now = businessDayEnd(DATE);
    await service.stop(task.id);
    expect((await service.listTaskEntries(task.id))[0]).toMatchObject({
      endedAt: now.toISOString(),
      durationSeconds: 600,
      endReason: "auto_18_00",
    });
  });

  it("rejects starting at or after 18:00", async () => {
    const task = await createTask("任务");
    now = zonedDateTime(DATE, "18:00:00");
    await expect(() => service.start(task.id)).rejects.toThrowError(/18:00/);
  });

  it("compensates an active timer missed across an application restart", async () => {
    const task = await createTask("跨重启任务");
    now = zonedDateTime(DATE, "17:00:00");
    await service.start(task.id);
    service = createService();
    now = zonedDateTime("2026-10-27", "09:00:00");
    expect(await service.reconcile()).toHaveLength(1);
    const day = await service.day(DATE);
    expect(day.tasks[0].status).toBe("completed");
    expect(day.tasks[0].actualSeconds).toBe(3600);
    expect(day.activeTimer).toBeNull();
    expect((await entryRows())[0]).toMatchObject({
      end_reason: "auto_18_00",
      ended_at: businessDayEnd(DATE).toISOString(),
    });
  });

  it("caps the timer at the daily 8 hour limit", async () => {
    const task = await createTask("任务");
    const other = await createTask("已计入任务");
    await insertCompletedEntry(other.id, "09:00:00", "16:30:00");
    now = zonedDateTime(DATE, "17:00:00");
    await service.start(task.id);
    now = zonedDateTime(DATE, "17:40:00");
    const day = await service.day(DATE);
    expect(day.activeTimer).toBeNull();
    expect(day.stats.actualSeconds).toBe(dailyLimitSeconds);
    expect(day.stats.remainingSeconds).toBe(0);
    expect(day.tasks.find((item) => item.id === task.id)).toMatchObject({
      status: "completed",
      actualSeconds: 1800,
    });
    expect((await entryRows())[1]).toMatchObject({
      end_reason: "daily_limit",
      duration_seconds: 1800,
    });
    // 满额后不能再开始
    await expect(() => service.start(task.id)).rejects.toThrowError(/8 小时/);
  });

  it("reconciles concurrent timers against each owner's quota in system scope", async () => {
    service = new DailyTaskService(createScopedDatabase(db), {
      now: () => now,
    });
    const alice = { userId: 101, isAdmin: false };
    const bob = { userId: 102, isAdmin: false };
    now = zonedDateTime(DATE, "07:00:00");
    await runAsUser(alice, async () =>
      service.start((await createTask("甲的已完成工时")).id),
    );
    now = zonedDateTime(DATE, "14:00:00");
    const aliceTimer = await runAsUser(alice, async () => {
      await service.stop((await service.activeState()).activeTimer!.taskId);
      return (await service.start((await createTask("甲的第二条工时")).id))
        .activeTimer!;
    });
    const bobTimer = await runAsUser(
      bob,
      async () =>
        (await service.start((await createTask("乙的第一条工时")).id))
          .activeTimer!,
    );
    now = zonedDateTime(DATE, "15:01:00");
    expect(await runAsSystem(() => service.reconcile())).toEqual([
      aliceTimer.id,
    ]);
    expect(
      await runAsUser(
        alice,
        async () => (await service.listTaskEntries(aliceTimer.taskId))[0],
      ),
    ).toMatchObject({ durationSeconds: 3600, endReason: "daily_limit" });
    expect(
      await runAsUser(
        bob,
        async () => (await service.activeState()).activeTimer,
      ),
    ).toMatchObject({
      id: bobTimer.id,
      elapsedSeconds: 3660,
      autoEndAt: businessDayEnd(DATE).toISOString(),
    });
  });

  it("validates manual corrections, keeps an audit and refreshes statistics", async () => {
    const task = await createTask("任务");
    now = zonedDateTime(DATE, "09:00:00");
    await service.start(task.id);
    now = zonedDateTime(DATE, "10:00:00");
    await service.stop(task.id);
    const entry = (await entryRows())[0];
    const result = await service.updateTimeEntry(entry.id, {
      startedAt: zonedDateTime(DATE, "09:30:00").toISOString(),
      endedAt: zonedDateTime(DATE, "10:30:00").toISOString(),
      reason: "会议顺延",
    });
    expect(result.entry.durationSeconds).toBe(3600);
    expect(result.day.stats.actualSeconds).toBe(3600);
    const audit = (await db
      .prepare("SELECT * FROM daily_time_entry_audits WHERE entry_id = ?")
      .get(entry.id)) as Record<string, unknown>;
    expect(audit).toMatchObject({
      reason: "会议顺延",
      before_started_at: zonedDateTime(DATE, "09:00:00").toISOString(),
      after_ended_at: zonedDateTime(DATE, "10:30:00").toISOString(),
    });
    // 跨日拒绝
    await expect(() =>
      service.updateTimeEntry(entry.id, {
        startedAt: zonedDateTime(DATE, "17:00:00").toISOString(),
        endedAt: zonedDateTime("2026-10-25", "09:00:00").toISOString(),
        reason: "",
      }),
    ).rejects.toThrowError(/跨自然日/);
    // 超过 18:00 拒绝
    await expect(() =>
      service.updateTimeEntry(entry.id, {
        startedAt: zonedDateTime(DATE, "17:00:00").toISOString(),
        endedAt: zonedDateTime(DATE, "18:10:00").toISOString(),
        reason: "",
      }),
    ).rejects.toThrowError(/18:00/);
  });

  it("rejects overlapping or over-limit corrections", async () => {
    const first = await createTask("任务一");
    const second = await createTask("任务二");
    await insertCompletedEntry(first.id, "09:00:00", "10:00:00");
    await insertCompletedEntry(second.id, "10:30:00", "11:00:00");
    const firstEntry = (await entryRows())[0];
    await expect(() =>
      service.updateTimeEntry(firstEntry.id, {
        startedAt: zonedDateTime(DATE, "09:00:00").toISOString(),
        endedAt: zonedDateTime(DATE, "10:45:00").toISOString(),
        reason: "",
      }),
    ).rejects.toThrowError(/重叠/);
    // 其余记录合计 7.5 小时，把当前记录改为 1 小时会超过每日上限
    const third = await createTask("任务三");
    await insertCompletedEntry(third.id, "03:00:00", "10:00:00");
    await expect(() =>
      service.updateTimeEntry(firstEntry.id, {
        startedAt: zonedDateTime(DATE, "11:30:00").toISOString(),
        endedAt: zonedDateTime(DATE, "12:30:00").toISOString(),
        reason: "",
      }),
    ).rejects.toThrowError(/8 小时/);
  });

  it("rejects corrections overlapping elapsed or remaining active time", async () => {
    const first = await createTask("已有工时");
    const second = await createTask("计时中");
    await insertCompletedEntry(first.id, "08:00:00", "09:00:00");
    const entry = (await service.listTaskEntries(first.id))[0];
    now = zonedDateTime(DATE, "10:00:00");
    await service.start(second.id);
    now = zonedDateTime(DATE, "10:30:00");

    const correct = (start: string, end: string) =>
      service.updateTimeEntry(entry.id, {
        startedAt: zonedDateTime(DATE, start).toISOString(),
        endedAt: zonedDateTime(DATE, end).toISOString(),
      });
    await expect(() => correct("09:30:00", "10:15:00")).rejects.toThrowError(
      /重叠/,
    );
    await expect(() => correct("11:00:00", "11:15:00")).rejects.toThrowError(
      /重叠/,
    );
    expect((await service.listTaskEntries(first.id))[0]).toEqual(entry);
    expect((await correct("09:00:00", "10:00:00")).entry.durationSeconds).toBe(
      3600,
    );
  });

  it("rejects corrections that would erase already accrued active time", async () => {
    const first = await createTask("已有工时");
    const second = await createTask("计时中");
    await insertCompletedEntry(first.id, "01:00:00", "08:00:00");
    const entry = (await service.listTaskEntries(first.id))[0];
    now = zonedDateTime(DATE, "10:00:00");
    await service.start(second.id);
    now = zonedDateTime(DATE, "10:45:00");
    await expect(() =>
      service.updateTimeEntry(entry.id, {
        startedAt: zonedDateTime(DATE, "00:00:00").toISOString(),
        endedAt: zonedDateTime(DATE, "07:30:00").toISOString(),
      }),
    ).rejects.toThrowError(/8 小时/);
    expect((await service.activeState()).activeTimer).toMatchObject({
      elapsedSeconds: 2700,
      autoEndAt: zonedDateTime(DATE, "11:00:00").toISOString(),
    });
  });

  it("archives tasks with history and keeps the hours in statistics", async () => {
    const task = await createTask("已完成任务");
    now = zonedDateTime(DATE, "09:00:00");
    await service.start(task.id);
    now = zonedDateTime(DATE, "10:00:00");
    await service.stop(task.id);
    const result = await service.remove(task.id);
    expect(result).toEqual({ archived: true });
    const day = await service.day(DATE);
    expect(day.tasks).toHaveLength(0);
    expect(day.stats.actualSeconds).toBe(3600);
    expect(day.summaryText).toContain("已完成任务");
    // 无工时任务直接删除
    const empty = await createTask("空任务");
    expect(await service.remove(empty.id)).toEqual({ archived: false });
  });

  it("refuses to delete an active task", async () => {
    const task = await createTask("计时中任务");
    await service.start(task.id);
    await expect(() => service.remove(task.id)).rejects.toThrowError(
      /正在计时/,
    );
  });

  it("builds the daily work summary from actual entries", async () => {
    const done = await createTask("优化需求详情页 UI", {
      estimatedMinutes: 120,
    });
    const open = await createTask("完成每日任务数据库设计", {
      estimatedMinutes: 60,
    });
    now = zonedDateTime(DATE, "09:00:00");
    await service.start(done.id);
    now = zonedDateTime(DATE, "11:00:00");
    await service.stop(done.id);
    const text = (await service.summaryText(DATE)).text;
    expect(text).toBe(
      [
        "【每日工作总结】2026-10-24",
        "",
        "一、已完成工作",
        "1. 优化需求详情页 UI（2.0 小时）",
        "",
        "二、未完成工作",
        "1. 完成每日任务数据库设计",
        "",
        "三、工时统计",
        "实际工作时长：2.0 小时",
      ].join("\n"),
    );
    expect(text).not.toContain("完成每日任务数据库设计（");
    expect(open.status).toBe("pending");
  });

  it("aggregates the month calendar by plan date and actual work date", async () => {
    const task = await createTask("任务");
    await createTask("另一天的任务", { planDate: "2026-10-25" });
    now = zonedDateTime(DATE, "09:00:00");
    await service.start(task.id);
    now = zonedDateTime(DATE, "10:30:00");
    await service.stop(task.id);
    const calendar = await service.calendar("2026-10");
    expect(calendar.today).toBe(DATE);
    expect(calendar.days).toHaveLength(31);
    for (const day of calendar.days) {
      expect(day.completedCount).toEqual(expect.any(Number));
    }
    expect(calendar.days.find((day) => day.date === DATE)).toMatchObject({
      taskCount: 1,
      completedCount: 1,
      actualSeconds: 5400,
      hasActive: false,
    });
    expect(
      calendar.days.find((day) => day.date === "2026-10-25"),
    ).toMatchObject({ taskCount: 1, completedCount: 0, actualSeconds: 0 });
  });

  it("uses the business date rather than the UTC date near midnight", async () => {
    now = zonedDateTime(DATE, "00:30:00");
    await createTask("凌晨任务");
    expect(service.today()).toBe(DATE);
    expect(businessDate(now)).toBe(DATE);
    expect((await service.calendar("2026-10")).days[23]).toMatchObject({
      date: DATE,
      taskCount: 1,
    });
    // 18:00 后不再允许开始计时
    now = zonedDateTime(DATE, "23:30:00");
    expect(service.today()).toBe(DATE);
    await expect(async () =>
      service.start((await service.day(DATE)).tasks[0].id),
    ).rejects.toThrowError(/18:00/);
    now = zonedDateTime("2026-10-25", "00:10:00");
    expect(service.today()).toBe("2026-10-25");
  });
});
