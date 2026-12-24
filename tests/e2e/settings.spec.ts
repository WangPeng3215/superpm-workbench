import { expect, test, type Page } from "@playwright/test";
import type { UpdateCheckResult, UpdateStatus } from "@superpm/shared";

const checkResult: UpdateCheckResult = {
  checkedAt: "2026-12-06T03:00:00Z",
  source: "https://updates.example.invalid/manifest.json",
  currentVersion: "1.4.1",
  latestVersion: "1.4.2",
  available: true,
  installable: true,
  blockedReason: null,
  notes: "设置回归示例：仅在显式检查后显示的真实发行说明。",
  releasedAt: "2026-12-06T02:00:00Z",
  schemaVersion: 29,
  minUpdaterVersion: "1.1.4",
  updateFile: "example-update.zip",
  updateSize: 1048576,
};

async function mockUpdateStatus(
  page: Page,
  overrides: Partial<UpdateStatus> = {},
  onRequest?: () => void,
) {
  await page.route("**/api/update/status", async (route) => {
    onRequest?.();
    const response = await route.fetch();
    const status = await response.json();
    await route.fulfill({
      response,
      json: {
        ...status,
        currentVersion: "1.4.1",
        installSupported: true,
        unsupportedReason: null,
        updaterVersion: "1.1.4",
        updateLock: null,
        install: null,
        progress: null,
        lastUpdate: null,
        ...overrides,
      },
    });
  });
}

