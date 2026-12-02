import {
  describe,
  openTestDatabase,
  createApp,
} from "./mysql-legacy-helper.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "../src/db/database.js";
import type { FastifyInstance } from "fastify";
import type { Note, NoteConvertResult } from "@superpm/shared";

import { DailyTaskService } from "../src/services/daily-tasks.js";
import { NoteService } from "../src/services/notes.js";
import { authedInject } from "./auth-helper.js";

const fixedNow = () => new Date("2026-10-26T02:00:00.000Z");

describe("note service", () => {
  let directory: string;
  let db: Database.Database;
  let dailyTasks: DailyTaskService;
  let service: NoteService;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-notes-"));
    db = await openTestDatabase(join(directory, "test.sqlite"));

    dailyTasks = new DailyTaskService(db, { now: fixedNow });
    service = new NoteService(db, dailyTasks, { now: fixedNow });
  });

  afterEach(async () => {
    await db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function create(overrides: Record<string, unknown> = {}) {
    return service.create({
      title: "周会灵感",
      content: "把每日任务和工作小结串起来",
      type: "inspiration",
      ...overrides,
    });
  }

  it("creates notes with defaults and lists pinned notes first", async () => {
    const first = await create();
    expect(first).toMatchObject({
      title: "周会灵感",
      color: "yellow",
      isPinned: false,
      isArchived: false,
      convertedTaskId: null,
      convertedTask: null,
    });
    const second = await create({ title: "", content: "" });
    expect(second.title).toBe("");
    await service.update(first.id, { isPinned: true });
    expect((await service.list({})).map((note) => note.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect(await service.list({ archived: true })).toEqual([]);
  });

  it("updates content, type, color and keeps pin and archive independent", async () => {
    const note = await create();
    const updated = await service.update(note.id, {
      content: "新的正文",
      type: "work_memo",
      color: "blue",
    });
    expect(updated).toMatchObject({
      content: "新的正文",
      type: "work_memo",
      color: "blue",
      isPinned: false,
      isArchived: false,
    });
    const archived = await service.update(note.id, {
      isPinned: true,
      isArchived: true,
    });
    expect(archived.isArchived).toBe(true);
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.isPinned).toBe(true);
    expect(await service.list({})).toEqual([]);
    expect(
      (await service.list({ archived: true })).map((item) => item.id),
    ).toEqual([note.id]);
    const restored = await service.update(note.id, { isArchived: false });
    expect(restored.isArchived).toBe(false);
    expect(restored.archivedAt).toBeNull();
    expect(await service.list({ archived: true })).toEqual([]);
  });

  it("removes notes and reports missing ids", async () => {
    const note = await create();
    await service.remove(note.id);
    expect(await service.list({})).toEqual([]);
    await expect(() => service.get(note.id)).rejects.toThrowError("便签不存在");
    await expect(() => service.remove(note.id)).rejects.toThrowError(
      "便签不存在",
    );
  });

  it("converts to a daily task and is idempotent while the task exists", async () => {
    const note = await create({
      title: "  整理会议结论  ",
      content: "同步到每日任务",
    });
    const first = await service.convert(note.id);
    expect(first.created).toBe(true);
    expect(first.task).toMatchObject({
      title: "整理会议结论",
      planDate: "2026-10-26",
    });
    expect(first.note.convertedTask).toMatchObject({
      id: first.task.id,
      title: "整理会议结论",
      planDate: "2026-10-26",
      exists: true,
    });
    const tasks = (await dailyTasks.day("2026-10-26")).tasks;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      title: "整理会议结论",
      description: "同步到每日任务",
      estimatedMinutes: 30,
    });

    const second = await service.convert(note.id);
    expect(second.created).toBe(false);
    expect(second.task.id).toBe(first.task.id);
    expect((await dailyTasks.day("2026-10-26")).tasks).toHaveLength(1);
  });

  it("falls back to the first content line and truncates long descriptions", async () => {
    const note = await create({
      title: "   ",
      content: `\n\n第一行内容\n${"长".repeat(5000)}`,
    });
    const result = await service.convert(note.id);
    expect(result.task.title).toBe("第一行内容");
    const task = (await dailyTasks.day(result.task.planDate)).tasks[0];
    expect(task.description).toHaveLength(4000);
    const empty = await create({ title: "", content: "" });
    expect((await service.convert(empty.id)).task.title).toBe("便签任务");
  });

  it("allows reconverting after the target task is deleted", async () => {
    const note = await create();
    const first = await service.convert(note.id);
    await dailyTasks.remove(first.task.id);
    expect((await service.get(note.id)).convertedTaskId).toBeNull();
    const again = await service.convert(note.id);
    expect(again.created).toBe(true);
    expect(again.task.id).not.toBe(first.task.id);
    expect((await dailyTasks.day("2026-10-26")).tasks).toHaveLength(1);
  });

  it("does not mark the note converted when task creation fails", async () => {
    const failing = {
      create: () => {
        throw new Error("任务创建失败");
      },
    } as unknown as DailyTaskService;
    const failingService = new NoteService(db, failing, { now: fixedNow });
    const note = await failingService.create({ title: "失败用例" });
    await expect(() => failingService.convert(note.id)).rejects.toThrowError(
      "任务创建失败",
    );
    expect((await failingService.get(note.id)).convertedTaskId).toBeNull();
  });
});

