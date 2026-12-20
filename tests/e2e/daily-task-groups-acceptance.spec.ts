import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// REQ-0048 acceptance supplement. All data belongs to scripts/e2e-server.ts's
// disposable SQLite/workspace on 127.0.0.1:3012. No application module is patched.
type Clock = { date: string; time: string };
type Task = {
  id: number;
  title: string;
  sortOrder: number;
  timeEntries: unknown[];
};
type Day = { date: string; tasks: Task[]; stats: Record<string, number> };
const PASSWORD = "acceptance-secret123";
let originalClock: Clock;
let clock: Clock;
let username: string;

function shifted(date: string, days: number) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
async function setClock(
  request: APIRequestContext,
  date: string,
  time: string,
) {
  expect(
    (await request.post("/__test/clock", { data: { date, time } })).ok(),
  ).toBeTruthy();
}
async function createTask(
  request: APIRequestContext,
  title: string,
  options: { date?: string; complete?: boolean; order?: number } = {},
) {
  const response = await request.post("/api/daily-tasks", {
    data: {
      title,
      planDate: options.date ?? clock.date,
      estimatedMinutes: 60,
      ...(options.order === undefined ? {} : { sortOrder: options.order }),
    },
  });
  expect(response.status()).toBe(201);
  const task = (await response.json()) as Task;
  if (options.complete)
    expect(
      (
        await request.patch(`/api/daily-tasks/${task.id}`, {
          data: { status: "completed" },
        })
      ).ok(),
    ).toBeTruthy();
  return task;
}
async function day(request: APIRequestContext) {
  const response = await request.get(`/api/daily-tasks?date=${clock.date}`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as Day;
}
async function calendar(request: APIRequestContext) {
  const response = await request.get(
    `/api/daily-tasks/calendar?month=${clock.date.slice(0, 7)}`,
  );
  expect(response.ok()).toBeTruthy();
  return response.json();
}
function copyButton(
  page: Page,
  group: "completed" | "incomplete" = "completed",
) {
  return page.getByRole("button", {
    name: group === "completed" ? "复制已完成" : "复制未完成",
    exact: true,
  });
}
async function clipboard(page: Page) {
  return (await page.evaluate(() => navigator.clipboard.readText())).replace(
    /\r\n/g,
    "\n",
  );
}
async function sentinel(page: Page) {
  const text = "REQ-0048 acceptance retained clipboard";
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  return text;
}
async function openTasks(page: Page) {
  await page.goto("/tasks");
  await expect(page.locator(".daily-page")).toBeVisible();
  await expect(copyButton(page)).toBeEnabled();
}
async function copyAndExpect(
  page: Page,
  text: string,
  group: "completed" | "incomplete" = "completed",
) {
  await copyButton(page, group).click();
  await expect(page.locator(".summary-group-feedback")).toHaveText(
    `已复制 ${clock.date} ${group === "completed" ? "已完成" : "未完成"}`,
  );
  await expect.poll(() => clipboard(page)).toBe(text);
}
async function holdGeneration(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { held: false, done: false, calls: 0 };
  await page.route("**/api/daily-tasks/summary-group?**", async (route) => {
    state.calls += 1;
    if (state.calls !== 1) return route.continue();
    const response = await route.fetch();
    state.held = true;
    await gate;
    try {
      await route.fulfill({ response });
    } catch {
      /* genuine invalidation may abort */
    }
    state.done = true;
  });
  return { state, release };
}
async function loginUi(page: Page) {
  await page.locator("input[autocomplete='username']").fill(username);
  await page.locator("input[autocomplete='current-password']").fill(PASSWORD);
  await page.getByRole("button", { name: "立即登录", exact: true }).click();
}

test.beforeEach(async ({ page, context }, testInfo) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const response = await page.request.get("/__test/clock");
  expect(response.ok()).toBeTruthy();
  originalClock = (await response.json()) as Clock;
  clock = { date: shifted(originalClock.date, -90), time: "10:00" };
  await setClock(page.request, clock.date, clock.time);
  username = `accept_${Date.now().toString(36)}_${testInfo.testId.slice(-5)}`;
  const registered = await page.request.post("/api/auth/register", {
    data: { username, password: PASSWORD, displayName: username },
  });
  expect(registered.status()).toBe(201);
});
test.afterEach(async ({ page }) => {
  await setClock(page.request, originalClock.date, originalClock.time);
});

