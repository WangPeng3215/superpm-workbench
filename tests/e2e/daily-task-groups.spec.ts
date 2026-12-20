import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

type Group = "completed" | "incomplete";
type Clock = { date: string; time: string };
type Task = { id: number; title: string };
type GroupSummary = {
  date: string;
  group: Group;
  actorUserId: number;
  taskCount: number;
  text: string;
};

const PASSWORD = "groups-secret123";
test.use({ timezoneId: "America/Los_Angeles" });
let clock: Clock;
let originalClock: Clock;
let actorId: number;
let username: string;

function shifted(date: string, days: number) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function copyButton(page: Page, group: Group) {
  return page.getByRole("button", {
    name: group === "completed" ? "复制已完成" : "复制未完成",
    exact: true,
  });
}

function feedback(page: Page) {
  return page.locator(".summary-group-feedback");
}

async function setClock(
  request: APIRequestContext,
  date: string,
  time: string,
) {
  const response = await request.post("/__test/clock", {
    data: { date, time },
  });
  expect(response.ok()).toBeTruthy();
}

async function createTask(
  request: APIRequestContext,
  title: string,
  options: {
    date?: string;
    estimate?: number;
    complete?: boolean;
    order?: number;
  } = {},
) {
  const response = await request.post("/api/daily-tasks", {
    data: {
      title,
      planDate: options.date ?? clock.date,
      estimatedMinutes: options.estimate ?? 60,
      ...(options.order === undefined ? {} : { sortOrder: options.order }),
    },
  });
  expect(response.status()).toBe(201);
  const task = (await response.json()) as Task;
  if (options.complete) {
    const completed = await request.patch(`/api/daily-tasks/${task.id}`, {
      data: { status: "completed" },
    });
    expect(completed.ok()).toBeTruthy();
  }
  return task;
}

async function recordTime(
  request: APIRequestContext,
  task: Task,
  date: string,
  start: string,
  end: string,
  seconds?: number,
) {
  await setClock(request, date, start);
  expect(
    (await request.post(`/api/daily-tasks/${task.id}/start`)).ok(),
  ).toBeTruthy();
  await setClock(request, date, end);
  expect(
    (await request.post(`/api/daily-tasks/${task.id}/stop`)).ok(),
  ).toBeTruthy();
  if (seconds !== undefined) {
    const entriesResponse = await request.get(
      `/api/daily-tasks/${task.id}/time-entries`,
    );
    expect(entriesResponse.ok()).toBeTruthy();
    const entries = (await entriesResponse.json()) as {
      id: number;
      startedAt: string;
    }[];
    const entry = entries[0];
    const correction = await request.patch(
      `/api/daily-time-entries/${entry.id}`,
      {
        data: {
          startedAt: entry.startedAt,
          endedAt: new Date(
            new Date(entry.startedAt).getTime() + seconds * 1000,
          ).toISOString(),
          reason: "REQ-0048 隔离浏览器验收样例",
        },
      },
    );
    expect(correction.ok()).toBeTruthy();
  }
}

async function openTasks(page: Page) {
  await page.goto("/tasks");
  await expect(page.locator(".daily-page")).toBeVisible();
  await expect(copyButton(page, "completed")).toBeEnabled();
  await expect(copyButton(page, "incomplete")).toBeEnabled();
}

async function clipboard(page: Page) {
  return (await page.evaluate(() => navigator.clipboard.readText())).replace(
    /\r\n/g,
    "\n",
  );
}

async function putClipboard(page: Page, value = "REQ-0048 保留的剪贴板") {
  await page.evaluate((text) => navigator.clipboard.writeText(text), value);
  return value;
}

async function copyAndExpect(page: Page, group: Group, text: string) {
  await copyButton(page, group).click();
  await expect(feedback(page)).toHaveText(
    `已复制 ${text.slice(0, 10)} ${group === "completed" ? "已完成" : "未完成"}`,
  );
  await expect.poll(() => clipboard(page)).toBe(text);
}

async function realGroup(
  request: APIRequestContext,
  date: string,
  group: Group,
) {
  const response = await request.get(
    `/api/daily-tasks/summary-group?date=${date}&group=${group}`,
  );
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as GroupSummary;
}

