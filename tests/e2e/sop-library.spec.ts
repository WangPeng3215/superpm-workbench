import {
  test,
  expect,
  type APIRequestContext,
  type Download,
  type Page,
} from "@playwright/test";
import type {
  SopConfigFile,
  SopLibraryTemplate,
  SopLibraryTemplateSummary,
  SopWorkflowDetail,
} from "@superpm/shared";

// All requests use Playwright's disposable fixture service and authenticated account.
const portableNode = (name = "检查资料") => ({
  name,
  goal: "核对实际资料",
  prompt: "依据所提供资料输出结论",
  input: "本次浏览器测试夹具",
  output: "核对结论",
  deliveryFormat: "markdown" as const,
  completion: "结论有依据",
  questions: "缺少资料时提出问题",
  skillIds: [] as string[],
  executionMode: "ai_review" as const,
  skippable: false,
});
async function createFixture(api: APIRequestContext, name: string) {
  const response = await api.post("/api/sop/workflows", { data: { name } });
  expect(response.status()).toBe(201);
  const created = (await response.json()) as SopWorkflowDetail;
  const saved = await api.patch(`/api/sop/workflows/${created.id}`, {
    data: {
      expectedVersion: created.draftVersion,
      definition: {
        name,
        description: "独立浏览器测试数据",
        nodes: [{ ...portableNode(), id: `source-${created.id}` }],
      },
    },
  });
  expect(saved.status()).toBe(200);
  return (await saved.json()) as SopWorkflowDetail;
}
async function workflow(api: APIRequestContext, id: string) {
  const response = await api.get(`/api/sop/workflows/${id}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as SopWorkflowDetail;
}
async function templates(api: APIRequestContext) {
  const response = await api.get("/api/sop/library-templates");
  expect(response.status()).toBe(200);
  return (await response.json()).templates as SopLibraryTemplateSummary[];
}
const library = (page: Page) =>
  page.getByRole("dialog", { name: "模板库", exact: true });
async function previewTemplate(
  page: Page,
  name: string,
  kind: "node" | "workflow",
  templateId?: string,
) {
  await page.getByRole("button", { name: "模板库", exact: true }).click();
  const drawer = library(page);
  await expect(drawer).toBeVisible();
  await drawer
    .getByRole("button", {
      name: kind === "node" ? "节点模板" : "工作流模板",
      exact: true,
    })
    .click();
  await drawer.getByLabel("搜索模板", { exact: true }).fill(name);
  await drawer
    .getByRole("button", {
      name: templateId
        ? `预览模板 ${name} ${templateId}`
        : new RegExp(`^预览模板 ${name} `),
      exact: Boolean(templateId),
    })
    .click();
  await expect(
    drawer.getByRole("button", { name: "使用模板", exact: true }),
  ).toBeVisible();
  return drawer;
}
async function saveSnapshot(
  page: Page,
  kind: "node" | "workflow",
  name: string,
) {
  if (kind === "node")
    await page
      .getByRole("button", { name: "保存为节点模板", exact: true })
      .click();
  else {
    await page.getByRole("button", { name: "更多操作", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "保存为工作流模板", exact: true })
      .click();
  }
  const dialog = page.getByRole("dialog", { name: "保存模板", exact: true });
  await dialog.getByLabel("模板名称", { exact: true }).fill(name);
  await dialog
    .getByLabel("模板说明", { exact: true })
    .fill("包含未保存编辑的独立快照");
  await dialog.getByRole("button", { name: "保存模板", exact: true }).click();
  await expect(dialog).toBeHidden();
}
async function openImport(page: Page) {
  await page.getByRole("button", { name: "更多新建选项", exact: true }).click();
  await page.getByRole("menuitem", { name: "导入配置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导入配置", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}
async function chooseConfig(page: Page, config: unknown) {
  return chooseConfigFile(page, Buffer.from(JSON.stringify(config)));
}
async function chooseConfigFile(page: Page, buffer: Buffer) {
  const dialog = page.getByRole("dialog", { name: "导入配置", exact: true });
  await dialog.getByLabel("选择配置文件", { exact: true }).setInputFiles({
    name: "browser.sop.json",
    mimeType: "application/json",
    buffer,
  });
  await dialog.getByRole("button", { name: "预览配置", exact: true }).click();
  return dialog;
}
async function downloadedContent(download: Download) {
  expect(download.suggestedFilename()).toMatch(/.sop.json$/);
  const stream = await download.createReadStream();
  expect(stream).toBeTruthy();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
async function currentWorkflowId(page: Page, previous: string) {
  await expect
    .poll(() => new URL(page.url()).searchParams.get("workflowId"))
    .not.toBe(previous);
  const id = new URL(page.url()).searchParams.get("workflowId");
  expect(id).toBeTruthy();
  return id!;
}

test("模板保留未保存快照并生成独立节点、流程和可迁移下载", async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  const suffix = Date.now().toString();
  const source = await createFixture(request, `模板复用 ${suffix}`);
  const sourceNodeId = source.template.draft.nodes[0]!.id;
  const nodeName = `浏览器节点模板 ${suffix}`;
  const workflowName = `浏览器流程模板 ${suffix}`;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/sop?workflowId=${source.id}`);
  await page.getByRole("button", { name: "节点配置", exact: true }).click();
  await page.getByLabel("节点名称", { exact: true }).fill("未保存的检查节点");
  await saveSnapshot(page, "node", nodeName);
  await expect(page.locator(".sop-editor-save-state")).toContainText(
    "有未保存修改",
  );
  expect((await workflow(request, source.id)).template.draft).toEqual(
    source.template.draft,
  );
  const savedNode = (await templates(request)).find(
    (item) => item.name === nodeName,
  )!;
  expect(savedNode).toBeTruthy();
  const nodeTemplate = (await (
    await request.get(`/api/sop/library-templates/${savedNode.id}`)
  ).json()) as SopLibraryTemplate;
  expect(nodeTemplate.config.content.name).toBe("未保存的检查节点");
  expect(nodeTemplate.config.content).not.toHaveProperty("id");

  for (let index = 0; index < 2; index++) {
    const drawer = await previewTemplate(page, nodeName, "node");
    await drawer.getByRole("button", { name: "使用模板", exact: true }).click();
    await expect(drawer).toBeHidden();
    await expect(page.locator(".sop-canvas-node")).toHaveCount(index + 2);
  }
  await saveSnapshot(page, "workflow", workflowName);
  await expect(page.locator(".sop-editor-save-state")).toContainText(
    "有未保存修改",
  );
  const ids = await page
    .locator(".sop-canvas-node")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-node-id")),
    );
  expect(new Set(ids).size).toBe(3);
  expect(ids[0]).toBe(sourceNodeId);
  expect(ids.slice(1).every((id) => id !== sourceNodeId)).toBe(true);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "更多操作", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "导出当前配置", exact: true })
    .click();
  const download = await downloadPromise;
  const exported = JSON.parse(
    (await downloadedContent(download)).toString("utf8"),
  ) as SopConfigFile;
  expect(Object.keys(exported).sort()).toEqual([
    "content",
    "format",
    "formatVersion",
    "kind",
  ]);
  expect(exported).toMatchObject({
    format: "superpm.sop-config",
    formatVersion: 2,
    kind: "workflow",
  });
  expect(exported.kind).toBe("workflow");
  if (exported.kind !== "workflow")
    throw new Error("Expected workflow download");
  expect(Object.keys(exported.content).sort()).toEqual([
    "description",
    "name",
    "nodes",
  ]);
  expect(exported.content.nodes).toHaveLength(3);
  expect(
    exported.content.nodes.every(
      (node) => !Object.hasOwn(node, "id") && !Object.hasOwn(node, "enabled"),
    ),
  ).toBe(true);
  expect(
    exported.content.nodes.every((node) => node.name === "未保存的检查节点"),
  ).toBe(true);
  await expect(page.locator(".sop-editor-save-state")).toContainText(
    "有未保存修改",
  );
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeDisabled();
  const savedSource = await workflow(request, source.id);
  expect(savedSource.template.draft.nodes.map((node) => node.id)).toEqual(ids);

  const drawer = await previewTemplate(page, nodeName, "node");
  const renamed = `${nodeName} 已重命名`;
  await drawer.getByLabel("模板名称", { exact: true }).fill(renamed);
  await drawer
    .getByLabel("模板说明", { exact: true })
    .fill("重命名不会修改已插入的节点");
  await drawer
    .getByRole("button", { name: "保存模板信息", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await templates(request)).find((item) => item.id === savedNode.id)
          ?.name,
    )
    .toBe(renamed);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();

  await page.getByLabel("节点目标", { exact: true }).fill("更新模板内容快照");
  await page
    .getByRole("button", { name: "保存为节点模板", exact: true })
    .click();
  const update = page.getByRole("dialog", { name: "保存模板", exact: true });
  await update.getByText("更新现有模板", { exact: true }).click();
  await expect(
    update.getByRole("radio", { name: "更新现有模板", exact: true }),
  ).toBeChecked();
  const templateSelect = update.getByRole("combobox", {
    name: "要更新的模板",
    exact: true,
  });
  await templateSelect.focus();
  await expect(templateSelect).toBeFocused();
  await templateSelect.press("Enter");
  await expect(templateSelect).toHaveAttribute("aria-expanded", "true");
  await page
    .getByRole("option", { name: new RegExp(`^${renamed} · v`) })
    .click();
  await expect(templateSelect).toHaveAttribute("aria-expanded", "false");
  await update.getByRole("button", { name: "保存模板", exact: true }).click();
  await expect(update).toBeHidden();
  const updatedNode = (await (
    await request.get(`/api/sop/library-templates/${savedNode.id}`)
  ).json()) as SopLibraryTemplate;
  expect(updatedNode.name).toBe(renamed);
  expect(updatedNode.config.content).toMatchObject({
    name: "未保存的检查节点",
    goal: "更新模板内容快照",
  });
  expect(updatedNode.version).toBeGreaterThan(nodeTemplate.version);
  expect((await workflow(request, source.id)).template.draft).toEqual(
    savedSource.template.draft,
  );
  await page.getByLabel("节点目标", { exact: true }).fill("核对实际资料");
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeDisabled();
  const deleteDrawer = await previewTemplate(page, renamed, "node");
  await deleteDrawer
    .getByRole("button", { name: "删除模板", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "删除模板", exact: true })
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await expect
    .poll(async () =>
      (await templates(request)).some((item) => item.id === savedNode.id),
    )
    .toBe(false);
  expect((await workflow(request, source.id)).template.draft).toEqual(
    savedSource.template.draft,
  );
  await page.keyboard.press("Escape");
  await expect(deleteDrawer).toBeHidden();

  const workflowDrawer = await previewTemplate(page, workflowName, "workflow");
  await workflowDrawer
    .getByRole("button", { name: "使用模板", exact: true })
    .click();
  const createdId = await currentWorkflowId(page, source.id);
  await expect(workflowDrawer).toBeHidden();
  const created = await workflow(request, createdId);
  expect(created).toMatchObject({
    draftVersion: 1,
    publishedVersion: null,
    runCount: 0,
  });
  expect(
    created.template.draft.nodes.map(({ id: _id, ...node }) => node),
  ).toEqual(exported.content.nodes);
  expect(
    created.template.draft.nodes.every((node) => !ids.includes(node.id)),
  ).toBe(true);
  expect(
    new Set(created.template.draft.nodes.map((node) => node.id)).size,
  ).toBe(3);
  expect((await workflow(request, source.id)).template.draft).toEqual(
    savedSource.template.draft,
  );
  expect(errors).toEqual([]);
});

