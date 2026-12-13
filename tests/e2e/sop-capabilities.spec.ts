import { test, expect } from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SopRun, SopWorkflowDetail } from "@superpm/shared";

test("能力中心登记与画布绑定形成固定发布，目录刷新保留未保存草稿", async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  const directory = mkdtempSync(join(tmpdir(), "superpm-browser-skill-"));
  const unique = Date.now().toString();
  const skillId = `browser-skill-${unique}`;
  const mcpId = `browser-mcp-${unique}`;
  const skillName = `本机能力 ${unique}`;
  const mcpName = `检索连接 ${unique}`;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    writeFileSync(
      join(directory, "SKILL.md"),
      "# Browser Skill\nOnly use actual supplied evidence.\n",
    );
    const created = await request.post("/api/sop/workflows", {
      data: { name: `能力流程 ${unique}` },
    });
    expect(created.status()).toBe(201);
    let flow = (await created.json()) as SopWorkflowDetail;
    const saved = await request.patch(`/api/sop/workflows/${flow.id}`, {
      data: {
        expectedVersion: 1,
        definition: {
          name: flow.name,
          description: "独立夹具",
          nodes: [
            {
              id: `node-${unique}`,
              name: "资料核对",
              goal: "核对材料",
              prompt: "只引用真实资料",
              input: "测试资料",
              output: "核对结论",
              completion: "结论有据",
              questions: "缺材料时等待",
              deliveryFormat: "markdown",
              skillIds: [],
              executionMode: "ai_review",
              skippable: false,
            },
          ],
        },
      },
    });
    expect(saved.status()).toBe(200);
    flow = (await saved.json()) as SopWorkflowDetail;
    await page.goto(`/sop?workflowId=${flow.id}`);
    await page.locator(".sop-canvas-node").first().click();
    await page.getByLabel("节点名称", { exact: true }).fill("未保存的资料核对");
    await expect(page.locator(".sop-editor-save-state")).toContainText(
      "有未保存修改",
    );
    await page.getByRole("button", { name: "能力中心", exact: true }).click();
    const center = page.getByRole("dialog", { name: "能力中心", exact: true });
    await expect(center).toBeVisible();
    await center
      .getByRole("button", { name: "登记 Skill", exact: true })
      .click();
    await center.getByLabel("能力 ID", { exact: true }).fill(skillId);
    await center.getByLabel("能力名称", { exact: true }).fill(skillName);
    await center.getByLabel("能力声明版本", { exact: true }).fill("1.0");
    await center.getByLabel("Skill 绝对目录", { exact: true }).fill(directory);
    await center
      .getByRole("button", { name: "预览 SKILL.md", exact: true })
      .click();
    await expect(center.locator("pre")).toContainText(
      "Only use actual supplied evidence",
    );
    await center.getByRole("button", { name: "保存登记", exact: true }).click();
    await expect(
      center.getByRole("button", { name: "停用能力", exact: true }),
    ).toBeVisible();
    const skill = await (
      await request.get(`/api/sop/capabilities/${skillId}`)
    ).json();
    expect(skill.skill).toMatchObject({
      origin: "local_directory",
      delivery: "managed",
      sourceDirectory: directory,
    });
    await center.getByRole("button", { name: "登记 MCP", exact: true }).click();
    await center.getByLabel("能力 ID", { exact: true }).fill(mcpId);
    await center.getByLabel("能力名称", { exact: true }).fill(mcpName);
    await center.getByLabel("能力声明版本", { exact: true }).fill("1.0");
    await center
      .getByLabel("MCP 连接标识", { exact: true })
      .fill("knowledge_server");
    await center
      .getByLabel("MCP 工具名称", { exact: true })
      .fill("search\nfetch");
    await center.getByRole("button", { name: "保存登记", exact: true }).click();
    await expect(
      center.getByRole("button", { name: "停用能力", exact: true }),
    ).toBeVisible();
    await center.getByRole("button", { name: /close|关闭/i }).click();
    await expect(center).toBeHidden();
    await expect(page.getByLabel("节点名称", { exact: true })).toHaveValue(
      "未保存的资料核对",
    );
    await expect(page.locator(".sop-editor-save-state")).toContainText(
      "有未保存修改",
    );
    await page
      .getByRole("combobox", { name: "调用 Skill", exact: true })
      .locator("xpath=ancestor::div[contains(@class,'el-select__wrapper')]")
      .click();
    await page.getByRole("option", { name: skillName }).click();
    await page.keyboard.press("Escape");
    await page
      .getByRole("combobox", { name: "调用 MCP", exact: true })
      .locator("xpath=ancestor::div[contains(@class,'el-select__wrapper')]")
      .click();
    await page.getByRole("option", { name: mcpName }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "保存草稿", exact: true }),
    ).toBeDisabled();
    await page.getByRole("button", { name: "发布版本", exact: true }).click();
    await page
      .getByRole("dialog", { name: "发布 SOP 版本", exact: true })
      .getByRole("button", { name: "发布版本", exact: true })
      .click();
    await expect(page.getByText(/^已发布 v\d+$/)).toBeVisible();
    flow = await (await request.get(`/api/sop/workflows/${flow.id}`)).json();
    expect(flow.template.published?.definition.nodes[0]).toMatchObject({
      name: "未保存的资料核对",
      skillIds: [skillId],
      mcpIds: [mcpId],
    });
    expect(
      (
        await request.patch(`/api/sop/capabilities/${mcpId}`, {
          data: {
            expectedRevision: 1,
            serverKey: "changed_server",
            toolNames: ["other"],
            enabled: false,
          },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await request.patch(`/api/sop/capabilities/${skillId}`, {
          data: { expectedRevision: 1, enabled: false },
        })
      ).status(),
    ).toBe(200);
    const started = await request.post("/api/sop/runs", {
      data: { workflowId: flow.id, title: "冻结能力验证", brief: "浏览器夹具" },
    });
    expect(started.status()).toBe(201);
    const run = (await started.json()) as SopRun;
    expect(run.mcps?.[0]).toMatchObject({
      serverKey: "knowledge_server",
      toolNames: ["search", "fetch"],
    });
    expect(run.skills[0].digest).toBe(skill.digest);
    await page.goto(`/sop?workflowId=${flow.id}&run=${run.id}`);
    await expect(
      page.getByRole("region", { name: "试跑详情", exact: true }),
    ).toContainText("knowledge_server");
    expect(errors).toEqual([]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("能力中心宽窄屏和暗色可操作，内置只读", async ({ page }) => {
  await page.goto("/sop");
  for (const width of [1400, 760, 560]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole("button", { name: "能力中心", exact: true }).click();
    const center = page.getByRole("dialog", { name: "能力中心", exact: true });
    await center.getByRole("button", { name: "内置", exact: true }).click();
    await center.locator(".sop-capability-list button").first().click();
    await expect(center).toContainText("内置只读");
    await expect(
      center.getByRole("button", { name: "保存登记", exact: true }),
    ).toHaveCount(0);
    const metrics = await center.evaluate((element) => ({
      width: element.clientWidth,
      scroll: element.scrollWidth,
    }));
    expect(metrics.scroll).toBeLessThanOrEqual(metrics.width + 1);
    await center.getByRole("button", { name: /close|关闭/i }).click();
    await expect(center).toBeHidden();
  }
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.getByRole("button", { name: "能力中心", exact: true }).click();
  const center = page.getByRole("dialog", { name: "能力中心", exact: true });
  await center.getByRole("button", { name: "登记 MCP", exact: true }).click();
  await expect(
    center.getByLabel("MCP 连接标识", { exact: true }),
  ).toBeVisible();
  await expect(center.getByLabel("能力 ID", { exact: true })).toBeInViewport();
  await center.screenshot({ path: "test-results/sop-capabilities-dark.png" });
});
