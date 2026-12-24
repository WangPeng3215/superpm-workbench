import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  test(`SOP 实验室沿用全局导航背景（${theme}）`, async ({ page }) => {
    await page.addInitScript(
      (value) => localStorage.setItem("superpm-theme", value),
      theme,
    );
    await page.goto("/requirements");
    await expect(page.locator(".topbar-tab.active")).toBeVisible();
    expect(
      await page.evaluate(() =>
        document.documentElement.classList.contains("dark"),
      ),
    ).toBe(theme === "dark");
    await page.addStyleTag({ content: "* { transition: none !important }" });
    const colors = () =>
      page.evaluate(() =>
        [
          ".sidebar",
          ".topbar",
          ".topbar-tab.active",
          ".nav-item.router-link-active",
        ].map(
          (selector) =>
            getComputedStyle(document.querySelector(selector)!).backgroundColor,
        ),
      );
    const baseline = await colors();
    await page.locator('.sidebar a[href="/sop"]').click();
    await page.mouse.move(0, 0);
    await expect(page.locator(".sop-studio")).toBeVisible();
    await expect.poll(colors).toEqual(baseline);
  });
}
