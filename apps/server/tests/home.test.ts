import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { homeListLimit } from "@superpm/shared";
import { migrate } from "../src/db/migrate.js";
import { runAsUser } from "../src/db/scope.js";
import { HomeService } from "../src/services/home.js";
import { ProjectService } from "../src/services/projects.js";
import {
  businessDate,
  businessTimeZone,
} from "../src/services/business-time.js";

describe("personal home aggregation", () => {
  let db: Database.Database;
  let projects: ProjectService;
  let home: HomeService;
  let projectId: number;
  const now = new Date("2026-12-05T05:00:00.000Z");
  const date = "2026-12-05";
  const dueSoonLimit = 5;
  const as = <T>(userId: number, fn: () => T, isAdmin = false): T =>
    runAsUser({ userId, isAdmin }, fn);

  beforeEach(() => {
    db = new Database(":memory:");
    migrate(db);
    const insert = db.prepare(
      "INSERT INTO users(username,display_name,password_hash,password_salt,created_at,updated_at) VALUES(?,?,'x','x','now','now')",
    );
    for (let id = 1; id <= 5; id++) insert.run("home-" + id, "User " + id);
    projects = new ProjectService(db);
    projectId = as(
      1,
      () => projects.create({ name: "首页不可展示的项目名称" }).project.id,
    );
    member(2, "contributor");
    member(3, "viewer");
    home = new HomeService(db, () => now);
  });
  afterEach(() => db.close());

  function member(userId: number, role: string, targetProject = projectId) {
    db.prepare(
      "INSERT INTO project_members(project_id,user_id,joined_at) VALUES(?,?,'now')",
    ).run(targetProject, userId);
    db.prepare(
      "INSERT INTO project_member_roles(project_id,user_id,role) VALUES(?,?,?)",
    ).run(targetProject, userId, role);
  }

  function daily(
    userId: number,
    title: string,
    planDate = date,
    status = "pending",
    order = 0,
  ) {
    return Number(
      db
        .prepare(
          "INSERT INTO daily_tasks(user_id,title,plan_date,estimated_minutes,status,sort_order,created_at,updated_at) VALUES(?,?,?,60,?,?,?,?)",
        )
        .run(
          userId,
          title,
          planDate,
          status,
          order,
          now.toISOString(),
          now.toISOString(),
        ).lastInsertRowid,
    );
  }

  function requirement(
    userId: number,
    name: string,
    options: {
      projectId?: number;
      status?: string;
      due?: string | null;
      updatedAt?: string;
      assignee?: number;
      developer?: number;
    } = {},
  ) {
    return Number(
      db
        .prepare(
          "INSERT INTO requirements(user_id,requirement_no,name,type,priority,description,status,current_stage,proposed_at,expected_at,created_at,updated_at,project_id,assignee_user_id,developer_user_id,acceptance_criteria) VALUES(?,?,?,'feature','P2','',?,'analysis',?,?,?,?,?,?,?,'验收标准')",
        )
        .run(
          userId,
          "HOME-" + userId + "-" + name,
          name,
          options.status ?? "in_progress",
          date,
          options.due ?? null,
          now.toISOString(),
          options.updatedAt ?? now.toISOString(),
          options.projectId ?? null,
          options.assignee ?? null,
          options.developer ?? null,
        ).lastInsertRowid,
    );
  }

  function todo(
    userId: number,
    content: string,
    completed = false,
    updatedAt = now.toISOString(),
  ) {
    return Number(
      db
        .prepare(
          "INSERT INTO todo_entries(user_id,content,is_completed,created_at,updated_at) VALUES (?,?,?,?,?)",
        )
        .run(userId, content, Number(completed), now.toISOString(), updatedAt)
        .lastInsertRowid,
    );
  }

  it("keeps incomplete Todos personal even for admins and excludes notes and completed rows", () => {
    const id = todo(2, "# 本人Todo\n正文");
    todo(1, "他人Todo");
    todo(2, "已完成Todo", true);
    db.prepare(
      "INSERT INTO notes(user_id,title,content,created_at,updated_at) VALUES (2,'旧便签','不能显示','now','now')",
    ).run();
    const view = as(2, () => home.overview({ date }), true).todos;
    expect(view).toEqual({
      total: 1,
      items: [
        expect.objectContaining({
          id,
          key: `todo:${id}`,
          kind: "todo",
          title: "本人Todo",
          status: "in_progress",
          link: `/notes?kind=todo&item=${id}`,
          preview: "# 本人Todo\n正文",
        }),
      ],
    });
    expect(view.items[0]).not.toHaveProperty("content");
  });

  it("limits home Todos to six compact previews while preserving total and stable newest order", () => {
    const ids = Array.from({ length: 8 }, (_, index) =>
      todo(2, `- [ ] **待办${index}**\n` + "正文".repeat(400)),
    );
    const newest = todo(
      2,
      "[跟进需求](/requirements/123)",
      false,
      "2026-12-07T05:00:00.000Z",
    );
    const view = as(2, () => home.overview({ date })).todos;
    expect(view.total).toBe(9);
    expect(view.items.map((item) => item.id)).toEqual(
      [newest, ...ids.reverse()].slice(0, 6),
    );
    expect(view.items[0]?.title).toBe("跟进需求");
    expect(view.items[1]?.title).toBe("待办7");
    expect(view.items.every((item) => item.preview.length <= 500)).toBe(true);
    expect(as(2, () => home.overview({ date })).todos).toEqual(view);
    db.prepare("UPDATE todo_entries SET is_completed=1 WHERE id=?").run(newest);
    expect(as(2, () => home.overview({ date })).todos.total).toBe(8);
  });

  it("requires a trusted active actor and validates exact query fields and real calendar dates", () => {
    expect(() => home.overview({})).toThrow(
      expect.objectContaining({ code: "UNAUTHORIZED" }),
    );
    expect(() => as(1, () => home.overview({ date: "2026-02-30" }))).toThrow();
    expect(() => as(1, () => home.overview({ userId: 2 }))).toThrow();
    db.prepare("UPDATE users SET status='disabled' WHERE id=1").run();
    expect(() => as(1, () => home.overview({}))).toThrow(
      expect.objectContaining({ code: "UNAUTHORIZED" }),
    );
  });

  it("uses the business clock and isolates personal daily data even for administrators", () => {
    const own = daily(1, "本人今日");
    daily(2, "他人今日");
    const deleted = daily(1, "已删除");
    db.prepare("UPDATE daily_tasks SET deleted_at='now' WHERE id=?").run(
      deleted,
    );
    const view = as(1, () => home.overview({}), true);
    expect(view).toMatchObject({
      date: businessDate(now),
      todayDate: businessDate(now),
      timezone: businessTimeZone,
    });
    expect(view.today).toMatchObject({
      total: 1,
      completedCount: 0,
      estimatedMinutes: 60,
    });
    expect(view.today.items).toEqual([
      expect.objectContaining({
        id: own,
        kind: "daily_task",
        link: `/tasks?date=${date}&task=${own}`,
        estimatedMinutes: 60,
      }),
    ]);
  });

  it("keeps complete daily totals and estimates with stable pre-limit ordering", () => {
    const ids = Array.from({ length: homeListLimit + 3 }, (_, index) =>
      daily(
        2,
        "任务 " + index,
        date,
        index < 2 ? "completed" : "pending",
        index,
      ),
    );
    daily(2, "明日", "2026-12-06");
    const view = as(2, () => home.overview({ date }));
    expect(view.today).toMatchObject({
      total: ids.length,
      completedCount: 2,
      estimatedMinutes: ids.length * 60,
    });
    expect(view.today.items.map((item) => item.id)).toEqual(
      ids.slice(0, homeListLimit),
    );
    expect(as(2, () => home.overview({ date })).today).toEqual(view.today);
  });

  it("includes overdue through seven days ahead inclusive and excludes paused or terminal requirements", () => {
    const overdue = requirement(2, "已逾期", { due: "2026-12-04" });
    const today = requirement(2, "今日到期", { due: date, status: "blocked" });
    const lastDay = requirement(2, "第七日", {
      due: "2026-12-12",
      status: "not_started",
    });
    requirement(2, "第八日", { due: "2026-12-13" });
    for (const status of ["paused", "completed", "cancelled"])
      requirement(2, status, { due: date, status });
    const view = as(2, () => home.overview({ date })).dueSoon;
    expect(view.total).toBe(3);
    expect(view.items.map((item) => item.id)).toEqual([
      overdue,
      today,
      lastDay,
    ]);
    expect(view.items[0]).toMatchObject({ reason: "需求已逾期" });
  });

  it.each([
    ["2026-12-28", "2027-01-04", "2027-01-05"],
    ["2028-02-23", "2028-03-01", "2028-03-02"],
  ])(
    "computes the seven-day calendar window from %s",
    (reference, boundary, outside) => {
      const included = requirement(2, "边界", { due: boundary });
      requirement(2, "边界外", { due: outside });
      expect(
        as(2, () => home.overview({ date: reference })).dueSoon.items.map(
          (item) => item.id,
        ),
      ).toEqual([included]);
    },
  );

  it("excludes malformed dates from reminders and sanitizes them in the in-progress list", () => {
    for (const [index, due] of [
      null,
      "2026-02-30",
      "2026-13-01",
      "2026-1-01",
      "not-a-date",
    ].entries())
      requirement(2, "无效日期" + index, { due });
    const view = as(2, () => home.overview({ date }));
    expect(view.dueSoon).toEqual({ total: 0, items: [] });
    expect(view.inProgress.total).toBe(5);
    expect(view.inProgress.items.every((item) => item.date === null)).toBe(
      true,
    );
  });

  it("keeps complete reminder totals and earliest-first ordering before the five-item limit", () => {
    for (let index = 0; index < dueSoonLimit + 2; index++)
      requirement(2, "非日期" + index, { due: "2026-02-30" });
    const ids = Array.from({ length: dueSoonLimit + 3 }, (_, index) =>
      requirement(2, "到期" + index, {
        due: `2026-12-${String(12 - index).padStart(2, "0")}`,
      }),
    );
    const view = as(2, () => home.overview({ date })).dueSoon;
    expect(view.total).toBe(ids.length);
    expect(view.items.map((item) => item.id)).toEqual(
      [...ids].reverse().slice(0, dueSoonLimit),
    );
    expect(as(2, () => home.overview({ date })).dueSoon).toEqual(view);
  });

  it("lists only in-progress requirements with priority, stage and requirement number", () => {
    const id = requirement(2, "正在开发", { due: date });
    db.prepare(
      "UPDATE requirements SET priority='P0',current_stage='development' WHERE id=?",
    ).run(id);
    for (const status of [
      "not_started",
      "blocked",
      "paused",
      "completed",
      "cancelled",
    ])
      requirement(2, status, { status });
    const view = as(2, () => home.overview({ date })).inProgress;
    expect(view.total).toBe(1);
    expect(view.items).toEqual([
      expect.objectContaining({
        id,
        kind: "requirement",
        title: "正在开发",
        status: "in_progress",
        statusLabel: "进行中",
        priority: "P0",
        currentStage: "development",
        requirementNo: "HOME-2-正在开发",
        context: "HOME-2-正在开发",
        link: `/requirements/${id}`,
      }),
    ]);
  });

  it("isolates standalone ownership even when the actor is an administrator", () => {
    const own = requirement(2, "本人", { due: date });
    requirement(1, "他人", { due: date, assignee: 2, developer: 2 });
    const view = as(2, () => home.overview({ date }), true);
    expect(view.dueSoon.items.map((item) => item.id)).toEqual([own]);
    expect(view.inProgress.items.map((item) => item.id)).toEqual([own]);
  });

  it("includes active project creators, assignees and developers without all-member expansion", () => {
    const own = requirement(2, "本人创建", { projectId, due: date });
    const assigned = requirement(1, "本人负责", {
      projectId,
      due: date,
      assignee: 2,
    });
    const developed = requirement(1, "本人开发", {
      projectId,
      due: date,
      developer: 2,
    });
    requirement(1, "仅可读取", { projectId, due: date });
    const view = as(2, () => home.overview({ date }));
    for (const section of [view.dueSoon, view.inProgress])
      expect(section.items.map((item) => item.id)).toEqual([
        own,
        assigned,
        developed,
      ]);
    expect(as(3, () => home.overview({ date })).inProgress.total).toBe(0);
  });

  it("includes requirements managed by active owners and product owners", () => {
    const id = requirement(2, "项目需求", { projectId, due: date });
    expect(
      as(1, () => home.overview({ date })).inProgress.items.map(
        (item) => item.id,
      ),
    ).toEqual([id]);
    db.prepare(
      "UPDATE project_member_roles SET role='product_owner' WHERE project_id=? AND user_id=3",
    ).run(projectId);
    expect(
      as(3, () => home.overview({ date })).dueSoon.items.map((item) => item.id),
    ).toEqual([id]);
  });

  it("requires active role membership despite stale ownership, assignments or administrator access", () => {
    requirement(2, "遗留引用", {
      projectId,
      due: date,
      assignee: 2,
      developer: 2,
    });
    db.prepare(
      "UPDATE project_members SET status='removed' WHERE project_id=? AND user_id=2",
    ).run(projectId);
    const assertEmpty = () => {
      const view = as(2, () => home.overview({ date }), true);
      expect(view.dueSoon.total).toBe(0);
      expect(view.inProgress.total).toBe(0);
    };
    assertEmpty();
    db.prepare(
      "UPDATE project_members SET status='active' WHERE project_id=? AND user_id=2",
    ).run(projectId);
    db.prepare(
      "DELETE FROM project_member_roles WHERE project_id=? AND user_id=2",
    ).run(projectId);
    assertEmpty();
    const otherProject = as(
      4,
      () => projects.create({ name: "无关项目" }).project.id,
    );
    requirement(2, "无关项目遗留引用", { projectId: otherProject, due: date });
    assertEmpty();
  });

  it("excludes deleted requirements and archived, closed or cancelled project requirements", () => {
    const deleted = requirement(1, "已删除", { due: date });
    db.prepare("UPDATE requirements SET deleted_at='now' WHERE id=?").run(
      deleted,
    );
    requirement(1, "项目需求", { projectId, due: date });
    for (const status of ["closed", "cancelled"]) {
      db.prepare("UPDATE projects SET status=? WHERE id=?").run(
        status,
        projectId,
      );
      const view = as(1, () => home.overview({ date }));
      expect(view.dueSoon.total).toBe(0);
      expect(view.inProgress.total).toBe(0);
    }
    db.prepare(
      "UPDATE projects SET status='active',archived_at='now' WHERE id=?",
    ).run(projectId);
    expect(as(1, () => home.overview({ date })).inProgress.total).toBe(0);
  });

  it("keeps the full in-progress total and uses newest-first ordering with stable ID ties", () => {
    const ids = Array.from({ length: homeListLimit + 2 }, (_, index) =>
      requirement(2, "需求" + index),
    );
    const newest = requirement(2, "最新", {
      updatedAt: "2026-12-06T05:00:00.000Z",
    });
    const view = as(2, () => home.overview({ date })).inProgress;
    expect(view.total).toBe(ids.length + 1);
    expect(view.items.map((item) => item.id)).toEqual(
      [newest, ...ids].slice(0, homeListLimit),
    );
    expect(as(2, () => home.overview({ date })).inProgress).toEqual(view);
  });

  it("returns only personal task and requirement sections without project metadata or database writes", () => {
    const taskId = daily(2, "运行中", date, "in_progress");
    db.prepare(
      "INSERT INTO daily_time_entries(task_id,user_id,started_at,status,created_at,updated_at) VALUES(?,2,?,'active',?,?)",
    ).run(taskId, now.toISOString(), now.toISOString(), now.toISOString());
    requirement(2, "我的项目需求", { projectId, due: date });
    const changes = () =>
      (db.prepare("SELECT total_changes() AS count").get() as { count: number })
        .count;
    const before = changes();
    const timer = db.prepare("SELECT * FROM daily_time_entries").all();
    const view = as(2, () => home.overview({ date }));
    expect(changes()).toBe(before);
    expect(db.prepare("SELECT * FROM daily_time_entries").all()).toEqual(timer);
    expect(Object.keys(view).sort()).toEqual(
      [
        "date",
        "todayDate",
        "timezone",
        "today",
        "dueSoon",
        "inProgress",
        "todos",
      ].sort(),
    );
    expect(JSON.stringify(view)).not.toContain("首页不可展示的项目名称");
    expect(
      [
        ...view.today.items,
        ...view.dueSoon.items,
        ...view.inProgress.items,
        ...view.todos.items,
      ].every((item) =>
        ["daily_task", "requirement", "todo"].includes(item.kind),
      ),
    ).toBe(true);
    expect(as(2, () => home.overview({ date }))).toEqual(view);
  });
});