// Only controlled clipboard failures/pending operations are replaced. Normal paths
// above use Chromium's actual clipboard; the fallback wrapper calls real execCommand.
async function controlClipboard(
  page: Page,
  mode: "reject" | "pending",
  failFallback = false,
) {
  await page.evaluate(
    ({ mode, failFallback }) => {
      const nativeWrite = navigator.clipboard.writeText.bind(
        navigator.clipboard,
      );
      const nativeExec = document.execCommand.bind(document);
      const state = {
        writeCalls: [] as string[],
        execCalls: 0,
        execResults: [] as boolean[],
        settle: (_success: boolean) => {},
      };
      (window as any).__groupClipboard = state;
      Object.defineProperty(navigator.clipboard, "writeText", {
        configurable: true,
        value: (text: string) => {
          state.writeCalls.push(text);
          if (mode === "reject")
            return Promise.reject(
              new DOMException("Controlled rejection", "NotAllowedError"),
            );
          return new Promise<void>((resolve, reject) => {
            state.settle = (success: boolean) => {
              if (success) nativeWrite(text).then(resolve, reject);
              else
                reject(
                  new DOMException(
                    "Controlled late rejection",
                    "NotAllowedError",
                  ),
                );
            };
          });
        },
      });
      document.execCommand = (
        command: string,
        showUi?: boolean,
        value?: string,
      ) => {
        if (command !== "copy") return nativeExec(command, showUi, value);
        state.execCalls += 1;
        const result = failFallback
          ? false
          : nativeExec(command, showUi, value);
        state.execResults.push(result);
        return result;
      };
    },
    { mode, failFallback },
  );
}

async function clipboardState(page: Page) {
  return page.evaluate(() => {
    const state = (window as any).__groupClipboard;
    return {
      writeCalls: state.writeCalls as string[],
      execCalls: state.execCalls as number,
      execResults: state.execResults as boolean[],
    };
  });
}

async function hiddenScopeCharacters(page: Page) {
  return page.locator(".summary-scope").evaluate((element) => {
    const hidden: string[] = [];
    const floatingToolbox = document
      .querySelector(".toolbox-fab")
      ?.getBoundingClientRect();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const content = node.textContent ?? "";
      for (let index = 0; index < content.length; index += 1) {
        if (!content[index].trim()) continue;
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const rect = range.getBoundingClientRect();
        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;
        if (rect.width === 0 || y < 0 || y >= innerHeight) continue;
        const top = document.elementFromPoint(x, y);
        // A translucent edge/shadow can obscure text even when hit testing
        // passes through it. Keep the text clear of the visible floating tool.
        const overlapsToolbox =
          floatingToolbox &&
          rect.right > floatingToolbox.left - 4 &&
          rect.left < floatingToolbox.right + 4 &&
          rect.bottom > floatingToolbox.top - 4 &&
          rect.top < floatingToolbox.bottom + 4;
        if (!top || !element.contains(top) || overlapsToolbox)
          hidden.push(content[index]);
      }
    }
    return hidden;
  });
}

test.beforeEach(async ({ page, context }, testInfo) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const clockResponse = await page.request.get("/__test/clock");
  expect(clockResponse.ok()).toBeTruthy();
  originalClock = (await clockResponse.json()) as Clock;
  // Admin's existing suite sees all owners. A distinct business date keeps these
  // synthetic entries out of its real-day counts and work-time statistics.
  clock = { date: shifted(originalClock.date, -60), time: "10:00" };
  await setClock(page.request, clock.date, "10:00");
  username = `groups_${Date.now().toString(36)}_${testInfo.testId.slice(-5)}`;
  const response = await page.request.post("/api/auth/register", {
    data: { username, password: PASSWORD, displayName: username },
  });
  expect(response.status()).toBe(201);
  actorId = ((await response.json()) as { id: number }).id;
});

test.afterEach(async ({ page }) => {
  await setClock(page.request, originalClock.date, originalClock.time);
});