test("导入预览和取消零写入，缺失 Skill 可继续保存且发布被阻断", async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  const source = await createFixture(request, `配置迁移 ${Date.now()}`);
  const countWorkflows = async () =>
    (
      (await (await request.get("/api/sop/workflows")).json())
        .workflows as unknown[]
    ).length;
  const countBefore = await countWorkflows();
  await page.goto(`/sop?workflowId=${source.id}`);
  const config: SopConfigFile = {
    format: "superpm.sop-config",
    formatVersion: 1,
    kind: "workflow",
    content: {
      name: "跨环境导入草稿",
      description: "保留本环境缺少的 Skill 引用",
      nodes: [
        {
          ...portableNode("待补能力节点"),
          skillIds: ["browser-missing-skill"],
        },
      ],
    },
  };
  await openImport(page);
  const invalid = await chooseConfig(page, { ...config, formatVersion: 999 });
  await expect(invalid.getByRole("alert")).toContainText("格式或版本不受支持");
  await expect(
    invalid.getByRole("button", { name: "创建新工作流草稿", exact: true }),
  ).toHaveCount(0);
  expect(await countWorkflows()).toBe(countBefore);
  const preview = await chooseConfig(page, config);
  await expect(
    preview.getByRole("region", { name: "导入预览", exact: true }),
  ).toContainText("browser-missing-skill");
  expect(await countWorkflows()).toBe(countBefore);
  await preview.getByRole("button", { name: "取消", exact: true }).click();
  await expect(preview).toBeHidden();
  expect(await countWorkflows()).toBe(countBefore);
  expect((await workflow(request, source.id)).template.draft).toEqual(
    source.template.draft,
  );

  await openImport(page);
  const confirmed = await chooseConfig(page, config);
  await expect(
    confirmed.getByRole("button", { name: "创建新工作流草稿", exact: true }),
  ).toBeVisible();
  await confirmed
    .getByRole("button", { name: "创建新工作流草稿", exact: true })
    .click();
  const importedId = await currentWorkflowId(page, source.id);
  await expect(confirmed).toBeHidden();
  expect(await countWorkflows()).toBe(countBefore + 1);
  let imported = await workflow(request, importedId);
  expect(imported).toMatchObject({
    draftVersion: 1,
    publishedVersion: null,
    runCount: 0,
  });
  expect(imported.template.draft.nodes[0]!.id).not.toBe(
    source.template.draft.nodes[0]!.id,
  );
  expect(imported.template.draft.nodes[0]!.skillIds).toEqual([
    "browser-missing-skill",
  ]);
  await page.getByRole("button", { name: "节点配置", exact: true }).click();
  await page
    .getByLabel("节点目标", { exact: true })
    .fill("导入后仍可继续编辑和保存");
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeDisabled();
  imported = await workflow(request, importedId);
  expect(imported.template.draft.nodes[0]!.skillIds).toEqual([
    "browser-missing-skill",
  ]);
  await page.reload();
  await expect(page.locator(".sop-canvas-node")).toHaveCount(1);
  await page.getByRole("button", { name: "发布版本", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "配置校验结果", exact: true }),
  ).toContainText("browser-missing-skill");
  expect((await workflow(request, importedId)).publishedVersion).toBeNull();
  await expect(
    page.getByRole("dialog", { name: "发布 SOP 版本", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", {
      name: "移除缺失 Skill browser-missing-skill",
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "发布版本", exact: true }).click();
  await page
    .getByRole("dialog", { name: "发布 SOP 版本", exact: true })
    .getByRole("button", { name: "发布版本", exact: true })
    .click();
  await expect
    .poll(async () => (await workflow(request, importedId)).publishedVersion)
    .not.toBeNull();
  expect((await workflow(request, source.id)).template.draft).toEqual(
    source.template.draft,
  );
});

