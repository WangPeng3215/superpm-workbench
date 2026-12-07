import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import type {
  PersonalItem,
  PersonalItemKind,
  PersonalItemSummary,
} from "@superpm/shared";

const prefix = "E2E整合-";
const rows = (p: Page) => p.locator('[data-testid^="personal-item-"]');
const row = (p: Page, i: { kind: PersonalItemKind; id: number }) =>
  p.getByTestId(`personal-item-${i.kind}-${i.id}`);
const editor = (p: Page) =>
  p.locator('[contenteditable="true"][aria-label="待办内容"]');
const filters = (p: Page) =>
  p.getByRole("group", { name: "记录类型筛选", exact: true });
const typeFilter = (p: Page, name: "全部" | "Todo" | "便签") =>
  filters(p).getByRole("button", { name, exact: true });
const tab = (p: Page, name: string) =>
  p
    .getByRole("navigation", { name: "功能页签" })
    .locator(".topbar-tab")
    .filter({
      has: p.locator(".tab-label", { hasText: new RegExp(`^${name}$`) }),
    });
const path = (i: { kind: PersonalItemKind; id: number }) =>
  `/api/personal-items/${i.kind}/${i.id}`;
async function list(
  r: APIRequestContext,
  q = "",
): Promise<PersonalItemSummary[]> {
  const res = await r.get(`/api/personal-items?q=${encodeURIComponent(q)}`);
  expect(res.status()).toBe(200);
  return res.json();
}
async function create(
  r: APIRequestContext,
  kind: PersonalItemKind,
  content: string,
): Promise<PersonalItem> {
  const res = await r.post("/api/personal-items", { data: { kind, content } });
  expect(res.status()).toBe(201);
  return res.json();
}
async function get(
  r: APIRequestContext,
  i: { kind: PersonalItemKind; id: number },
): Promise<PersonalItem> {
  const res = await r.get(path(i));
  expect(res.status()).toBe(200);
  return res.json();
}
async function open(p: Page, i: { kind: PersonalItemKind; id: number }) {
  await row(p, i).click();
  const dialog = p.getByRole("dialog", { name: "待办详情", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}
async function adding(p: Page, kind: PersonalItemKind) {
  await p.getByRole("button", { name: "添加待办", exact: true }).click();
  const d = p.getByRole("dialog", { name: "添加待办", exact: true });
  await d
    .getByRole("radio", {
      name: kind === "note" ? "便签" : "Todo",
      exact: true,
    })
    .check();
  await expect(editor(p)).toBeVisible();
  return d;
}
async function cleanup(r: APIRequestContext) {
  for (const item of await list(r)) await r.delete(path(item));
  const res = await r.get(
    `/api/requirements?q=${encodeURIComponent(prefix)}&pageSize=100`,
  );
  if (res.ok())
    for (const i of (await res.json()).items)
      if (i.name.startsWith(prefix))
        await r.delete(`/api/requirements/${i.id}`);
}
test.beforeEach(async ({ request }) => cleanup(request));
test.afterEach(async ({ request }) => cleanup(request));

test("统一创建：选择便签或Todo，需求编辑器保存Markdown并共用双视图", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/notes");
  await expect(
    page.getByRole("searchbox", { name: "搜索待办", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "文字便签", exact: true }),
  ).toHaveCount(0);
  for (const kind of ["note", "todo"] as const) {
    const d = await adding(page, kind);
    await editor(page).fill(`${prefix}${kind}正文`);
    await editor(page).press("ControlOrMeta+A");
    await d.getByRole("button", { name: "加粗", exact: true }).click();
    await d.getByRole("button", { name: "保存", exact: true }).click();
    await expect(d).toBeHidden();
  }
  const items = await list(request);
  expect(items).toHaveLength(2);
  expect(new Set(items.map((i) => i.kind))).toEqual(new Set(["note", "todo"]));
  for (const item of items) {
    expect((await get(request, item)).content).toContain(
      `**${prefix}${item.kind}正文**`,
    );
    await expect(row(page, item)).toBeVisible();
  }
  await page.getByRole("button", { name: "便签视图", exact: true }).click();
  await expect(rows(page)).toHaveCount(2);
  await page.getByRole("button", { name: "列表视图", exact: true }).click();
  await expect(rows(page)).toHaveCount(2);
  expect(errors).toEqual([]);
});

test("Todo双状态与永久删除：便签无状态，两类型删除后原接口404且不复活", async ({
  page,
  request,
}) => {
  const note = await create(request, "note", `${prefix}便签正文`),
    todo = await create(request, "todo", `${prefix}任务正文\n\n- [ ] 正文步骤`);
  await page.goto("/notes");
  await expect(
    row(page, note).getByRole("button", { name: /标记/ }),
  ).toHaveCount(0);
  expect(note.status).toBeNull();
  expect(todo.status).toBe("in_progress");
  await row(page, todo)
    .getByRole("button", { name: `标记已完成 ${todo.id}`, exact: true })
    .click();
  await expect
    .poll(async () => (await get(request, todo)).status)
    .toBe("completed");
  expect((await get(request, todo)).content).toBe(todo.content);
  await page.getByRole("button", { name: "便签视图", exact: true }).click();
  await row(page, todo)
    .getByRole("button", { name: `标记进行中 ${todo.id}`, exact: true })
    .click();
  await expect
    .poll(async () => (await get(request, todo)).status)
    .toBe("in_progress");
  for (const item of [note, todo]) {
    const action = row(page, item).getByRole("button", {
      name: `删除${item.kind === "note" ? "便签" : "Todo"} ${item.id}`,
      exact: true,
    });
    await action.click();
    let confirm = page.getByRole("dialog", { name: "删除记录", exact: true });
    await confirm.getByRole("button", { name: "取消", exact: true }).click();
    await expect(row(page, item)).toBeVisible();
    await action.click();
    confirm = page.getByRole("dialog", { name: "删除记录", exact: true });
    await confirm
      .getByRole("button", { name: "永久删除", exact: true })
      .click();
    await expect(row(page, item)).toHaveCount(0);
    expect((await request.get(path(item))).status()).toBe(404);
    expect(
      (
        await request.get(
          `/api/${item.kind === "note" ? "notes" : "todo"}/${item.id}`,
        )
      ).status(),
    ).toBe(404);
  }
  await page.reload();
  await expect(rows(page)).toHaveCount(0);
  expect(await list(request)).toHaveLength(0);
});

test("全文和Markdown：预览外可搜索，打开不重写，编辑长正文不截断", async ({
  page,
  request,
}) => {
  const content =
    `  # ${prefix}长正文  \r\n\r\n` +
    Array.from({ length: 120 }, (_, i) => `第${i}段完整记录`).join("\r\n\r\n") +
    "\r\n\r\n**全文末尾命中**\r\n";
  const item = await create(request, "note", content);
  await create(request, "todo", `${prefix}其他条目`);
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/personal-items") && r.method() === "PATCH")
      writes.push(r.url());
  });
  await page.goto("/notes");
  const search = page.getByRole("searchbox", { name: "搜索待办", exact: true });
  await search.fill("全文末尾命中");
  await expect(rows(page)).toHaveCount(1);
  let d = await open(page, item);
  await expect(d).toContainText("全文末尾命中");
  await d.getByRole("button", { name: "关闭", exact: true }).click();
  expect((await get(request, item)).content).toBe(content);
  expect(writes).toEqual([]);
  d = await open(page, item);
  await d.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(editor(page)).toContainText("全文末尾命中");
  await page
    .getByRole("dialog", { name: "编辑待办", exact: true })
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await expect(d).toBeVisible();
  expect((await get(request, item)).content).toBe(content);
  expect(writes).toEqual([]);
  await d.getByRole("button", { name: "编辑", exact: true }).click();
  await editor(page).press("ControlOrMeta+End");
  await editor(page).press("Enter");
  await editor(page).pressSequentially("新增结论");
  await page
    .getByRole("dialog", { name: "编辑待办", exact: true })
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await expect
    .poll(async () => (await get(request, item)).content)
    .toContain("新增结论");
  const saved = await get(request, item);
  expect(saved.content).toContain("第0段完整记录");
  expect(saved.content).toContain("第119段完整记录");
  expect(saved.content).toContain("**全文末尾命中**");
});

