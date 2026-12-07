import { expect, test, type Page } from "@playwright/test";

interface Item {
  kind: "note";
  id: number;
  title: string;
  content: string;
  status: null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
function initialItem(): Item {
  return {
    kind: "note",
    id: 71,
    title: "回归旧标题",
    content: "原始正文",
    status: null,
    version: 1,
    createdAt: "2026-12-07T02:00:00.000Z",
    updatedAt: "2026-12-07T02:00:00.000Z",
  };
}
const row = (page: Page) => page.getByTestId("personal-item-note-71");
const editor = (page: Page) =>
  page.locator('[contenteditable="true"][aria-label="待办内容"]');

async function mockItems(page: Page, empty = false) {
  const state = {
    item: empty ? null : initialItem(),
    failSave: false,
    failDelete: false,
  };
  const patches: Record<string, unknown>[] = [],
    creates: Record<string, unknown>[] = [];
  const errors: string[] = [];
  let deletes = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/personal-items**", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/personal-items") {
      const q = url.searchParams.get("q") ?? "";
      const item = state.item;
      const entries =
        item && (item.content + item.title).includes(q)
          ? [{ ...item, preview: item.content.slice(0, 500) }]
          : [];
      await route.fulfill({
        json: entries.map(({ content: _content, ...summary }) => summary),
      });
      return;
    }
    if (request.method() === "GET") {
      await route.fulfill(
        state.item
          ? { json: state.item }
          : {
              status: 404,
              json: { error: { code: "NOT_FOUND", message: "记录不存在" } },
            },
      );
      return;
    }
    if (request.method() === "DELETE") {
      deletes++;
      if (state.failDelete) {
        await route.fulfill({
          status: 503,
          json: { error: { code: "UNAVAILABLE", message: "模拟删除失败" } },
        });
        return;
      }
      state.item = null;
      await route.fulfill({ status: 204 });
      return;
    }
    const values = request.postDataJSON() as Record<string, unknown>;
    if (request.method() === "POST") creates.push(values);
    else patches.push(values);
    if (state.failSave) {
      await route.fulfill({
        status: 503,
        json: { error: { code: "UNAVAILABLE", message: "模拟便签保存失败" } },
      });
      return;
    }
    if (request.method() === "PATCH" && !state.item) {
      await route.fulfill({
        status: 404,
        json: { error: { code: "NOT_FOUND", message: "记录不存在" } },
      });
      return;
    }
    if (
      request.method() === "PATCH" &&
      values.expectedVersion !== state.item!.version
    ) {
      await route.fulfill({
        status: 409,
        json: {
          error: { code: "VERSION_CONFLICT", message: "记录已在其他位置更新" },
        },
      });
      return;
    }
    state.item = {
      ...(state.item ?? { ...initialItem(), title: "" }),
      content: String(values.content),
      version: request.method() === "POST" ? 1 : state.item!.version + 1,
      updatedAt: "2026-12-07T03:00:00.000Z",
    };
    await route.fulfill({
      status: request.method() === "POST" ? 201 : 200,
      json: state.item,
    });
  });
  return {
    state,
    patches,
    creates,
    errors,
    get deletes() {
      return deletes;
    },
  };
}

async function editExisting(page: Page) {
  await page.goto("/notes");
  await row(page).click();
  const detail = page.getByRole("dialog", { name: "待办详情", exact: true });
  await expect(detail).toContainText("原始正文");
  await detail.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(editor(page)).toContainText("原始正文");
  return page.getByRole("dialog", { name: "编辑待办", exact: true });
}

test("便签回归：统一编辑只更新正文，保留旧标题与版本保护", async ({ page }) => {
  const fixture = await mockItems(page);
  const editing = await editExisting(page);
  await editor(page).fill("使用需求编辑器更新的正文");
  await editing.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "待办详情", exact: true }),
  ).toContainText("使用需求编辑器更新的正文");
  expect(fixture.patches).toHaveLength(1);
  expect(fixture.patches[0]).toMatchObject({ expectedVersion: 1 });
  expect(fixture.patches[0]).not.toHaveProperty("title");
  expect(fixture.state.item!.title).toBe("回归旧标题");
  expect(fixture.state.item!.version).toBe(2);
  expect(fixture.errors).toEqual([]);
});