test("AC51 分组后真实拖拽保留全部计划ID、筛选、月历及实际统计", async ({
  page,
}) => {
  const a = await createTask(page.request, "计划A已完成", {
    complete: true,
    order: 0,
  });
  const b = await createTask(page.request, "计划B待办", { order: 1 });
  const c = await createTask(page.request, "计划C待办", { order: 2 });
  const cross = await createTask(page.request, "计划外今日实计", {
    date: shifted(clock.date, -1),
  });
  expect(
    (await page.request.post(`/api/daily-tasks/${cross.id}/start`)).ok(),
  ).toBeTruthy();
  await setClock(page.request, clock.date, "10:30");
  expect(
    (await page.request.post(`/api/daily-tasks/${cross.id}/stop`)).ok(),
  ).toBeTruthy();
  const beforeDay = await day(page.request);
  const beforeCalendar = await calendar(page.request);
  expect(beforeDay.tasks.map((task) => task.id)).toEqual([a.id, b.id, c.id]);
  expect(beforeDay.stats.actualSeconds).toBe(1800);
  await openTasks(page);
  await page.locator(".status-filter .el-select__wrapper").click();
  await page
    .locator(".el-select-dropdown__item:visible")
    .filter({ hasText: "待开始 · 2" })
    .click();
  await expect(page.locator(".task-card")).toHaveCount(2);
  await copyAndExpect(
    page,
    `${clock.date} 已完成\n1. 计划A已完成（1h，预设）\n2. 计划外今日实计（0.5h）`,
  );
  expect(await day(page.request)).toEqual(beforeDay);
  expect(await calendar(page.request)).toEqual(beforeCalendar);
  await expect(page.locator(".task-count")).toHaveText("2 / 3 项");
  const orderRequest = page.waitForRequest(
    (request) =>
      request.url().endsWith("/api/daily-tasks/order") &&
      request.method() === "PATCH",
  );
  const orderResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/daily-tasks/order") &&
      response.request().method() === "PATCH",
  );
  await page
    .locator(".task-card")
    .filter({ hasText: c.title })
    .getByRole("button", { name: "拖动调整顺序" })
    .dragTo(page.locator(".task-card").filter({ hasText: b.title }));
  expect((await orderResponse).status()).toBe(200);
  expect((await orderRequest).postDataJSON()).toEqual({
    date: clock.date,
    ids: [a.id, c.id, b.id],
  });
  const afterDay = await day(page.request);
  expect(afterDay.tasks.map((task) => task.id)).toEqual([a.id, c.id, b.id]);
  expect(afterDay.tasks.some((task) => task.id === cross.id)).toBe(false);
  expect(afterDay.stats).toEqual(beforeDay.stats);
  expect(
    afterDay.tasks
      .map((task) => ({ id: task.id, entries: task.timeEntries }))
      .sort((x, y) => x.id - y.id),
  ).toEqual(
    beforeDay.tasks
      .map((task) => ({ id: task.id, entries: task.timeEntries }))
      .sort((x, y) => x.id - y.id),
  );
  expect(await calendar(page.request)).toEqual(beforeCalendar);
  await expect(page.locator(".task-card").first()).toContainText(c.title);
  await copyAndExpect(
    page,
    `${clock.date} 未完成\n1. 计划C待办\n2. 计划B待办`,
    "incomplete",
  );
  await page.screenshot({
    path: "runtime/skill/sop/req-0048/acceptance-browser-ac51-drag.png",
    fullPage: true,
    animations: "disabled",
  });
});