test("分组复制：真实已完成预设、实际与跨计划日任务，未完成仅名称", async ({
  page,
}) => {
  const preset = await createTask(page.request, "整理\n验收材料", {
    estimate: 90,
    complete: true,
    order: 0,
  });
  const actual = await createTask(page.request, "接口联调", { order: 1 });
  const cross = await createTask(page.request, "复核昨日交接", {
    date: shifted(clock.date, -1),
  });
  await createTask(page.request, "跟进依赖", { estimate: 240, order: 2 });
  await recordTime(page.request, actual, clock.date, "10:00", "11:00");
  await recordTime(page.request, cross, clock.date, "11:00", "11:30");
  const before = await (
    await page.request.get(`/api/daily-tasks?date=${clock.date}`)
  ).json();
  await openTasks(page);
  await expect(page.locator(".summary-card")).toContainText(clock.date);
  await expect(page.locator(".summary-card")).toContainText(
    "不受列表状态筛选影响",
  );
  await expect(
    page.locator(".task-card").filter({ hasText: cross.title }),
  ).toHaveCount(0);
  await copyAndExpect(
    page,
    "completed",
    `${clock.date} 已完成\n1. 整理 验收材料（1.5h，预设）\n2. 接口联调（1h）\n3. 复核昨日交接（0.5h）`,
  );
  await copyAndExpect(page, "incomplete", `${clock.date} 未完成\n1. 跟进依赖`);
  const after = await (
    await page.request.get(`/api/daily-tasks?date=${clock.date}`)
  ).json();
  expect(after.stats.actualSeconds).toBe(before.stats.actualSeconds);
  expect(after.stats.actualSeconds).toBe(5400);
  expect(
    after.tasks.find((task: Task) => task.id === preset.id).timeEntries,
  ).toEqual([]);
  expect(after).toEqual(before);
});

test("分组复制：状态筛选不改变两组真实内容", async ({ page }) => {
  await createTask(page.request, "已完成事项", { complete: true });
  await createTask(page.request, "待办事项");
  await openTasks(page);
  await page.locator(".status-filter .el-select__wrapper").click();
  await page
    .locator(".el-select-dropdown__item:visible")
    .filter({ hasText: "已完成 · 1" })
    .click();
  await expect(page.locator(".task-card")).toHaveCount(1);
  await copyAndExpect(page, "incomplete", `${clock.date} 未完成\n1. 待办事项`);
  await page.locator(".status-filter .el-select__wrapper").click();
  await page
    .locator(".el-select-dropdown__item:visible")
    .filter({ hasText: "待开始 · 1" })
    .click();
  await copyAndExpect(
    page,
    "completed",
    `${clock.date} 已完成\n1. 已完成事项（1h，预设）`,
  );
  await page.locator(".status-filter .el-select__wrapper").click();
  await page
    .locator(".el-select-dropdown__item:visible")
    .filter({ hasText: "进行中 · 0" })
    .click();
  await expect(
    page.getByText("当前筛选下没有任务", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".task-card")).toHaveCount(0);
  await copyAndExpect(
    page,
    "completed",
    `${clock.date} 已完成\n1. 已完成事项（1h，预设）`,
  );
  await copyAndExpect(page, "incomplete", `${clock.date} 未完成\n1. 待办事项`);
});

test("分组复制：浏览器异时区仍按业务日零点含首不含尾与started_at归日", async ({
  page,
}) => {
  const planDate = shifted(clock.date, -1);
  const included = await createTask(page.request, "业务日零点开始", {
    date: planDate,
  });
  const excluded = await createTask(page.request, "下一业务日零点开始", {
    date: planDate,
  });
  await recordTime(page.request, included, clock.date, "00:00", "00:00");
  await recordTime(
    page.request,
    excluded,
    shifted(clock.date, 1),
    "00:00",
    "00:00",
  );
  await setClock(page.request, clock.date, "10:00");
  await openTasks(page);
  expect(
    await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone),
  ).toBe("America/Los_Angeles");
  expect(
    await page.evaluate((date) => {
      const value = new Date(date + "T00:00:00+08:00");
      return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
    }, clock.date),
  ).toBe(shifted(clock.date, -1));
  await expect(page.locator(".hero-tz")).toContainText("Asia/Shanghai");
  await expect(page.locator(".task-card")).toHaveCount(0);
  await copyAndExpect(
    page,
    "completed",
    `${clock.date} 已完成\n1. 业务日零点开始（0h）`,
  );
  const next = await realGroup(
    page.request,
    shifted(clock.date, 1),
    "completed",
  );
  expect(next.text).toBe(
    `${shifted(clock.date, 1)} 已完成\n1. 下一业务日零点开始（0h）`,
  );
});