test("新建弹窗切页签：保留类型、选区、撤销和原实例，不保存不刷新", async ({
  page,
  request,
}) => {
  await page.goto("/meetings");
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "待办事项", exact: true })
    .click();
  const d = await adding(page, "note");
  await editor(page).fill(`${prefix}尚未保存`);
  await editor(page).press("End");
  await editor(page).pressSequentially("继续输入");
  await editor(page).press("ArrowLeft");
  await editor(page).press("Shift+ArrowLeft");
  const handle = await editor(page).elementHandle();
  const before = await editor(page).evaluate((n) => ({
    html: n.innerHTML,
    selection: window.getSelection()?.toString(),
  }));
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/personal-items")) calls.push(r.method());
  });
  await tab(page, "会议记录").click();
  await expect(page).toHaveURL(/\/meetings$/);
  await expect(d).toBeHidden();
  await tab(page, "待办事项").click();
  await expect(d).toBeVisible();
  expect(
    await handle!.evaluate(
      (n) =>
        n ===
        document.querySelector(
          '[contenteditable="true"][aria-label="待办内容"]',
        ),
    ),
  ).toBe(true);
  await expect(
    d.getByRole("radio", { name: "便签", exact: true }),
  ).toBeChecked();
  expect(
    await editor(page).evaluate((n) => ({
      html: n.innerHTML,
      selection: window.getSelection()?.toString(),
    })),
  ).toEqual(before);
  await page.waitForLoadState("networkidle");
  expect(calls).toEqual([]);
  expect(await list(request)).toHaveLength(0);
  await d.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(editor(page)).not.toContainText("继续输入");
  await editor(page).fill(`${prefix}撤销后继续记录`);
  await d.getByRole("button", { name: "保存", exact: true }).click();
  await expect(d).toBeHidden();
  expect((await list(request))[0]?.kind).toBe("note");
});

