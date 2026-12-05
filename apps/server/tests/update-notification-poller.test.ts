import { afterEach, describe, expect, it, vi } from "vitest";
import { startUpdateNotificationPoller } from "../src/services/update-notification-poller.js";

afterEach(() => vi.useRealTimers());

describe("update notification poller", () => {
  it("checks immediately, repeats on the interval, and stops cleanly", async () => {
    vi.useFakeTimers();
    const check = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();
    const poller = startUpdateNotificationPoller(check, onError);

    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(check).toHaveBeenCalledTimes(2);

    poller.stop();
    await vi.advanceTimersByTimeAsync(12 * 60 * 60 * 1000);
    expect(check).toHaveBeenCalledTimes(2);
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports a failed check without stopping later retries", async () => {
    vi.useFakeTimers();
    const failure = new Error("offline");
    const check = vi
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue(undefined);
    const onError = vi.fn();
    startUpdateNotificationPoller(check, onError);

    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure));
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(check).toHaveBeenCalledTimes(2);
  });
});