test("真实下载可往返导入新草稿，节点文件经确认才写入模板并插入独立节点", async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  const suffix = Date.now().toString();
  const source = await createFixture(request, `文件往返 ${suffix}`);
  const sourceIds = source.template.draft.nodes.map((node) => node.id);
  await page.goto(`/sop?workflowId=${source.id}`);
  const workflowDownloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "更多操作", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "导出当前配置", exact: true })
    .click();
  const workflowFile = await downloadedContent(await workflowDownloadPromise);
  const workflowConfig = JSON.parse(
    workflowFile.toString("utf8"),
  ) as SopConfigFile;
  expect(workflowConfig.kind).toBe("workflow");
  if (workflowConfig.kind !== "workflow")
    throw new Error("Expected workflow download");

  await openImport(page);
  const workflowImport = await chooseConfigFile(page, workflowFile);
  await expect(
    workflowImport.getByRole("region", { name: "导入预览", exact: true }),
  ).toContainText(source.name);
  await workflowImport
    .getByRole("button", { name: "创建新工作流草稿", exact: true })
    .click();
  const importedId = await currentWorkflowId(page, source.id);
  await expect(workflowImport).toBeHidden();
  const imported = await workflow(request, importedId);
  expect(imported).toMatchObject({
    draftVersion: 1,
    publishedVersion: null,
    runCount: 0,
  });
  expect({
    ...imported.template.draft,
    nodes: imported.template.draft.nodes.map(({ id: _id, ...node }) => node),
  }).toEqual(workflowConfig.content);
  expect(
    imported.template.draft.nodes.every((node) => !sourceIds.includes(node.id)),
  ).toBe(true);
  expect((await workflow(request, source.id)).template.draft).toEqual(
    source.template.draft,
  );

  const nodeTemplateName = `往返节点模板 ${suffix}`;
  await page.getByRole("button", { name: "节点配置", exact: true }).click();
  await page.getByLabel("节点名称", { exact: true }).fill(nodeTemplateName);
  await saveSnapshot(page, "node", nodeTemplateName);
  const originalTemplate = (await templates(request)).find(
    (item) => item.name === nodeTemplateName,
  )!;
  expect(originalTemplate).toBeTruthy();
  const drawer = await previewTemplate(page, nodeTemplateName, "node");
  const nodeDownloadPromise = page.waitForEvent("download");
  await drawer.getByRole("button", { name: "导出模板", exact: true }).click();
  const nodeFile = await downloadedContent(await nodeDownloadPromise);
  const nodeConfig = JSON.parse(nodeFile.toString("utf8")) as SopConfigFile;
  expect(nodeConfig.kind).toBe("node");
  expect(nodeConfig.content).toEqual(portableNode(nodeTemplateName));
  expect(nodeConfig.content).not.toHaveProperty("id");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();

  const before = await templates(request);
  await openImport(page);
  const cancelled = await chooseConfigFile(page, nodeFile);
  await expect(
    cancelled.getByRole("region", { name: "导入预览", exact: true }),
  ).toContainText(nodeTemplateName);
  expect((await templates(request)).map((item) => item.id).sort()).toEqual(
    before.map((item) => item.id).sort(),
  );
  await cancelled.getByRole("button", { name: "取消", exact: true }).click();
  await expect(cancelled).toBeHidden();
  expect((await templates(request)).map((item) => item.id).sort()).toEqual(
    before.map((item) => item.id).sort(),
  );

  await openImport(page);
  const confirmed = await chooseConfigFile(page, nodeFile);
  await confirmed
    .getByRole("button", { name: "导入节点模板", exact: true })
    .click();
  await expect(confirmed).toBeHidden();
  const after = await templates(request);
  const added = after.filter(
    (item) => !before.some((existing) => existing.id === item.id),
  );
  expect(after).toHaveLength(before.length + 1);
  expect(added).toHaveLength(1);
  const importedTemplate = added[0]!;
  expect(importedTemplate).toMatchObject({
    name: nodeTemplateName,
    kind: "node",
  });
  expect(importedTemplate.id).not.toBe(originalTemplate.id);
  const detail = (await (
    await request.get(`/api/sop/library-templates/${importedTemplate.id}`)
  ).json()) as SopLibraryTemplate;
  expect(detail.config).toEqual(nodeConfig);
  expect((await workflow(request, importedId)).template.draft).toEqual(
    imported.template.draft,
  );

  // Imported templates can share a name; select the confirmed new identity.
  const insertionDrawer = await previewTemplate(
    page,
    nodeTemplateName,
    "node",
    importedTemplate.id,
  );
  await insertionDrawer
    .getByRole("button", { name: "使用模板", exact: true })
    .click();
  await expect(insertionDrawer).toBeHidden();
  await expect(page.locator(".sop-canvas-node")).toHaveCount(2);
  const insertedIds = await page
    .locator(".sop-canvas-node")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-node-id")),
    );
  expect(new Set(insertedIds).size).toBe(2);
  expect(insertedIds[0]).toBe(imported.template.draft.nodes[0]!.id);
  expect(insertedIds[1]).not.toBe(importedTemplate.id);
  expect(sourceIds).not.toContain(insertedIds[1]);
  await expect(page.locator(".sop-editor-save-state")).toContainText(
    "有未保存修改",
  );
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeDisabled();
  const saved = await workflow(request, importedId);
  const { id: _id, ...inserted } = saved.template.draft.nodes[1]!;
  expect(inserted).toEqual(nodeConfig.content);
  expect((await workflow(request, source.id)).template.draft).toEqual(
    source.template.draft,
  );
});