test("编辑弹窗切页签：保留模式、滚动和草稿，外部修改不会自动替换", async ({
  page,
  request,
}) => {
  const item = await create(
    request,
    "todo",
    Array.from({ length: 70 }, (_, i) => `${prefix}段落${i}`).join("\n\n"),
  );
  await page.goto("/meetings");
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "待办事项", exact: true })
    .click();
  const view = await open(page, item);
  await view.getByRole("button", { name: "编辑", exact: true }).click();
  const d = page.getByRole("dialog", { name: "编辑待办", exact: true });
  await editor(page).press("ControlOrMeta+End");
  await editor(page).press("Enter");
  await editor(page).pressSequentially("本地草稿");
  const handle = await editor(page).elementHandle(),
    html = await editor(page).innerHTML();
  const scroller = await editor(page).evaluateHandle((n) => {
    let p: HTMLElement | null = n as HTMLElement;
    while (p) {
      if (
        p.scrollHeight > p.clientHeight + 30 &&
        ["auto", "scroll"].includes(getComputedStyle(p).overflowY)
      ) {
        p.scrollTop = 160;
        return p;
      }
      p = p.parentElement;
    }
    return n;
  });
  const scroll = await scroller.evaluate((n) => (n as HTMLElement).scrollTop);
  expect(scroll).toBeGreaterThan(0);
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/personal-items")) calls.push(r.method());
  });
  await tab(page, "会议记录").click();
  await expect(d).toBeHidden();
  expect(
    (
      await request.patch(path(item), {
        data: {
          expectedVersion: item.version,
          content: `${prefix}其他窗口正文`,
        },
      })
    ).status(),
  ).toBe(200);
  await tab(page, "待办事项").click();
  await expect(d).toBeVisible();
  expect(
    await handle!.evaluate(
      (n) =>
        n ===
        document.querySelector(
          '[contenteditable="true"][aria-label="待办内容"]',
        ),
    ),
  ).toBe(true);
  expect(await editor(page).innerHTML()).toBe(html);
  expect(await scroller.evaluate((n) => (n as HTMLElement).scrollTop)).toBe(
    scroll,
  );
  await page.waitForLoadState("networkidle");
  expect(calls).toEqual([]);
  const conflict = page.waitForResponse(
    (r) =>
      r.url().endsWith(path(item)) &&
      r.request().method() === "PATCH" &&
      r.status() === 409,
  );
  await d.getByRole("button", { name: "保存", exact: true }).click();
  await conflict;
  await expect(editor(page)).toContainText("本地草稿");
  expect((await get(request, item)).content).toBe(`${prefix}其他窗口正文`);
});