test("分组复制：零秒、极短与只有历史计时均保持实际来源", async ({ page }) => {
  const zero = await createTask(page.request, "零秒记录", { estimate: 120 });
  const tiny = await createTask(page.request, "极短计时", { estimate: 180 });
  const historical = await createTask(page.request, "只有昨日工时", {
    estimate: 240,
  });
  await recordTime(
    page.request,
    historical,
    shifted(clock.date, -1),
    "09:00",
    "10:00",
  );
  await recordTime(page.request, zero, clock.date, "10:00", "10:00");
  await recordTime(page.request, tiny, clock.date, "10:00", "10:01", 1);
  await openTasks(page);
  await copyAndExpect(
    page,
    "completed",
    `${clock.date} 已完成\n1. 零秒记录（0h）\n2. 极短计时（<0.01h）\n3. 只有昨日工时（0h）`,
  );
});

test("分组复制：空组保留真实剪贴板，空日期可返回今天", async ({ page }) => {
  await openTasks(page);
  const sentinel = await putClipboard(page);
  await copyButton(page, "completed").click();
  await expect(feedback(page)).toHaveText(`${clock.date} 暂无已完成任务`);
  expect(await clipboard(page)).toBe(sentinel);
  await copyButton(page, "incomplete").click();
  await expect(feedback(page)).toHaveText(`${clock.date} 暂无未完成任务`);
  expect(await clipboard(page)).toBe(sentinel);
  await page.getByRole("button", { name: "前一天", exact: true }).click();
  await expect(page.locator(".summary-card")).toContainText(
    shifted(clock.date, -1),
  );
  await page.getByRole("button", { name: "今天", exact: true }).click();
  await expect(page.locator(".summary-card")).toContainText(clock.date);
});

test("分组复制：服务故障保留剪贴板并允许真实请求重试", async ({ page }) => {
  await createTask(page.request, "可重试事项", { complete: true });
  await openTasks(page);
  const sentinel = await putClipboard(page);
  let calls = 0;
  await page.route("**/api/daily-tasks/summary-group?**", async (route) => {
    calls += 1;
    if (calls === 1) {
      await route.fulfill({
        status: 503,
        json: {
          error: {
            code: "CONTROLLED_E2E_FAILURE",
            message: "private failure details",
          },
        },
      });
    } else await route.continue();
  });
  await copyButton(page, "completed").click();
  await expect(feedback(page)).toHaveText(
    `${clock.date} 已完成生成失败，请重试`,
  );
  await expect(feedback(page)).not.toContainText("private failure details");
  expect(await clipboard(page)).toBe(sentinel);
  await copyAndExpect(
    page,
    "completed",
    `${clock.date} 已完成\n1. 可重试事项（1h，预设）`,
  );
  expect(calls).toBe(2);
});

test("分组复制：生成中切日后忽略旧生成的迟到响应", async ({ page }) => {
  const previous = shifted(clock.date, -1);
  await createTask(page.request, "今天慢响应", { complete: true });
  await createTask(page.request, "昨日正确结果", {
    date: previous,
    complete: true,
  });
  await openTasks(page);
  const sentinel = await putClipboard(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  let done = false;
  await page.route("**/api/daily-tasks/summary-group?**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("date") !== clock.date) return route.continue();
    const response = await route.fetch(); // real authenticated generation, delayed only after the server responds
    held = true;
    await gate;
    try {
      await route.fulfill({ response });
    } catch {
      /* invalidated request may already be aborted */
    }
    done = true;
  });
  try {
    await copyButton(page, "completed").click();
    await expect.poll(() => held).toBe(true);
    await expect(copyButton(page, "incomplete")).toBeDisabled();
    await page.getByRole("button", { name: "前一天", exact: true }).click();
    await expect(page.locator(".summary-card")).toContainText(previous);
    expect(await clipboard(page)).toBe(sentinel);
    await copyAndExpect(
      page,
      "completed",
      `${previous} 已完成\n1. 昨日正确结果（1h，预设）`,
    );
    release();
    await expect.poll(() => done).toBe(true);
    await expect(feedback(page)).toHaveText(`已复制 ${previous} 已完成`);
    expect(await clipboard(page)).toBe(
      `${previous} 已完成\n1. 昨日正确结果（1h，预设）`,
    );
    await expect(copyButton(page, "completed")).toBeEnabled();
  } finally {
    release();
  }
});