test("settings renders a single page without module navigation", async ({
  page,
}) => {
  await page.goto("/settings");
  const settings = page.locator(".settings-page");
  await expect(
    settings.getByRole("heading", { name: "系统设置", exact: true }),
  ).toHaveCount(0);
  await expect(settings.locator(".settings-page-heading")).toHaveCount(0);
  await expect(
    settings
      .locator(".version-actions")
      .getByRole("button", { name: "刷新信息", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("navigation", { name: "设置分类" })).toHaveCount(
    0,
  );
  await expect(settings.getByRole("heading", { level: 2 })).toHaveText([
    "版本与更新",
    "本地存储",
    "更新日志",
  ]);
  await expect(
    settings.getByRole("heading", { name: "功能模块", exact: true }),
  ).toHaveCount(0);
  await expect(settings.locator(".module-row")).toHaveCount(0);
  await expect(settings.getByText("规划中", { exact: true })).toHaveCount(0);
  await expect(settings.locator("section.update-panel")).toBeVisible();
  await expect(settings.locator("section.storage-panel")).toBeVisible();
  await expect(
    settings.getByRole("region", { name: "更新日志", exact: true }),
  ).toBeVisible();

  for (const href of [
    "https://github.com/WangPeng3215/superpm-workbench",
    "https://github.com/WangPeng3215/superpm-workbench/issues",
    "https://github.com/WangPeng3215/superpm-workbench/releases",
  ]) {
    const link = settings.locator(`a[href="${href}"]`);
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
  }
});

test("settings update deep link keeps explicit check results when refreshing local information", async ({
  page,
}) => {
  let checkCalls = 0;
  let statusCalls = 0;
  let systemCalls = 0;
  await mockUpdateStatus(page, {}, () => {
    statusCalls += 1;
  });
  await page.route("**/api/system", async (route) => {
    systemCalls += 1;
    await route.fulfill({ response: await route.fetch() });
  });
  await page.route("**/api/update/check", async (route) => {
    checkCalls += 1;
    await route.fulfill({ json: checkResult });
  });

  await page.goto("/settings?section=updates");
  const updates = page.locator("section.update-panel");
  await expect(page.locator("#settings-updates")).toBeVisible();
  await expect(updates).toHaveCount(1);
  await expect(updates).toBeVisible();
  await expect(page.locator("section.storage-panel")).toBeVisible();
  const check = updates.getByRole("button", { name: "检查更新", exact: true });
  await expect(check).toBeEnabled();
  expect(checkCalls).toBe(0);
  expect(statusCalls).toBe(1);

  await check.click();
  await expect(
    updates.getByText("发现新版本 v1.4.2", { exact: true }),
  ).toBeVisible();
  const logs = page.getByRole("region", { name: "更新日志", exact: true });
  await expect(
    logs.getByText(checkResult.notes, { exact: true }),
  ).toBeVisible();

  const beforeRefresh = { status: statusCalls, system: systemCalls };
  await page.getByRole("button", { name: "刷新信息", exact: true }).click();
  await expect.poll(() => statusCalls).toBe(beforeRefresh.status + 1);
  await expect.poll(() => systemCalls).toBe(beforeRefresh.system + 1);
  await expect(
    updates.getByText("发现新版本 v1.4.2", { exact: true }),
  ).toBeVisible();
  await expect(
    logs.getByText(checkResult.notes, { exact: true }),
  ).toBeVisible();
  await expect(updates).toHaveCount(1);
  expect(checkCalls).toBe(1);
});

test("settings update logs show an empty state without inventing history", async ({
  page,
}) => {
  let checkCalls = 0;
  await mockUpdateStatus(page);
  await page.route("**/api/update/check", async (route) => {
    checkCalls += 1;
    await route.fulfill({ json: checkResult });
  });
  await page.goto("/settings");
  const logs = page.getByRole("region", { name: "更新日志", exact: true });
  await expect(logs).toBeVisible();
  await expect(logs.getByText("暂无更新记录", { exact: true })).toBeVisible();
  await expect(logs.getByText("更新成功", { exact: true })).toHaveCount(0);
  await expect(logs.getByText(checkResult.notes, { exact: true })).toHaveCount(
    0,
  );
  expect(checkCalls).toBe(0);
});

test("settings distinguishes loading and failed local logs and recovers on refresh", async ({
  page,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fail = true;
  let checkCalls = 0;
  await page.route("**/api/system", async (route) => {
    await gate;
    if (fail) {
      await route.fulfill({
        status: 503,
        json: {
          error: {
            code: "QA_READ_ERROR",
            message: "隔离测试：系统信息读取失败",
          },
        },
      });
      return;
    }
    await route.fulfill({ response: await route.fetch() });
  });
  await page.route("**/api/update/status", async (route) => {
    await gate;
    if (fail) {
      await route.fulfill({
        status: 503,
        json: {
          error: {
            code: "QA_READ_ERROR",
            message: "隔离测试：版本信息读取失败",
          },
        },
      });
      return;
    }
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        updateLock: null,
        install: null,
        progress: null,
        lastUpdate: null,
      },
    });
  });
  await page.route("**/api/update/check", (route) => {
    checkCalls += 1;
    return route.fulfill({ json: checkResult });
  });

  await page.goto("/settings");
  const logs = page.getByRole("region", { name: "更新日志", exact: true });
  await expect(
    logs.getByRole("status", { name: "正在加载更新记录" }),
  ).toBeVisible();
  await expect(logs.getByText("暂无更新记录", { exact: true })).toHaveCount(0);
  release();
  await expect(
    page.getByText("隔离测试：系统信息读取失败", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("隔离测试：版本信息读取失败", { exact: true }),
  ).toBeVisible();
  await expect(
    logs.getByText("暂时无法读取更新记录", { exact: true }),
  ).toBeVisible();
  await expect(logs.getByText("暂无更新记录", { exact: true })).toHaveCount(0);

  fail = false;
  await page.getByRole("button", { name: "刷新信息", exact: true }).click();
  await expect(page.locator("section.storage-panel")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "检查更新", exact: true }),
  ).toBeEnabled();
  await expect(logs.getByText("暂无更新记录", { exact: true })).toBeVisible();
  await expect(
    page.getByText("隔离测试：版本信息读取失败", { exact: true }),
  ).toHaveCount(0);
  expect(checkCalls).toBe(0);
});

