import { expect, test, type Page } from "@playwright/test";

const statuses = [
  ["pending", "待评估"],
  ["rejected", "不采纳"],
  ["in_progress", "处理中"],
  ["completed", "已完成"],
  ["postponed", "暂缓"],
] as const;

async function login(page: Page) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "账号", exact: true }).fill("admin");
  await page
    .getByRole("textbox", { name: "密码", exact: true })
    .fill("admin123");
  await page.getByRole("button", { name: "立即登录", exact: true }).click();
  await expect(page).toHaveURL(/\/requirements$/);
}

async function chooseStatus(page: Page, label: string) {
  await page.locator(".status-select .el-select__wrapper").click();
  const options = page.locator(".el-select-dropdown__item:visible");
  await expect(options).toHaveText(statuses.map(([, name]) => name));
  await options.filter({ hasText: new RegExp(`^${label}$`) }).click();
}

async function saveStatus(page: Page, key: string, label: string, id: number) {
  await chooseStatus(page, label);
  await expect(page.locator(".dirty-flag")).toHaveText("未保存");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".detail-head .enum-tag")).toHaveText(label);
  await expect(page.locator(".dirty-flag")).toHaveCount(0);
  expect(
    (await (await page.request.get(`/api/optimization-points/${id}`)).json())
      .status,
  ).toBe(key);
}

test("Lite 优化点五种状态可手动保存、持久化并按相同顺序筛选", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await login(page);
  const name = `Lite 五种状态 ${Date.now()}`;
  await page.goto("/optimization-points");
  await page.getByRole("button", { name: "新增优化点" }).first().click();
  await page.getByPlaceholder("一句话说明发现的问题或机会").fill(name);
  await page
    .locator('.rich-document[aria-label="优化点内容"]')
    .fill("五种处理状态均可独立维护。");
  await page.getByRole("button", { name: "保存优化点" }).click();
  await expect(page).toHaveURL(/\/optimization-points\/\d+$/);
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  await expect(page.locator(".detail-head .enum-tag")).toHaveText("待评估");

  // 先经过其余状态，再回到待评估，保证每种状态都提交过。
  for (const [key, label] of [...statuses.slice(1), statuses[0]]) {
    await saveStatus(page, key, label, id);
    await page.reload();
    await expect(page.locator(".detail-head .enum-tag")).toHaveText(label);
    await expect(page.locator(".requirement-row")).toHaveCount(0);
    await expect(page.locator(".side-warning")).toHaveCount(0);
    await expect(
      page.getByText("尚未关联正式需求。", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "转为正式需求", exact: true }),
    ).toBeEnabled();

    await page.getByRole("button", { name: "返回优化点列表" }).click();
    await page.getByLabel("搜索优化点名称").fill(name);
    await page.locator(".status-filter .el-select__wrapper").click();
    const options = page.locator(".el-select-dropdown__item:visible");
    await expect(options).toHaveText(statuses.map(([, name]) => name));
    await options.filter({ hasText: new RegExp(`^${label}$`) }).click();
    const row = page.locator(".el-table__row").filter({ hasText: name });
    await expect(row).toHaveCount(1);
    await expect(row.locator(".enum-tag")).toHaveText(label);
    await expect(row).toContainText("未关联");
    await row.getByRole("button", { name, exact: true }).click();
  }
  expect(errors).toEqual([]);
});

test("Lite 转正式需求设为处理中，关联后状态仍可编辑且不能重复转换", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await login(page);
  const name = `Lite 转换与状态 ${Date.now()}`;
  const createdResponse = await page.request.post("/api/optimization-points", {
    data: { name, description: "正式需求与优化点状态分别维护。" },
  });
  expect(createdResponse.status()).toBe(201);
  const created = await createdResponse.json();
  await page.goto(`/optimization-points/${created.id}`);
  await page.getByRole("button", { name: "转为正式需求", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "转为正式需求",
    exact: true,
  });
  await expect(dialog.locator(".convert-intro")).toContainText("处理中");
  await expect(dialog.locator(".el-input__inner").first()).toHaveValue(name);
  await dialog.getByRole("button", { name: "确认转换", exact: true }).click();
  await expect(page.locator(".detail-head .enum-tag")).toHaveText("处理中");
  const converted = await (
    await page.request.get(`/api/optimization-points/${created.id}`)
  ).json();
  const requirementId = converted.requirement.id;

  // 已有有效关联时，五个状态都可保存，转换入口始终隐藏。
  for (const [key, label] of [
    statuses[3],
    statuses[0],
    statuses[1],
    statuses[4],
    statuses[2],
  ]) {
    await expect(
      page.getByRole("combobox", { name: "当前状态", exact: true }),
    ).toBeEnabled();
    await saveStatus(page, key, label, created.id);
    await page.reload();
    await expect(page.locator(".detail-head .enum-tag")).toHaveText(label);
    await expect(page.locator(".requirement-row")).toContainText(name);
    await expect(
      page.getByRole("button", { name: "转为正式需求", exact: true }),
    ).toHaveCount(0);
    const duplicate = await page.request.post(
      `/api/optimization-points/${created.id}/convert`,
      { data: {} },
    );
    expect(duplicate.status()).toBe(409);
  }

  await page.goto("/optimization-points");
  await page.getByLabel("搜索优化点名称").fill(name);
  const row = page.locator(".el-table__row").filter({ hasText: name });
  await expect(row.locator(".requirement-link")).toContainText(
    converted.requirement.requirementNo,
  );
  await expect(
    row.getByRole("button", { name: "转为正式需求", exact: true }),
  ).toHaveCount(0);
  await row.locator(".requirement-link").click();
  await expect(page).toHaveURL(new RegExp(`/requirements/${requirementId}$`));
  await expect(
    page.locator(".related-block").filter({
      has: page.getByRole("heading", { name: "来源优化点", exact: true }),
    }),
  ).toContainText(name);

  expect(
    (await page.request.delete(`/api/requirements/${requirementId}`)).status(),
  ).toBe(204);
  await page.goto(`/optimization-points/${created.id}`);
  await expect(page.locator(".requirement-row")).toHaveCount(0);
  await expect(page.locator(".side-warning")).toHaveCount(0);
  await expect(
    page.getByText("尚未关联正式需求。", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "转为正式需求", exact: true }),
  ).toBeEnabled();
  await page.goto("/optimization-points");
  await page.getByLabel("搜索优化点名称").fill(name);
  await page
    .locator(".el-table__row")
    .filter({ hasText: name })
    .getByRole("button", { name: "转为正式需求", exact: true })
    .click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".el-input__inner").first()).toHaveValue(name);
  await dialog.getByRole("button", { name: "确认转换", exact: true }).click();
  await expect(page.locator(".requirement-row")).toContainText(name);
  await expect(page.locator(".detail-head .enum-tag")).toHaveText("处理中");
  expect(errors).toEqual([]);
});