test("AC34 生成中真实路由卸载再返回丢弃迟到结果并重新校验", async ({
  page,
}) => {
  const task = await createTask(page.request, "离页前旧标题", {
    complete: true,
  });
  await openTasks(page);
  const retained = await sentinel(page);
  await page.evaluate(() => {
    (window as any).__acceptanceOldDaily =
      document.querySelector(".daily-page");
  });
  let meRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/auth/me") meRequests += 1;
  });
  const held = await holdGeneration(page);
  try {
    await copyButton(page).click();
    await expect.poll(() => held.state.held).toBe(true);
    await page.locator("a[href='/home']").first().click();
    await expect(page).toHaveURL(/\/home$/);
    expect(
      await page.evaluate(
        () => (window as any).__acceptanceOldDaily.isConnected,
      ),
    ).toBe(false);
    held.release();
    await expect.poll(() => held.state.done).toBe(true);
    expect(await clipboard(page)).toBe(retained);
    await expect(
      page.locator(".el-message").filter({ hasText: /已复制|复制失败/ }),
    ).toHaveCount(0);
    expect(
      (
        await page.request.patch(`/api/daily-tasks/${task.id}`, {
          data: { title: "回页后新标题" },
        })
      ).ok(),
    ).toBeTruthy();
    const beforeReturn = meRequests;
    await page.locator("a[href='/tasks']").first().click();
    await expect(copyButton(page)).toBeEnabled();
    expect(meRequests).toBeGreaterThan(beforeReturn);
    expect(
      await page.evaluate(
        () =>
          (window as any).__acceptanceOldDaily ===
          document.querySelector(".daily-page"),
      ),
    ).toBe(false);
    await expect(page.locator(".task-card")).toContainText("回页后新标题");
    await expect(page.locator(".summary-group-feedback")).not.toContainText(
      "已复制",
    );
    await copyAndExpect(
      page,
      `${clock.date} 已完成\n1. 回页后新标题（1h，预设）`,
    );
  } finally {
    held.release();
  }
});

test("AC33 跨日活动前往入口在原生写入pending期间真实锁定并恢复", async ({
  page,
}) => {
  const previous = shifted(clock.date, -1);
  const active = await createTask(page.request, "跨日活动任务", {
    date: previous,
  });
  await createTask(page.request, "今日预设完成", { complete: true });
  expect(
    (await page.request.post(`/api/daily-tasks/${active.id}/start`)).ok(),
  ).toBeTruthy();
  await page.clock.install({ time: new Date(clock.date + "T10:00:00+08:00") });
  await openTasks(page);
  const go = page.getByRole("button", {
    name: `前往 ${previous}`,
    exact: true,
  });
  await expect(go).toBeEnabled();
  const retained = await sentinel(page);
  await page.evaluate(() => {
    const nativeWrite = navigator.clipboard.writeText.bind(navigator.clipboard);
    const state = { calls: 0, settle: () => {} };
    (window as any).__acceptanceClipboard = state;
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: (text: string) =>
        new Promise<void>((resolve, reject) => {
          state.calls += 1;
          state.settle = () => {
            nativeWrite(text).then(resolve, reject);
          };
        }),
    });
  });
  await copyButton(page).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).__acceptanceClipboard.calls),
    )
    .toBe(1);
  await expect(go).toBeDisabled();
  const bounds = await go.boundingBox();
  expect(bounds).not.toBeNull();
  await page.mouse.click(
    bounds!.x + bounds!.width / 2,
    bounds!.y + bounds!.height / 2,
  );
  await expect(page.locator(".summary-card")).toContainText(clock.date);
  expect(await clipboard(page)).toBe(retained);
  await page.screenshot({
    path: "runtime/skill/sop/req-0048/acceptance-browser-ac33-cross-date-locked.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => (window as any).__acceptanceClipboard.settle());
  await expect(page.locator(".summary-group-feedback")).toHaveText(
    `已复制 ${clock.date} 已完成`,
  );
  expect(await clipboard(page)).toBe(
    `${clock.date} 已完成\n1. 今日预设完成（1h，预设）`,
  );
  await expect(go).toBeEnabled();
  await go.click();
  await expect(page.locator(".summary-card")).toContainText(previous);
  await expect(page.locator(".task-card")).toContainText(active.title);
});