test("settings update logs display the actual last update result", async ({
  page,
}) => {
  await mockUpdateStatus(page, {
    lastUpdate: {
      ok: true,
      status: "updated",
      from: "1.3.9",
      to: "1.4.1",
      finishedAt: "2026-12-06T02:30:00Z",
      backupId: "settings-regression-real-backup",
    },
  });
  await page.goto("/settings");
  const logs = page.getByRole("region", { name: "更新日志", exact: true });
  await expect(logs).toContainText("1.3.9");
  await expect(logs).toContainText("1.4.1");
  await expect(logs).toContainText("更新成功");
  await expect(logs).toContainText("settings-regression-real-backup");
  await expect(logs.getByText("暂无更新记录", { exact: true })).toHaveCount(0);
});

for (const width of [320, 390]) {
  for (const theme of ["light", "dark"] as const) {
    test(`settings wraps long storage paths at ${width}px in ${theme} mode`, async ({
      page,
    }) => {
      const homePath = `D:/企业知识库/${"long-directory-name-".repeat(12)}/superPM`;
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((value) => {
        localStorage.setItem("superpm-theme", value);
      }, theme);
      await page.route("**/api/system", async (route) => {
        const response = await route.fetch();
        const info = await response.json();
        await route.fulfill({
          response,
          json: {
            ...info,
            homePath,
            databasePath: `${homePath}/data/superpm.sqlite`,
            workspacePath: `${homePath}/workspace`,
          },
        });
      });

      await page.goto("/settings");
      const storage = page.locator("section.storage-panel");
      await expect(storage.getByText(homePath, { exact: true })).toBeVisible();
      await expect(page.locator("section.update-panel")).toBeVisible();
      await expect(
        page.getByRole("region", { name: "更新日志", exact: true }),
      ).toBeVisible();
      const overflow = await page.evaluate(() => {
        const containers = [
          document.documentElement,
          document.querySelector(".page-content"),
          document.querySelector(".settings-page"),
          ...document.querySelectorAll(".settings-page section"),
        ].filter(
          (element): element is HTMLElement =>
            element instanceof HTMLElement &&
            element.getClientRects().length > 0,
        );
        return containers
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .map((element) => ({
            element: element.className || element.tagName,
            clientWidth: element.clientWidth,
            scrollWidth: element.scrollWidth,
          }));
      });
      expect(overflow, `Settings must fit ${width}px in ${theme} mode`).toEqual(
        [],
      );
    });
  }
}

test("更新线路先测试再保存，本地更新须确认后才交给安装器", async ({ page }) => {
  await mockUpdateStatus(page, { canManageUpdates: true });
  let saved: unknown;
  let install: unknown;
  await page.route("**/api/update/network", async (route) => {
    if (route.request().method() === "POST")
      saved = route.request().postDataJSON();
    await route.fulfill({ json: saved ?? { mode: "auto", proxy: "" } });
  });
  await page.route("**/api/update/diagnose", (route) =>
    route.fulfill({
      json: [
        {
          route: "手动代理",
          ok: true,
          elapsedMs: 200,
          message: "清单和更新包可访问",
        },
      ],
    }),
  );
  const localId = "fe84b70e-179a-4e68-8db6-037c88538b49";
  await page.route("**/api/update/local", (route) =>
    route.fulfill({ json: { result: { ...checkResult, localId } } }),
  );
  await page.route("**/api/update/install", async (route) => {
    install = route.request().postDataJSON();
    await route.fulfill({ status: 202, json: { accepted: true } });
  });
  await page.goto("/settings");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("网络诊断").click();
  await page.getByText("手动代理", { exact: true }).click();
  const proxy = "socks5://127.0.0.1:1080";
  await page.getByPlaceholder("http://127.0.0.1:7890").fill(proxy);
  await button("测试连接").click();
  await expect(
    page.getByText("清单和更新包可访问", { exact: true }),
  ).toBeVisible();
  expect(saved).toBeUndefined();
  await button("保存设置").click();
  await expect.poll(() => saved).toEqual({ mode: "manual", proxy });
  await button("本地更新").click();
  await expect(page.getByText("确认安装更新", { exact: true })).toBeVisible();
  await button("取消").click();
  expect(install).toBeUndefined();
  await button("安装本地包 v1.4.2").click();
  await button("开始更新").click();
  await expect
    .poll(() => install)
    .toEqual({ version: "1.4.2", localId, force: false });
});
