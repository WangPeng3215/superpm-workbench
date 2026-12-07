import { test, expect, type Page } from "@playwright/test";
import {
  homeTodoLimit,
  type HomeOverview,
  type PersonalItem,
  type PersonalItemKind,
} from "@superpm/shared";

async function expectTextContrast(
  page: Page,
  theme: "light" | "dark",
  selector: string,
  label: string,
) {
  const elements = page.locator(selector);
  expect(await elements.count(), label).toBeGreaterThan(0);
  const records = await elements.evaluateAll((nodes) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    function resolveColor(color: string) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    }
    function luminance(channels: number[]) {
      const linear = channels.slice(0, 3).map((channel) => {
        const value = channel / 255;
        return value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    }
    return nodes.map((node) => {
      const style = window.getComputedStyle(node);
      const foregroundRgba = resolveColor(style.color);
      const backgroundRgba = resolveColor(style.backgroundColor);
      const foreground = luminance(foregroundRgba);
      const background = luminance(backgroundRgba);
      return {
        text: node.textContent?.trim(),
        state:
          node
            .closest("[data-tone], [data-status]")
            ?.getAttribute("data-tone") ??
          node.closest("[data-status]")?.getAttribute("data-status"),
        color: style.color,
        backgroundColor: style.backgroundColor,
        foregroundRgba,
        backgroundRgba,
        ratio:
          (Math.max(foreground, background) + 0.05) /
          (Math.min(foreground, background) + 0.05),
      };
    });
  });
  await test.info().attach(`home-${label}-contrast-${theme}.json`, {
    body: JSON.stringify(records, null, 2),
    contentType: "application/json",
  });
  for (const record of records) {
    expect(record.foregroundRgba[3], JSON.stringify(record)).toBe(255);
    expect(record.backgroundRgba[3], JSON.stringify(record)).toBe(255);
    expect(
      record.ratio,
      `${theme} ${label}: ${JSON.stringify(record)}`,
    ).toBeGreaterThanOrEqual(4.5);
  }
}

async function waitForHomeMotion(page: Page) {
  await page.locator(".home-page").evaluate(async (element) => {
    await Promise.all(
      element
        .getAnimations({ subtree: true })
        .filter((animation) =>
          Number.isFinite(animation.effect?.getTiming().iterations ?? 1),
        )
        .map((animation) => animation.finished.catch(() => {})),
    );
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => {
    const main = document.querySelector(".page-content")!;
    return {
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      mainContent: main.scrollWidth,
      mainViewport: main.clientWidth,
    };
  });
  expect(
    dimensions.document,
    `${label}: ${JSON.stringify(dimensions)}`,
  ).toBeLessThanOrEqual(dimensions.viewport);
  expect(
    dimensions.mainContent,
    `${label}: ${JSON.stringify(dimensions)}`,
  ).toBeLessThanOrEqual(dimensions.mainViewport);
  await test.info().attach(`home-overflow-${label}.json`, {
    body: JSON.stringify(dimensions, null, 2),
    contentType: "application/json",
  });
}

async function expectHeaderContrast(page: Page, theme: "light" | "dark") {
  const header = page.locator(".home-header");
  await waitForHomeMotion(page);
  const textRegions = await header.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    return {
      width: bounds.width,
      height: bounds.height,
      regions: [".home-date", ".home-description"].map((selector) => {
        const node = element.querySelector(selector)!;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        const color = getComputedStyle(node).color;
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return {
          selector,
          text: node.textContent?.trim(),
          color,
          foregroundRgba: Array.from(context.getImageData(0, 0, 1, 1).data),
          x: rect.x - bounds.x,
          y: rect.y - bounds.y,
          width: rect.width,
          height: rect.height,
        };
      }),
    };
  });
  // Capture the fully rendered gradient and decorative rings under each text
  // region. Screenshot-only CSS retains layout and is automatically restored.
  const background = await header.screenshot({
    style: ".home-date, .home-description { color: transparent !important; }",
  });
  const records = await page.evaluate(
    async ({ png, textRegions }) => {
      const bitmap = new Image();
      bitmap.src = `data:image/png;base64,${png}`;
      await bitmap.decode();
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.naturalWidth;
      canvas.height = bitmap.naturalHeight;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height,
      ).data;
      function luminance(channels: number[]) {
        const linear = channels.slice(0, 3).map((channel) => {
          const value = channel / 255;
          return value <= 0.04045
            ? value / 12.92
            : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
      }
      const scaleX = canvas.width / textRegions.width;
      const scaleY = canvas.height / textRegions.height;
      return textRegions.regions.map((region) => {
        const foreground = luminance(region.foregroundRgba);
        let minimumRatio = Infinity;
        let sampledBackground: number[] = [];
        let sampledAt = { x: 0, y: 0 };
        for (
          let y = Math.ceil(region.y * scaleY);
          y < Math.floor((region.y + region.height) * scaleY);
          y++
        ) {
          for (
            let x = Math.ceil(region.x * scaleX);
            x < Math.floor((region.x + region.width) * scaleX);
            x++
          ) {
            const offset = (y * canvas.width + x) * 4;
            const rgba = Array.from(pixels.slice(offset, offset + 4));
            const background = luminance(rgba);
            const ratio =
              (Math.max(foreground, background) + 0.05) /
              (Math.min(foreground, background) + 0.05);
            if (ratio < minimumRatio) {
              minimumRatio = ratio;
              sampledBackground = rgba;
              sampledAt = { x, y };
            }
          }
        }
        return { ...region, minimumRatio, sampledBackground, sampledAt };
      });
    },
    { png: background.toString("base64"), textRegions },
  );
  const width = page.viewportSize()!.width;
  await test.info().attach(`home-header-contrast-${theme}-${width}.json`, {
    body: JSON.stringify(records, null, 2),
    contentType: "application/json",
  });
  for (const record of records) {
    expect(record.foregroundRgba[3], JSON.stringify(record)).toBe(255);
    expect(record.sampledBackground[3], JSON.stringify(record)).toBe(255);
    expect(
      record.minimumRatio,
      `${theme} header ${width}: ${JSON.stringify(record)}`,
    ).toBeGreaterThanOrEqual(4.5);
  }
}