test("分组复制：切日加载乱序不会恢复旧日数据或解锁旧上下文", async ({
  page,
}) => {
  const first = shifted(clock.date, -1);
  const second = shifted(clock.date, -2);
  await createTask(page.request, "迟到旧日任务", {
    date: first,
    complete: true,
  });
  await createTask(page.request, "最终所选日任务", {
    date: second,
    complete: true,
  });
  await openTasks(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  let done = false;
  await page.route("**/api/daily-tasks?date=**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("date") !== first)
      return route.continue();
    const response = await route.fetch();
    held = true;
    await gate;
    try {
      await route.fulfill({ response });
    } catch {
      /* request invalidation is allowed */
    }
    done = true;
  });
  try {
    await page.getByRole("button", { name: "前一天", exact: true }).click();
    await expect.poll(() => held).toBe(true);
    await expect(copyButton(page, "completed")).toBeDisabled();
    await page.getByRole("button", { name: new RegExp(`^${second} `) }).click();
    await expect(page.locator(".summary-card")).toContainText(second);
    await copyAndExpect(
      page,
      "completed",
      `${second} 已完成\n1. 最终所选日任务（1h，预设）`,
    );
    release();
    await expect.poll(() => done).toBe(true);
    await expect(page.locator(".summary-card")).toContainText(second);
    await expect(
      page.locator(".task-card").filter({ hasText: "最终所选日任务" }),
    ).toBeVisible();
    await expect(
      page.locator(".task-card").filter({ hasText: "迟到旧日任务" }),
    ).toHaveCount(0);
    await expect(feedback(page)).toHaveText(`已复制 ${second} 已完成`);
  } finally {
    release();
  }
});

test("分组复制：旧全文在途时关闭切日，迟到响应不得覆盖新全文", async ({
  page,
}) => {
  const previous = shifted(clock.date, -1);
  await createTask(page.request, "旧全文中的今天事项", { complete: true });
  await createTask(page.request, "新全文中的昨日事项", {
    date: previous,
    complete: true,
  });
  await openTasks(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  let done = false;
  await page.route("**/api/daily-tasks/summary-text?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("date") !== clock.date)
      return route.continue();
    const response = await route.fetch();
    held = true;
    await gate;
    try {
      await route.fulfill({ response });
    } catch {
      /* obsolete request can be aborted */
    }
    done = true;
  });
  try {
    await page.getByRole("button", { name: "查看全文", exact: true }).click();
    await expect.poll(() => held).toBe(true);
    const dialog = page.getByRole("dialog", { name: "每日工作总结" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "前一天", exact: true }).click();
    await expect(page.locator(".summary-card")).toContainText(previous);
    await page.getByRole("button", { name: "查看全文", exact: true }).click();
    await expect(dialog.locator(".summary-text")).toContainText(
      "新全文中的昨日事项",
    );
    release();
    await expect.poll(() => done).toBe(true);
    await expect(dialog.locator(".summary-text")).toContainText(
      "新全文中的昨日事项",
    );
    await expect(dialog.locator(".summary-text")).not.toContainText(
      "旧全文中的今天事项",
    );
    await expect(
      dialog.getByRole("button", { name: "复制全文", exact: true }),
    ).toBeEnabled();
    await dialog.getByRole("button", { name: "复制全文", exact: true }).click();
    await expect(dialog.locator(".summary-group-feedback")).toHaveText(
      "工作小结已复制",
    );
    expect(await clipboard(page)).toContain("新全文中的昨日事项");
    expect(await clipboard(page)).not.toContain("旧全文中的今天事项");
  } finally {
    release();
  }
});

test("分组复制：Clipboard拒绝后以真实execCommand写入并清理临时控件", async ({
  page,
}) => {
  await createTask(page.request, "真实降级事项", { complete: true });
  await openTasks(page);
  await putClipboard(page);
  const textareas = await page.locator("textarea").count();
  await controlClipboard(page, "reject");
  await copyAndExpect(
    page,
    "completed",
    `${clock.date} 已完成\n1. 真实降级事项（1h，预设）`,
  );
  expect(await clipboardState(page)).toEqual({
    writeCalls: [`${clock.date} 已完成\n1. 真实降级事项（1h，预设）`],
    execCalls: 1,
    execResults: [true],
  });
  await expect(page.locator("textarea")).toHaveCount(textareas);
  await expect(copyButton(page, "completed")).toBeFocused();
});

test("分组复制：两种剪贴板路径均失败时不误报成功且可重试", async ({ page }) => {
  await createTask(page.request, "复制失败事项", { complete: true });
  await openTasks(page);
  const sentinel = await putClipboard(page);
  const textareas = await page.locator("textarea").count();
  await controlClipboard(page, "reject", true);
  await copyButton(page, "completed").click();
  await expect(feedback(page)).toHaveText("复制失败，请重试");
  expect(await clipboard(page)).toBe(sentinel);
  await expect(copyButton(page, "completed")).toBeEnabled();
  await expect(page.locator("textarea")).toHaveCount(textareas);
  expect((await clipboardState(page)).execResults).toEqual([false]);
  await copyButton(page, "completed").click();
  await expect.poll(async () => (await clipboardState(page)).execCalls).toBe(2);
  await expect(feedback(page)).toHaveText("复制失败，请重试");
  expect(await clipboard(page)).toBe(sentinel);
});