describe("notes HTTP API", () => {
  let app: FastifyInstance;
  let directory: string;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-notes-api-"));
    app = await createApp({
      databasePath: join(directory, "test.sqlite"),
      workspacePath: join(directory, "workspace"),
      logger: false,
      serveWeb: false,
    });
    await authedInject(app);
  });

  afterEach(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("requires a session", async () => {
    const bare = await createApp({
      databasePath: join(directory, "bare.sqlite"),
      workspacePath: join(directory, "bare-workspace"),
      logger: false,
      serveWeb: false,
    });
    try {
      expect((await bare.inject("/api/notes")).statusCode).toBe(401);
      expect(
        (
          await bare.inject({
            method: "POST",
            url: "/api/notes",
            payload: { content: "未登录" },
          })
        ).statusCode,
      ).toBe(401);
    } finally {
      await bare.close();
    }
  });

  it("supports CRUD, archive filtering and conversion", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/notes",
      payload: {
        title: "E2E 便签",
        content: "正文内容",
        type: "work_memo",
        color: "pink",
      },
    });
    expect(created.statusCode).toBe(201);
    const note = created.json<Note>();
    expect(note).toMatchObject({
      title: "E2E 便签",
      type: "work_memo",
      color: "pink",
    });

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/notes/${note.id}`,
      payload: { content: "更新正文", isPinned: true },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json<Note>()).toMatchObject({
      content: "更新正文",
      isPinned: true,
    });

    const converted = await app.inject({
      method: "POST",
      url: `/api/notes/${note.id}/convert`,
    });
    expect(converted.statusCode).toBe(200);
    const result = converted.json<NoteConvertResult>();
    expect(result.created).toBe(true);
    expect(result.note.convertedTask?.id).toBe(result.task.id);

    const again = await app.inject({
      method: "POST",
      url: `/api/notes/${note.id}/convert`,
    });
    expect(again.json<NoteConvertResult>().created).toBe(false);
    expect(again.json<NoteConvertResult>().task.id).toBe(result.task.id);

    const archived = await app.inject({
      method: "PATCH",
      url: `/api/notes/${note.id}`,
      payload: { isArchived: true },
    });
    expect(archived.statusCode).toBe(200);
    expect((await app.inject("/api/notes")).json<Note[]>()).toEqual([]);
    expect(
      (await app.inject("/api/notes?archived=true")).json<Note[]>(),
    ).toHaveLength(1);

    const removed = await app.inject({
      method: "DELETE",
      url: `/api/notes/${note.id}`,
    });
    expect(removed.statusCode).toBe(204);
    expect(
      (await app.inject("/api/notes?archived=true")).json<Note[]>(),
    ).toEqual([]);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/notes/${note.id}`,
          payload: { title: "不存在" },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("validates empty updates and invalid enum values", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/notes",
      payload: { title: "校验" },
    });
    const note = created.json<Note>();
    const empty = await app.inject({
      method: "PATCH",
      url: `/api/notes/${note.id}`,
      payload: {},
    });
    expect(empty.statusCode).toBe(400);
    const invalid = await app.inject({
      method: "POST",
      url: "/api/notes",
      payload: { color: "neon" },
    });
    expect(invalid.statusCode).toBe(400);
  });
});
