import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { createApp } from "../src/app.js";
import { zonedDateTime } from "../src/services/business-time.js";

const DATE = "2026-12-11";

describe("daily summary group HTTP API", () => {
  let directory: string;
  let app: FastifyInstance;
  let db: Database.Database;
  const cookieOf = (response: LightMyRequestResponse) =>
    response.cookies.map((item) => `${item.name}=${item.value}`).join("; ");
  const get = (cookie: string, query = `date=${DATE}&group=completed`) =>
    app.inject({
      url: `/api/daily-tasks/summary-group?${query}`,
      headers: { cookie },
    });
  const as = (
    cookie: string,
    method: "GET" | "POST" | "PATCH",
    url: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie },
      ...(payload ? { payload } : {}),
    });
  async function register(username: string) {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username, password: "secret123" },
    });
    expect(response.statusCode).toBe(201);
    return { cookie: cookieOf(response), id: response.json().id as number };
  }
  async function create(cookie: string, title: string, date = DATE) {
    const response = await as(cookie, "POST", "/api/daily-tasks", {
      title,
      planDate: date,
      estimatedMinutes: 90,
    });
    expect(response.statusCode).toBe(201);
    return response.json().id as number;
  }
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-group-api-"));
    const databasePath = join(directory, "test.sqlite");
    app = await createApp({
      databasePath,
      workspacePath: join(directory, "workspace"),
      logger: false,
      serveWeb: false,
      dailyTaskNow: () => zonedDateTime(DATE, "12:00:00"),
    });
    db = new Database(databasePath);
  });
  afterEach(async () => {
    await app.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("requires an authenticated session", async () => {
    expect(
      (
        await app.inject(
          `/api/daily-tasks/summary-group?date=${DATE}&group=completed`,
        )
      ).statusCode,
    ).toBe(401);
  });
  it("returns date, group, server actor, task count and group text with no legacy contract changes", async () => {
    const alice = await register("groupalice");
    const id = await create(alice.cookie, "HTTP完成");
    await as(alice.cookie, "PATCH", `/api/daily-tasks/${id}`, {
      status: "completed",
    });
    const me = await as(alice.cookie, "GET", "/api/auth/me");
    const response = await get(alice.cookie);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      date: DATE,
      group: "completed",
      actorUserId: me.json().id,
      taskCount: 1,
      text: `${DATE} 已完成\n1. HTTP完成（1.5h，预设）`,
    });
    expect(
      (await get(alice.cookie, `date=${DATE}&group=incomplete`)).json(),
    ).toEqual({
      date: DATE,
      group: "incomplete",
      actorUserId: me.json().id,
      taskCount: 0,
      text: "",
    });
    const legacy = (
      await as(
        alice.cookie,
        "GET",
        `/api/daily-tasks/summary-text?date=${DATE}`,
      )
    ).json();
    expect(Object.keys(legacy).sort()).toEqual(["date", "text"]);
    expect(legacy.text).toContain("HTTP完成（0.0 小时）");
  });
  it.each([
    "",
    `date=${DATE}`,
    "group=completed",
    "date=2026-02-30&group=completed",
    `date=${DATE}&group=unknown`,
    `date=${DATE}&group=completed&owner=2`,
    `date=${DATE}&group=completed&userId=2`,
    `date=${DATE}&group=completed&actorUserId=2`,
    `date=${DATE}&group=completed&status=pending`,
  ])("rejects invalid or extra query parameters: %s", async (query) => {
    const alice = await register("groupalice");
    const response = await get(alice.cookie, query);
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json().error.code).toBe("VALIDATION_ERROR");
  });
  it("preserves ordinary ownership and administrator global visibility while binding actor to the session", async () => {
    const alice = await register("groupalice");
    const bob = await register("groupbob");
    for (const [user, title] of [
      [alice, "甲私有"],
      [bob, "乙私有"],
    ] as const) {
      const id = await create(user.cookie, title);
      await as(user.cookie, "PATCH", `/api/daily-tasks/${id}`, {
        status: "completed",
      });
    }
    expect((await get(alice.cookie)).json().text).toBe(
      `${DATE} 已完成\n1. 甲私有（1.5h，预设）`,
    );
    expect((await get(bob.cookie)).json().text).toBe(
      `${DATE} 已完成\n1. 乙私有（1.5h，预设）`,
    );
    const admin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: "admin123" },
    });
    const cookie = cookieOf(admin);
    const actor = (await as(cookie, "GET", "/api/auth/me")).json().id;
    const result = (await get(cookie)).json();
    expect(result).toMatchObject({ actorUserId: actor, taskCount: 2 });
    expect(result.text).toContain("甲私有");
    expect(result.text).toContain("乙私有");
  });
  it("maps inconsistent required data to a whole-group 409 domain error", async () => {
    const alice = await register("groupalice");
    const id = await create(alice.cookie, "错误数据");
    db.prepare(
      "UPDATE daily_tasks SET status='completed',title='   ' WHERE id=?",
    ).run(id);
    const response = await get(alice.cookie);
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error.code).toBe("DAILY_SUMMARY_DATA_INVALID");
    expect(response.json().text).toBeUndefined();
  });
});
