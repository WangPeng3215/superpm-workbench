export const UPDATE_NOTIFICATION_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function startUpdateNotificationPoller(
  check: () => Promise<unknown>,
  onError: (error: unknown) => void,
  intervalMs = UPDATE_NOTIFICATION_INTERVAL_MS,
): { stop: () => void } {
  const run = async () => {
    try {
      await check();
    } catch (error) {
      onError(error);
    }
  };

  const timer = setInterval(() => void run(), intervalMs);
  timer.unref?.();
  void run();

  return { stop: () => clearInterval(timer) };
}
