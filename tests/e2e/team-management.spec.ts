import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

const password = "Team-test-123";
let sequence = 0;
const uniqueName = (prefix: string) => `${prefix}${Date.now()}${++sequence}`;

async function createUser(request: APIRequestContext, prefix = "team") {
  const response = await request.post("/api/team/users", {
    data: {
      username: uniqueName(prefix),
      displayName: uniqueName("测试人员"),
      password,
    },
  });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function openUser(page: Page, username: string) {
  await page.goto("/team");
  await page
    .getByRole("textbox", { name: "搜索人员", exact: true })
    .fill(username);
  await page.getByRole("button", { name: "查询人员", exact: true }).click();
  await page.getByRole("button", { name: username, exact: true }).click();
  return page.getByRole("dialog", { name: "人员资料", exact: true });
}

async function confirmAction(page: Page, title: string, reason: string) {
  const dialog = page.getByRole("dialog", { name: title, exact: true });
  await dialog
    .getByRole("textbox", { name: "操作原因", exact: true })
    .fill(reason);
  await dialog.getByRole("button", { name: "确认操作", exact: true }).click();
  await expect(dialog).not.toBeVisible();
}

test("管理员从设置进入团队，创建人员并管理资料、角色与账号安全", async ({
  page,
  request,
}) => {
  test.setTimeout(60000);
  await page.goto("/settings");
  await page.getByRole("link", { name: "打开团队管理", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "团队管理", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "新建人员", exact: true }).click();
  const create = page.getByRole("dialog", { name: "新建人员", exact: true });
  const username = uniqueName("create");
  await create
    .getByRole("textbox", { name: "登录账号", exact: true })
    .fill(username);
  await create
    .getByRole("textbox", { name: "显示名称", exact: true })
    .fill("团队测试人员");
  await create.getByLabel("初始密码", { exact: true }).fill(password);
  await create.getByRole("button", { name: "创建人员", exact: true }).click();
  await expect(create).not.toBeVisible();
  const detail = await openUser(page, username);
  await detail
    .getByRole("textbox", { name: "显示名称", exact: true })
    .fill("更新后的团队人员");
  await detail.getByRole("button", { name: "保存资料", exact: true }).click();
  await expect(detail.getByRole("status")).toContainText("人员资料已保存");
  await detail
    .getByRole("button", { name: "分配团队角色", exact: true })
    .click();
  const role = page.getByRole("dialog", { name: "分配团队角色", exact: true });
  await role
    .getByRole("combobox", { name: "团队角色", exact: true })
    .press("ArrowDown");
  await page.getByRole("option", { name: "团队管理员", exact: true }).click();
  await confirmAction(page, "分配团队角色", "负责团队人员管理");
  await expect(detail.getByTestId("team-user-role")).toHaveText("团队管理员");
  await detail.getByRole("button", { name: "停用账号", exact: true }).click();
  await confirmAction(page, "停用账号", "人员暂时离岗");
  await expect(detail.getByTestId("team-user-status")).toHaveText("已停用");
  await detail.getByRole("button", { name: "启用账号", exact: true }).click();
  await confirmAction(page, "启用账号", "人员回归团队");
  await detail.getByRole("button", { name: "重置密码", exact: true }).click();
  await page
    .getByRole("dialog", { name: "重置密码", exact: true })
    .getByLabel("新密码", { exact: true })
    .fill("Reset-test-456");
  await confirmAction(page, "重置密码", "本人申请恢复登录");
  await detail
    .getByRole("button", { name: "撤销全部会话", exact: true })
    .click();
  await confirmAction(page, "撤销全部会话", "安全检查后重新登录");
  await detail
    .getByRole("button", { name: "关闭人员资料", exact: true })
    .click();
  await page.getByRole("button", { name: "操作审计", exact: true }).click();
  await expect(page.getByTestId("team-audit-list")).toContainText(
    "本人申请恢复登录",
  );
  const listed = await (
    await request.get(`/api/team/users?q=${username}`)
  ).json();
  expect(listed.items[0]).toMatchObject({
    displayName: "更新后的团队人员",
    teamRole: "team_admin",
    status: "active",
    mustChangePassword: true,
  });
  expect(JSON.stringify(listed)).not.toContain("Reset-test-456");
});

test("团队信息版本冲突保留输入并显式加载最新版本", async ({ page }) => {
  await page.goto("/team");
  await page.getByRole("button", { name: "团队信息", exact: true }).click();
  const name = page.getByRole("textbox", { name: "团队名称", exact: true });
  const draft = uniqueName("保留的团队名称");
  await name.fill(draft);
  await page.route("**/api/team", async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    return route.fulfill({
      status: 409,
      json: {
        error: {
          code: "VERSION_CONFLICT",
          message: "团队信息已被其他管理员修改",
        },
      },
    });
  });
  await page.getByRole("button", { name: "保存团队信息", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "输入已保留" }),
  ).toBeVisible();
  await expect(name).toHaveValue(draft);
  await page
    .getByRole("button", { name: "加载最新版本并保留输入", exact: true })
    .click();
  await expect(name).toHaveValue(draft);
  await page.unroute("**/api/team");
  await page.getByRole("button", { name: "保存团队信息", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "团队信息已保存" }),
  ).toBeVisible();
});