test("分组复制：系统写入pending期间锁定全部日期和复制入口直到真实完成", async ({
  page,
}) => {
  await createTask(page.request, "延迟系统写入", { complete: true });
  await openTasks(page);
  const sentinel = await putClipboard(page);
  await controlClipboard(page, "pending");
  await copyButton(page, "completed").click();
  await expect
    .poll(async () => (await clipboardState(page)).writeCalls.length)
    .toBe(1);
  for (const name of [
    "前一天",
    "后一天",
    "今天",
    "上个月",
    "下个月",
    "复制已完成",
    "复制未完成",
    "复制",
  ]) {
    await expect(
      page.getByRole("button", { name, exact: true }),
    ).toBeDisabled();
  }
  const dateButtons = page.locator(".calendar-cell");
  expect(await dateButtons.count()).toBeGreaterThan(27);
  for (const dateButton of await dateButtons.all())
    await expect(dateButton).toBeDisabled();
  expect(await clipboard(page)).toBe(sentinel);
  await expect(feedback(page)).not.toContainText("已复制");
  await page.evaluate(() => (window as any).__groupClipboard.settle(true));
  await expect(feedback(page)).toHaveText(`已复制 ${clock.date} 已完成`);
  expect(await clipboard(page)).toBe(
    `${clock.date} 已完成\n1. 延迟系统写入（1h，预设）`,
  );
  await expect(
    page.getByRole("button", { name: "前一天", exact: true }),
  ).toBeEnabled();
  await expect(copyButton(page, "incomplete")).toBeEnabled();
  // The existing full-text dialog shares the same system-write lock.
  await page.getByRole("button", { name: "查看全文", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "每日工作总结" });
  await expect(dialog.locator(".summary-text")).toContainText("延迟系统写入");
  await dialog.getByRole("button", { name: "复制全文", exact: true }).click();
  await expect
    .poll(async () => (await clipboardState(page)).writeCalls.length)
    .toBe(2);
  await expect(
    dialog.getByRole("button", { name: "复制全文", exact: true }),
  ).toBeDisabled();
  await expect(copyButton(page, "completed")).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "今天", exact: true }),
  ).toBeDisabled();
  await page.evaluate(() => (window as any).__groupClipboard.settle(true));
  await expect(dialog.locator(".summary-group-feedback")).toHaveText(
    "工作小结已复制",
  );
  expect(await clipboard(page)).toContain("【每日工作总结】");
});

test("分组复制：pending期间用户主动移焦后不抢回复制按钮", async ({ page }) => {
  await createTask(page.request, "保持用户焦点", { complete: true });
  await openTasks(page);
  await controlClipboard(page, "pending");
  await copyButton(page, "completed").click();
  await expect
    .poll(async () => (await clipboardState(page)).writeCalls.length)
    .toBe(1);
  const target = page.getByRole("combobox", { name: "按状态筛选任务" });
  await target.focus();
  await expect(target).toBeFocused();
  await page.evaluate(() => (window as any).__groupClipboard.settle(true));
  await expect(feedback(page)).toHaveText(`已复制 ${clock.date} 已完成`);
  await expect(target).toBeFocused();
  expect(await clipboard(page)).toBe(
    `${clock.date} 已完成\n1. 保持用户焦点（1h，预设）`,
  );
});

test("分组复制：离页后原生写入迟到拒绝不得触发旧文本降级或成功反馈", async ({
  page,
}) => {
  await createTask(page.request, "离页失效文本", { complete: true });
  await openTasks(page);
  const sentinel = await putClipboard(page);
  await controlClipboard(page, "pending");
  await copyButton(page, "completed").click();
  await expect
    .poll(async () => (await clipboardState(page)).writeCalls.length)
    .toBe(1);
  // Vue navigation keeps this document and the controlled native Promise alive.
  await page.locator("a[href='/home']").first().click();
  await expect(page).toHaveURL(/\/home$/);
  await page.evaluate(() => (window as any).__groupClipboard.settle(false));
  await expect.poll(async () => (await clipboardState(page)).execCalls).toBe(0);
  await page.waitForTimeout(150);
  expect((await clipboardState(page)).execCalls).toBe(0);
  expect(await clipboard(page)).toBe(sentinel);
  await expect(
    page.locator(".el-message").filter({ hasText: /已复制|复制失败/ }),
  ).toHaveCount(0);
});

