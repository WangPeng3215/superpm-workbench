import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import Database from "better-sqlite3";
import { migrate } from "../src/db/migrate.js";
import { AuthService } from "../src/services/auth.js";
import { NotificationService } from "../src/services/notifications.js";
import { registerNotificationRoutes } from "../src/routes/notifications.js";

declare module "fastify" {
  interface FastifyRequest {
    authUserId?: number;
  }
}

let app: FastifyInstance | undefined;
let db: Database.Database | undefined;

afterEach(async () => {
  if (app) await app.close();
  app = undefined;
  db?.close();
  db = undefined;
});

function setup() {
  db = new Database(":memory:");
  migrate(db);
  const auth = new AuthService(db);
  auth.ensureSeed();
  const userOne = auth.getUser(1);
  const userTwo = auth.register({
    username: "reader2",
    displayName: "Reader Two",
    password: "secret123",
  }).user;
  const service = new NotificationService(db);
  let authenticatedUserId: number | undefined;
  app = Fastify();
  app.addHook("onRequest", (request, _reply, done) => {
    request.authUserId = authenticatedUserId;
    done();
  });
  registerNotificationRoutes(app, service);
  return {
    service,
    userOne,
    userTwo,
    setUser: (id?: number) => {
      authenticatedUserId = id;
    },
    app,
  };
}

describe("notification routes", () => {
  it("requires an authenticated account", async () => {
    const { app } = setup();
    const response = await app.inject("/api/notifications");
    expect(response.statusCode).toBe(401);
  });

  it("returns shared notifications with account-specific unread state", async () => {
    const { app, service, userOne, userTwo, setUser } = setup();
    const notification = service.recordUpdate({
      channel: "stable",
      version: "1.3.1",
      releasedAt: "2026-12-05T08:00:00.000Z",
      notes: "Release notes",
    });

    setUser(userOne.id);
    const list = await app.inject("/api/notifications");
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({
      unreadCount: 1,
      items: [{ id: notification.id, readAt: null }],
    });
    expect(
      (await app.inject("/api/notifications/unread-count")).json(),
    ).toEqual({ unreadCount: 1 });

    const marked = await app.inject({
      method: "PATCH",
      url: "/api/notifications/" + notification.id + "/read",
    });
    expect(marked.statusCode).toBe(200);
    expect(marked.json()).toEqual({ unreadCount: 0 });

    setUser(userTwo.id);
    expect(
      (await app.inject("/api/notifications/unread-count")).json(),
    ).toEqual({ unreadCount: 1 });
  });

  it("marks all notifications read for only the current user", async () => {
    const { app, service, userOne, userTwo, setUser } = setup();
    service.recordUpdate({
      channel: "stable",
      version: "1.3.1",
      releasedAt: "2026-12-05T08:00:00.000Z",
      notes: "One",
    });
    service.recordUpdate({
      channel: "stable",
      version: "1.3.2",
      releasedAt: "2026-12-05T09:00:00.000Z",
      notes: "Two",
    });
    setUser(userOne.id);

    const response = await app.inject({
      method: "POST",
      url: "/api/notifications/read-all",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ unreadCount: 0 });

    setUser(userTwo.id);
    expect(
      (await app.inject("/api/notifications/unread-count")).json(),
    ).toEqual({ unreadCount: 2 });
  });
});
