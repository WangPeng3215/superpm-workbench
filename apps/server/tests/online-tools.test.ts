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
import type { OnlineTool } from "@superpm/shared";

import { OnlineToolService } from "../src/services/online-tools.js";
import { authedInject } from "./auth-helper.js";

describe("online tool service", () => {
  let directory: string;
  let db: Database.Database;
  let service: OnlineToolService;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-tools-"));
    db = await openTestDatabase(join(directory, "test.sqlite"));

    service = new OnlineToolService(db);
  });

  afterEach(async () => {
    await db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function create(overrides: Record<string, unknown> = {}) {
    return service.create({
      name: "draw.io",
      url: "https://app.diagrams.net",
      category: "diagram",
      ...overrides,
    });
  }

  it("creates tools with defaults and appends sort order", async () => {
    const first = await create();
    expect(first).toMatchObject({
      name: "draw.io",
      icon: null,
      description: "",
      enabled: true,
      isFavorite: false,
      sortOrder: 0,
    });
    const second = await create({ name: "Xmind", category: "mindmap" });
    expect(second.sortOrder).toBe(1);
  });

  it("keeps enabled and favorite independent", async () => {
    const tool = await create({ isFavorite: true });
    expect((await service.favorites()).map((item) => item.id)).toEqual([
      tool.id,
    ]);
    await service.update(tool.id, { enabled: false });
    expect(await service.favorites()).toEqual([]);
    // 停用后仍保留收藏标记，便于恢复
    expect((await service.get(tool.id)).isFavorite).toBe(true);
    await service.update(tool.id, { enabled: true, isFavorite: false });
    expect(await service.favorites()).toEqual([]);
    expect(await service.list()).toHaveLength(1);
  });

  it("only accepts http and https urls", async () => {
    for (const [index, url] of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///C:/Windows/System32/calc.exe",
      "ftp://example.com",
      "not a url",
    ].entries())
      await expect(() =>
        create({ name: `危险地址 ${index}`, url }),
      ).rejects.toThrowError();
  });

  it("rejects duplicate names", async () => {
    await create();
    await expect(() =>
      create({ url: "https://example.com" }),
    ).rejects.toThrowError("工具名称已存在");
    const other = await create({ name: "Figma" });
    await expect(() =>
      service.update(other.id, { name: "draw.io" }),
    ).rejects.toThrowError("工具名称已存在");
  });

  it("reorders only favorite tools and validates ids", async () => {
    const a = await create({ name: "A", isFavorite: true });
    const b = await create({ name: "B", isFavorite: true });
    const plain = await create({ name: "C" });
    await service.reorder({ ids: [b.id, a.id] });
    expect((await service.favorites()).map((item) => item.id)).toEqual([
      b.id,
      a.id,
    ]);
    await expect(() =>
      service.reorder({ ids: [a.id, a.id] }),
    ).rejects.toThrowError();
    await expect(() =>
      service.reorder({ ids: [plain.id] }),
    ).rejects.toThrowError("只能调整快捷工具箱中工具的排序");
    await expect(() => service.reorder({ ids: [9999] })).rejects.toThrowError(
      "工具不存在",
    );
  });

  it("removes tools and reports missing ids", async () => {
    const tool = await create();
    await service.remove(tool.id);
    expect(await service.list()).toEqual([]);
    await expect(() => service.get(tool.id)).rejects.toThrowError("工具不存在");
    await expect(() => service.remove(tool.id)).rejects.toThrowError(
      "工具不存在",
    );
  });
});

describe("online tools HTTP API", () => {
  let app: FastifyInstance;
  let directory: string;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-tools-api-"));
    app = await createApp({
      databasePath: join(directory, "test.sqlite"),
      workspacePath: join(directory, "workspace"),
      logger: false,
      serveWeb: false,
    });
  });

  afterEach(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("requires a session", async () => {
    expect((await app.inject("/api/online-tools")).statusCode).toBe(401);
    expect((await app.inject("/api/online-tools/favorites")).statusCode).toBe(
      401,
    );
  });

  it("supports CRUD, favorites and ordering", async () => {
    await authedInject(app);
    const created = await app.inject({
      method: "POST",
      url: "/api/online-tools",
      payload: {
        name: "ProcessOn",
        url: "https://www.processon.com",
        category: "diagram",
        description: "在线绘图",
        isFavorite: true,
      },
    });
    expect(created.statusCode).toBe(201);
    const tool = created.json<OnlineTool>();
    expect(tool.isFavorite).toBe(true);

    const list = await app.inject("/api/online-tools");
    expect(list.json<OnlineTool[]>()).toHaveLength(1);
    const favorites = await app.inject("/api/online-tools/favorites");
    expect(favorites.json<OnlineTool[]>()[0].id).toBe(tool.id);

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/online-tools/${tool.id}`,
      payload: { enabled: false, icon: "diagram" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json<OnlineTool>()).toMatchObject({
      enabled: false,
      icon: "diagram",
    });
    // 停用后不再出现在快捷弹窗数据源
    expect(
      (await app.inject("/api/online-tools/favorites")).json<OnlineTool[]>(),
    ).toEqual([]);

    const order = await app.inject({
      method: "PATCH",
      url: "/api/online-tools/order",
      payload: { ids: [tool.id] },
    });
    expect(order.statusCode).toBe(200);

    const removed = await app.inject({
      method: "DELETE",
      url: `/api/online-tools/${tool.id}`,
    });
    expect(removed.statusCode).toBe(204);
    expect(
      (await app.inject("/api/online-tools")).json<OnlineTool[]>(),
    ).toEqual([]);
  });

  it("rejects unsafe urls and duplicate names with readable errors", async () => {
    await authedInject(app);
    const unsafe = await app.inject({
      method: "POST",
      url: "/api/online-tools",
      payload: {
        name: "危险工具",
        url: "javascript:alert(1)",
        category: "other",
      },
    });
    expect(unsafe.statusCode).toBe(400);
    expect(unsafe.body).toContain("http");

    await app.inject({
      method: "POST",
      url: "/api/online-tools",
      payload: {
        name: "重复名称",
        url: "https://example.com",
        category: "other",
      },
    });
    const duplicate = await app.inject({
      method: "POST",
      url: "/api/online-tools",
      payload: {
        name: "重复名称",
        url: "https://example.org",
        category: "other",
      },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.body).toContain("工具名称已存在");
  });
});