test("AC44 真实注销使在途生成写前返回401并经登录回到每日任务", async ({
  page,
}) => {
  await createTask(page.request, "真实会话恢复事项", { complete: true });
  await openTasks(page);
  const retained = await sentinel(page);
  const held = await holdGeneration(page);
  try {
    await copyButton(page).click();
    await expect.poll(() => held.state.held).toBe(true);
    const logout = await page.request.post("/api/auth/logout");
    expect(logout.status()).toBe(200);
    expect((await page.request.get("/api/auth/me")).status()).toBe(401);
    await expect(page.locator(".user-trigger strong")).toHaveText(username);
    const validation = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/me" &&
        response.status() === 401,
    );
    held.release();
    await validation;
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === "/login" &&
        url.searchParams.get("redirect") === "/tasks",
    );
    expect(await clipboard(page)).toBe(retained);
    await expect(page.locator("body")).not.toContainText("已复制");
    await page.screenshot({
      path: "runtime/skill/sop/req-0048/acceptance-browser-ac44-login-redirect.png",
      fullPage: true,
      animations: "disabled",
    });
    await loginUi(page);
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(copyButton(page)).toBeEnabled();
    await expect(page.locator(".summary-group-feedback")).not.toContainText(
      "已复制",
    );
    expect(await clipboard(page)).toBe(retained);
    await copyAndExpect(
      page,
      `${clock.date} 已完成\n1. 真实会话恢复事项（1h，预设）`,
    );
  } finally {
    held.release();
  }
});

test("AC44 真实退出登录UI后受保护路由登录恢复可重新复制", async ({ page }) => {
  await createTask(page.request, "退出后重新生成", { complete: true });
  await openTasks(page);
  const retained = await sentinel(page);
  await page.locator(".user-trigger").click();
  await page
    .locator(".el-dropdown-menu__item:visible")
    .getByText("退出登录", { exact: true })
    .click();
  const logoutResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/auth/logout",
  );
  await page.getByRole("button", { name: "退出", exact: true }).click();
  expect((await logoutResponse).status()).toBe(200);
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);
  await page.goto("/tasks");
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/login" &&
      url.searchParams.get("redirect") === "/tasks",
  );
  await loginUi(page);
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(copyButton(page)).toBeEnabled();
  expect(await clipboard(page)).toBe(retained);
  await copyAndExpect(
    page,
    `${clock.date} 已完成\n1. 退出后重新生成（1h，预设）`,
  );
});