for (const outcome of ["success", "reject"] as const) {
  test(`分组复制：受控visibility失活恢复后，pending迟到${outcome}仍恢复可用`, async ({
    page,
  }) => {
    await createTask(page.request, "回页后仍可操作", { complete: true });
    await openTasks(page);
    const sentinel = await putClipboard(page);
    await controlClipboard(page, "pending");
    await copyButton(page, "completed").click();
    await expect
      .poll(async () => (await clipboardState(page)).writeCalls.length)
      .toBe(1);
    // The /tasks route currently unmounts. Inject visibility events to exercise
    // suspend/activate on this same component; these are controlled lifecycle
    // events, not a claim that headless Chromium switched real OS visibility.
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: true,
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: false,
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(page.locator(".daily-page")).toBeVisible();
    await expect(copyButton(page, "completed")).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "前一天", exact: true }),
    ).toBeDisabled();
    await page.evaluate(
      (success) => (window as any).__groupClipboard.settle(success),
      outcome === "success",
    );
    // An already-issued system write may complete after leaving; its stale
    // feedback and any second fallback write must still be suppressed.
    await expect(feedback(page)).not.toContainText(/已复制|复制失败/);
    expect((await clipboardState(page)).execCalls).toBe(0);
    if (outcome === "reject") expect(await clipboard(page)).toBe(sentinel);
    await expect(copyButton(page, "completed")).toBeEnabled();
    await expect(copyButton(page, "incomplete")).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "前一天", exact: true }),
    ).toBeEnabled();
    await expect(
      page.locator(".daily-page .el-loading-mask:visible"),
    ).toHaveCount(0);
    await copyButton(page, "completed").click();
    await expect
      .poll(async () => (await clipboardState(page)).writeCalls.length)
      .toBe(2);
    await page.evaluate(() => (window as any).__groupClipboard.settle(true));
    await expect(feedback(page)).toHaveText(`已复制 ${clock.date} 已完成`);
    expect(await clipboard(page)).toBe(
      `${clock.date} 已完成\n1. 回页后仍可操作（1h，预设）`,
    );
  });
}

