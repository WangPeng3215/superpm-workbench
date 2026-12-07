import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";
import { authedInject } from "./auth-helper.js";

describe("Markdown todo entry HTTP API", () => {
  let directory: string;
  let app: FastifyInstance;
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-todo-entries-api-"));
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

  it("supports create/list/detail/versioned update/delete for independent Markdown entries", async () => {
    const initial = await app.inject("/api/todo");
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual([]);
    const content = "- [ ] 跟进 [需求](/requirements/123)\n" + "文".repeat(600);
    const created = await app.inject({
      method: "POST",
      url: "/api/todo",
      payload: { content },
    });
    expect(created.statusCode).toBe(201);
    const entry = created.json();
    expect(entry).toMatchObject({ content, version: 1, isCompleted: false });
    const listed = await app.inject(
      "/api/todo?q=" + encodeURIComponent("需求"),
    );
    expect(listed.json()).toHaveLength(1);
    expect(listed.json()[0]).toMatchObject({
      id: entry.id,
      preview: content.slice(0, 500),
    });
    expect(listed.json()[0]).not.toHaveProperty("content");
    expect((await app.inject("/api/todo/" + entry.id)).json()).toEqual(entry);
    const updated = await app.inject({
      method: "PATCH",
      url: "/api/todo/" + entry.id,
      payload: { expectedVersion: 1, content: "最新正文", isCompleted: true },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({
      content: "最新正文",
      isCompleted: true,
      version: 2,
    });
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/todo/" + entry.id,
          payload: { expectedVersion: 1, content: "旧稿" },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await app.inject({ method: "DELETE", url: "/api/todo/" + entry.id }))
        .statusCode,
    ).toBe(204);
    expect((await app.inject("/api/todo/" + entry.id)).statusCode).toBe(404);
  });

  it("rejects invalid ids and strict create/update/query contracts", async () => {
    for (const payload of [
      { content: "" },
      { content: " \n" },
      { content: "多".repeat(100001) },
      { content: "正文", userId: 42 },
    ])
      expect(
        (await app.inject({ method: "POST", url: "/api/todo", payload }))
          .statusCode,
      ).toBe(400);
    const created = await app.inject({
      method: "POST",
      url: "/api/todo",
      payload: { content: "正文" },
    });
    const entry = created.json();
    for (const payload of [
      { expectedVersion: 1 },
      { content: "缺版本" },
      { content: "正文", expectedVersion: 0 },
      { isCompleted: true, expectedVersion: 1, userId: 42 },
    ])
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: "/api/todo/" + entry.id,
            payload,
          })
        ).statusCode,
      ).toBe(400);
    for (const url of [
      "/api/todo/0",
      "/api/todo/1.5",
      "/api/todo?unexpected=1",
      "/api/todo?q=" + "x".repeat(201),
    ])
      expect((await app.inject(url)).statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/todo",
          payload: { content: "旧整篇接口", expectedVersion: 0 },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("requires authentication", async () => {
    const bare = await createApp({
      databasePath: join(directory, "bare.sqlite"),
      workspacePath: join(directory, "bare-workspace"),
      logger: false,
      serveWeb: false,
    });
    try {
      expect((await bare.inject("/api/todo")).statusCode).toBe(401);
      expect(
        (
          await bare.inject({
            method: "POST",
            url: "/api/todo",
            payload: { content: "正文" },
          })
        ).statusCode,
      ).toBe(401);
      expect((await bare.inject("/api/todo/1")).statusCode).toBe(401);
    } finally {
      await bare.close();
    }
  });
});
