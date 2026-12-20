import type { Page } from "@playwright/test";
export async function chooseAction(page: Page, name: string) {
  await page.getByRole("button", { name: "更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
