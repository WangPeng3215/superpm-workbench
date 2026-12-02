import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, InjectOptions } from "fastify";
import { createApp } from "../src/app.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";

describe.skipIf(!mysqlTestEnabled)(
  "server MySQL integration boundaries",
  () => {
    vi.setConfig({ testTimeout: 60000, hookTimeout: 30000 });
    let app: FastifyInstance | undefined;
    let root: string | undefined;
    afterEach(async () => {
      await app?.close();
      if (root) rmSync(root, { recursive: true, force: true });
      vi.unstubAllEnvs();
    });
    it("isolates administrator content, revokes sessions, and serializes commands", async () => {
      vi.stubEnv("SUPERPM_MODE", "server");
      vi.stubEnv("SUPERPM_ADMIN_PASSWORD", "Server-Pass-2026");
      root = mkdtempSync(join(tmpdir(), "superpm-server-runtime-"));
      app = await createApp({
        database: await createMysqlTestDatabase(),
        workspacePath: join(root, "workspace"),
        databasePath: join(root, "unused.sqlite"),
        logger: false,
      });
      const call = (
        cookie: string,
        method: InjectOptions["method"],
        url: string,
        payload?: object,
        key?: string,
      ) =>
        app!.inject({
          method,
          url,
          headers: { cookie, ...(key ? { "idempotency-key": key } : {}) },
          ...(payload ? { payload } : {}),
        });
      const login = async (username: string, password: string) => {
        const r = await app!.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: { username, password },
        });
        expect(r.statusCode, r.body).toBe(200);
        return r.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
      };
      const admin = await login("admin", "Server-Pass-2026");
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/auth/register",
            payload: { username: "stranger", password: "secret123" },
          })
        ).statusCode,
      ).toBe(403);
      const member = await call(admin, "POST", "/api/team/users", {
        username: "member_one",
        displayName: "成员",
        password: "initial-secret",
      });
      expect(member.statusCode, member.body).toBe(201);
      const initial = await login("member_one", "initial-secret");
      expect((await call(initial, "GET", "/api/notes")).json()).toMatchObject({
        error: { code: "PASSWORD_CHANGE_REQUIRED" },
      });
      expect(
        (
          await call(initial, "POST", "/api/auth/change-password", {
            oldPassword: "initial-secret",
            newPassword: "member-secret",
          })
        ).statusCode,
      ).toBe(200);
      expect((await call(initial, "GET", "/api/auth/me")).statusCode).toBe(401);
      const cookie = await login("member_one", "member-secret");
      expect((await call(cookie, "GET", "/api/team/users")).statusCode).toBe(
        403,
      );
      const note = await call(cookie, "POST", "/api/notes", {
        title: "个人%_!便签",
        content: "私人内容",
      });
      expect(note.statusCode, note.body).toBe(201);
      expect((await call(admin, "GET", "/api/notes")).json()).toEqual([]);
      expect(
        (
          await call(admin, "PATCH", `/api/notes/${note.json().id}`, {
            title: "越权修改",
          })
        ).statusCode,
      ).toBe(404);
      const req = await call(cookie, "POST", "/api/requirements", {
        name: "个人需求",
        proposedAt: "2026-11-21",
      });
      expect(req.statusCode, req.body).toBe(201);
      expect(
        (await call(admin, "GET", `/api/requirements/${req.json().id}`))
          .statusCode,
      ).toBe(404);
      const projects = await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          call(cookie, "POST", "/api/projects", { name: `并发项目${i}` }),
        ),
      );
      for (const p of projects) expect(p.statusCode, p.body).toBe(201);
      expect(
        new Set(projects.map((p) => p.json().project.projectNo)).size,
      ).toBe(4);
      const project = projects[0].json().project;
      expect(
        (await call(admin, "GET", `/api/projects/${project.id}`)).statusCode,
      ).toBe(404);
      expect((await call(admin, "GET", "/api/projects")).json().total).toBe(0);
      const writes = await Promise.all(
        ["甲", "乙"].map((name) =>
          call(cookie, "PATCH", `/api/projects/${project.id}`, {
            name,
            expectedVersion: project.version,
          }),
        ),
      );
      expect(writes.map((r) => r.statusCode).sort()).toEqual([200, 409]);
      const replays = await Promise.all(
        [1, 2].map(() =>
          call(
            cookie,
            "POST",
            "/api/projects",
            { name: "幂等项目" },
            "runtime-project-create",
          ),
        ),
      );
      expect(replays.map((r) => r.statusCode)).toEqual([201, 201]);
      expect(replays[0].json().project.id).toBe(replays[1].json().project.id);
      expect((await call(admin, "POST", "/api/update/check")).statusCode).toBe(
        409,
      );
      expect((await call(cookie, "POST", "/api/update/check")).statusCode).toBe(
        403,
      );
      const system = await call(admin, "GET", "/api/system");
      expect(system.json()).toMatchObject({
        serverMode: true,
        databaseEngine: "mysql",
        dataRootEditable: false,
        systemOpenAvailable: false,
        databasePath: "",
        workspacePath: "",
      });
      expect((await call(cookie, "POST", "/api/auth/logout")).statusCode).toBe(
        200,
      );
      expect((await call(cookie, "GET", "/api/auth/me")).statusCode).toBe(401);
    });
  },
);
