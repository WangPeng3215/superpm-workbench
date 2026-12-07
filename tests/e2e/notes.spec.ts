import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

const prefix = "E2E便签-";
const rows = (page: Page) => page.locator('[data-testid^="personal-item-"]');
const row = (page: Page, kind: string, id: number) =>
  page.getByTestId("personal-item-" + kind + "-" + id);
const editor = (page: Page) =>
  page.locator('[contenteditable="true"][aria-label="待办内容"]');

function todayInBusinessZone() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(
    new Date(),
  );
}

async function cleanup(request: APIRequestContext) {
  const response = await request.get(
    "/api/personal-items?q=" + encodeURIComponent(prefix),
  );
  if (response.ok())
    for (const item of await response.json())
      await request.delete("/api/personal-items/" + item.kind + "/" + item.id);
  const dayResponse = await request.get(
    "/api/daily-tasks?date=" + todayInBusinessZone(),
  );
  if (dayResponse.ok())
    for (const task of (await dayResponse.json()).tasks)
      if (task.title.startsWith(prefix))
        await request.delete("/api/daily-tasks/" + task.id);
}

function startPage(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

test.beforeEach(async ({ request }) => cleanup(request));
test.afterEach(async ({ request }) => cleanup(request));

test("便签：选择类型、需求编辑器弹窗、搜索和双视图、物理删除", async ({
  page,
  request,
}) => {
  const errors = startPage(page);
  const content = prefix + "统一编辑器正文";
  await page.goto("/notes");
  await page.getByRole("button", { name: "添加待办", exact: true }).click();
  const adding = page.getByRole("dialog", { name: "添加待办", exact: true });
  await adding.getByRole("radio", { name: "便签", exact: true }).check();
  await expect(editor(page)).toBeVisible();
  await editor(page).fill(content);
  await adding.getByRole("button", { name: "保存", exact: true }).click();
  await expect(adding).toBeHidden();
  const response = await request.get(
    "/api/personal-items?q=" + encodeURIComponent(content),
  );
  expect(response.ok()).toBeTruthy();
  const [item] = await response.json();
  expect(item.kind).toBe("note");
  expect(item.status).toBeNull();
  await expect(row(page, "note", item.id)).toContainText(content);
  await expect(row(page, "note", item.id).getByRole("checkbox")).toHaveCount(0);

  // 旧便签和新条目共用一份记录；Markdown 正文不包含编辑器 DOM。
  const notes = await (await request.get("/api/notes")).json();
  expect(
    notes.find((note: { id: number }) => note.id === item.id)?.content,
  ).toContain(content);
  const detail = await (
    await request.get("/api/personal-items/note/" + item.id)
  ).json();
  expect(detail.content).toContain(content);
  expect(detail.content).not.toContain('class="tiptap');

  const search = page.getByRole("searchbox", { name: "搜索待办", exact: true });
  await search.fill(content);
  await expect(rows(page)).toHaveCount(1);
  await search.fill("不会匹配的搜索词");
  await expect(rows(page)).toHaveCount(0);
  await search.fill(content);
  await expect(row(page, "note", item.id)).toBeVisible();
  await page.getByRole("button", { name: "便签视图", exact: true }).click();
  await expect(row(page, "note", item.id)).toBeVisible();
  await row(page, "note", item.id).click();
  const viewing = page.getByRole("dialog", { name: "待办详情", exact: true });
  await expect(viewing).toContainText(content);
  await viewing.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(editor(page)).toContainText(content);
  await editor(page).fill(content + "，补充编辑结论");
  await page
    .getByRole("dialog", { name: "编辑待办", exact: true })
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await expect(viewing).toContainText("补充编辑结论");
  await viewing.getByRole("button", { name: "关闭", exact: true }).click();
  await page.reload();
  await expect(row(page, "note", item.id)).toContainText("补充编辑结论");

  // 直接删除，无归档或回收站；取消确认不产生删除请求。
  const remove = () =>
    row(page, "note", item.id).getByRole("button", {
      name: "删除便签 " + item.id,
      exact: true,
    });
  await remove().click();
  await page
    .getByRole("dialog", { name: "删除记录", exact: true })
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await expect(row(page, "note", item.id)).toBeVisible();
  await remove().click();
  await page
    .getByRole("dialog", { name: "删除记录", exact: true })
    .getByRole("button", { name: "永久删除", exact: true })
    .click();
  await expect(row(page, "note", item.id)).toHaveCount(0);
  expect(
    (await request.get("/api/personal-items/note/" + item.id)).status(),
  ).toBe(404);
  expect(
    (
      await request.patch("/api/notes/" + item.id, {
        data: { content: "不能复活" },
      })
    ).status(),
  ).toBe(404);
  await page.reload();
  await expect(row(page, "note", item.id)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("旧便签兼容：转换每日任务仍幂等，统一删除不删除独立任务", async ({
  page,
  request,
}) => {
  const errors = startPage(page);
  const title = prefix + "旧接口与每日任务";
  const created = await request.post("/api/notes", {
    data: {
      title,
      content: "旧正文完整保留",
      type: "work_memo",
      color: "blue",
      isPinned: true,
    },
  });
  expect(created.status()).toBe(201);
  const note = await created.json();
  const first = await request.post("/api/notes/" + note.id + "/convert");
  expect(first.ok()).toBeTruthy();
  const converted = await first.json();
  expect(converted.created).toBe(true);
  const again = await request.post("/api/notes/" + note.id + "/convert");
  const repeated = await again.json();
  expect(repeated.created).toBe(false);
  expect(repeated.task.id).toBe(converted.task.id);

  // 旧归档元数据仍由兼容 API 管理，统一页不再分成另一个便签功能。
  expect(
    (
      await request.patch("/api/notes/" + note.id, {
        data: { isArchived: true },
      })
    ).ok(),
  ).toBeTruthy();
  await page.goto("/notes");
  await expect(row(page, "note", note.id)).toContainText(title);
  await row(page, "note", note.id).click();
  const viewing = page.getByRole("dialog", { name: "待办详情", exact: true });
  await expect(viewing).toContainText("旧正文完整保留");
  await viewing.getByRole("button", { name: "关闭", exact: true }).click();
  await row(page, "note", note.id)
    .getByRole("button", { name: "删除便签 " + note.id, exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "删除记录", exact: true })
    .getByRole("button", { name: "永久删除", exact: true })
    .click();
  await expect(row(page, "note", note.id)).toHaveCount(0);
  const day = await (
    await request.get("/api/daily-tasks?date=" + converted.task.planDate)
  ).json();
  expect(
    day.tasks.filter((task: { id: number }) => task.id === converted.task.id),
  ).toHaveLength(1);
  expect(
    (await request.post("/api/notes/" + note.id + "/convert")).status(),
  ).toBe(404);
  expect(errors).toEqual([]);
});

test("工具箱新建入口：打开统一便签编辑弹窗并保存到同一列表", async ({
  page,
  request,
}) => {
  const errors = startPage(page);
  const content = prefix + "工具箱快速记录";
  await page.goto("/requirements");
  await page.locator(".toolbox-fab").click();
  const panel = page.getByRole("dialog", { name: "快捷工具", exact: true });
  await panel.getByRole("button", { name: /新建便签/ }).click();
  await expect(page).toHaveURL(new RegExp("/notes(?:[?].*)?$"));
  const adding = page.getByRole("dialog", { name: "添加待办", exact: true });
  await expect(adding).toBeVisible();
  await expect(
    adding.getByRole("radio", { name: "便签", exact: true }),
  ).toBeChecked();
  await editor(page).fill(content);
  await adding.getByRole("button", { name: "保存", exact: true }).click();
  await expect(adding).toBeHidden();
  const result = await (
    await request.get("/api/personal-items?q=" + encodeURIComponent(content))
  ).json();
  expect(result).toHaveLength(1);
  expect(result[0].kind).toBe("note");
  await expect(row(page, "note", result[0].id)).toContainText(content);
  await row(page, "note", result[0].id).click();
  await expect(
    page.getByRole("dialog", { name: "待办详情", exact: true }),
  ).toContainText(content);
  expect(errors).toEqual([]);
});