test("普通成员没有管理入口，可查看本人权限和固定角色说明", async ({
  browser,
  request,
}) => {
  const user = await createUser(request, "member");
  const context = await browser.newContext();
  try {
    expect(
      (
        await context.request.post("/api/auth/login", {
          data: { username: user.username, password },
        })
      ).ok(),
    ).toBeTruthy();
    expect(
      (
        await context.request.post("/api/auth/change-password", {
          data: { oldPassword: password, newPassword: "Member-personal-456" },
        })
      ).ok(),
    ).toBeTruthy();
    expect(
      (
        await context.request.post("/api/auth/login", {
          data: { username: user.username, password: "Member-personal-456" },
        })
      ).ok(),
    ).toBeTruthy();
    const page = await context.newPage();
    await page.goto("/permissions");
    await expect(
      page.getByRole("heading", { name: "我的权限", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "团队管理", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByTestId("team-permission-preview")).toContainText(
      "普通成员",
    );
    await expect(page.getByTestId("team-permission-preview")).toContainText(
      "尚未加入任何项目",
    );
    await expect(page.getByTestId("team-role-catalog")).toContainText(
      "项目负责人",
    );
    await page.goto("/team");
    await expect(page).toHaveURL(new RegExp("/permissions$"));
    expect((await context.request.get("/api/team/users")).status()).toBe(403);
  } finally {
    await context.close();
  }
});

test("管理员只查看责任标识并将停用人员的责任交给有效项目成员", async ({
  page,
  request,
}) => {
  test.setTimeout(60000);
  const from = await createUser(request, "from");
  const target = await createUser(request, "target");
  let project = (
    await (
      await request.post("/api/projects", {
        data: {
          name: uniqueName("交接项目"),
          goal: "不应在团队管理中展示的正文",
        },
      })
    ).json()
  ).project;
  for (const user of [from, target]) {
    const response = await request.post(`/api/projects/${project.id}/members`, {
      data: {
        userId: user.id,
        roles:
          user.id === from.id ? ["owner", "product_owner"] : ["contributor"],
        expectedVersion: project.version,
      },
    });
    expect(response.ok()).toBeTruthy();
    project = (await response.json()).project;
  }
  const leads = await request.patch(`/api/projects/${project.id}/leads`, {
    data: {
      ownerUserId: from.id,
      productOwnerUserId: from.id,
      expectedVersion: project.version,
    },
  });
  expect(leads.ok()).toBeTruthy();
  expect(
    (
      await request.post(`/api/team/users/${from.id}/status`, {
        data: {
          status: "disabled",
          expectedVersion: from.version,
          reason: "紧急离岗冻结",
        },
      })
    ).ok(),
  ).toBeTruthy();
  const detail = await openUser(page, from.username);
  await detail.getByRole("button", { name: "责任交接", exact: true }).click();
  const impact = detail.getByTestId("team-responsibility-impact");
  await expect(impact).toContainText(project.projectNo);
  await expect(impact).not.toContainText("不应在团队管理中展示的正文");
  await impact
    .getByRole("button", { name: `交接 ${project.projectNo}`, exact: true })
    .click();
  const transfer = page.getByRole("dialog", {
    name: "交接项目责任",
    exact: true,
  });
  await transfer
    .getByRole("combobox", { name: "接收人员", exact: true })
    .press("ArrowDown");
  await page
    .getByRole("option", {
      name: `${target.displayName}（${target.username}）`,
      exact: true,
    })
    .click();
  await confirmAction(page, "交接项目责任", "离岗责任交接");
  await expect(impact).toContainText("没有待交接责任");
  const transferred = await (
    await request.get(`/api/projects/${project.id}`)
  ).json();
  expect(transferred.project.ownerUserId).toBe(target.id);
  expect(transferred.project.productOwnerUserId).toBe(target.id);
});

test("团队列表加载失败可重试，窄屏角色说明不撑开页面", async ({ page }) => {
  await page.setViewportSize({ width: 540, height: 800 });
  await page.route("**/api/team/users?**", (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: "TEMPORARY", message: "人员列表暂不可用" } },
    }),
  );
  await page.goto("/team");
  await expect(
    page.getByRole("alert").filter({ hasText: "人员列表暂不可用" }),
  ).toBeVisible();
  await page.unroute("**/api/team/users?**");
  await page.getByRole("button", { name: "重新加载人员", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "人员列表暂不可用" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "角色与权限", exact: true }).click();
  await expect(page.getByTestId("team-role-catalog")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByTestId("team-role-catalog").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: test.info().outputPath("team-role-catalog-narrow.png"),
    fullPage: true,
  });
});