test("详情切页签：保留查看模式且不重新请求", async ({ page, request }) => {
  const item = await create(request, "note", `${prefix}详情缓存`);
  await page.goto("/meetings");
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "待办事项", exact: true })
    .click();
  const d = await open(page, item);
  await expect(d).toContainText("详情缓存");
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/personal-items")) calls.push(r.method());
  });
  await tab(page, "会议记录").click();
  await expect(d).toBeHidden();
  await tab(page, "待办事项").click();
  await expect(d).toBeVisible();
  await expect(
    d.getByRole("button", { name: "编辑", exact: true }),
  ).toBeVisible();
  await expect(editor(page)).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(calls).toEqual([]);
});

test("复用需求编辑器：插入引用、保存Markdown并从详情打开需求", async ({
  page,
  request,
}) => {
  const res = await request.post("/api/requirements", {
    data: { name: `${prefix}引用需求`, proposedAt: "2026-12-07" },
  });
  expect(res.status()).toBe(201);
  const requirement = await res.json();
  await page.goto("/notes");
  const d = await adding(page, "todo");
  await editor(page).fill(`${prefix}关联背景`);
  await editor(page).press("End");
  await d.getByRole("button", { name: "插入需求引用", exact: true }).click();
  const picker = page.getByRole("dialog", {
    name: "插入需求引用",
    exact: true,
  });
  await picker
    .getByRole("textbox", { name: "搜索需求编号或名称", exact: true })
    .fill(prefix);
  await picker
    .getByRole("button")
    .filter({ hasText: `${prefix}引用需求` })
    .click();
  await d.getByRole("button", { name: "保存", exact: true }).click();
  await expect(d).toBeHidden();
  const item = (await list(request))[0]!;
  expect((await get(request, item)).content).toContain(
    `data-requirement-id="${requirement.id}"`,
  );
  const viewing = await open(page, item);
  await viewing.locator(`[data-requirement-id="${requirement.id}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/requirements/${requirement.id}$`));
  await expect(viewing).toBeHidden();
});

test("需求引用子弹窗切页签后隐藏并原样恢复", async ({ page }) => {
  await page.goto("/meetings");
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "待办事项", exact: true })
    .click();
  const d = await adding(page, "note");
  await editor(page).fill(`${prefix}引用弹窗草稿`);
  await d.getByRole("button", { name: "插入需求引用", exact: true }).click();
  const picker = page.getByRole("dialog", {
    name: "插入需求引用",
    exact: true,
  });
  const search = picker.getByRole("textbox", {
    name: "搜索需求编号或名称",
    exact: true,
  });
  await search.fill(`${prefix}保留搜索`);
  await page.waitForLoadState("networkidle");
  const calls: string[] = [];
  page.on("request", (r) => {
    if (
      r.url().includes("/api/personal-items") ||
      r.url().includes("/api/requirements")
    )
      calls.push(r.url());
  });
  await page.goBack();
  await expect(page).toHaveURL(/\/meetings$/);
  await expect(d).toBeHidden();
  await expect(picker).toBeHidden();
  await page.goForward();
  await expect(d).toBeVisible();
  await expect(picker).toBeVisible();
  await expect(search).toHaveValue(`${prefix}保留搜索`);
  await page.waitForLoadState("networkidle");
  expect(calls).toEqual([]);
  await picker.locator(".el-dialog__headerbtn").click();
  await expect(editor(page)).toContainText(`${prefix}引用弹窗草稿`);
});