for (const width of [375, 680, 900]) {
  test(`AC40 ${width}px真实前后日、今日、月历与月份导航可操作`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await createTask(page.request, "窄屏日期操作验收", { complete: true });
    await openTasks(page);
    await page.getByRole("button", { name: "前一天", exact: true }).click();
    await expect(page.locator(".summary-card")).toContainText(
      shifted(clock.date, -1),
    );
    await page.getByRole("button", { name: "后一天", exact: true }).click();
    await expect(page.locator(".summary-card")).toContainText(clock.date);
    const target = shifted(clock.date, -2);
    await page
      .getByRole("button", { name: `${target} 0 项任务`, exact: true })
      .click();
    await expect(page.locator(".summary-card")).toContainText(target);
    await page.getByRole("button", { name: "今天", exact: true }).click();
    await expect(page.locator(".summary-card")).toContainText(clock.date);
    const monthLabel = await page.locator(".calendar-head strong").innerText();
    await page.getByRole("button", { name: "上个月", exact: true }).click();
    await expect(page.locator(".calendar-head strong")).not.toHaveText(
      monthLabel,
    );
    await page.getByRole("button", { name: "下个月", exact: true }).click();
    await expect(page.locator(".calendar-head strong")).toHaveText(monthLabel);
    await expect(page.locator(".summary-card")).toContainText(clock.date);
    await copyAndExpect(
      page,
      `${clock.date} 已完成\n1. 窄屏日期操作验收（1h，预设）`,
    );
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `runtime/skill/sop/req-0048/acceptance-browser-ac40-date-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
  });
}

test("AC34 真实标签切换隐藏恢复丢弃生成结果（不注入visibility）", async ({
  page,
  context,
}, testInfo) => {
  const task = await createTask(page.request, "隐藏前旧标题", {
    complete: true,
  });
  await openTasks(page);
  const retained = await sentinel(page);
  await page.evaluate(() => {
    (window as any).__acceptanceVisibility = [
      { hidden: document.hidden, state: document.visibilityState },
    ];
    document.addEventListener("visibilitychange", () => {
      (window as any).__acceptanceVisibility.push({
        hidden: document.hidden,
        state: document.visibilityState,
      });
    });
  });
  const held = await holdGeneration(page);
  const other = await context.newPage();
  let windowSession:
    Awaited<ReturnType<typeof context.newCDPSession>> | undefined;
  let minimizedWindow: number | undefined;
  try {
    await other.goto("/home");
    await page.bringToFront();
    await copyButton(page).click();
    await expect.poll(() => held.state.held).toBe(true);
    await other.bringToFront();
    await other.waitForTimeout(250);
    let hidden = await page.evaluate(() => document.hidden);
    // Environment-only headed supplement: operate the actual Chromium window,
    // never overwrite document.hidden or synthesize a visibilitychange event.
    if (!hidden && testInfo.project.use.headless === false) {
      windowSession = await context.newCDPSession(page);
      const window = await windowSession.send("Browser.getWindowForTarget");
      minimizedWindow = window.windowId;
      await windowSession.send("Browser.setWindowBounds", {
        windowId: minimizedWindow,
        bounds: { windowState: "minimized" },
      });
      await other.waitForTimeout(500);
      hidden = await page.evaluate(() => document.hidden);
      console.log(
        "Native window minimize probe: " +
          JSON.stringify({
            windowId: minimizedWindow,
            bounds: await windowSession.send("Browser.getWindowBounds", {
              windowId: minimizedWindow,
            }),
            hidden,
            events: await page.evaluate(
              () => (window as any).__acceptanceVisibility,
            ),
          }),
      );
    }
    await testInfo.attach("native-visibility-after-tab-switch", {
      body: JSON.stringify(
        await page.evaluate(() => (window as any).__acceptanceVisibility),
        null,
        2,
      ),
      contentType: "application/json",
    });
    test.skip(
      !hidden,
      "This Chromium mode does not expose native tab/window hiding; no visibility event or state was injected.",
    );
    held.release();
    await expect.poll(() => held.state.done).toBe(true);
    expect(await page.evaluate(() => document.visibilityState)).toBe("hidden");
    expect(
      (
        await page.request.patch(`/api/daily-tasks/${task.id}`, {
          data: { title: "真实标签恢复新标题" },
        })
      ).ok(),
    ).toBeTruthy();
    if (windowSession && minimizedWindow !== undefined) {
      await windowSession.send("Browser.setWindowBounds", {
        windowId: minimizedWindow,
        bounds: { windowState: "normal" },
      });
    }
    await page.bringToFront();
    await expect
      .poll(() => page.evaluate(() => document.visibilityState))
      .toBe("visible");
    await expect(copyButton(page)).toBeEnabled();
    await expect(page.locator(".task-card")).toContainText(
      "真实标签恢复新标题",
    );
    await expect(page.locator(".summary-group-feedback")).not.toContainText(
      "已复制",
    );
    expect(await clipboard(page)).toBe(retained);
    await copyAndExpect(
      page,
      `${clock.date} 已完成\n1. 真实标签恢复新标题（1h，预设）`,
    );
    await testInfo.attach("native-visibility-complete", {
      body: JSON.stringify(
        await page.evaluate(() => (window as any).__acceptanceVisibility),
        null,
        2,
      ),
      contentType: "application/json",
    });
  } finally {
    held.release();
    if (windowSession && minimizedWindow !== undefined) {
      await windowSession.send("Browser.setWindowBounds", {
        windowId: minimizedWindow,
        bounds: { windowState: "normal" },
      });
      await windowSession.detach();
    }
    await other.close();
  }
});