test("初始账号强制改密且改密后重新登录", async ({ browser, request }) => {
  const user = await createUser(request, "first");
  const context = await browser.newContext();
  try {
    expect(
      (
        await context.request.post("/api/auth/login", {
          data: { username: user.username, password },
        })
      ).ok(),
    ).toBeTruthy();
    const page = await context.newPage();
    await page.goto("/permissions");
    const dialog = page.getByRole("dialog", { name: "修改密码", exact: true });
    await expect(dialog).toContainText("首次登录或密码已重置");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "取消", exact: true }),
    ).toHaveCount(0);
    await dialog.getByPlaceholder("请输入原密码").fill(password);
    await dialog.getByPlaceholder("至少 6 位").fill("Personal-password-789");
    await dialog
      .getByPlaceholder("再次输入新密码")
      .fill("Personal-password-789");
    await dialog.getByRole("button", { name: "确认修改", exact: true }).click();
    await expect(page).toHaveURL(new RegExp("/login$"));
    expect((await context.request.get("/api/auth/me")).status()).toBe(401);
    expect(
      (
        await context.request.post("/api/auth/login", {
          data: { username: user.username, password: "Personal-password-789" },
        })
      ).ok(),
    ).toBeTruthy();
    await page.goto("/permissions");
    await expect(dialog).not.toBeVisible();
    await expect(
      page.getByRole("heading", { name: "我的权限", exact: true }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test("服务器设置展示维护说明并隐藏本地存储与自更新", async ({ page }) => {
  await page.route("**/api/system", async (route) => {
    const response = await route.fetch();
    return route.fulfill({
      json: {
        ...(await response.json()),
        serverMode: true,
        homePath: "",
        databasePath: "",
        workspacePath: "",
      },
    });
  });
  await page.goto("/settings");
  await expect(
    page.getByRole("heading", { name: "服务器维护", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "本地存储", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "版本与更新", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("main")).toContainText("离线命令");
});