test("统一布局：桌面双视图和390px浅深色编辑弹窗", async ({ page, request }) => {
  const item = await create(
    request,
    "note",
    `# ${prefix}评审记录\n\n记录背景、步骤和结论。`,
  );
  await create(request, "todo", `# ${prefix}本周任务\n\n- [ ] 补交互说明`);
  await page.goto("/notes");
  await expect(rows(page)).toHaveCount(2);
  const overflow = () =>
    page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
  const shot = async (name: string) => {
    await expect.poll(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({
      path: `test-results/integrated-items-${name}.png`,
      fullPage: true,
      animations: "disabled",
    });
  };
  await shot("list-desktop");
  await page.getByRole("button", { name: "便签视图", exact: true }).click();
  await shot("cards-desktop");
  const desktopDetail = await open(page, item);
  await desktopDetail
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await expect(editor(page)).toBeVisible();
  await shot("editor-desktop");
  await page
    .getByRole("dialog", { name: "编辑待办", exact: true })
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("mobile");
  const d = await open(page, item);
  await d.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(editor(page)).toBeVisible();
  await shot("editor-mobile");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await shot("editor-mobile-dark");
});

test("类型筛选与搜索叠加：客户端切类型不重查，显示当前范围计数", async ({
  page,
  request,
}) => {
  const matchingNote = await create(request, "note", `${prefix}组合命中便签`),
    matchingTodo = await create(request, "todo", `${prefix}组合命中Todo`),
    otherNote = await create(request, "note", `${prefix}另一条便签`),
    otherTodo = await create(request, "todo", `${prefix}另一条Todo`);
  expect(
    (
      await request.patch(path(otherTodo), {
        data: { expectedVersion: otherTodo.version, status: "completed" },
      })
    ).status(),
  ).toBe(200);
  await page.goto("/notes");
  await expect(rows(page)).toHaveCount(4);
  await expect(filters(page).getByRole("button")).toHaveCount(3);
  await expect(typeFilter(page, "全部")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(typeFilter(page, "Todo")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(typeFilter(page, "便签")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.locator(".todo-footer")).toContainText(
    "共 4 条 · Todo 已完成 1 条",
  );

  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/personal-items")) calls.push(r.method());
  });
  await typeFilter(page, "Todo").click();
  await expect(rows(page)).toHaveCount(2);
  await expect(row(page, matchingTodo)).toBeVisible();
  await expect(row(page, otherTodo)).toBeVisible();
  await expect(row(page, matchingNote)).toHaveCount(0);
  await expect(typeFilter(page, "Todo")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(typeFilter(page, "全部")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.locator(".todo-footer")).toContainText(
    "共 2 条 · Todo 已完成 1 条",
  );
  await typeFilter(page, "便签").click();
  await expect(rows(page)).toHaveCount(2);
  await expect(row(page, matchingNote)).toBeVisible();
  await expect(row(page, otherNote)).toBeVisible();
  await expect(row(page, matchingTodo)).toHaveCount(0);
  await expect(typeFilter(page, "便签")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(typeFilter(page, "Todo")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.locator(".todo-footer")).toContainText("共 2 条");
  await expect(page.locator(".todo-footer")).not.toContainText("Todo 已完成");
  await page.waitForLoadState("networkidle");
  expect(calls).toEqual([]);

  const searched = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return (
      url.pathname === "/api/personal-items" &&
      url.searchParams.get("q") === "组合命中"
    );
  });
  await page
    .getByRole("searchbox", { name: "搜索待办", exact: true })
    .fill("组合命中");
  expect((await searched).status()).toBe(200);
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, matchingNote)).toBeVisible();
  await expect(row(page, otherNote)).toHaveCount(0);
  calls.length = 0;
  await typeFilter(page, "Todo").click();
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, matchingTodo)).toBeVisible();
  await expect(row(page, otherTodo)).toHaveCount(0);
  await typeFilter(page, "全部").click();
  await expect(rows(page)).toHaveCount(2);
  await expect(row(page, matchingNote)).toBeVisible();
  await expect(row(page, matchingTodo)).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(calls).toEqual([]);
});