test("模板抽屉在四种宽度及暗色下保持可用并恢复键盘焦点", async ({
  page,
  request,
}) => {
  test.setTimeout(60000);
  const source = await createFixture(request, `模板布局 ${Date.now()}`);
  const name = `布局模板 ${source.id}`;
  const created = await request.post("/api/sop/library-templates", {
    data: {
      name,
      description: "用于验证预览布局",
      config: {
        format: "superpm.sop-config",
        formatVersion: 1,
        kind: "workflow",
        content: {
          name: "预览内容",
          description: "可编辑的线性流程",
          nodes: [portableNode()],
        },
      },
    },
  });
  expect(created.status()).toBe(201);
  await page.addInitScript(() => localStorage.setItem("superpm-theme", "dark"));
  for (const width of [1400, 1180, 760, 560]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/sop?workflowId=${source.id}`);
    await expect(page.locator(".sop-workflow-canvas")).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/dark/);
    const heading = (await page.locator(".sop-studio-heading").boundingBox())!;
    const toolbar = (await page.locator(".sop-editor-toolbar").boundingBox())!;
    expect(heading.height, `heading at ${width}px`).toBeLessThanOrEqual(
      width > 560 ? 54 : 90,
    );
    expect(toolbar.height, `toolbar at ${width}px`).toBeLessThanOrEqual(
      width >= 1180 ? 52 : 160,
    );
    for (const action of await page
      .locator(".sop-editor-actions")
      .getByRole("button")
      .all()) {
      const box = (await action.boundingBox())!;
      const label =
        (await action.getAttribute("aria-label")) ?? (await action.innerText());
      expect(box.x, `${label} left at ${width}px`).toBeGreaterThanOrEqual(
        Math.max(0, toolbar.x) - 1,
      );
      expect(
        box.x + box.width,
        `${label} right at ${width}px`,
      ).toBeLessThanOrEqual(Math.min(width, toolbar.x + toolbar.width) + 1);
      expect(box.y, `${label} top at ${width}px`).toBeGreaterThanOrEqual(
        toolbar.y - 1,
      );
      expect(
        box.y + box.height,
        `${label} bottom at ${width}px`,
      ).toBeLessThanOrEqual(toolbar.y + toolbar.height + 1);
    }
    if (width === 1400) {
      const actions = (await page
        .locator(".sop-studio-heading-actions")
        .boundingBox())!;
      for (const tab of await page
        .locator(".sop-studio-tabs")
        .getByRole("tab")
        .all()) {
        const box = (await tab.boundingBox())!;
        const overlapWidth =
          Math.min(box.x + box.width, actions.x + actions.width) -
          Math.max(box.x, actions.x);
        const overlapHeight =
          Math.min(box.y + box.height, actions.y + actions.height) -
          Math.max(box.y, actions.y);
        expect(
          overlapWidth > 1 && overlapHeight > 1,
          `${await tab.innerText()} overlaps heading actions`,
        ).toBe(false);
      }
    }
    await page.screenshot({
      path: `test-results/sop-library-canvas-dark-${width}.png`,
    });
    const trigger = page.getByRole("button", { name: "模板库", exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const drawer = library(page);
    await expect(drawer).toBeVisible();
    await drawer.getByLabel("搜索模板", { exact: true }).fill(name);
    await drawer
      .getByRole("button", { name: new RegExp(`^预览模板 ${name} `) })
      .click();
    const use = drawer.getByRole("button", { name: "使用模板", exact: true });
    await expect(use).toBeVisible();
    const box = (await drawer.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    const overflow = await drawer.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    );
    expect(
      overflow,
      `drawer horizontal overflow at ${width}px`,
    ).toBeLessThanOrEqual(1);
    await use.focus();
    await page.keyboard.press("Tab");
    await expect
      .poll(() =>
        drawer.evaluate((element) => element.contains(document.activeElement)),
      )
      .toBe(true);
    await page.screenshot({
      path: `test-results/sop-library-dark-${width}.png`,
    });
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(trigger).toBeFocused();
    const after = (await page.locator(".sop-editor-toolbar").boundingBox())!;
    expect(after.height).toBeCloseTo(toolbar.height, 0);
  }
});
