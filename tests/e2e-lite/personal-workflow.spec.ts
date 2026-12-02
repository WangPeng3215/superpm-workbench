import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/login");
  await expect(page).toHaveTitle("superPM-workbench-lite · 本地个人版");
  await page.getByRole("textbox", { name: "账号", exact: true }).fill("admin");
  await page
    .getByRole("textbox", { name: "密码", exact: true })
    .fill("admin123");
  await page.getByRole("button", { name: "立即登录", exact: true }).click();
  await expect(page).toHaveURL(/\/requirements$/);
}

async function confirmAction(page: Page, name: string) {
  await page
    .locator(".el-message-box:visible")
    .getByRole("button", { name, exact: true })
    .click();
}

test("Lite 登录与设置没有团队、角色和成员入口，直接访问也被拦截", async ({
  page,
}) => {
  await page.goto("/login");
  await expect(
    page.getByRole("button", { name: "立即注册", exact: true }),
  ).toHaveCount(0);
  await login(page);
  const health = await (await page.request.get("/api/health")).json();
  expect(health).toMatchObject({ edition: "lite", databaseEngine: "sqlite" });
  await expect(
    page.getByRole("link", { name: "团队管理", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "我的权限", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "团队管理", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.goto("/settings");
  await expect(
    page.getByRole("heading", { name: "superPM-workbench-lite", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("SQLite，本机单人使用", { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "打开团队管理" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "查看我的权限" })).toHaveCount(0);
  await page.goto("/team");
  await expect(page).toHaveURL(/\/requirements$/);
  await page.goto("/permissions");
  await expect(page).toHaveURL(/\/requirements$/);
  expect((await page.request.get("/api/team")).status()).toBe(403);
});

test("Lite 真实浏览器完成个人项目、需求、自己执行确认与交付验收", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await login(page);
  const me = await (await page.request.get("/api/auth/me")).json();
  const stamp = Date.now();
  const projectName = `Lite 个人项目 ${stamp}`;
  await page.goto("/projects");
  await page.getByRole("button", { name: "新建项目", exact: true }).click();
  const projectDialog = page.getByRole("dialog", { name: "新建项目" });
  await projectDialog
    .getByRole("textbox", { name: "项目名称", exact: true })
    .fill(projectName);
  const projectCreated = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/projects",
  );
  await projectDialog
    .getByRole("button", { name: "创建项目", exact: true })
    .click();
  const projectResponse = await projectCreated;
  expect(projectResponse.status(), await projectResponse.text()).toBe(201);
  const { project } = await projectResponse.json();
  await expect(
    page.getByRole("heading", { name: projectName, exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^成员/ })).toHaveCount(0);
  await page.getByRole("button", { name: "开始项目", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "开始项目", exact: true })
    .click();
  await expect(page.locator(".project-status .el-tag").first()).toHaveText(
    "进行中",
  );

  const requirementResponse = await page.request.post("/api/requirements", {
    data: {
      name: `Lite 需求 ${stamp}`,
      projectId: project.id,
      proposedAt: "2026-12-02",
      acceptanceCriteria: "个人流程可完成，内容可保存",
    },
  });
  expect(requirementResponse.status(), await requirementResponse.text()).toBe(
    201,
  );
  const requirement = await requirementResponse.json();
  await page.reload();
  await page.getByRole("tab", { name: "项目需求", exact: true }).click();
  await expect(page.getByRole("tabpanel", { name: "项目需求" })).toContainText(
    requirement.name,
  );
  await page.getByRole("tab", { name: "执行任务", exact: true }).click();
  await page.getByRole("button", { name: "拆分任务", exact: true }).click();
  const taskForm = page.getByRole("dialog", { name: "拆分项目任务" });
  const taskTitle = `Lite 自己执行与确认 ${stamp}`;
  await taskForm.getByRole("textbox", { name: /任务名称$/ }).fill(taskTitle);
  await expect(taskForm.getByText("执行人", { exact: true })).toHaveCount(0);
  await expect(taskForm.getByText("确认人", { exact: true })).toHaveCount(0);
  await taskForm
    .locator(".el-form-item")
    .filter({ hasText: "关联末级需求" })
    .locator(".el-select")
    .click();
  await page
    .getByRole("option", {
      name: `${requirement.requirementNo} · ${requirement.name}`,
      exact: true,
    })
    .click();
  const taskCreated = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/projects/${project.id}/tasks`,
  );
  await taskForm.getByRole("button", { name: "保存任务", exact: true }).click();
  const taskResponse = await taskCreated;
  expect(taskResponse.status(), await taskResponse.text()).toBe(201);
  const task = await taskResponse.json();
  expect(task).toMatchObject({
    title: taskTitle,
    requirementId: requirement.id,
    assigneeUserId: me.id,
    confirmerUserId: me.id,
  });
  const drawer = page.locator(".el-drawer:visible");
  await expect(drawer).toContainText(taskTitle);
  await drawer.getByRole("button", { name: "开始处理", exact: true }).click();
  await confirmAction(page, "开始处理");
  await expect(drawer).toContainText("进行中");
  await drawer.getByRole("button", { name: "提交确认", exact: true }).click();
  const taskSubmit = page.getByRole("dialog", { name: "提交任务进展" });
  await taskSubmit
    .getByRole("textbox", { name: "处理说明", exact: true })
    .fill("个人执行完成并自检");
  await taskSubmit
    .getByRole("button", { name: "提交确认", exact: true })
    .click();
  await expect(drawer).toContainText("待确认");
  await drawer.getByRole("button", { name: "通过确认", exact: true }).click();
  await confirmAction(page, "通过确认");
  await expect(drawer).toContainText("已完成");
  expect(
    (await (await page.request.get(`/api/project-tasks/${task.id}`)).json())
      .status,
  ).toBe("completed");
  await drawer.locator(".el-drawer__close-btn").click();

  await page.getByRole("tab", { name: "交付验收", exact: true }).click();
  const panel = page.getByRole("tabpanel", { name: "交付验收" });
  await panel.getByRole("button", { name: "新增批次", exact: true }).click();
  const deliveryForm = page.getByRole("dialog", { name: "新增交付批次" });
  await deliveryForm
    .getByRole("textbox", { name: /批次名称$/ })
    .fill(`Lite 个人交付 ${stamp}`);
  await expect(
    deliveryForm.getByText("验收负责人", { exact: true }),
  ).toHaveCount(0);
  const deliveryCreated = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/projects/${project.id}/deliveries`,
  );
  await deliveryForm
    .getByRole("button", { name: "创建批次", exact: true })
    .click();
  const deliveryResponse = await deliveryCreated;
  expect(deliveryResponse.status(), await deliveryResponse.text()).toBe(201);
  const delivery = await deliveryResponse.json();
  expect(delivery.acceptanceOwnerUserId).toBe(me.id);
  await panel.getByRole("button", { name: "确认范围", exact: true }).click();
  const scope = page.getByRole("dialog", { name: "确认交付范围" });
  await scope
    .locator("label.el-checkbox")
    .filter({ hasText: requirement.name })
    .click();
  await scope.getByRole("button", { name: "确认范围", exact: true }).click();
  await expect(panel).toContainText(requirement.name);
  await panel.getByRole("button", { name: "提交验收", exact: true }).click();
  const acceptance = page.getByRole("dialog", { name: "提交交付验收" });
  await acceptance
    .getByRole("textbox", { name: "不可变文本证据", exact: true })
    .fill("本机个人版浏览器验收完成");
  await acceptance
    .getByRole("button", { name: "提交给验收人", exact: true })
    .click();
  await expect(panel.getByRole("heading", { name: /待验收/ })).toBeVisible();
  await panel
    .locator("label.el-radio-button")
    .filter({ hasText: /^通过$/ })
    .click();
  await panel
    .getByRole("button", { name: "提交验收结果", exact: true })
    .click();
  await expect(panel.locator(".history-section")).toContainText("通过");
  const rounds = await (
    await page.request.get(`/api/deliveries/${delivery.id}/acceptance-rounds`)
  ).json();
  expect(rounds[0]).toMatchObject({ status: "passed", submittedBy: me.id });
  mkdirSync(".local/validation", { recursive: true });
  await page.screenshot({
    path: ".local/validation/lite-browser.png",
    fullPage: true,
  });
  expect(browserErrors).toEqual([]);
});
