import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { migrate } from "../src/db/migrate.js";
import { AuthService } from "../src/services/auth.js";
import { NotificationService } from "../src/services/notifications.js";

const databases: Database.Database[] = [];
function setup() {
  const db = new Database(":memory:");
  databases.push(db);
  migrate(db);
  const auth = new AuthService(db);
  auth.ensureSeed();
  const userOne = auth.getUser(1);
  const userTwo = auth.register({
    username: "reader2",
    displayName: "Reader Two",
    password: "secret123",
  }).user;
  return { db, service: new NotificationService(db), userOne, userTwo };
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("notification service", () => {
  it("deduplicates update notifications by channel and version", () => {
    const { service, userOne } = setup();
    service.recordUpdate({
      channel: "stable",
      version: "1.3.1",
      releasedAt: "2026-12-05T08:00:00.000Z",
      notes: "Initial notes",
    });
    service.recordUpdate({
      channel: "stable",
      version: "1.3.1",
      releasedAt: "2026-12-05T08:00:00.000Z",
      notes: "Updated notes",
    });

    const result = service.list(userOne.id);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      channel: "stable",
      version: "1.3.1",
      notes: "Updated notes",
      readAt: null,
    });
    expect(result.unreadCount).toBe(1);
  });

  it("keeps read state independent for each account", () => {
    const { service, userOne, userTwo } = setup();
    const notification = service.recordUpdate({
      channel: "stable",
      version: "1.3.1",
      releasedAt: "2026-12-05T08:00:00.000Z",
      notes: "Notes",
    });

    service.markRead(userOne.id, notification.id);

    expect(service.unreadCount(userOne.id)).toBe(0);
    expect(service.unreadCount(userTwo.id)).toBe(1);
    expect(service.list(userTwo.id).items[0]?.readAt).toBeNull();
  });

  it("marks all notifications read only for the selected account", () => {
    const { service, userOne, userTwo } = setup();
    service.recordUpdate({
      channel: "stable",
      version: "1.3.1",
      releasedAt: "2026-12-05T08:00:00.000Z",
      notes: "Notes",
    });
    service.recordUpdate({
      channel: "stable",
      version: "1.3.2",
      releasedAt: "2026-12-05T09:00:00.000Z",
      notes: "More notes",
    });

    const result = service.markAllRead(userOne.id);

    expect(result.unreadCount).toBe(0);
    expect(service.unreadCount(userTwo.id)).toBe(2);
  });

  it("rejects marking an unknown notification as read", () => {
    const { service, userOne } = setup();
    expect(() => service.markRead(userOne.id, 99)).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });
});
