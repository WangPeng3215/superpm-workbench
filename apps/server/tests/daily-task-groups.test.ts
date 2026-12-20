import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/db/migrate.js";
import { createScopedDatabase, runAsUser } from "../src/db/scope.js";
import { DailyTaskService } from "../src/services/daily-tasks.js";
import {
  businessDayEnd,
  businessDayStart,
  nextBusinessDayStart,
  zonedDateTime,
} from "../src/services/business-time.js";

const DATE = "2026-12-11";

describe("daily task summary groups", () => {
  let directory: string;
  let db: Database.Database;
  let now: Date;
  let service: DailyTaskService;

  function task(
    title: string,
    fields: {
      planDate?: string;
      status?: string;
      estimate?: number;
      order?: number;
      owner?: number;
      deleted?: boolean;
    } = {},
  ) {
    return Number(
      db
        .prepare(
          `INSERT INTO daily_tasks
      (title,plan_date,estimated_minutes,status,sort_order,user_id,created_at,updated_at,deleted_at)
      VALUES (?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          title,
          fields.planDate ?? DATE,
          fields.estimate ?? 60,
          fields.status ?? "completed",
          fields.order ?? 0,
          fields.owner ?? 1,
          now.toISOString(),
          now.toISOString(),
          fields.deleted ? now.toISOString() : null,
        ).lastInsertRowid,
    );
  }

  function entry(
    taskId: number,
    fields: {
      date?: string;
      start?: string;
      seconds?: number;
      owner?: number;
      active?: boolean;
    } = {},
  ) {
    const start = zonedDateTime(
      fields.date ?? DATE,
      fields.start ?? "09:00:00",
    );
    return Number(
      db
        .prepare(
          `INSERT INTO daily_time_entries
      (task_id,started_at,ended_at,duration_seconds,status,end_reason,user_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          taskId,
          start.toISOString(),
          fields.active
            ? null
            : new Date(
                start.getTime() + (fields.seconds ?? 0) * 1000,
              ).toISOString(),
          fields.seconds ?? 0,
          fields.active ? "active" : "completed",
          fields.active ? null : "manual",
          fields.owner ?? 1,
          now.toISOString(),
          now.toISOString(),
        ).lastInsertRowid,
    );
  }

  function invalid(action: () => unknown) {
    expect(action).toThrowError(
      expect.objectContaining({
        code: "DAILY_SUMMARY_DATA_INVALID",
        status: 409,
      }),
    );
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "superpm-summary-groups-"));
    db = new Database(join(directory, "test.sqlite"));
    migrate(db);
    now = zonedDateTime(DATE, "12:00:00");
    service = new DailyTaskService(createScopedDatabase(db), {
      now: () => now,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("unites plan and started-day membership, deduplicates and sorts before current-state grouping", () => {
    const later = task("计划后", { order: 4 });
    const first = task("计划先", { order: 1 });
    task("计划同序", { order: 1 });
    const crossLater = task("跨日后", { planDate: "2026-12-12" });
    const crossFirst = task("跨日先", { planDate: "2026-12-10" });
    const crossTie = task("跨日同刻", { planDate: "2026-12-09" });
    const archived = task("已归档", { deleted: true });
    task("未完成", { status: "pending", order: 2 });
    const running = task("正在计时", {
      status: "in_progress",
      planDate: "2026-12-10",
    });
    entry(later);
    entry(first);
    entry(first);
    entry(crossLater, { start: "10:00:00" });
    entry(crossFirst, { start: "09:00:00" });
    entry(crossFirst, { start: "11:00:00" });
    entry(crossTie, { start: "09:00:00" });
    entry(archived);
    entry(running, { active: true, start: "11:50:00", owner: 2 });
    // A different owner's entry does not establish membership.
    entry(running, { owner: 1, seconds: 0 });
    const result = service.summaryGroup(DATE, "completed");
    expect(result).toEqual({
      date: DATE,
      group: "completed",
      taskCount: 6,
      text: `${DATE} 已完成\n1. 计划先（0h）\n2. 计划同序（1h，预设）\n3. 计划后（0h）\n4. 跨日先（0h）\n5. 跨日同刻（0h）\n6. 跨日后（0h）`,
    });
    const incomplete = service.summaryGroup(DATE, "incomplete");
    expect(incomplete.text).toBe(`${DATE} 未完成\n1. 未完成\n2. 正在计时`);
    // Repeated reads must preserve the same deduplicated order and numbering.
    expect(service.summaryGroup(DATE, "completed")).toEqual(result);
    expect(service.summaryGroup(DATE, "incomplete")).toEqual(incomplete);
  });

  it("admits a cross-plan task solely through its same-owner active record and separates normal completed work (AC05/AC21)", () => {
    const active = task("跨计划日活动任务", {
      owner: 1,
      status: "in_progress",
      planDate: "2026-12-10",
    });
    const activeEntry = entry(active, {
      owner: 1,
      active: true,
      start: "11:00:00",
    });
    const completed = task("同owner正常完成任务", { owner: 1 });
    entry(completed, { owner: 1, seconds: 1800 });
    const read = (group: "completed" | "incomplete") =>
      runAsUser({ userId: 1, isAdmin: false }, () =>
        service.summaryGroup(DATE, group),
      );
    expect(read("completed").text).toBe(
      `${DATE} 已完成\n1. 同owner正常完成任务（0.5h）`,
    );
    expect(read("incomplete")).toEqual({
      date: DATE,
      group: "incomplete",
      taskCount: 1,
      text: `${DATE} 未完成\n1. 跨计划日活动任务`,
    });
    expect(
      db
        .prepare(
          "SELECT id,status,duration_seconds FROM daily_time_entries WHERE task_id=?",
        )
        .all(active),
    ).toEqual([{ id: activeEntry, status: "active", duration_seconds: 0 }]);
    expect(service.day(DATE).tasks.map((item) => item.id)).toEqual([completed]);
  });

  it("uses inclusive business-day start and exclusive next-day start by started_at without midnight splitting", () => {
    const atStart = task("起点", { planDate: "2026-12-10" });
    const before = task("之前开始", { planDate: "2026-12-10" });
    const atEnd = task("明日起点", { planDate: "2026-12-10" });
    const start = businessDayStart(DATE);
    const end = nextBusinessDayStart(DATE);
    const ids = [
      entry(atStart, { seconds: 1 }),
      entry(before, { seconds: 3600 }),
      entry(atEnd, { seconds: 1 }),
    ];
    db.prepare("UPDATE daily_time_entries SET started_at=? WHERE id=?").run(
      start.toISOString(),
      ids[0],
    );
    db.prepare("UPDATE daily_time_entries SET started_at=? WHERE id=?").run(
      new Date(start.getTime() - 1000).toISOString(),
      ids[1],
    );
    db.prepare("UPDATE daily_time_entries SET started_at=? WHERE id=?").run(
      end.toISOString(),
      ids[2],
    );
    expect(service.summaryGroup(DATE, "completed").text).toBe(
      `${DATE} 已完成\n1. 起点（<0.01h）`,
    );
  });

  it("keeps live tasks in both groups when only their linked requirement is soft archived (AC08)", () => {
    const timestamp = now.toISOString();
    const requirementId = Number(
      db
        .prepare(
          `INSERT INTO requirements
            (requirement_no,name,type,priority,description,description_html,status,
             current_stage,proposed_at,created_at,updated_at,user_id)
           VALUES ('REQ-0048-LINK','关联需求','feature','P2','','','not_started',
             'analysis',?,?,?,1)`,
        )
        .run(DATE, timestamp, timestamp).lastInsertRowid,
    );
    const completed = task("有效完成任务");
    const pending = task("有效待办任务", { status: "pending" });
    db.prepare("UPDATE daily_tasks SET requirement_id=? WHERE id IN (?,?)").run(
      requirementId,
      completed,
      pending,
    );
    const before = {
      completed: service.summaryGroup(DATE, "completed"),
      incomplete: service.summaryGroup(DATE, "incomplete"),
    };
    // Requirements use deleted_at for their existing soft archive visibility;
    // that field belongs to the requirement, not either linked daily task.
    db.prepare("UPDATE requirements SET deleted_at=? WHERE id=?").run(
      timestamp,
      requirementId,
    );
    expect(service.summaryGroup(DATE, "completed")).toEqual(before.completed);
    expect(service.summaryGroup(DATE, "incomplete")).toEqual(before.incomplete);
    expect(before.completed.text).toBe(
      `${DATE} 已完成\n1. 有效完成任务（1h，预设）`,
    );
    expect(before.incomplete.text).toBe(`${DATE} 未完成\n1. 有效待办任务`);
    expect(
      db
        .prepare(
          "SELECT deleted_at FROM daily_tasks WHERE id IN (?,?) ORDER BY id",
        )
        .all(completed, pending),
    ).toEqual([{ deleted_at: null }, { deleted_at: null }]);
    db.prepare("UPDATE daily_tasks SET deleted_at=? WHERE id=?").run(
      timestamp,
      completed,
    );
    expect(service.summaryGroup(DATE, "completed").taskCount).toBe(0);
    expect(service.summaryGroup(DATE, "incomplete")).toEqual(before.incomplete);
  });

  it("uses any historical record including zero or active to suppress preset fallback", () => {
    const oldZero = task("历史零秒", { estimate: 90 });
    entry(oldZero, { date: "2026-12-10", seconds: 0 });
    const oldActual = task("历史实际", { estimate: 120 });
    entry(oldActual, { date: "2026-12-10", seconds: 3600 });
    const preset = task("历史预设45", { estimate: 45 });
    const futureActive = task("非当日active", { estimate: 90 });
    entry(futureActive, { date: "2026-12-12", active: true });
    invalid(() => service.summaryGroup(DATE, "completed"));
    db.prepare("DELETE FROM daily_time_entries WHERE task_id=?").run(
      futureActive,
    );
    db.prepare("DELETE FROM daily_tasks WHERE id=?").run(futureActive);
    expect(service.summaryGroup(DATE, "completed").text).toBe(
      `${DATE} 已完成\n1. 历史零秒（0h）\n2. 历史实际（0h）\n3. 历史预设45（0.75h，预设）`,
    );
    expect(
      db
        .prepare("SELECT COUNT(*) AS n FROM daily_time_entries WHERE task_id=?")
        .get(preset),
    ).toEqual({ n: 0 });
  });

  it.each([
    [0, "0h"],
    [1, "<0.01h"],
    [35, "<0.01h"],
    [36, "0.01h"],
    [3599, "1h"],
    [3600, "1h"],
    [5400, "1.5h"],
    [36000, "10h"],
  ])(
    "formats %i persisted seconds as %s without daily cap",
    (seconds, formatted) => {
      const storedTitle = "  多行\n标题\t  保留。  ";
      const id = task(storedTitle);
      entry(id, { seconds });
      expect(service.summaryGroup(DATE, "completed").text).toBe(
        `${DATE} 已完成\n1. 多行 标题 保留。（${formatted}）`,
      );
      expect(
        db.prepare("SELECT title FROM daily_tasks WHERE id=?").get(id),
      ).toEqual({
        title: storedTitle,
      });
    },
  );

  it("sums all selected-day completed records and ignores other-day duration", () => {
    const id = task("合计");
    entry(id, { seconds: 3600 });
    entry(id, { seconds: 5400 });
    entry(id, { date: "2026-12-10", seconds: 7200 });
    expect(service.summaryGroup(DATE, "completed").text).toContain(
      "合计（2.5h）",
    );
  });

  it("returns an empty text for an empty group and validates calendar dates", () => {
    expect(service.summaryGroup(DATE, "completed")).toEqual({
      date: DATE,
      group: "completed",
      taskCount: 0,
      text: "",
    });
    expect(() => service.summaryGroup("2026-02-30", "completed")).toThrow();
  });

  it("uses current fields on historical pages and never reads a day DTO as history", () => {
    const id = task("旧名称", { planDate: "2026-12-10" });
    entry(id, { seconds: 3600 });
    db.prepare(
      "UPDATE daily_tasks SET title=?,status=?,estimated_minutes=?,plan_date=? WHERE id=?",
    ).run("新名称", "pending", 90, "2026-12-12", id);
    expect(service.summaryGroup(DATE, "completed").taskCount).toBe(0);
    expect(service.summaryGroup(DATE, "incomplete").text).toBe(
      `${DATE} 未完成\n1. 新名称`,
    );
    expect(service.day(DATE).tasks).toEqual([]);
  });

  it("keeps foreign-owner tasks, records, historical existence and active entries out of ordinary scopes", () => {
    const own = task("本人预设", { owner: 1 });
    const foreign = task("他人机密", { owner: 2 });
    const wrongMembership = task("错owner不纳入", {
      owner: 1,
      planDate: "2026-12-10",
    });
    entry(own, { owner: 2, date: "2026-12-10" });
    entry(own, { owner: 2, seconds: 7200 });
    entry(foreign, { owner: 2 });
    entry(wrongMembership, { owner: 2 });
    entry(own, { owner: 2, active: true, start: "11:00:00" });
    const result = runAsUser({ userId: 1, isAdmin: false }, () =>
      service.summaryGroup(DATE, "completed"),
    );
    expect(result.text).toBe(`${DATE} 已完成\n1. 本人预设（1h，预设）`);
    expect(
      runAsUser({ userId: 2, isAdmin: false }, () =>
        service.summaryGroup(DATE, "completed"),
      ).text,
    ).toBe(`${DATE} 已完成\n1. 他人机密（0h）`);
    entry(own, { owner: 1, seconds: 3600 });
    expect(
      runAsUser({ userId: 1, isAdmin: false }, () =>
        service.summaryGroup(DATE, "completed"),
      ).text,
    ).toBe(`${DATE} 已完成\n1. 本人预设（1h）`);
    expect(
      runAsUser({ userId: 99, isAdmin: true }, () =>
        service.summaryGroup(DATE, "completed"),
      ).text,
    ).toBe(`${DATE} 已完成\n1. 本人预设（1h）\n2. 他人机密（0h）`);
  });

  it("supports both administrator groups with multiple owners' active and completed tasks (AC43)", () => {
    const first = task("用户一进行中", {
      owner: 1,
      status: "in_progress",
      planDate: "2026-12-10",
    });
    const second = task("用户二进行中", {
      owner: 2,
      status: "in_progress",
      planDate: "2026-12-10",
    });
    entry(first, { owner: 1, active: true, start: "11:00:00" });
    entry(second, { owner: 2, active: true, start: "11:00:00" });
    const firstCompleted = task("用户一已完成", { owner: 1 });
    const secondCompleted = task("用户二已完成", { owner: 2 });
    entry(firstCompleted, { owner: 1, seconds: 1800 });
    entry(secondCompleted, { owner: 2, seconds: 3600 });
    const result = runAsUser({ userId: 99, isAdmin: true }, () =>
      service.summaryGroup(DATE, "incomplete"),
    );
    expect(result.text).toBe(
      `${DATE} 未完成\n1. 用户一进行中\n2. 用户二进行中`,
    );
    expect(
      runAsUser({ userId: 99, isAdmin: true }, () =>
        service.summaryGroup(DATE, "completed"),
      ),
    ).toEqual({
      date: DATE,
      group: "completed",
      taskCount: 2,
      text: `${DATE} 已完成\n1. 用户一已完成（0.5h）\n2. 用户二已完成（1h）`,
    });
    expect(
      db
        .prepare(
          "SELECT task_id,status FROM daily_time_entries WHERE status='active' ORDER BY task_id",
        )
        .all(),
    ).toEqual([
      { task_id: first, status: "active" },
      { task_id: second, status: "active" },
    ]);
  });

  it("isolates both groups when A and B each have plans and cross-plan records plus mismatched-owner records (AC41)", () => {
    for (const [owner, label] of [
      [1, "A"],
      [2, "B"],
    ] as const) {
      const done = task(`${label}计划完成`, { owner });
      task(`${label}计划未完成`, { owner, status: "pending" });
      const crossDone = task(`${label}跨计划完成`, {
        owner,
        planDate: "2026-12-10",
      });
      const crossPending = task(`${label}跨计划未完成`, {
        owner,
        status: "pending",
        planDate: "2026-12-10",
      });
      entry(done, { owner, seconds: 3600 });
      entry(done, { owner: owner === 1 ? 2 : 1, seconds: 7200 });
      entry(crossDone, { owner, seconds: 1800 });
      entry(crossPending, { owner, seconds: 0 });
    }
    const wrongCompleted = task("错owner不应完成入组", {
      owner: 1,
      planDate: "2026-12-10",
    });
    const wrongIncomplete = task("错owner不应未完成入组", {
      owner: 1,
      status: "pending",
      planDate: "2026-12-10",
    });
    entry(wrongCompleted, { owner: 2, seconds: 5400 });
    entry(wrongIncomplete, { owner: 2, seconds: 0 });
    for (const [owner, label] of [
      [1, "A"],
      [2, "B"],
    ] as const) {
      const result = runAsUser({ userId: owner, isAdmin: false }, () => ({
        completed: service.summaryGroup(DATE, "completed"),
        incomplete: service.summaryGroup(DATE, "incomplete"),
      }));
      expect(result.completed).toEqual({
        date: DATE,
        group: "completed",
        taskCount: 2,
        text: `${DATE} 已完成\n1. ${label}计划完成（1h）\n2. ${label}跨计划完成（0.5h）`,
      });
      expect(result.incomplete).toEqual({
        date: DATE,
        group: "incomplete",
        taskCount: 2,
        text: `${DATE} 未完成\n1. ${label}计划未完成\n2. ${label}跨计划未完成`,
      });
    }
  });

  it("keeps each owner's persisted actual hours when the administrator's visible total exceeds eight hours (AC19)", () => {
    now = zonedDateTime(DATE, "17:00:00");
    const first = task("用户一实际", { owner: 1, estimate: 30 });
    const second = task("用户二实际", { owner: 2, estimate: 90 });
    entry(first, { owner: 1, start: "09:00:00", seconds: 5.5 * 3600 });
    entry(second, { owner: 2, start: "09:00:00", seconds: 6.25 * 3600 });
    const records = db
      .prepare("SELECT * FROM daily_time_entries ORDER BY id")
      .all();
    expect(
      db
        .prepare(
          "SELECT SUM(duration_seconds) AS total FROM daily_time_entries",
        )
        .get(),
    ).toEqual({ total: 11.75 * 3600 });
    const admin = runAsUser({ userId: 99, isAdmin: true }, () =>
      service.summaryGroup(DATE, "completed"),
    );
    expect(admin).toEqual({
      date: DATE,
      group: "completed",
      taskCount: 2,
      text: `${DATE} 已完成\n1. 用户一实际（5.5h）\n2. 用户二实际（6.25h）`,
    });
    expect(
      runAsUser({ userId: 1, isAdmin: false }, () =>
        service.summaryGroup(DATE, "completed"),
      ).text,
    ).toBe(`${DATE} 已完成\n1. 用户一实际（5.5h）`);
    expect(
      runAsUser({ userId: 2, isAdmin: false }, () =>
        service.summaryGroup(DATE, "completed"),
      ).text,
    ).toBe(`${DATE} 已完成\n1. 用户二实际（6.25h）`);
    expect(
      db.prepare("SELECT * FROM daily_time_entries ORDER BY id").all(),
    ).toEqual(records);
  });

  it.each([-1, 1.5, Infinity, "invalid"])(
    "rejects needed invalid persisted duration %s as one group failure",
    (duration) => {
      const id = entry(task("不可部分输出"));
      db.pragma("ignore_check_constraints = ON");
      db.prepare(
        "UPDATE daily_time_entries SET duration_seconds=? WHERE id=?",
      ).run(duration, id);
      invalid(() => service.summaryGroup(DATE, "completed"));
    },
  );

  it.each([0, -1, Infinity])(
    "rejects needed invalid preset %s but ignores another group's preset",
    (estimate) => {
      db.pragma("ignore_check_constraints = ON");
      task("未完成异常预设", { status: "pending", estimate });
      task("另一正常完成项", { estimate: 90 });
      expect(service.summaryGroup(DATE, "incomplete").text).toBe(
        `${DATE} 未完成\n1. 未完成异常预设`,
      );
      expect(service.summaryGroup(DATE, "completed")).toEqual({
        date: DATE,
        group: "completed",
        taskCount: 1,
        text: `${DATE} 已完成\n1. 另一正常完成项（1.5h，预设）`,
      });
      task("已完成异常预设", { estimate });
      invalid(() => service.summaryGroup(DATE, "completed"));
    },
  );

  it("rejects unknown status and blank needed title without returning a partial group", () => {
    db.pragma("ignore_check_constraints = ON");
    const id = task("未知状态", { status: "unknown" });
    invalid(() => service.summaryGroup(DATE, "completed"));
    invalid(() => service.summaryGroup(DATE, "incomplete"));
    db.prepare(
      "UPDATE daily_tasks SET status='completed',title='  ' WHERE id=?",
    ).run(id);
    invalid(() => service.summaryGroup(DATE, "completed"));
    expect(service.summaryGroup(DATE, "incomplete").taskCount).toBe(0);
  });

  it("rejects a null preset in a relaxed defensive fixture without inventing time records", () => {
    // Production NOT NULL prevents this state; the relaxed fixture exercises the
    // explicit PRD defense rather than claiming such production data was found.
    const defensive = new Database(":memory:");
    try {
      defensive.exec(`CREATE TABLE daily_tasks (id,user_id,title,plan_date,estimated_minutes,status,sort_order,deleted_at);
        CREATE TABLE daily_time_entries (id,user_id,task_id,started_at,duration_seconds,status);`);
      defensive
        .prepare(
          "INSERT INTO daily_tasks VALUES (1,1,'空预设',?,NULL,'completed',0,NULL)",
        )
        .run(DATE);
      const subject = new DailyTaskService(defensive, { now: () => now });
      invalid(() => subject.summaryGroup(DATE, "completed"));
      expect(
        defensive
          .prepare("SELECT COUNT(*) AS count FROM daily_time_entries")
          .get(),
      ).toEqual({ count: 0 });
    } finally {
      defensive.close();
    }
  });

  it("leaves actual records, day tasks, calendar, reorder and legacy summary unchanged when no reconcile is due", () => {
    const planned = task("预设完成", { estimate: 90 });
    const cross = task("跨日重开", {
      planDate: "2026-12-10",
      status: "pending",
    });
    entry(cross, { seconds: 3600 });
    const archived = task("归档实际", { deleted: true });
    entry(archived, { seconds: 1800 });
    const snapshot = () => ({
      day: service.day(DATE),
      month: service.calendar("2026-12"),
      entries: db.prepare("SELECT * FROM daily_time_entries ORDER BY id").all(),
      tasks: db.prepare("SELECT * FROM daily_tasks ORDER BY id").all(),
      summary: service.summaryText(DATE),
    });
    const before = snapshot();
    service.summaryGroup(DATE, "completed");
    service.summaryGroup(DATE, "incomplete");
    expect(snapshot()).toEqual(before);
    expect(before.day.tasks.map((item) => item.id)).toEqual([planned]);
    expect(before.summary.text).toContain("跨日重开（1.0 小时）");
    expect(before.summary.text).toContain("归档实际（0.5 小时）");
    expect(before.summary.text).toContain("实际工作时长：1.5 小时");
    expect(service.reorder({ date: DATE, ids: [planned] })).toEqual({
      ok: true,
    });
    const empty = service.summaryText("2026-12-09");
    expect(empty).toEqual({
      date: "2026-12-09",
      text: "【每日工作总结】2026-12-09\n\n一、已完成工作\n（无）\n\n二、未完成工作\n（无）\n\n三、工时统计\n实际工作时长：0.0 小时",
    });
  });

  it.each(["auto_18_00", "daily_limit"])(
    "matches legacy reconcile from two independent initial states at the %s boundary",
    (reason) => {
      const used = task("已有工时");
      entry(used, {
        seconds: reason === "daily_limit" ? 7 * 3600 : 0,
        start: "08:00:00",
      });
      const active = task("正常活动", { status: "in_progress", estimate: 480 });
      entry(active, {
        active: true,
        start: reason === "daily_limit" ? "09:00:00" : "17:50:00",
      });
      const baseline = new Database(":memory:");
      migrate(baseline);
      const clone = (table: string) => {
        const rows = db.prepare(`SELECT * FROM ${table}`).all() as Record<
          string,
          unknown
        >[];
        for (const row of rows)
          baseline
            .prepare(
              `INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(
                row,
              )
                .map(() => "?")
                .join(",")})`,
            )
            .run(...Object.values(row));
      };
      clone("daily_tasks");
      clone("daily_time_entries");
      clone("requirements");
      now =
        reason === "daily_limit"
          ? zonedDateTime(DATE, "10:10:00")
          : new Date(businessDayEnd(DATE).getTime() + 600_000);
      const old = new DailyTaskService(createScopedDatabase(baseline), {
        now: () => now,
      });
      try {
        old.day(DATE);
        service.summaryGroup(DATE, "completed");
        const rows = (connection: Database.Database) => ({
          entries: connection
            .prepare("SELECT * FROM daily_time_entries ORDER BY id")
            .all(),
          tasks: connection
            .prepare("SELECT * FROM daily_tasks ORDER BY id")
            .all(),
        });
        expect(rows(db)).toEqual(rows(baseline));
        expect(service.day(DATE).stats).toEqual(old.day(DATE).stats);
        expect(
          (
            db
              .prepare(
                "SELECT end_reason FROM daily_time_entries WHERE task_id=?",
              )
              .get(active) as { end_reason: string }
          ).end_reason,
        ).toBe(reason);
        const after = rows(db);
        service.summaryGroup(DATE, "completed");
        old.day(DATE);
        expect(rows(db)).toEqual(after);
        expect(rows(baseline)).toEqual(after);
      } finally {
        baseline.close();
      }
    },
  );

  it("captures one now and reads the group from a synchronous SQLite transaction", () => {
    task("事务快照");
    const clock = vi.fn(() => now);
    const prepare = db.prepare.bind(db);
    let summaryReads = 0;
    const observed = new Proxy(createScopedDatabase(db), {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => {
            if (/FROM\s+daily_tasks\s+t/i.test(sql)) {
              summaryReads++;
              expect(db.inTransaction).toBe(true);
            }
            return prepare(sql);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const result = new DailyTaskService(observed, { now: clock }).summaryGroup(
      DATE,
      "completed",
    );
    expect(result.taskCount).toBe(1);
    expect(summaryReads).toBeGreaterThan(0);
    expect(clock).toHaveBeenCalledTimes(1);
  });

  it("blocks a controlled concurrent state/time mutation until one consistent group finishes", () => {
    const id = task("一致视图");
    entry(id, { seconds: 3600 });
    db.pragma("journal_mode = WAL");
    const writer = new Database(join(directory, "test.sqlite"));
    writer.pragma("busy_timeout = 0");
    let attempted = false;
    const mutate = writer.transaction(() => {
      writer
        .prepare(
          "UPDATE daily_tasks SET title='更新标题',status='pending' WHERE id=?",
        )
        .run(id);
      writer
        .prepare(
          "UPDATE daily_time_entries SET duration_seconds=7200 WHERE task_id=?",
        )
        .run(id);
    });
    const observed = new Proxy(db, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => {
            const statement = target.prepare(sql);
            if (!/FROM\s+daily_tasks\s+t/i.test(sql)) return statement;
            return new Proxy(statement, {
              get(source, operation) {
                if (operation === "all")
                  return (...params: unknown[]) => {
                    const rows = source.all(...params);
                    if (!attempted) {
                      attempted = true;
                      expect(() => mutate()).toThrowError(
                        expect.objectContaining({ code: "SQLITE_BUSY" }),
                      );
                    }
                    return rows;
                  };
                const value = Reflect.get(source, operation, source);
                return typeof value === "function" ? value.bind(source) : value;
              },
            });
          };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    try {
      const result = new DailyTaskService(observed, {
        now: () => now,
      }).summaryGroup(DATE, "completed");
      expect(attempted).toBe(true);
      expect(result.text).toBe(`${DATE} 已完成\n1. 一致视图（1h）`);
      mutate();
      expect(service.summaryGroup(DATE, "completed").taskCount).toBe(0);
      expect(service.summaryGroup(DATE, "incomplete").text).toBe(
        `${DATE} 未完成\n1. 更新标题`,
      );
    } finally {
      writer.close();
    }
  });
});