test("类型筛选无匹配：分别展示Todo、便签与全部空态", async ({
  page,
  request,
}) => {
  const note = await create(request, "note", `${prefix}便签专属命中`);
  await create(request, "todo", `${prefix}Todo专属命中`);
  await page.goto("/notes");
  await expect(rows(page)).toHaveCount(2);
  await typeFilter(page, "Todo").click();
  const search = page.getByRole("searchbox", { name: "搜索待办", exact: true });
  await search.fill("便签专属命中");
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator(".todo-empty")).toHaveText("没有匹配的Todo");
  await typeFilter(page, "便签").click();
  await expect(row(page, note)).toBeVisible();
  await expect(page.locator(".todo-empty")).toHaveCount(0);

  await search.fill(`${prefix}完全不存在`);
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator(".todo-empty")).toHaveText("没有匹配的便签");
  await typeFilter(page, "全部").click();
  await expect(page.locator(".todo-empty")).toHaveText("没有匹配的记录");
  await typeFilter(page, "Todo").click();
  await expect(page.locator(".todo-empty")).toHaveText("没有匹配的Todo");
  await search.fill("");
  await expect(rows(page)).toHaveCount(1);
  await expect(page.locator(".todo-empty")).toHaveCount(0);
});

test("创建入口遵循类型筛选：便签默认便签，Todo和全部默认Todo", async ({
  page,
  request,
}) => {
  await page.goto("/notes");
  await typeFilter(page, "便签").click();
  await page.getByRole("button", { name: "添加待办", exact: true }).click();
  let d = page.getByRole("dialog", { name: "添加待办", exact: true });
  await expect(
    d.getByRole("radio", { name: "便签", exact: true }),
  ).toBeChecked();
  await expect(
    d.getByRole("radio", { name: "Todo", exact: true }),
  ).not.toBeChecked();
  await editor(page).fill(`${prefix}类型筛选默认便签`);
  await d.getByRole("button", { name: "保存", exact: true }).click();
  await expect(d).toBeHidden();
  const first = (await list(request))[0]!;
  expect(first.kind).toBe("note");
  await expect(row(page, first)).toBeVisible();

  await expect(
    page.getByRole("button", { name: "新建记录", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "便签视图", exact: true }).click();
  await expect(
    page
      .getByRole("button", { name: "新建记录", exact: true })
      .locator(".todo-create-label"),
  ).toHaveText("立即新建");
  await page.getByRole("button", { name: "新建记录", exact: true }).click();
  d = page.getByRole("dialog", { name: "添加待办", exact: true });
  await expect(
    d.getByRole("radio", { name: "便签", exact: true }),
  ).toBeChecked();
  await editor(page).fill(`${prefix}虚线新建卡片便签`);
  await d.getByRole("button", { name: "保存", exact: true }).click();
  await expect(d).toBeHidden();
  expect((await list(request)).map((item) => item.kind)).toEqual([
    "note",
    "note",
  ]);
  await expect(rows(page)).toHaveCount(2);

  for (const name of ["Todo", "全部"] as const) {
    await typeFilter(page, name).click();
    await page.getByRole("button", { name: "添加待办", exact: true }).click();
    d = page.getByRole("dialog", { name: "添加待办", exact: true });
    await expect(
      d.getByRole("radio", { name: "Todo", exact: true }),
    ).toBeChecked();
    await d.getByRole("button", { name: "取消", exact: true }).click();
    await expect(d).toBeHidden();
  }
});

test("类型筛选、搜索和视图跨真实应用页签原样保留且不重查", async ({
  page,
  request,
}) => {
  const todo = await create(request, "todo", `${prefix}保留过滤Todo`),
    note = await create(request, "note", `${prefix}保留过滤便签`);
  await create(request, "todo", `${prefix}范围之外`);
  await page.goto("/meetings");
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "待办事项", exact: true })
    .click();
  await expect(rows(page)).toHaveCount(3);
  const search = page.getByRole("searchbox", { name: "搜索待办", exact: true });
  await search.fill("保留过滤");
  await expect(rows(page)).toHaveCount(2);
  await typeFilter(page, "Todo").click();
  await page.getByRole("button", { name: "便签视图", exact: true }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, todo)).toBeVisible();
  await expect(row(page, note)).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/personal-items")) calls.push(r.method());
  });
  await tab(page, "会议记录").click();
  await expect(page).toHaveURL(/\/meetings$/);
  await tab(page, "待办事项").click();
  await expect(search).toHaveValue("保留过滤");
  await expect(typeFilter(page, "Todo")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page.getByRole("button", { name: "便签视图", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, todo)).toBeVisible();
  await page.getByRole("button", { name: "列表视图", exact: true }).click();
  await expect(typeFilter(page, "Todo")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(search).toHaveValue("保留过滤");
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("button", { name: "便签视图", exact: true }).click();
  await expect(typeFilter(page, "Todo")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(row(page, todo)).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(calls).toEqual([]);
});

test("便签卡片固定等高：长短内容边界与底部状态对齐且移动端不溢出", async ({
  page,
  request,
}) => {
  for (const [kind, content] of [
    ["note", `${prefix}短便签`],
    ["todo", `${prefix}短Todo`],
    [
      "note",
      `# ${prefix}长便签标题${"文字".repeat(40)}\n\n${"正文描述".repeat(100)}`,
    ],
    [
      "todo",
      `# ${prefix}长Todo标题${"文字".repeat(40)}\n\n${"执行步骤".repeat(100)}`,
    ],
    ["todo", `${prefix}多段Todo\n\n第一段\n\n第二段\n\n第三段`],
    ["note", `${prefix}多段便签\n\n第一段\n\n第二段`],
  ] as const)
    await create(request, kind, content);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/notes");
  await expect(rows(page)).toHaveCount(6);
  await page.getByRole("button", { name: "便签视图", exact: true }).click();
  const cards = await rows(page).evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      const remove = node
        .querySelector<HTMLElement>('button[aria-label^="删除"]')!
        .getBoundingClientRect();
      const status = node
        .querySelector<HTMLElement>('button[aria-label^="标记"]')
        ?.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
        width: rect.width,
        removeBottom: rect.bottom - remove.bottom,
        statusCenter: status ? status.top + status.height / 2 : null,
        removeCenter: remove.top + remove.height / 2,
      };
    }),
  );
  expect(
    Math.max(...cards.map((card) => card.height)) -
      Math.min(...cards.map((card) => card.height)),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.max(...cards.map((card) => card.width)) -
      Math.min(...cards.map((card) => card.width)),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.max(...cards.map((card) => card.removeBottom)) -
      Math.min(...cards.map((card) => card.removeBottom)),
  ).toBeLessThanOrEqual(1);
  expect(
    cards.filter((card) => Math.abs(card.top - cards[0]!.top) <= 1).length,
  ).toBeGreaterThan(1);
  for (const card of cards) {
    expect(card.height).toBeGreaterThan(120);
    if (card.statusCenter !== null)
      expect(
        Math.abs(card.statusCenter - card.removeCenter),
      ).toBeLessThanOrEqual(2);
    for (const peer of cards.filter(
      (peer) => Math.abs(peer.top - card.top) <= 1,
    ))
      expect(Math.abs(peer.bottom - card.bottom)).toBeLessThanOrEqual(1);
  }
  await expect(
    page
      .getByRole("button", { name: "新建记录", exact: true })
      .locator(".todo-create-label"),
  ).toHaveText("立即新建");
  const newCard = await page
    .getByRole("button", { name: "新建记录", exact: true })
    .boundingBox();
  expect(newCard).not.toBeNull();
  expect(Math.abs(newCard!.height - cards[0]!.height)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1756, height: 1000 });
  await page.screenshot({
    path: "test-results/personal-cards-wide.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({
    path: "test-results/personal-cards-wide-dark.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(rows(page)).toHaveCount(6);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  await page.screenshot({
    path: "test-results/personal-cards-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
});