test("便签回归：保存失败保留弹窗与输入，重试后才进入详情", async ({ page }) => {
  const fixture = await mockItems(page);
  const editing = await editExisting(page);
  fixture.state.failSave = true;
  await editor(page).fill("失败后必须保留的便签草稿");
  const failed = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" && response.status() === 503,
  );
  await editing.getByRole("button", { name: "保存", exact: true }).click();
  await failed;
  await expect(editing).toBeVisible();
  await expect(editor(page)).toContainText("失败后必须保留的便签草稿");
  expect(fixture.state.item!.content).toBe("原始正文");
  fixture.state.failSave = false;
  await editing.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "待办详情", exact: true }),
  ).toContainText("失败后必须保留的便签草稿");
  expect(fixture.patches).toHaveLength(2);
  expect(fixture.state.item!.content).toContain("失败后必须保留的便签草稿");
  expect(fixture.errors).toEqual([]);
});

test("便签回归：外部修改返回409，保留本地输入且不覆盖远端", async ({
  page,
}) => {
  const fixture = await mockItems(page);
  const editing = await editExisting(page);
  fixture.state.item = {
    ...fixture.state.item!,
    content: "MCP或其他窗口的新正文",
    version: 2,
  };
  await editor(page).fill("当前窗口仍需保留的草稿");
  const conflict = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" && response.status() === 409,
  );
  await editing.getByRole("button", { name: "保存", exact: true }).click();
  await conflict;
  await expect(editing).toBeVisible();
  await expect(editor(page)).toContainText("当前窗口仍需保留的草稿");
  expect(fixture.patches).toHaveLength(1);
  expect(fixture.patches[0]?.expectedVersion).toBe(1);
  expect(fixture.state.item!.content).toBe("MCP或其他窗口的新正文");
  expect(fixture.state.item!.version).toBe(2);
  expect(fixture.errors).toEqual([]);
});

test("便签回归：其他窗口物理删除后保存返回404，不把草稿重新创建", async ({
  page,
}) => {
  const fixture = await mockItems(page);
  const editing = await editExisting(page);
  fixture.state.item = null;
  await editor(page).fill("已经删除但仍可复制的本地草稿");
  const missing = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" && response.status() === 404,
  );
  await editing.getByRole("button", { name: "保存", exact: true }).click();
  await missing;
  await expect(editor(page)).toContainText("已经删除但仍可复制的本地草稿");
  expect(fixture.state.item).toBeNull();
  expect(fixture.creates).toEqual([]);
  expect(fixture.patches).toHaveLength(1);
  expect(fixture.errors).toEqual([]);
});

test("便签回归：新建失败不清空内容，重试仅生成一条独立记录", async ({
  page,
}) => {
  const fixture = await mockItems(page, true);
  fixture.state.failSave = true;
  await page.goto("/notes");
  await page.getByRole("button", { name: "添加待办", exact: true }).click();
  const adding = page.getByRole("dialog", { name: "添加待办", exact: true });
  await adding.getByRole("radio", { name: "便签", exact: true }).check();
  await editor(page).fill("尚未创建成功的新便签草稿");
  const failed = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && response.status() === 503,
  );
  await adding.getByRole("button", { name: "保存", exact: true }).click();
  await failed;
  await expect(editor(page)).toContainText("尚未创建成功的新便签草稿");
  expect(fixture.state.item).toBeNull();
  fixture.state.failSave = false;
  await adding.getByRole("button", { name: "保存", exact: true }).click();
  await expect(adding).toBeHidden();
  await expect(row(page)).toContainText("尚未创建成功的新便签草稿");
  expect(fixture.creates).toHaveLength(2);
  expect(fixture.creates.every((body) => body.kind === "note")).toBe(true);
  expect(fixture.state.item!.version).toBe(1);
  expect(fixture.errors).toEqual([]);
});

test("便签回归：删除失败保留条目，重试物理删除后不再显示", async ({ page }) => {
  const fixture = await mockItems(page);
  fixture.state.failDelete = true;
  await page.goto("/notes");
  const remove = () =>
    row(page).getByRole("button", { name: "删除便签 71", exact: true });
  await remove().click();
  const failed = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" && response.status() === 503,
  );
  await page
    .getByRole("dialog", { name: "删除记录", exact: true })
    .getByRole("button", { name: "永久删除", exact: true })
    .click();
  await failed;
  await expect(row(page)).toBeVisible();
  expect(fixture.state.item).not.toBeNull();
  fixture.state.failDelete = false;
  await remove().click();
  await page
    .getByRole("dialog", { name: "删除记录", exact: true })
    .getByRole("button", { name: "永久删除", exact: true })
    .click();
  await expect(row(page)).toHaveCount(0);
  expect(fixture.deletes).toBe(2);
  expect(fixture.state.item).toBeNull();
  expect(fixture.errors).toEqual([]);
});
