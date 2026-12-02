import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { runAsUser } from "../src/db/scope.js";
import type { SqlDatabase } from "../src/db/database.js";
import { DomainError } from "../src/services/domain-error.js";
import { TeamManagementService } from "../src/services/team-management.js";
import { registerTeamRoutes } from "../src/routes/team.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";

describe.skipIf(!mysqlTestEnabled)("team HTTP routes on real MySQL", () => {
  let db: SqlDatabase;
  let app: FastifyInstance;
  let adminId: number;
  let memberId: number;
  beforeAll(async () => {
    db = await createMysqlTestDatabase();
    for (const [username, isAdmin] of [
      ["admin", 1],
      ["member", 0],
    ] as const) {
      const result = await db
        .prepare(
          "INSERT INTO users(username,display_name,password_hash,password_salt,is_admin,status,created_at,updated_at) VALUES (?,?,'unused','unused',?,'active',?,?)",
        )
        .run(
          username,
          username,
          isAdmin,
          new Date().toISOString(),
          new Date().toISOString(),
        );
      if (isAdmin) adminId = result.lastInsertRowid;
      else memberId = result.lastInsertRowid;
    }
    const service = new TeamManagementService(db);
    await service.initialize();
    app = Fastify({ logger: false });
    // Authentication itself is tested separately. This fixture provides a trusted identity,
    // while the real service still rereads account status and role on every request.
    app.addHook("onRequest", (request, _reply, done) => {
      const userId = Number(request.headers["x-test-user"]);
      if (!userId) return done();
      runAsUser({ userId, isAdmin: userId === adminId }, done);
    });
    app.setErrorHandler((error, _request, reply) => {
      if (error instanceof DomainError)
        return reply.status(error.status).send({
          error: {
            code: error.code,
            message: error.message,
            details: error.details,
          },
        });
      if (error instanceof ZodError)
        return reply
          .status(400)
          .send({ error: { code: "VALIDATION_ERROR", message: "请求无效" } });
      return reply.status(500).send({
        error: {
          code: "INTERNAL",
          message: error instanceof Error ? error.message : "请求失败",
        },
      });
    });
    registerTeamRoutes(app, service);
    await app.ready();
  }, 30000);
  afterAll(async () => {
    if (app) await app.close();
    if (db) await db.close();
  });
  const as = (userId: number) => ({ "x-test-user": String(userId) });

  it("requires an authenticated account and enforces service-level administrator access", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/api/team/users" })).statusCode,
    ).toBe(401);
    const denied = await app.inject({
      method: "GET",
      url: "/api/team/users",
      headers: as(memberId),
    });
    expect(denied.statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/team/permissions",
          headers: as(memberId),
        })
      ).json(),
    ).toMatchObject({
      userId: memberId,
      management: { canManageUsers: false },
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/team/users/${adminId}/permissions`,
          headers: as(memberId),
        })
      ).statusCode,
    ).toBe(403);
  });
  it("creates accounts without returning a cookie and rejects unversioned mutations", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/team/users",
      headers: as(adminId),
      payload: {
        username: "created",
        displayName: "新同事",
        password: "secret123",
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(response.json()).toMatchObject({
      username: "created",
      teamRole: "member",
    });
    expect(response.body).not.toMatch(/secret123|passwordHash|token/);
    const failed = await app.inject({
      method: "POST",
      url: `/api/team/users/${response.json().id}/status`,
      headers: as(adminId),
      payload: { status: "disabled", reason: "冻结" },
    });
    expect(failed.statusCode).toBe(428);
    const strict = await app.inject({
      method: "POST",
      url: "/api/team/users",
      headers: as(adminId),
      payload: { username: "elevated", password: "secret123", isAdmin: true },
    });
    expect(strict.statusCode).toBe(400);
  });
  it("serves built-in roles, paginated users and auditable account actions", async () => {
    const directory = await app.inject({
      method: "GET",
      url: "/api/team/roles",
      headers: as(memberId),
    });
    expect(
      directory.json().items.map((role: { id: string }) => role.id),
    ).toEqual(
      expect.arrayContaining([
        "system_admin",
        "team_admin",
        "member",
        "owner",
        "viewer",
      ]),
    );
    const team = await app.inject({
      method: "GET",
      url: "/api/team",
      headers: as(adminId),
    });
    const saved = await app.inject({
      method: "PATCH",
      url: "/api/team",
      headers: as(adminId),
      payload: { name: "本机团队", expectedVersion: team.json().version },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().name).toBe("本机团队");
    const users = await app.inject({
      method: "GET",
      url: "/api/team/users?page=1&pageSize=1",
      headers: as(adminId),
    });
    expect(users.json().items).toHaveLength(1);
    expect(users.json()).toMatchObject({ page: 1, pageSize: 1 });
    const audit = await app.inject({
      method: "GET",
      url: "/api/team/audit?action=team_updated",
      headers: as(adminId),
    });
    expect(audit.json().items[0]).toMatchObject({
      action: "team_updated",
      actorUserId: adminId,
    });
  });
});