test("分组复制：Cookie切换真实账号但页面缓存未变时写入前身份复核阻止泄漏", async ({
  page,
}) => {
  await createTask(page.request, "账号A的保密文本", { complete: true });
  await openTasks(page);
  await expect(page.locator(".user-trigger strong")).toHaveText(username);
  const sentinel = await putClipboard(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  await page.route("**/api/daily-tasks/summary-group?**", async (route) => {
    const response = await route.fetch();
    expect(((await response.json()) as GroupSummary).actorUserId).toBe(actorId);
    held = true;
    await gate;
    try {
      await route.fulfill({ response });
    } catch {
      /* identity invalidation may abort */
    }
  });
  try {
    await copyButton(page, "completed").click();
    await expect.poll(() => held).toBe(true);
    const changed = await page.request.post("/api/auth/register", {
      data: { username: username + "b", password: PASSWORD },
    });
    expect(changed.status()).toBe(201);
    const secondActor = ((await changed.json()) as { id: number }).id;
    expect(secondActor).not.toBe(actorId);
    // APIRequestContext shares HttpOnly cookies but does not mutate Vue authStore.
    await expect(page.locator(".user-trigger strong")).toHaveText(username);
    expect(
      (
        (await (await page.request.get("/api/auth/me")).json()) as {
          id: number;
        }
      ).id,
    ).toBe(secondActor);
    release();
    await expect(page.locator(".daily-failure")).toContainText(
      "登录身份已变化，请重新加载每日任务",
    );
    expect(await clipboard(page)).toBe(sentinel);
    const secondGroup = await realGroup(page.request, clock.date, "completed");
    expect(secondGroup.actorUserId).toBe(secondActor);
    expect(secondGroup.taskCount).toBe(0);
    expect(secondGroup.text).toBe("");
  } finally {
    release();
  }
});

test("分组复制：真实响应被受控篡改actor后拒绝剪贴板写入", async ({ page }) => {
  await createTask(page.request, "绑定身份文本", { complete: true });
  await openTasks(page);
  const sentinel = await putClipboard(page);
  await page.route("**/api/daily-tasks/summary-group?**", async (route) => {
    const response = await route.fetch();
    const data = (await response.json()) as GroupSummary;
    expect(data.actorUserId).toBe(actorId);
    await route.fulfill({
      response,
      json: { ...data, actorUserId: actorId + 1_000_000 },
    });
  });
  await copyButton(page, "completed").click();
  await expect(page.locator(".daily-failure")).toContainText(
    "登录身份已变化，请重新加载每日任务",
  );
  expect(await clipboard(page)).toBe(sentinel);
});

test("分组复制：15秒生成超时后丢弃迟到响应并允许重试", async ({ page }) => {
  await createTask(page.request, "超时重试事项", { complete: true });
  await openTasks(page);
  const sentinel = await putClipboard(page);
  await page.clock.install();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  let done = false;
  let calls = 0;
  await page.route("**/api/daily-tasks/summary-group?**", async (route) => {
    calls += 1;
    if (calls !== 1) return route.continue();
    const response = await route.fetch();
    held = true;
    await gate;
    try {
      await route.fulfill({ response });
    } catch {
      /* timed out request may be aborted */
    }
    done = true;
  });
  try {
    await copyButton(page, "completed").click();
    await expect.poll(() => held).toBe(true);
    await page.clock.fastForward(15_001);
    await expect(feedback(page)).toContainText("生成超时");
    expect(await clipboard(page)).toBe(sentinel);
    release();
    await expect.poll(() => done).toBe(true);
    await expect(feedback(page)).toContainText("生成超时");
    await copyAndExpect(
      page,
      "completed",
      `${clock.date} 已完成\n1. 超时重试事项（1h，预设）`,
    );
    expect(calls).toBe(2);
  } finally {
    release();
  }
});

for (const width of [375, 680, 900]) {
  test(`分组复制：${width}px日期、状态、两个按钮可达且键盘可复制`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await createTask(page.request, "键盘验收事项", { complete: true });
    await createTask(page.request, "键盘待办事项");
    await openTasks(page);
    await expect(page.locator(".summary-card")).toContainText(clock.date);
    await expect(page.locator(".summary-card")).toContainText(
      "不受列表状态筛选影响",
    );
    await expect(feedback(page)).toHaveAttribute("role", "status");
    await expect(feedback(page)).toHaveAttribute(
      "aria-live",
      /polite|assertive/,
    );
    for (const group of ["completed", "incomplete"] as const) {
      const button = copyButton(page, group);
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeVisible();
      const bounds = await button.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
      await button.focus();
      await expect(button).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(feedback(page)).toHaveText(
        `已复制 ${clock.date} ${group === "completed" ? "已完成" : "未完成"}`,
      );
      expect(await clipboard(page)).toBe(
        group === "completed"
          ? `${clock.date} 已完成\n1. 键盘验收事项（1h，预设）`
          : `${clock.date} 未完成\n1. 键盘待办事项`,
      );
      await expect(button).toBeFocused();
    }
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `runtime/skill/sop/req-0048/delivery-groups-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
    expect(await hiddenScopeCharacters(page)).toEqual([]);
    const sentinel = await clipboard(page);
    await page.route(
      "**/api/daily-tasks/summary-group?**",
      async (route) => {
        await route.fulfill({
          status: 503,
          json: {
            error: {
              code: "CONTROLLED_RESPONSIVE_FAILURE",
              message: "受控服务故障",
            },
          },
        });
      },
      { times: 1 },
    );
    await copyButton(page, "completed").focus();
    await page.keyboard.press("Enter");
    await expect(feedback(page)).toHaveText(
      `${clock.date} 已完成生成失败，请重试`,
    );
    expect(await clipboard(page)).toBe(sentinel);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `runtime/skill/sop/req-0048/delivery-groups-${width}-error.png`,
      fullPage: true,
      animations: "disabled",
    });
    expect(await hiddenScopeCharacters(page)).toEqual([]);
    const trigger = page.getByRole("button", { name: "查看全文", exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "每日工作总结" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(".summary-text")).toContainText("键盘验收事项");
    for (let index = 0; index < 4; index += 1) {
      await page.keyboard.press("Tab");
      expect(
        await dialog.evaluate((element) =>
          element.contains(document.activeElement),
        ),
      ).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });
}
