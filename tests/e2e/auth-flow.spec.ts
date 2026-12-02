import { expect, test, type Page } from "@playwright/test";

// auth-flow 项目未配置 storageState：浏览器与 request 夹具均以未登录状态起步，
// 专用于验证登录 / 退出 / 改密流程本身。

// 登录页表单在浅色（ClassicTheme .cf-*）与深色（DarkTheme .df-*）主题下结构一致，
// 统一用 autocomplete 属性定位输入框、按钮文案定位提交按钮
function usernameInput(page: Page) {
  return page.locator("input[autocomplete='username']");
}
function passwordInput(page: Page) {
  return page.locator("input[autocomplete='current-password']");
}
function submitButton(page: Page) {
  return page.getByRole("button", { name: "立即登录" });
}
// 右上角用户区下拉菜单项
async function openUserMenu(page: Page, command: string) {
  await page.locator(".user-trigger").click();
  await page
    .locator(".el-dropdown-menu__item:visible")
    .getByText(command, { exact: true })
    .click();
}
async function loginViaUi(page: Page, username: string, password: string) {
  await page.goto("/login");
  await usernameInput(page).fill(username);
  await passwordInput(page).fill(password);
  await submitButton(page).click();
}

test("短视口下登录卡片与页脚不重叠", async ({ page }) => {
  await page.setViewportSize({ width: 531, height: 553 });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto("/login");
    if (colorScheme === "dark") {
      await page
        .getByRole("button", { name: "切换到深色模式", exact: true })
        .click();
    }
    const card = page.locator(
      colorScheme === "dark" ? ".t-dark__card" : ".t-classic__card",
    );
    const footer = page.locator(
      colorScheme === "dark" ? ".dark-page-footer" : ".classic-page-footer",
    );
    await expect(card).toBeVisible();
    await expect(card).toHaveCSS("transform", "none");
    const cardBox = await card.boundingBox();
    const footerBox = await footer.boundingBox();
    expect(cardBox).not.toBeNull();
    expect(footerBox).not.toBeNull();
    expect(footerBox!.y).toBeGreaterThanOrEqual(cardBox!.y + cardBox!.height);
  }
});

test("错误密码登录失败并提示", async ({ page }) => {
  await loginViaUi(page, "admin", "wrong-password");
  await expect(page.locator(".cf-error, .df-error")).toContainText(
    "账号或密码错误",
  );
  await expect(page).toHaveURL(/\/login/);
});

test("正确密码登录后进入需求工作台并显示用户名", async ({ page }) => {
  await loginViaUi(page, "admin", "admin123");
  await expect(page).toHaveURL(/\/requirements/);
  // 右上角用户区显示种子账号显示名
  await expect(page.locator(".user-trigger strong")).toHaveText("管理员");
  // 侧栏底部保留系统设置入口
  await expect(
    page.locator(".sidebar-bottom").getByText("系统设置"),
  ).toBeVisible();
});

test("退出登录后访问受保护页面回到登录页", async ({ page }) => {
  await loginViaUi(page, "admin", "admin123");
  await expect(page).toHaveURL(/\/requirements/);
  await openUserMenu(page, "退出登录");
  await page.getByRole("button", { name: "退出", exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
  // 未登录访问受保护路由：守卫重定向回登录页并携带回跳地址
  await page.goto("/requirements");
  await expect(page).toHaveURL(/\/login\?redirect=/);
});

test("修改密码后旧密码失效、新密码可登录", async ({ page, request }) => {
  await loginViaUi(page, "admin", "admin123");
  await expect(page).toHaveURL(/\/requirements/);
  await openUserMenu(page, "修改密码");
  const dialog = page.locator(".el-dialog");
  await dialog.getByPlaceholder("请输入原密码").fill("admin123");
  await dialog.getByPlaceholder("至少 6 位").fill("newpass456");
  await dialog.getByPlaceholder("再次输入新密码").fill("newpass456");
  const passwordChanged = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/auth/change-password",
  );
  await dialog.getByRole("button", { name: "确认修改" }).click();
  const passwordResponse = await passwordChanged;
  expect(passwordResponse.status(), await passwordResponse.text()).toBe(200);
  await expect(page.locator(".el-message")).toContainText(
    "密码已修改，请使用新密码重新登录",
  );
  // 修改密码后会清除当前会话并自动回到登录页
  await expect(page).toHaveURL(/\/login/);
  // 旧密码已失效
  const oldLogin = await request.post("/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  expect(oldLogin.status()).toBe(401);
  // 新密码可登录，随后恢复默认密码避免影响其他用例
  const newLogin = await request.post("/api/auth/login", {
    data: { username: "admin", password: "newpass456" },
  });
  expect(newLogin.ok()).toBeTruthy();
  const restore = await request.post("/api/auth/change-password", {
    data: { oldPassword: "newpass456", newPassword: "admin123" },
  });
  expect(restore.ok()).toBeTruthy();
});

test("注册新账号后进入独立工作台，看不到任何他人数据", async ({ page }) => {
  const username = `e2e${Date.now().toString().slice(-8)}`;
  await page.goto("/login");
  // 登录页切换到注册形态：同屏切换，不清空已输入的错误提示
  await page.getByRole("button", { name: "立即注册" }).click();
  await usernameInput(page).fill(username);
  // 注册形态下两个密码框分别输入新密码与确认密码
  const passwords = page.locator("input[type='password']");
  await passwords.nth(0).fill("secret123");
  await passwords.nth(1).fill("secret123");
  await page.getByRole("button", { name: "注册并登录" }).click();
  await expect(page).toHaveURL(/\/requirements/);
  // 右上角显示新账号显示名，且不带超管标识
  await expect(page.locator(".user-trigger strong")).toHaveText(username);
  await expect(page.locator(".user-badge")).toHaveCount(0);
  // 新账号的工作台是空的：admin 及其他用例造的数据一条都不可见
  const listed = await page.request.get("/api/requirements");
  expect(listed.ok()).toBeTruthy();
  expect((await listed.json()).items).toHaveLength(0);
});

test("注册时两次密码不一致会本地拦截", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "立即注册" }).click();
  await usernameInput(page).fill("e2e_mismatch");
  const passwords = page.locator("input[type='password']");
  await passwords.nth(0).fill("secret123");
  await passwords.nth(1).fill("secret456");
  await page.getByRole("button", { name: "注册并登录" }).click();
  await expect(page.locator(".cf-error, .df-error")).toContainText(
    "两次输入的密码不一致",
  );
  await expect(page).toHaveURL(/\/login/);
});

test("登录页不展示任何初始账号信息", async ({ page }) => {
  await page.goto("/login");
  const body = page.locator("body");
  // 公网部署时登录页是唯一对外的门面，不能把初始凭据写在上面
  await expect(body).not.toContainText("admin123");
  await expect(body).not.toContainText("默认账号");
  // 注册入口保留，账号规则只在注册形态展示
  await expect(
    page.getByRole("button", { name: "立即注册", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "立即注册", exact: true }).click();
  await expect(body).toContainText("账号 3-32 位");
});