async function moveToolboxToSidebar(page: Page) {
  const toolbox = page.getByRole("button", { name: "快捷工具箱", exact: true });
  if (!(await toolbox.isVisible())) return;
  await toolbox.focus();
  for (let index = 0; index < 36; index++)
    await page.keyboard.press("Alt+Shift+ArrowLeft");
  for (let index = 0; index < 16; index++)
    await page.keyboard.press("Alt+Shift+ArrowUp");
  await page.locator(".home-header h1").click();
  await toolbox.evaluate(async (element) => {
    await Promise.all(
      element
        .getAnimations()
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
}

async function expectPrimaryContrast(page: Page, theme: "light" | "dark") {
  const button = page.getByRole("button", { name: "新建任务", exact: true });
  await expect(button).toBeEnabled();
  await expect(page.locator("html")).toHaveClass(
    theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
  );
  await expect(button).toHaveCSS(
    "color",
    theme === "dark" ? "rgb(21, 33, 60)" : "rgb(255, 255, 255)",
  );
  await waitForHomeMotion(page);
  await expectTextContrast(page, theme, ".home-primary", "primary");
}

test.beforeEach(async ({ page }) => {
  const registered = await page.request.post("/api/auth/register", {
    data: {
      username: `home-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      password: "home-test-123",
    },
  });
  expect(registered.ok()).toBeTruthy();
});

test("首页聚焦每日任务并打开对应任务", async ({ page }) => {
  const request = page.request;
  const { today } = await (await request.get("/api/daily-tasks/active")).json();
  const response = await request.post("/api/daily-tasks", {
    data: {
      title: `首页今日安排-${Date.now()}`,
      planDate: today,
      plannedStartAt: "09:00",
      plannedEndAt: "10:00",
      estimatedMinutes: 60,
    },
  });
  expect(response.ok()).toBeTruthy();
  const task = await response.json();
  try {
    await page.goto("/");
    await expect(page).toHaveURL(/\/home$/);
    await expect(
      page.getByRole("heading", { name: "个人工作台" }),
    ).toBeVisible();
    for (const name of [
      "每日任务",
      "Todo List",
      "即将到期的需求",
      "进行中的需求",
    ])
      await expect(
        page.getByRole("heading", { name, exact: true }),
      ).toBeVisible();
    const todaySection = page.getByRole("region", { name: "每日任务" });
    await expect(todaySection).toContainText(task.title);
    await expect(todaySection).toContainText("09:00");
    await expect(
      todaySection.getByText("待开始", { exact: true }),
    ).toBeVisible();
    await expect(page.locator(".topbar-tab")).toHaveCount(0);
    await todaySection
      .getByRole("link", { name: task.title, exact: true })
      .click();
    await expect(page).toHaveURL(/\/tasks$/);
    const editing = page.getByRole("dialog", { name: "编辑任务" });
    await expect(
      editing.getByRole("textbox", { name: /任务名称/ }),
    ).toHaveValue(task.title);
    await editing.getByRole("button", { name: "取消", exact: true }).click();
    await expect(
      page.locator(".task-card").filter({ hasText: task.title }),
    ).toBeVisible();
    await page.goto("/home");
    await expect(page.locator(".home-page")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    await page.locator(".home-page").screenshot({
      path: "test-results/home-desktop.png",
    });
  } finally {
    await request.delete(`/api/daily-tasks/${task.id}`);
  }
});

test("首页快捷新建复用真实需求、任务与便签流程", async ({ page }) => {
  const request = page.request;
  await page.goto("/home");
  await expect(page.getByRole("region", { name: "每日任务" })).toBeVisible();
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建任务" });
  const title = `首页快捷任务-${Date.now()}`;
  await dialog.getByRole("textbox", { name: /任务名称/ }).fill(title);
  await dialog.getByRole("button", { name: "创建任务" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("region", { name: "每日任务" })).toContainText(
    title,
  );
  const { today } = await (await request.get("/api/daily-tasks/active")).json();
  const day = await (
    await request.get(`/api/daily-tasks?date=${today}`)
  ).json();
  const task = day.tasks.find(
    (item: { title: string }) => item.title === title,
  );
  expect(task).toBeTruthy();
  await request.delete(`/api/daily-tasks/${task.id}`);

  await page.getByRole("link", { name: "新建需求", exact: true }).click();
  await expect(page).toHaveURL(/\/requirements$/);
  await expect(
    page.locator("tr.editing-row").getByRole("textbox", { name: "需求名称" }),
  ).toBeVisible();
  await page
    .locator("tr.editing-row")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await page.goto("/home");
  await page.getByRole("link", { name: "新建便签", exact: true }).click();
  await expect(page).toHaveURL(/\/notes(?:[?].*)?$/);
  const adding = page.getByRole("dialog", { name: "添加待办", exact: true });
  await expect(adding).toBeVisible();
  await expect(
    adding.getByRole("radio", { name: "便签", exact: true }),
  ).toBeChecked();
  const noteContent = "首页快捷便签-" + Date.now() + "，刷新后仍保留完整正文";
  await page
    .locator('[contenteditable="true"][aria-label="待办内容"]')
    .fill(noteContent);
  await adding.getByRole("button", { name: "保存", exact: true }).click();
  await expect(adding).toBeHidden();
  const notesResponse = await request.get(
    "/api/personal-items?q=" + encodeURIComponent(noteContent),
  );
  expect(notesResponse.ok()).toBeTruthy();
  const [createdNote] = await notesResponse.json();
  expect(createdNote).toBeTruthy();
  expect(createdNote.kind).toBe("note");
  const saved = await (
    await request.get("/api/personal-items/note/" + createdNote.id)
  ).json();
  expect(saved.content).toContain(noteContent);
  await page.reload();
  const item = page.getByTestId("personal-item-note-" + createdNote.id);
  await expect(item).toContainText(noteContent);
  await item.click();
  await expect(
    page.getByRole("dialog", { name: "待办详情", exact: true }),
  ).toContainText(noteContent);
  await request.delete("/api/personal-items/note/" + createdNote.id);
});

test("首页加载反馈、失败重试、空态和窄屏布局", async ({ page }) => {
  let attempts = 0;
  let allowFirstResponse!: () => void;
  const responseGate = new Promise<void>((resolve) => {
    allowFirstResponse = resolve;
  });
  const empty = {
    date: "2026-12-05",
    todayDate: "2026-12-05",
    timezone: "Asia/Shanghai",
    today: { items: [], total: 0, completedCount: 0, estimatedMinutes: 0 },
    dueSoon: { items: [], total: 0 },
    inProgress: { items: [], total: 0 },
    todos: { items: [], total: 0 },
  };
  await page.route("**/api/home", async (route) => {
    attempts++;
    if (attempts === 1) {
      await responseGate;
      await route.fulfill({
        status: 503,
        json: { error: { code: "UNAVAILABLE", message: "测试服务暂不可用" } },
      });
    } else await route.fulfill({ json: empty });
  });
  await page.goto("/home");
  await expect(
    page.getByRole("status", { name: "正在加载个人工作台" }),
  ).toBeVisible();
  await expect(page.locator(".home-loading .loading-panel")).toHaveCount(4);
  allowFirstResponse();
  await expect(page.getByRole("alert")).toContainText("测试服务暂不可用");
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  for (const name of [
    "每日任务",
    "Todo List",
    "即将到期的需求",
    "进行中的需求",
  ]) {
    const region = page.getByRole("region", { name });
    await expect(region).toBeVisible();
    await expect(region).toContainText(/还没有|暂无|尚无|没有/);
  }
  expect(attempts).toBe(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("heading", { name: "个人工作台" })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
  await page.locator(".home-page").screenshot({
    path: "test-results/home-mobile.png",
  });
  await page
    .getByRole("button", { name: "切换到深色模式", exact: true })
    .click();
  await page.locator(".home-page").screenshot({
    path: "test-results/home-mobile-dark.png",
  });
});

function progressOverview(completedCount: number, total: number): HomeOverview {
  const date = "2026-12-05";
  return {
    date,
    todayDate: date,
    timezone: "Asia/Shanghai",
    today: {
      items: Array.from({ length: total }, (_, index) => ({
        key: `daily_task:${index + 1}`,
        id: index + 1,
        kind: "daily_task",
        title: `进度验证任务 ${index + 1}`,
        link: `/tasks?date=${date}&task=${index + 1}`,
        status: index < completedCount ? "completed" : "pending",
        statusLabel: index < completedCount ? "已完成" : "待开始",
        context: null,
        date,
        plannedStartAt: null,
        plannedEndAt: null,
        estimatedMinutes: 30,
        updatedAt: `${date}T09:00:00.000Z`,
        reason: null,
      })),
      total,
      completedCount,
      estimatedMinutes: total * 30,
    },
    dueSoon: { items: [], total: 0 },
    inProgress: { items: [], total: 0 },
    todos: { items: [], total: 0 },
  };
}

for (const { completedCount, total, percentage } of [
  { completedCount: 0, total: 0, percentage: 0 },
  { completedCount: 2, total: 5, percentage: 40 },
]) {
  test(`首页每日任务完成进度：${completedCount}/${total} 具有准确的可访问语义`, async ({
    page,
  }) => {
    await page.route("**/api/home", (route) =>
      route.fulfill({ json: progressOverview(completedCount, total) }),
    );
    await page.goto("/home");
    const progress = page.getByRole("progressbar", {
      name: "今日任务完成进度",
      exact: true,
    });
    await expect(progress).toBeVisible();
    await expect(progress).toHaveAttribute("aria-valuemin", "0");
    await expect(progress).toHaveAttribute("aria-valuemax", "100");
    await expect(progress).toHaveAttribute("aria-valuenow", String(percentage));
    await expect(progress).toHaveAttribute(
      "aria-valuetext",
      `已完成 ${completedCount} 项，共 ${total} 项`,
    );
    await expect(
      page.getByRole("button", { name: "新建任务", exact: true }),
    ).toBeEnabled();
  });
}

test("首页尊重减少动态偏好并保留内容和操作", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/home", (route) =>
    route.fulfill({ json: progressOverview(2, 5) }),
  );
  await page.goto("/home");
  for (const selector of [
    ".home-header",
    ".home-today",
    ".home-todos",
    ".home-due",
  ]) {
    const element = page.locator(selector);
    await expect(element).toBeVisible();
    const motion = await element.evaluate((node) => {
      const style = window.getComputedStyle(node);
      return {
        name: style.animationName,
        duration: style.animationDuration,
        delay: style.animationDelay,
        iterations: style.animationIterationCount,
      };
    });
    if (motion.name !== "none") {
      for (const duration of motion.duration.split(","))
        expect(Number.parseFloat(duration)).toBeLessThanOrEqual(0.00001);
      for (const delay of motion.delay.split(","))
        expect(Number.parseFloat(delay)).toBe(0);
      for (const iterations of motion.iterations.split(","))
        expect(Number(iterations)).toBeLessThanOrEqual(1);
    }
  }
  for (const name of [
    "每日任务",
    "Todo List",
    "即将到期的需求",
    "进行中的需求",
  ])
    await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "进度验证任务 3", exact: true }),
  ).toBeVisible();
  const create = page.getByRole("button", { name: "新建任务", exact: true });
  await expect(create).toBeEnabled();
  await create.click();
  const dialog = page.getByRole("dialog", { name: "新建任务", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toBeHidden();
});

function shiftDate(date: string, days: number) {
  const value = new Date(date + "T12:00:00.000Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

test("首页聚焦每日任务、Todo与需求，并保持真实详情跳转", async ({ page }) => {
  const request = page.request;
  const { today } = await (await request.get("/api/daily-tasks/active")).json();
  const projectName = "不应显示在个人首页的项目名称";
  const projectResponse = await request.post("/api/projects", {
    data: { name: projectName },
  });
  expect(projectResponse.ok()).toBeTruthy();
  const { project } = await projectResponse.json();
  async function requirement(
    name: string,
    status: string,
    expectedAt: string | null,
    projectId?: number,
  ) {
    const response = await request.post("/api/requirements", {
      data: {
        name,
        status,
        expectedAt,
        proposedAt: today,
        priority: "P1",
        currentStage: "testing",
        ...(projectId ? { projectId } : {}),
      },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  }
  const activeName =
    "进行中的需求需要在首页直接继续处理，同时足够长以验证手机上自然换行且不会横向溢出或遮挡截止时间";
  const active = await requirement(
    activeName,
    "in_progress",
    shiftDate(today, 6),
  );
  const overdue = await requirement(
    "已经逾期但仍需推进的需求",
    "blocked",
    shiftDate(today, -2),
  );
  const upcoming = await requirement(
    "即将开始且两天后到期的需求",
    "not_started",
    shiftDate(today, 2),
  );
  const todayDue = await requirement(
    "今天到期需要完成验收的需求",
    "not_started",
    today,
  );
  const far = await requirement(
    "较远到期但正在推进的需求",
    "in_progress",
    shiftDate(today, 12),
  );
  const projectRequirement = await requirement(
    "协作需求只展示需求自身",
    "in_progress",
    null,
    project.id,
  );
  const completed = await requirement(
    "完成的需求不能进入首页列表",
    "completed",
    shiftDate(today, 1),
  );
  const paused = await requirement(
    "暂停的需求不能进入首页列表",
    "paused",
    shiftDate(today, 1),
  );
  let activeTaskId: number | undefined;
  for (const { status, ...data } of [
    {
      title: "先处理需求验收反馈",
      estimatedMinutes: 60,
      plannedStartAt: "09:30",
      plannedEndAt: "10:30",
      status: "in_progress",
    },
    {
      title: "梳理登录流程的异常分支",
      estimatedMinutes: 60,
      plannedStartAt: "11:00",
      plannedEndAt: "12:00",
      status: "pending",
    },
    {
      title: "整理本周需求评审记录",
      estimatedMinutes: 30,
      plannedStartAt: "15:00",
      plannedEndAt: "15:30",
      status: "completed",
    },
  ]) {
    const response = await request.post("/api/daily-tasks", {
      data: { ...data, planDate: today },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    const task = await response.json();
    if (status === "completed") {
      const update = await request.patch(`/api/daily-tasks/${task.id}`, {
        data: { status },
      });
      expect(update.ok(), await update.text()).toBeTruthy();
    } else if (status === "in_progress") {
      const start = await request.post(`/api/daily-tasks/${task.id}/start`);
      expect(start.ok(), await start.text()).toBeTruthy();
      activeTaskId = task.id;
    }
  }
  await page.goto("/home");
  const daily = page.getByRole("region", { name: "每日任务" });
  const todos = page.getByRole("region", { name: "Todo List", exact: true });
  const dueSoon = page.getByRole("region", { name: "即将到期的需求" });
  const inProgress = page.getByRole("region", { name: "进行中的需求" });
  await expect(daily).toContainText("先处理需求验收反馈");
  for (const item of [overdue, todayDue, upcoming, active])
    await expect(
      dueSoon.getByRole("link", { name: item.name, exact: true }),
    ).toBeVisible();
  await expect(dueSoon).not.toContainText(far.name);
  for (const item of [active, far, projectRequirement])
    await expect(
      inProgress.getByRole("link", { name: item.name, exact: true }),
    ).toBeVisible();
  await expect(inProgress).toContainText(active.requirementNo);
  await expect(inProgress).toContainText("P1");
  await expect(inProgress).toContainText("需求测试");
  for (const item of [overdue, todayDue, upcoming, completed, paused])
    await expect(inProgress).not.toContainText(item.name);
  const home = page.locator(".home-page");
  for (const item of [completed, paused])
    await expect(home).not.toContainText(item.name);
  await expect(home).not.toContainText(projectName);
  await expect(home.locator('a[href^="/projects"]')).toHaveCount(0);
  for (const name of ["待我处理", "需要关注", "最近更新"])
    await expect(home.getByRole("heading", { name, exact: true })).toHaveCount(
      0,
    );
  await expect(home).toHaveAttribute("aria-busy", "false");
  await expect(daily.getByText("进行中", { exact: true })).toBeVisible();
  await expect(daily.getByText("已完成", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("progressbar", {
      name: "今日任务完成进度",
      exact: true,
    }),
  ).toHaveAttribute("aria-valuenow", "33");
  await page.setViewportSize({ width: 1756, height: 1500 });
  await waitForHomeMotion(page);
  const dailyBox = (await daily.boundingBox())!;
  const todoBox = (await todos.boundingBox())!;
  const dueBox = (await dueSoon.boundingBox())!;
  const progressBox = (await inProgress.boundingBox())!;
  const gridBox = (await home.locator(".home-content").boundingBox())!;
  const available = await page.locator(".page-content").evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const paddingLeft = Number.parseFloat(style.paddingLeft);
    const paddingRight = Number.parseFloat(style.paddingRight);
    const left =
      bounds.left + Number.parseFloat(style.borderLeftWidth) + paddingLeft;
    return {
      left,
      right: left + element.clientWidth - paddingLeft - paddingRight,
    };
  });
  for (const [left, right] of [
    [dailyBox, todoBox],
    [progressBox, dueBox],
  ] as const) {
    expect(Math.abs(left.y - right.y)).toBeLessThanOrEqual(2);
    expect(
      Math.abs(left.y + left.height - right.y - right.height),
    ).toBeLessThanOrEqual(2);
    expect(left.x + left.width).toBeLessThanOrEqual(right.x);
  }
  expect(Math.abs(progressBox.x - dailyBox.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(progressBox.width - dailyBox.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(dueBox.x - todoBox.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(dueBox.width - todoBox.width)).toBeLessThanOrEqual(2);
  expect(progressBox.y).toBeGreaterThanOrEqual(dailyBox.y + dailyBox.height);
  expect(dueBox.y).toBeGreaterThanOrEqual(todoBox.y + todoBox.height);
  expect(Math.abs(gridBox.x - available.left)).toBeLessThanOrEqual(2);
  expect(
    Math.abs(gridBox.x + gridBox.width - available.right),
  ).toBeLessThanOrEqual(2);
  expect(Math.abs(dailyBox.x - gridBox.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(dailyBox.y - gridBox.y)).toBeLessThanOrEqual(2);
  expect(
    Math.abs(todoBox.x + todoBox.width - gridBox.x - gridBox.width),
  ).toBeLessThanOrEqual(2);
  expect(
    Math.abs(progressBox.y + progressBox.height - gridBox.y - gridBox.height),
  ).toBeLessThanOrEqual(2);
  await expectPrimaryContrast(page, "light");
  await expect(
    dueSoon.locator('[data-tone="today"] .deadline-state'),
  ).toHaveText("今天到期");
  await expect(
    dueSoon.locator('[data-tone="today"] .deadline-state'),
  ).not.toHaveCSS(
    "color",
    await dueSoon
      .locator('[data-tone="upcoming"] .deadline-state')
      .first()
      .evaluate((node) => getComputedStyle(node).color),
  );
  await expectTextContrast(page, "light", ".deadline-state", "deadline");
  await expectTextContrast(page, "light", ".requirement-stage", "stage");
  await expectTextContrast(page, "light", ".task-state", "task-state");
  await moveToolboxToSidebar(page);
  await page.setViewportSize({ width: 1440, height: 1500 });
  await waitForHomeMotion(page);
  await expectHeaderContrast(page, "light");
  await home.scrollIntoViewIfNeeded();
  await home.screenshot({ path: "test-results/home-workflow-desktop.png" });
  await inProgress.screenshot({
    path: "test-results/home-requirements-desktop.png",
  });
  for (const viewport of [
    { width: 768, height: 1024, label: "tablet-768" },
    { width: 812, height: 375, label: "landscape-812" },
  ]) {
    await page.setViewportSize(viewport);
    await waitForHomeMotion(page);
    await expectNoHorizontalOverflow(page, viewport.label);
    await expectHeaderContrast(page, "light");
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await waitForHomeMotion(page);
  await expect(
    inProgress.getByRole("link", { name: activeName, exact: true }),
  ).toBeVisible();
  const mobileDaily = (await daily.boundingBox())!;
  const mobileTodos = (await todos.boundingBox())!;
  const mobileDue = (await dueSoon.boundingBox())!;
  const mobileProgress = (await inProgress.boundingBox())!;
  expect(mobileDaily.y + mobileDaily.height).toBeLessThanOrEqual(
    mobileTodos.y + 2,
  );
  expect(mobileTodos.y + mobileTodos.height).toBeLessThanOrEqual(
    mobileDue.y + 2,
  );
  expect(mobileDue.y + mobileDue.height).toBeLessThanOrEqual(
    mobileProgress.y + 2,
  );
  await expectNoHorizontalOverflow(page, "mobile-375");
  await expectHeaderContrast(page, "light");
  await dueSoon.scrollIntoViewIfNeeded();
  await dueSoon.screenshot({ path: "test-results/home-due-mobile.png" });
  await inProgress.scrollIntoViewIfNeeded();
  await inProgress.screenshot({
    path: "test-results/home-requirements-mobile.png",
  });
  await page.setViewportSize({ width: 375, height: 2200 });
  await waitForHomeMotion(page);
  await home.scrollIntoViewIfNeeded();
  await home.screenshot({ path: "test-results/home-workflow-mobile.png" });
  await page
    .getByRole("button", { name: "切换到深色模式", exact: true })
    .click();
  await expectPrimaryContrast(page, "dark");
  await expectTextContrast(page, "dark", ".deadline-state", "deadline");
  await expectTextContrast(page, "dark", ".requirement-stage", "stage");
  await expectTextContrast(page, "dark", ".task-state", "task-state");
  await expectHeaderContrast(page, "dark");
  await home.screenshot({ path: "test-results/home-workflow-mobile-dark.png" });
  await page.setViewportSize({ width: 1440, height: 1500 });
  await waitForHomeMotion(page);
  await moveToolboxToSidebar(page);
  await expectHeaderContrast(page, "dark");
  await home.scrollIntoViewIfNeeded();
  await home.screenshot({
    path: "test-results/home-workflow-desktop-dark.png",
  });
  if (activeTaskId !== undefined) {
    const stop = await request.post(`/api/daily-tasks/${activeTaskId}/stop`);
    expect(stop.ok(), await stop.text()).toBeTruthy();
  }
  await dueSoon.getByRole("link", { name: upcoming.name, exact: true }).click();
  await expect(page).toHaveURL(
    new RegExp("/requirements/" + upcoming.id + "$"),
  );
  await expect(
    page.getByRole("heading", { name: upcoming.name, exact: true }),
  ).toBeVisible();
  await page
    .locator(".sidebar")
    .getByRole("link", { name: "首页", exact: true })
    .click();
  await inProgress.getByRole("link", { name: far.name, exact: true }).click();
  await expect(page).toHaveURL(new RegExp("/requirements/" + far.id + "$"));
});

test("首页刷新失败保留已有内容并允许重新加载", async ({ page }) => {
  const { today } = await (
    await page.request.get("/api/daily-tasks/active")
  ).json();
  const title = "刷新失败也不能消失的今日任务";
  const response = await page.request.post("/api/daily-tasks", {
    data: { title, planDate: today, estimatedMinutes: 30 },
  });
  expect(response.ok()).toBeTruthy();
  await page.goto("/home");
  const daily = page.getByRole("region", { name: "每日任务" });
  await expect(
    daily.getByRole("link", { name: title, exact: true }),
  ).toBeVisible();
  await page.route("**/api/home", async (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: "UNAVAILABLE", message: "刷新暂时不可用" } },
    }),
  );
  await page.getByRole("button", { name: "刷新首页", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("刷新暂时不可用");
  await expect(
    daily.getByRole("link", { name: title, exact: true }),
  ).toBeVisible();
  await expect(page.locator(".home-page")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await page.unroute("**/api/home");
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(
    daily.getByRole("link", { name: title, exact: true }),
  ).toBeVisible();
});

test("首页Todo仅展示本人未完成记录，限制六项并跳转完整Markdown详情", async ({
  page,
}) => {
  const request = page.request;
  const created: PersonalItem[] = [];
  async function createItem(kind: PersonalItemKind, content: string) {
    const response = await request.post("/api/personal-items", {
      data: { kind, content },
    });
    expect(response.status()).toBe(201);
    const item: PersonalItem = await response.json();
    created.push(item);
    return item;
  }
  const expectedTotal = homeTodoLimit + 2;
  const title = `首页Todo完整详情-${Date.now()}`;
  const content = `# ${title}\n\n**正文加粗内容**\n\n- [ ] 继续处理第一步\n\n${Array.from({ length: 70 }, (_, index) => `完整正文第${index}段，保留Markdown内容。`).join("\n\n")}\n\n首页Todo完整正文结尾`;
  try {
    for (let index = 0; index < expectedTotal - 1; index++)
      await createItem("todo", `首页未完成Todo-${index}\n\n继续推进这件事。`);
    const target = await createItem("todo", content);
    const completed = await createItem("todo", "首页已完成Todo不应显示");
    expect(
      (
        await request.patch(`/api/personal-items/todo/${completed.id}`, {
          data: { expectedVersion: completed.version, status: "completed" },
        })
      ).status(),
    ).toBe(200);
    const note = await createItem("note", "首页便签不应显示为Todo");
    const response = await request.get("/api/home");
    expect(response.status()).toBe(200);
    const overview: HomeOverview = await response.json();
    expect(homeTodoLimit).toBe(6);
    expect(overview.todos.total).toBe(expectedTotal);
    expect(overview.todos.items).toHaveLength(homeTodoLimit);
    expect(
      overview.todos.items.every(
        (item) => item.kind === "todo" && item.status === "in_progress",
      ),
    ).toBe(true);
    expect(overview.todos.items.some((item) => item.id === target.id)).toBe(
      true,
    );
    expect(overview.todos.items.some((item) => item.id === completed.id)).toBe(
      false,
    );

    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.goto("/home");
    const todos = page.getByRole("region", { name: "Todo List", exact: true });
    await expect(todos).toBeVisible();
    await expect(todos).toHaveAttribute("aria-labelledby", "home-todos-title");
    await expect(todos.locator(".todo-row")).toHaveCount(homeTodoLimit);
    await expect(todos.locator(".section-count")).toHaveText(
      String(expectedTotal),
    );
    await expect(todos).not.toContainText(completed.content);
    await expect(todos).not.toContainText(note.content);
    for (const item of overview.todos.items) {
      await expect(
        todos.getByRole("link", {
          name: `查看Todo：${item.title}`,
          exact: true,
        }),
      ).toHaveAttribute("href", `/notes?kind=todo&item=${item.id}`);
    }
    const all = todos.getByRole("link", {
      name: `查看全部 ${expectedTotal} 项`,
      exact: true,
    });
    await expect(all).toHaveAttribute("href", "/notes?kind=todo");
    await expect(
      todos.getByRole("link", { name: "全部Todo", exact: true }),
    ).toHaveAttribute("href", "/notes?kind=todo");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await waitForHomeMotion(page);
    await expectNoHorizontalOverflow(page, "todos-desktop");
    await todos.screenshot({
      path: "test-results/home-todos-desktop.png",
      animations: "disabled",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForHomeMotion(page);
    await expectNoHorizontalOverflow(page, "todos-mobile");
    await todos.screenshot({
      path: "test-results/home-todos-mobile.png",
      animations: "disabled",
    });
    await page
      .getByRole("button", { name: "切换到深色模式", exact: true })
      .click();
    await expectNoHorizontalOverflow(page, "todos-mobile-dark");
    await todos.screenshot({
      path: "test-results/home-todos-mobile-dark.png",
      animations: "disabled",
    });
    await page.setViewportSize({ width: 1440, height: 1100 });
    await todos
      .getByRole("link", { name: `查看Todo：${title}`, exact: true })
      .click();
    await expect(page).toHaveURL(/\/notes$/);
    const detail = page.getByRole("dialog", { name: "待办详情", exact: true });
    await expect(detail).toBeVisible();
    await expect(detail).toContainText(title);
    await expect(detail).toContainText("首页Todo完整正文结尾");
    await expect(detail.locator(".rich-document strong")).toHaveText(
      "正文加粗内容",
    );
    await expect(
      page
        .getByRole("group", { name: "记录类型筛选", exact: true })
        .getByRole("button", { name: "Todo", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    const saved: PersonalItem = await (
      await request.get(`/api/personal-items/todo/${target.id}`)
    ).json();
    expect(saved.content).toBe(content);
    expect(saved.version).toBe(target.version);
    await detail.getByRole("button", { name: "关闭", exact: true }).click();
    await page
      .locator(".sidebar")
      .getByRole("link", { name: "首页", exact: true })
      .click();
    await todos
      .getByRole("link", { name: `查看全部 ${expectedTotal} 项`, exact: true })
      .click();
    await expect(page).toHaveURL(/\/notes$/);
    await expect(
      page.getByRole("dialog", { name: "待办详情", exact: true }),
    ).toBeHidden();
    await expect(
      page
        .getByRole("group", { name: "记录类型筛选", exact: true })
        .getByRole("button", { name: "Todo", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.locator('[data-testid^="personal-item-todo-"]'),
    ).toHaveCount(expectedTotal + 1);
    await expect(page.getByTestId(`personal-item-note-${note.id}`)).toHaveCount(
      0,
    );
  } finally {
    for (const item of created)
      await request.delete(`/api/personal-items/${item.kind}/${item.id}`);
  }
});
