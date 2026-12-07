import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";
import { authedInject } from "./auth-helper.js";

describe("unified personal item HTTP API", () => {
  let directory: string;
  let app: FastifyInstance;
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-personal-items-api-"));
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

  it("lists one collection and creates distinct note/todo identities with complete Markdown", async () => {
    const initial = await app.inject("/api/personal-items");
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual([]);
    const content = "  # 一整条 Markdown\n" + "文".repeat(700);
    for (const kind of ["note", "todo"]) {
      const created = await app.inject({
        method: "POST",
        url: "/api/personal-items",
        payload: { kind, content },
      });
      expect(created.statusCode).toBe(201);
      const item = created.json();
      expect(item).toMatchObject({
        kind,
        content,
        title: "",
        status: kind === "todo" ? "in_progress" : null,
        version: 1,
      });
      const url = `/api/personal-items/${kind}/${item.id}`;
      expect((await app.inject(url)).json()).toEqual(item);
    }
    const rows = (await app.inject("/api/personal-items")).json();
    expect(rows).toHaveLength(2);
    expect(rows.map((row: { kind: string }) => row.kind).sort()).toEqual([
      "note",
      "todo",
    ]);
    for (const row of rows) {
      expect(row.preview).toBe(content.slice(0, 500));
      expect(row).not.toHaveProperty("content");
    }
  });

  it("updates todo status, rejects note status, and physically deletes either source", async () => {
    for (const kind of ["note", "todo"]) {
      const item = (
        await app.inject({
          method: "POST",
          url: "/api/personal-items",
          payload: { kind, content: `${kind}正文` },
        })
      ).json();
      const url = `/api/personal-items/${kind}/${item.id}`;
      const statusUpdate = await app.inject({
        method: "PATCH",
        url,
        payload: { expectedVersion: 1, status: "completed" },
      });
      expect(statusUpdate.statusCode).toBe(kind === "todo" ? 200 : 400);
      if (kind === "todo")
        expect(statusUpdate.json()).toMatchObject({
          status: "completed",
          version: 2,
        });
      const updated = await app.inject({
        method: "PATCH",
        url,
        payload: {
          expectedVersion: kind === "todo" ? 2 : 1,
          content: "最新正文",
        },
      });
      expect(updated.statusCode).toBe(200);
      expect(
        (
          await app.inject({
            method: "PATCH",
            url,
            payload: { expectedVersion: 1, content: "旧稿" },
          })
        ).statusCode,
      ).toBe(409);
      expect((await app.inject({ method: "DELETE", url })).statusCode).toBe(
        204,
      );
      expect((await app.inject(url)).statusCode).toBe(404);
      if (kind === "note")
        expect((await app.inject("/api/notes?archived=true")).json()).toEqual(
          [],
        );
      else
        expect((await app.inject(`/api/todo/${item.id}`)).statusCode).toBe(404);
    }
    expect((await app.inject("/api/personal-items")).json()).toEqual([]);
  });

  it("rejects malformed route parameters, unsupported states, empty input and unknown ownership fields", async () => {
    for (const payload of [
      { kind: "other", content: "正文" },
      { kind: "note", content: " " },
      { kind: "todo", content: "x".repeat(100001) },
      { kind: "note", content: "正文", userId: 22 },
    ])
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/personal-items",
            payload,
          })
        ).statusCode,
      ).toBe(400);
    for (const url of [
      "/api/personal-items/other/1",
      "/api/personal-items/note/0",
      "/api/personal-items/todo/1.5",
      "/api/personal-items?unknown=1",
      "/api/personal-items?q=" + "x".repeat(201),
    ])
      expect((await app.inject(url)).statusCode).toBe(400);
    const item = (
      await app.inject({
        method: "POST",
        url: "/api/personal-items",
        payload: { kind: "todo", content: "正文" },
      })
    ).json();
    for (const payload of [
      { expectedVersion: 1 },
      { expectedVersion: 0, content: "正文" },
      { expectedVersion: 1, status: "pending" },
      { expectedVersion: 1, status: null },
      { expectedVersion: 1, content: "正文", kind: "note" },
    ])
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: `/api/personal-items/todo/${item.id}`,
            payload,
          })
        ).statusCode,
      ).toBe(400);
  });

  it("requires authentication", async () => {
    const bare = await createApp({
      databasePath: join(directory, "bare.sqlite"),
      workspacePath: join(directory, "bare-workspace"),
      logger: false,
      serveWeb: false,
    });
    try {
      for (const url of ["/api/personal-items", "/api/personal-items/note/1"])
        expect((await bare.inject(url)).statusCode).toBe(401);
      expect(
        (
          await bare.inject({
            method: "POST",
            url: "/api/personal-items",
            payload: { kind: "note", content: "正文" },
          })
        ).statusCode,
      ).toBe(401);
    } finally {
      await bare.close();
    }
  });

  it("keeps the original notes API and conversion on the same versioned row", async () => {
    const note = (
      await app.inject({
        method: "POST",
        url: "/api/notes",
        payload: { title: "旧便签标题", content: "旧正文" },
      })
    ).json();
    const url = `/api/personal-items/note/${note.id}`;
    expect((await app.inject(url)).json()).toMatchObject({
      title: "旧便签标题",
      content: "旧正文",
      version: 1,
    });
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/notes/${note.id}`,
          payload: { content: "旧API修改" },
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject(url)).json()).toMatchObject({
      content: "旧API修改",
      version: 2,
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/notes/${note.id}/convert`,
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject(url)).json()).toMatchObject({
      content: "旧API修改",
      version: 3,
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/notes/${note.id}/convert`,
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject(url)).json()).toMatchObject({ version: 3 });
    expect(
      (await app.inject({ method: "DELETE", url: `/api/notes/${note.id}` }))
        .statusCode,
    ).toBe(204);
    expect((await app.inject(url)).statusCode).toBe(404);
  });
});
