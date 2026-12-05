import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchNotifications,
  fetchNotificationUnreadCount,
  markAllNotificationsRead,
  markNotificationRead,
} from "../src/api/notifications";

afterEach(() => vi.unstubAllGlobals());

describe("通知 API", () => {
  it("读取通知列表与当前账号未读数", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      return new Response(
        JSON.stringify(
          path.endsWith("unread-count")
            ? { unreadCount: 2 }
            : { items: [], unreadCount: 2 },
        ),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetch);

    expect(await fetchNotifications()).toEqual({ items: [], unreadCount: 2 });
    expect(await fetchNotificationUnreadCount()).toEqual({ unreadCount: 2 });
    expect(fetch.mock.calls.map(([input]) => String(input))).toEqual([
      "/api/notifications",
      "/api/notifications/unread-count",
    ]);
  });

  it("标记单条和全部通知已读", async () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal("window", { dispatchEvent });
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ unreadCount: 0 }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetch);

    expect(await markNotificationRead(7)).toEqual({ unreadCount: 0 });
    expect(await markAllNotificationsRead()).toEqual({ unreadCount: 0 });
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual([
      "PATCH",
      "POST",
    ]);
    expect(fetch.mock.calls.map(([input]) => String(input))).toEqual([
      "/api/notifications/7/read",
      "/api/notifications/read-all",
    ]);
    expect(dispatchEvent).toHaveBeenCalledTimes(2);
  });
});
