import { chooseAction } from "./sop-actions";
import {
  test,
  expect,
  request,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
  SopDefinitionInput,
  SopExecutionPackage,
  SopFeedback,
  SopOverview,
  SopRun,
  SopSubmit,
  SopTemplate,
  SopWorkflowDetail,
} from "@superpm/shared";

// The browser and real MCP bridge share only a disposable data root.
let server: ChildProcess;
let api: APIRequestContext;
let directory: string;
let url: string;

test.beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "superpm-sop-browser-"));
  const fixture = [
    'import { createApp } from "./apps/server/src/app.ts";',
    'import { join } from "node:path";',
    "const root = process.env.SUPERPM_SOP_TEST_HOME;",
    'const app = await createApp({databasePath:join(root,"data","superpm.sqlite"),workspacePath:join(root,"workspace"),logger:false,serveWeb:true});',
    'console.log(await app.listen({host:"127.0.0.1",port:0}));',
    'for(const signal of ["SIGINT","SIGTERM"]) process.on(signal,async()=>{await app.close();process.exit(0)});',
  ].join("\n");
  server = spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", fixture],
    {
      cwd: process.cwd(),
      env: { ...process.env, SUPERPM_SOP_TEST_HOME: directory },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  server.stderr?.resume();
  url = await new Promise<string>((resolveUrl, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("SOP fixture did not start")),
      15000,
    );
    server.once("error", reject);
    server.once("exit", () => {
      clearTimeout(timeout);
      reject(new Error("SOP fixture exited before startup"));
    });
    server.stdout?.on("data", (chunk) => {
      const address = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (address) {
        clearTimeout(timeout);
        resolveUrl(address);
      }
    });
  });
  api = await request.newContext({ baseURL: url });
  expect(
    (
      await api.post("/api/auth/login", {
        data: { username: "admin", password: "admin123" },
      })
    ).ok(),
  ).toBe(true);
});
test.afterAll(async () => {
  await api?.dispose();
  if (server && server.exitCode === null) {
    const stopped = new Promise<void>((resolveStopped) =>
      server.once("exit", () => resolveStopped()),
    );
    server.kill();
    await stopped;
  }
  if (directory) rmSync(directory, { recursive: true, force: true });
});

type HarnessCommand =
  | "get-workflow"
  | "update-workflow"
  | "create-workflow"
  | "takeover"
  | "start"
  | "resume"
  | "get"
  | "submit"
  | "check-capabilities"
  | "input"
  | "confirm"
  | "skip"
  | "return"
  | "lifecycle";
async function bridge(
  command: HarnessCommand,
  token: string,
  payload: Record<string, unknown>,
  thread = test.info().testId,
) {
  const file = join(directory, "request-" + command + ".json");
  writeFileSync(file, JSON.stringify(payload));
  const args = [
    resolve("scripts/sop-executor.mjs"),
    command,
    "--home",
    directory,
    "--file",
    file,
  ];
  return new Promise<{ code: number | null; data: any }>(
    (resolveResult, reject) => {
      const child = spawn(process.execPath, args, {
        env: { ...process.env, CODEX_THREAD_ID: thread },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error("SOP bridge timed out"));
      }, 20000);
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("close", (code) => {
        clearTimeout(timeout);
        try {
          resolveResult({ code, data: JSON.parse(stdout || stderr) });
        } catch {
          reject(new Error("SOP bridge did not return JSON"));
        }
      });
      child.stdin.end(token + "\n");
    },
  );
}
async function run(id: number): Promise<SopRun> {
  const response = await api.get("/api/sop/runs/" + id);
  expect(response.status()).toBe(200);
  return response.json();
}
async function execution(token: string, runId: number) {
  const loaded = await bridge("get", token, { runId });
  expect(loaded.code).toBe(0);
  const value = loaded.data as SopExecutionPackage;
  expect(value.run.id).toBe(runId);
  return value;
}
async function submit(
  token: string,
  runId: number,
  status: SopSubmit["status"],
  content: string,
  extra: Record<string, unknown> = {},
) {
  const loaded = await execution(token, runId);
  expect(
    loaded.skills.every(
      (skill) => skill.instructions.length > 0 && skill.resources.length > 0,
    ),
  ).toBe(true);
  const submission: SopSubmit = {
    nodeId: loaded.node!.id,
    expectedVersion: loaded.run.version,
    content,
    status,
    skillReceipts: loaded.skills.map(({ id, digest }) => ({ id, digest })),
    idempotencyKey:
      "browser-" + runId + "-" + loaded.run.version + "-" + status,
  };
  const payload = { ...submission, runId, ...extra };
  const saved = await bridge("submit", token, payload);
  expect(saved.code).toBe(0);
  expect(saved.data.currentNodeId).toBe(loaded.node!.id);
  // A retry with the same idempotency key must not create another revision.
  expect((await bridge("submit", token, payload)).data).toEqual(saved.data);
  return loaded;
}

const current = (page: Page) => page.locator(".sop-step-detail h3");

type CanvasLayout = {
  positions: Record<string, { x: number; y: number }>;
  viewport: { x: number; y: number; zoom: number };
};
async function canvasLayout(page: Page, workflowId: string) {
  return page.evaluate((id) => {
    const key = Object.keys(localStorage).find(
      (value) =>
        value.startsWith("superpm:sop-canvas:v1:") &&
        value.endsWith(":" + encodeURIComponent(id)),
    );
    return key ? JSON.parse(localStorage.getItem(key)!) : null;
  }, workflowId) as Promise<CanvasLayout | null>;
}

test("空白工作流编排十三节点，按模式执行并保持跨工作流快照", async ({
  page,
}) => {
  test.setTimeout(180000);
  page.setDefaultTimeout(15000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.context().request.post(url + "/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  await page.goto(url + "/sop");
  await expect(
    page.getByRole("heading", { name: "从一张空白画布开始", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "新建空白工作流", exact: true })
    .click();
  await expect(page.locator(".sop-workflow-picker")).toHaveText("未命名工作流");
  await chooseAction(page, "工作流设置");
  await page
    .getByLabel("工作流名称", { exact: true })
    .fill("E2E 自定义十三节点");
  await expect(page.locator(".sop-workflow-picker")).toHaveText(
    "E2E 自定义十三节点",
  );
  await expect(page).toHaveURL(/workflowId=/);
  const workflowId = new URL(page.url()).searchParams.get("workflowId")!;
  expect(workflowId).toBeTruthy();
  const chooseMode = async (label: string) => {
    await page
      .locator(".el-select")
      .filter({
        has: page.getByRole("combobox", { name: "执行模式", exact: true }),
      })
      .click();
    await page.getByRole("option", { name: label, exact: true }).click();
  };
  await page.getByRole("button", { name: "添加节点", exact: true }).click();
  for (const [label, value] of [
    ["节点名称", "自动准备"],
    ["节点目标", "验证自定义流程"],
    ["节点提示词", "按提供材料输出简明结论"],
    ["所需输入", "本次自动化夹具数据"],
    ["预期输出", "文本结论"],
    ["完成条件", "结构完整且来源明确"],
  ])
    await page.getByLabel(label!, { exact: true }).fill(value!);
  await chooseMode("AI 自动执行");
  await page.getByRole("button", { name: "复制节点", exact: true }).click();
  await page.getByLabel("节点名称", { exact: true }).fill("人工检查");
  await chooseMode("人工执行");
  await page.getByRole("button", { name: "复制节点", exact: true }).click();
  await page.getByLabel("节点名称", { exact: true }).fill("用户评审");
  await chooseMode("AI 执行后人工确认");
  await page.getByRole("button", { name: "复制节点", exact: true }).click();
  await page.getByLabel("节点名称", { exact: true }).fill("自动整理");
  await chooseMode("AI 自动执行");
  for (let index = 0; index < 10; index++)
    await page.getByRole("button", { name: "复制节点", exact: true }).click();
  await page.getByRole("button", { name: "删除节点", exact: true }).click();
  await expect(page.locator(".sop-canvas-node")).toHaveCount(13);
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeDisabled();
  const saved = (await (
    await api.get("/api/sop/workflows/" + workflowId)
  ).json()) as SopWorkflowDetail;
  const ids = saved.template.draft.nodes.map((node) => node.id);
  expect(new Set(ids).size).toBe(13);
  expect(
    saved.template.draft.nodes.every(
      (node) => node.skillIds.length === 0 && node.enabled === undefined,
    ),
  ).toBe(true);
  await page.reload();
  await expect(page.locator(".sop-canvas-node")).toHaveCount(13);
  expect(
    (
      (await (
        await api.get("/api/sop/workflows/" + workflowId)
      ).json()) as SopWorkflowDetail
    ).template.draft.nodes.map((node) => node.id),
  ).toEqual(ids);
  await page.getByRole("button", { name: "发布版本", exact: true }).click();
  await page
    .getByRole("dialog", { name: "发布 SOP 版本" })
    .getByRole("button", { name: "发布版本", exact: true })
    .click();
  await expect(
    page.getByText("已发布 v3", { exact: true }).first(),
  ).toBeVisible();
  const published = (await (
    await api.get("/api/sop/workflows/" + workflowId)
  ).json()) as SopWorkflowDetail;
  await chooseAction(page, "Harness 授权");
  await page.getByRole("button", { name: "新建授权", exact: true }).click();
  await page.getByRole("button", { name: "签发授权", exact: true }).click();
  await page.getByRole("button", { name: "显示密钥", exact: true }).click();
  const tokenLine = await page.locator(".sop-harness-token").textContent();
  const token = tokenLine!.split("=")[1]!;
  expect(token).toMatch(/^sop_harness_[A-Za-z0-9_-]{43}$/);
  await page.getByRole("button", { name: "已保存，返回列表" }).click();
  await page.locator(".sop-access-drawer .el-drawer__close-btn").click();
  await expect(
    page.getByRole("dialog", { name: "Harness 授权", exact: true }),
  ).not.toBeVisible();
  expect(await page.locator(".sop-page").textContent()).not.toContain(token);
  const payload = {
    workflowId,
    title: "自定义自动化演练",
    brief: "本测试只验证产品流程，不代表真实业务验收",
    startNodeId: ids[1],
    expectedSopVersion: published.publishedVersion,
    idempotencyKey: "e2e-custom-workflow-start",
  };
  const started = await bridge("start", token, payload);
  expect(started.code, JSON.stringify(started.data)).toBe(0);
  const id = started.data.runId as number;
  expect((await bridge("start", token, payload)).data.runId).toBe(id);
  let loaded = await execution(token, id);
  expect(loaded.run).toMatchObject({
    workflowId,
    workflowName: published.name,
  });
  expect(loaded.run.steps[0].status).toBe("not_started");
  expect(loaded.step?.status).toBe("waiting_external");
  expect(loaded.acceptedArtifacts).toEqual([]);
  await submit(token, id, "review", "自动化夹具：用户提供的实际检查记录", {
    resultSource: "本次测试显式提供的用户结果夹具",
  });
  loaded = await execution(token, id);
  const approve = async (reason?: string) => {
    const value = await execution(token, id);
    const result = await bridge("confirm", token, {
      runId: id,
      expectedVersion: value.run.version,
      revision: value.step!.revision,
      ...(reason ? { reason } : {}),
    });
    expect(result.code, JSON.stringify(result.data)).toBe(0);
  };
  await approve("自动化夹具：用户明确确认实际检查结果");
  await submit(token, id, "review", "自动化夹具：待用户评审的成果");
  const review = await execution(token, id);
  expect(
    (
      await bridge("confirm", token, {
        runId: id,
        expectedVersion: review.run.version,
        revision: review.step!.revision,
      })
    ).code,
  ).toBe(1);
  await approve("自动化夹具：用户已明确通过本版评审");
  await submit(token, id, "review", "自动化夹具：Harness 自评通过的整理成果");
  await approve();
  const beforePause = await execution(token, id);
  const paused = await bridge("lifecycle", token, {
    runId: id,
    expectedVersion: beforePause.run.version,
    action: "pause",
  });
  expect(paused.code).toBe(0);
  expect(
    (
      await api.patch("/api/sop/workflows/" + workflowId + "/status", {
        data: { expectedVersion: published.draftVersion, status: "inactive" },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await bridge("resume", token, {
        runId: id,
        expectedVersion: paused.data.version,
        idempotencyKey: "e2e-resume-inactive-workflow",
      })
    ).code,
  ).toBe(0);
  const resumed = await execution(token, id);
  expect(
    (
      await bridge("return", token, {
        runId: id,
        expectedVersion: resumed.run.version,
        nodeId: ids[1],
        reason: "自动化夹具：验证动态节点返工",
      })
    ).code,
  ).toBe(0);
  const frozen = await run(id);
  expect(frozen.steps[1].submissions).toHaveLength(1);
  expect(frozen.steps.every((step) => step.acceptedRevision === null)).toBe(
    true,
  );
  expect(frozen.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ source: "workflow_auto" }),
      expect.objectContaining({ source: "user_harness" }),
    ]),
  );
  // A clone and a later publication cannot alter the first run or copy its history.
  const cloned = (await (
    await api.post("/api/sop/workflows/" + workflowId + "/copy", {
      data: { name: "第二个独立工作流" },
    })
  ).json()) as SopWorkflowDetail;
  expect(cloned.id).not.toBe(workflowId);
  expect(cloned).toMatchObject({
    runCount: 0,
    publishedVersion: null,
    status: "active",
  });
  expect(
    (
      await api.post("/api/sop/workflows/" + cloned.id + "/publish", {
        data: { expectedVersion: cloned.draftVersion },
      })
    ).ok(),
  ).toBe(true);
  expect(await run(id)).toEqual(frozen);
  for (const endpoint of [
    "/api/sop",
    "/api/sop/runs/" + id,
    "/api/sop/harness-bindings",
    "/api/sop/feedback?workflowId=" + workflowId,
  ])
    expect(await (await api.get(endpoint)).text()).not.toContain(token);
  const transfer = await bridge(
    "takeover",
    token,
    { runId: id },
    "replacement-thread",
  );
  expect(transfer.code, JSON.stringify(transfer.data)).toBe(0);
  await page.goto(url + "/sop?workflowId=" + workflowId + "&run=" + id);
  const header = page.locator(".sop-run-header");
  await expect(header).toContainText("最近活跃");
  await expect(header).toContainText(transfer.data.label);
  await header.getByRole("button", { name: "确认接管" }).click();
  await page.getByRole("button", { name: "允许接管" }).click();
  await expect(header.getByText("确认接管")).toHaveCount(0);
  await expect(header).toContainText(transfer.data.label);
  expect(
    (await bridge("get", token, { runId: id }, "replacement-thread")).code,
  ).toBe(0);
  await expect(current(page)).toHaveText("人工检查");
  await expect(page.locator(".sop-run-header")).toContainText("13");
  await expect(page.locator(".sop-record-drawer")).not.toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(current(page)).toBeVisible();
  expect(
    await page
      .locator(".sop-page")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true);
  expect(errors).toEqual([]);
});

test("真实 bridge 检查 MCP 阻断评审、回报等待并在同一环境重试成功", async ({
  page,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.context().request.post(url + "/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  const unique = Date.now().toString();
  const mcpId = `browser-check-mcp-${unique}`;
  const nodeId = `browser-check-node-${unique}`;
  const environmentId = `browser-local-${unique}`;
  const unavailableReason =
    "自动化夹具：当前连接缺少 evidence.search 工具，等待外部配置";
  const availableReason =
    "自动化夹具：已核对当前环境的 evidence.search 工具名称";
  const registered = await api.post("/api/sop/capabilities", {
    data: {
      id: mcpId,
      kind: "mcp",
      name: "浏览器检查连接",
      description: "独立测试夹具",
      version: "1",
      serverKey: "browser_evidence",
      toolNames: ["evidence.search"],
    },
  });
  expect(registered.status()).toBe(201);
  const capability = await registered.json();
  const created = await api.post("/api/sop/workflows", {
    data: { name: `环境检查流程 ${unique}` },
  });
  expect(created.status()).toBe(201);
  let workflow = (await created.json()) as SopWorkflowDetail;
  const saved = await api.patch(`/api/sop/workflows/${workflow.id}`, {
    data: {
      expectedVersion: workflow.draftVersion,
      definition: {
        name: workflow.name,
        description: "能力检查到执行提交的独立闭环",
        nodes: [
          {
            id: nodeId,
            name: "真实材料检查",
            goal: "核对提供的资料",
            prompt: "只使用实际提供的证据",
            input: "自动化测试材料",
            output: "有来源的核对结论",
            completion: "结论可以回溯到输入",
            questions: "缺少材料时等待",
            deliveryFormat: "markdown",
            skillIds: [],
            mcpIds: [mcpId],
            executionMode: "ai_review",
            skippable: false,
          },
        ],
      },
    },
  });
  expect(saved.status()).toBe(200);
  workflow = (await saved.json()) as SopWorkflowDetail;
  const published = await api.post(
    `/api/sop/workflows/${workflow.id}/publish`,
    { data: { expectedVersion: workflow.draftVersion } },
  );
  expect(published.status()).toBe(200);
  workflow = (await published.json()) as SopWorkflowDetail;
  await page.goto(`${url}/sop?workflowId=${workflow.id}`);
  await chooseAction(page, "Harness 授权");
  await page.getByRole("button", { name: "新建授权", exact: true }).click();
  await page.getByRole("button", { name: "签发授权", exact: true }).click();
  await page.getByRole("button", { name: "显示密钥", exact: true }).click();
  const tokenLine = await page.locator(".sop-harness-token").textContent();
  const token = tokenLine!.split("=")[1]!;
  expect(token).toMatch(/^sop_harness_[A-Za-z0-9_-]{43}$/);
  await page.getByRole("button", { name: "已保存，返回列表" }).click();
  await page.locator(".sop-access-drawer .el-drawer__close-btn").click();
  await expect(
    page.getByRole("dialog", { name: "Harness 授权", exact: true }),
  ).not.toBeVisible();
  const started = await bridge("start", token, {
    workflowId: workflow.id,
    title: "环境能力检查演练",
    brief: "本测试只验证能力回报流程，不代表第三方连接实际执行",
    expectedSopVersion: workflow.publishedVersion,
    idempotencyKey: `browser-capability-start-${unique}`,
  });
  expect(started.code, JSON.stringify(started.data)).toBe(0);
  const runId = started.data.runId as number;
  let loaded = await execution(token, runId);
  expect(loaded.mcps).toEqual([
    expect.objectContaining({
      id: mcpId,
      serverKey: "browser_evidence",
      toolNames: ["evidence.search"],
    }),
  ]);
  expect(loaded.capabilityRequirements).toEqual([
    { kind: "mcp", id: mcpId, digest: capability.digest },
  ]);
  const blocked = await bridge("submit", token, {
    runId,
    nodeId,
    expectedVersion: loaded.run.version,
    content: "检查之前禁止进入评审",
    status: "review",
    environmentId,
    skillReceipts: [],
    idempotencyKey: `browser-capability-blocked-${unique}`,
  });
  expect(blocked.code).toBe(1);
  expect(JSON.stringify(blocked.data)).toContain("CAPABILITY_CHECK_REQUIRED");
  expect((await run(runId)).steps[0].submissions).toEqual([]);
  const unavailable = await bridge("check-capabilities", token, {
    runId,
    nodeId,
    expectedVersion: loaded.run.version,
    environmentId,
    results: loaded.capabilityRequirements!.map((requirement) => ({
      ...requirement,
      status: "unavailable",
      reason: unavailableReason,
    })),
  });
  expect(unavailable.code, JSON.stringify(unavailable.data)).toBe(0);
  const unavailableRun = await run(runId);
  expect(unavailableRun.steps[0]).toMatchObject({
    status: "waiting_external",
    revision: 0,
    submissions: [],
  });
  const firstCheck = unavailableRun.capabilityChecks![0]!;
  expect(firstCheck).toMatchObject({
    nodeId,
    environmentId,
    checkedAt: expect.any(String),
    bindingId: expect.any(Number),
    results: [
      {
        kind: "mcp",
        id: mcpId,
        digest: capability.digest,
        status: "unavailable",
        reason: unavailableReason,
      },
    ],
  });
  await page.goto(`${url}/sop?workflowId=${workflow.id}&run=${runId}`);
  await expect(current(page)).toHaveText("真实材料检查");
  const checks = page.getByLabel("执行环境能力检查", { exact: true });
  await expect(checks).toContainText("等待外部条件");
  await expect(checks).toContainText(unavailableReason);
  await expect(checks).toContainText(environmentId);
  await expect(checks).toContainText(`绑定 #${firstCheck.bindingId}`);
  await expect(page.locator(".sop-step-detail")).toContainText("等待实际结果");
  loaded = await execution(token, runId);
  const available = await bridge("check-capabilities", token, {
    runId,
    nodeId,
    expectedVersion: loaded.run.version,
    environmentId,
    results: loaded.capabilityRequirements!.map((requirement) => ({
      ...requirement,
      status: "available",
      reason: availableReason,
    })),
  });
  expect(available.code, JSON.stringify(available.data)).toBe(0);
  await submit(
    token,
    runId,
    "review",
    "# 真实输入核对结论\n自动化夹具提供的资料已核对，来源为本次测试材料。",
    { environmentId },
  );
  const reviewed = await run(runId);
  expect(reviewed.steps[0].status).toBe("review");
  expect(reviewed.steps[0].submissions).toHaveLength(1);
  expect(reviewed.steps[0].submissions[0]).toMatchObject({ environmentId });
  expect(reviewed.capabilityChecks).toHaveLength(2);
  await page.reload();
  await expect(page.locator(".sop-artifact")).toContainText("真实输入核对结论");
  await expect(checks.locator(".sop-capability-check")).toHaveCount(2);
  await expect(checks.locator(".sop-capability-check").first()).toContainText(
    "该环境上报可用",
  );
  await expect(checks.locator(".sop-capability-check").first()).toContainText(
    availableReason,
  );
  await expect(checks.locator(".sop-capability-check").first()).toContainText(
    environmentId,
  );
  await expect(checks.locator(".sop-capability-check").first()).toContainText(
    `绑定 #${firstCheck.bindingId}`,
  );
  await expect(checks.locator(".sop-capability-check").last()).toContainText(
    unavailableReason,
  );
  expect(await page.locator(".sop-page").textContent()).not.toContain(token);
  expect(errors).toEqual([]);
});

test("授权抽屉按用途签发，取消不保存，撤销需确认", async ({ page }) => {
  await page.context().request.post(url + "/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  await page.route("**/api/sop", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      json: { ...(await response.json()), workflows: [], runs: [] },
    });
  });
  await page.goto(url + "/sop");
  await page
    .getByRole("button", { name: "Harness 授权管理", exact: true })
    .click();
  const drawer = page.locator(".sop-access-drawer");
  const button = (name: string) =>
    drawer.getByRole("button", { name, exact: true });
  const label = "集成测试 " + Date.now();
  await button("新建授权").click();
  await drawer.getByRole("textbox", { name: "授权名称" }).fill(label);
  await button("编排工作流").click();
  await expect(
    drawer.getByRole("switch", { name: "新授权 · SOP 执行" }),
  ).not.toBeChecked();
  await expect(
    drawer.getByRole("switch", { name: "新授权 · 需求读取" }),
  ).not.toBeChecked();
  await button("签发授权").click();
  await expect(drawer.locator(".sop-harness-token")).toContainText("••••");
  await button("已保存，返回列表").click();
  const manage = drawer.getByRole("button", {
    name: new RegExp("管理 " + label),
  });
  await manage.click();
  await button("只执行").click();
  await button("取消").click();
  await manage.click();
  await expect(button("编排工作流")).toHaveAttribute("aria-pressed", "true");
  await button("编排并执行").click();
  await button("保存修改").click();
  await button("刷新授权").click();
  await manage.click();
  await expect(button("编排并执行")).toHaveAttribute("aria-pressed", "true");
  await page.setViewportSize({ width: 375, height: 740 });
  await expect
    .poll(() => drawer.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    .toBe(true);
  await button("撤销授权").click();
  await page
    .locator(".el-message-box")
    .getByRole("button", { name: "取消" })
    .click();
  await button("撤销授权").click();
  await page.getByRole("button", { name: "确认撤销" }).click();
  await expect(manage).toHaveCount(0);
  await drawer.getByRole("button", { name: /已失效/ }).click();
  await expect(drawer.getByText(label, { exact: true })).toBeVisible();
});

test("没有工作流时仍可打开账号的 Harness 授权管理并通过 MCP 创建草稿", async ({
  page,
}) => {
  await page.context().request.post(url + "/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  await page.route("**/api/sop", async (route) => {
    const response = await route.fetch();
    const value = await response.json();
    await route.fulfill({ json: { ...value, workflows: [], runs: [] } });
  });
  await page.goto(url + "/sop");
  await expect(
    page.getByText("从一张空白画布开始", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Harness 授权管理", exact: true })
    .click();
  const drawer = page.getByRole("dialog", {
    name: "Harness 授权",
    exact: true,
  });
  await expect(
    drawer.getByLabel("Harness 授权管理", { exact: true }),
  ).toBeVisible();
  await expect(
    drawer.getByRole("button", { name: "刷新授权", exact: true }),
  ).toBeVisible();
  await drawer.getByRole("button", { name: "新建授权", exact: true }).click();
  const createSwitch = drawer.getByRole("switch", {
    name: "新授权 · SOP 创建",
  });
  await expect(createSwitch).not.toBeChecked();
  await createSwitch.locator("..").click();
  await expect(createSwitch).toBeChecked();
  const editSwitch = drawer.getByRole("switch", { name: "新授权 · SOP 修改" });
  await expect(editSwitch).not.toBeChecked();
  await editSwitch.locator("..").click();
  await expect(editSwitch).toBeChecked();
  await drawer.getByRole("button", { name: "签发授权", exact: true }).click();
  await page.getByRole("button", { name: "显示密钥", exact: true }).click();
  const tokenLine = await page.locator(".sop-harness-token").textContent();
  await page.getByRole("button", { name: "已保存，返回列表" }).click();
  await expect(page.locator(".sop-harness-token")).toHaveCount(0);
  const draft = await bridge("create-workflow", tokenLine!.split("=")[1], {
    name: "MCP 创建需求流程",
    idempotencyKey: "e2e-create-draft",
    nodes: [
      {
        id: "review",
        name: "检查验收条件",
        goal: "明确验收范围",
        prompt: "核对验收条件",
        input: "需求",
        output: "清单",
        completion: "逐项确认",
      },
    ],
  });
  expect(draft.code, JSON.stringify(draft.data)).toBe(0);
  await page.unroute("**/api/sop");
  await page.goto(url + draft.data.editPath);
  await expect(page.locator(".sop-canvas-node")).toContainText("检查验收条件");
  const workflowId = draft.data.workflowId;
  const token = tokenLine!.split("=")[1];
  const read = await bridge("get-workflow", token, { workflowId });
  expect(read.code).toBe(0);
  const saved = await bridge("update-workflow", token, {
    workflowId,
    expectedVersion: read.data.draftVersion,
    nodeChanges: [
      { id: "review", name: "人工复核验收条件", executionMode: "human" },
    ],
  });
  expect(saved.code, JSON.stringify(saved.data)).toBe(0);
  expect(saved.data.editPath).toBe(draft.data.editPath);
  await page.reload();
  await expect(page.locator(".sop-canvas-node")).toContainText(
    "人工复核验收条件",
  );
});

test("Harness 驱动 SOP，superPM 管理版本、授权和画布运行记录", async ({
  page,
}) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.context().request.post(url + "/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  // Explicitly seed the legacy adapter; a new account otherwise has no workflows.
  const legacy = ((await (await api.get("/api/sop")).json()) as SopOverview)
    .template;
  expect(
    (
      await api.patch("/api/sop/definition", {
        data: { expectedVersion: legacy.version, definition: legacy.draft },
      })
    ).ok(),
  ).toBe(true);
  await page.goto(url + "/sop?workflowId=legacy-1");
  await expect(page.locator(".sop-studio-heading")).toBeVisible();
  await expect(page.locator(".sop-canvas-node")).toHaveCount(12);
  await chooseAction(page, "工作流设置");
  await page.getByLabel("工作流名称", { exact: true }).fill("E2E 产品流程 v1");
  await page.reload();
  await chooseAction(page, "工作流设置");
  await expect(page.getByLabel("工作流名称", { exact: true })).toHaveValue(
    "E2E 产品流程 v1",
  );
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "发布版本", exact: true }).click();
  await page
    .getByRole("dialog", { name: "发布 SOP 版本" })
    .getByRole("button", { name: "发布版本", exact: true })
    .click();

  // Binding secrets are displayed once and then passed to the local bridge via stdin.
  await chooseAction(page, "Harness 授权");
  await page.getByRole("button", { name: "新建授权", exact: true }).click();
  await page.getByRole("button", { name: "签发授权", exact: true }).click();
  await page.getByRole("button", { name: "显示密钥", exact: true }).click();
  const tokenLine = await page.locator(".sop-harness-token").textContent();
  expect(tokenLine).toMatch(
    /^SUPERPM_SOP_HARNESS_TOKEN=sop_harness_[A-Za-z0-9_-]{43}$/,
  );
  const token = tokenLine!.split("=")[1];
  await page.getByRole("button", { name: "已保存，返回列表" }).click();
  await page.locator(".sop-access-drawer .el-drawer__close-btn").click();
  await expect(
    page.getByRole("dialog", { name: "Harness 授权", exact: true }),
  ).not.toBeVisible();
  await expect(page.locator(".sop-harness-token")).toHaveCount(0);
  expect(await page.locator(".sop-page").textContent()).not.toContain(token);

  const overviewResponse = await api.get("/api/sop");
  expect(overviewResponse.status()).toBe(200);
  const overview = await overviewResponse.json();
  const publishedVersion = overview.template.published.version as number;
  const startPayload = {
    title: "演练：反馈收集",
    brief: "这是自动化演练材料。帮助内部团队收集反馈；真实访谈结果尚待提供。",
    expectedSopVersion: publishedVersion,
    idempotencyKey: "browser-harness-start-feedback-v1",
  };
  const started = await bridge("start", token, startPayload);
  expect(started.code).toBe(0);
  expect(started.data).toMatchObject({
    title: "演练：反馈收集",
    status: "active",
    currentNodeId: "intake",
    sopVersion: publishedVersion,
  });
  const id = started.data.runId as number;
  expect(id).toBeGreaterThan(0);
  expect((await bridge("start", token, startPayload)).data.runId).toBe(id);

  await expect(page).not.toHaveURL(/[?&]run=/);
  await chooseAction(page, "工作流设置");
  await page.getByLabel("工作流名称", { exact: true }).fill("保留未保存的草稿");
  await page.getByRole("button", { name: "运行记录", exact: true }).click();
  await page
    .locator(".sop-run-button")
    .filter({ hasText: startPayload.title })
    .click();
  await expect(page.locator(".sop-run-detail .is-running")).toContainText(
    "需求接收与澄清",
  );
  await expect(current(page)).toHaveText("需求接收与澄清");
  await expect(page.locator(".sop-workflow-picker")).toContainText(
    "E2E 产品流程 v1",
  );
  await page.getByRole("button", { name: "返回编辑" }).click();
  await expect(page.getByLabel("工作流名称", { exact: true })).toHaveValue(
    "保留未保存的草稿",
  );
  await page.getByLabel("工作流名称", { exact: true }).fill("E2E 产品流程 v1");
  await page.getByRole("button", { name: "运行记录", exact: true }).click();
  await page
    .locator(".sop-run-button")
    .filter({ hasText: startPayload.title })
    .click();
  await expect(
    page.getByRole("button", { name: "复制 Harness 续接说明", exact: true }),
  ).toBeVisible();
  for (const removedControl of [
    "确认并进入下一步",
    "提交资料",
    "暂停",
    "恢复",
    "退回修改",
  ]) {
    await expect(
      page.getByRole("button", { name: removedControl, exact: true }),
    ).toHaveCount(0);
  }

  await submit(
    token,
    id,
    "waiting_input",
    "# 演练草稿\n等待业务负责人补充目标用户。",
  );
  await page.reload();
  await expect(page.locator(".sop-artifact")).toContainText("等待业务负责人");
  const first = await execution(token, id);
  const input = await bridge("input", token, {
    runId: id,
    expectedVersion: first.run.version,
    content:
      "演练输入：目标用户是内部产品经理。来源：本次自动化测试，不是真实访谈。",
  });
  expect(input.code).toBe(0);
  const review = await submit(
    token,
    id,
    "review",
    "# 演练需求简报\n目标：内部反馈收集。范围：先手工整理反馈；待验证：用户规模。",
  );
  expect(review.step!.inputs.length).toBe(1);
  await page.getByRole("button", { name: "刷新运行", exact: true }).click();
  await page.getByRole("button", { name: "确认产物", exact: true }).click();
  await page.getByRole("button", { name: "确认通过", exact: true }).click();
  await expect(current(page)).toHaveText("用户研究准备");
  const confirmation = { data: await run(id) };
  const next = await execution(token, id);
  expect(next.acceptedArtifacts).toHaveLength(1);
  expect(next.acceptedArtifacts[0].nodeId).toBe("intake");

  const paused = await bridge("lifecycle", token, {
    runId: id,
    expectedVersion: confirmation.data.version,
    action: "pause",
  });
  expect(paused.code).toBe(0);
  expect(paused.data.status).toBe("paused");
  await page.reload();
  await expect(page.locator(".sop-run-header")).toContainText("已暂停");
  const resumed = await bridge("resume", token, {
    runId: id,
    expectedVersion: paused.data.version,
    idempotencyKey: "browser-harness-resume-v1",
  });
  expect(resumed.code, JSON.stringify(resumed)).toBe(0);
  expect(resumed.data.status).toBe("active");

  await submit(
    token,
    id,
    "waiting_external",
    "# 演练研究计划\n等待真实访谈记录，不将提纲作为实际结果。",
  );
  await page.reload();
  await expect(page.locator(".sop-step-detail")).toContainText("等待实际结果");
  await page.locator(".sop-run-detail .sop-canvas-node-select").first().click();
  await expect(page.locator(".sop-artifact")).toContainText("演练需求简报");
  await page.getByRole("button", { name: "退回修改", exact: true }).click();
  await page
    .getByPlaceholder("填写退回原因")
    .fill("演练：回看问题定义，保留已有历史");
  await page.getByRole("button", { name: "确认退回", exact: true }).click();
  await expect(page.locator(".sop-run-detail .is-running")).toContainText(
    "需求接收与澄清",
  );
  const history = await run(id);
  expect(history.steps[0].submissions).toHaveLength(2);
  expect(history.steps.every((step) => step.acceptedRevision === null)).toBe(
    true,
  );
  await page.reload();
  await expect(page.locator(".sop-artifact")).toContainText("演练需求简报");

  // A later publication cannot rewrite a running snapshot.
  await chooseAction(page, "SOP 配置");
  await chooseAction(page, "工作流设置");
  await page.getByLabel("工作流名称", { exact: true }).fill("E2E 产品流程 v2");
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "发布版本", exact: true }).click();
  await page
    .getByRole("dialog", { name: "发布 SOP 版本" })
    .getByRole("button", { name: "发布版本", exact: true })
    .click();
  expect((await run(id)).definition.name).toBe("E2E 产品流程 v1");
  const feedbackResponse = await api.get("/api/sop/feedback?runId=" + id);
  expect(feedbackResponse.status()).toBe(200);
  const feedback = await feedbackResponse.json();
  expect(feedback.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "missing_context", runId: id }),
      expect.objectContaining({ type: "rejection", runId: id }),
    ]),
  );
  await chooseAction(page, "干预反馈");
  await expect(page.getByLabel("SOP 干预反馈")).toContainText(
    "演练：回看问题定义",
  );
  await page.locator(".sop-review-drawer .el-drawer__close-btn").click();
  await expect(page.locator(".sop-review-drawer")).not.toBeVisible();
  await page.getByRole("button", { name: "运行记录", exact: true }).click();
  await page
    .locator(".sop-run-button")
    .filter({ hasText: startPayload.title })
    .click();
  await expect(page.locator(".sop-record-drawer")).not.toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(current(page)).toBeVisible();
  expect(
    await page
      .locator(".sop-page")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true);
  await expect(page.locator(".sop-run-detail .is-running")).toBeInViewport({
    ratio: 0.99,
  });
  await page.screenshot({
    path: "test-results/sop-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({
    path: "test-results/sop-desktop.png",
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

test("结构化干预反馈按运行和证据条件筛选并复制当前证据", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const overview = (await (await api.get("/api/sop")).json()) as SopOverview;
  const firstPublication = await api.post("/api/sop/definition/publish", {
    data: { expectedVersion: overview.template.version },
  });
  expect(firstPublication.ok()).toBe(true);
  const firstTemplate = await firstPublication.json();
  const createRun = async (title: string): Promise<SopRun> => {
    const response = await api.post("/api/sop/runs", {
      data: { title, brief: "自动化演练材料，仅用于验证反馈筛选与导出。" },
    });
    expect(response.status()).toBe(201);
    return response.json();
  };
  const firstRun = await createRun("E2E 反馈筛选运行 A");
  const inputReason = "E2E 筛选证据：补充内部产品经理的实际上下文";
  const input = await api.post("/api/sop/runs/" + firstRun.id + "/input", {
    data: { expectedVersion: firstRun.version, content: inputReason },
  });
  expect(input.ok()).toBe(true);
  const promptReason = "E2E 筛选排除：研究计划提示词需要说明材料来源";
  const prompt = await api.post("/api/sop/runs/" + firstRun.id + "/feedback", {
    data: {
      nodeId: "research-plan",
      type: "prompt_change",
      reason: promptReason,
      context: "提示词变更证据，与需求接收节点的补充输入分开复盘。",
    },
  });
  expect(prompt.status()).toBe(201);
  const secondPublication = await api.post("/api/sop/definition/publish", {
    data: { expectedVersion: firstTemplate.version },
  });
  expect(secondPublication.ok()).toBe(true);
  const secondRun = await createRun("E2E 反馈筛选运行 B");
  const otherRunReason = "E2E 筛选排除：另一运行的上下文";
  expect(
    (
      await api.post("/api/sop/runs/" + secondRun.id + "/input", {
        data: { expectedVersion: secondRun.version, content: otherRunReason },
      })
    ).ok(),
  ).toBe(true);
  const evidence = (
    await (await api.get("/api/sop/feedback?runId=" + firstRun.id)).json()
  ).items.find(
    (item: SopFeedback) => item.type === "missing_context",
  ) as SopFeedback;
  expect(evidence.sourceEventType).toBe("input");
  expect(evidence.sourceEventCreatedAt).toBeTruthy();

  await page.context().request.post(url + "/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  await page.goto(url + "/sop?workflowId=legacy-1");
  await chooseAction(page, "干预反馈");
  const panel = page.getByLabel("SOP 干预反馈", { exact: true });
  const items = panel.locator(".sop-feedback-list > li");
  const choose = async (label: string, option: string) => {
    await panel
      .locator(".el-select")
      .filter({ has: page.getByRole("combobox", { name: label, exact: true }) })
      .click();
    await page.getByRole("option", { name: option, exact: true }).click();
    await expect(page.locator(".el-select-dropdown:visible")).toHaveCount(0);
  };
  const apply = async () => {
    const response = page.waitForResponse(
      (value) => new URL(value.url()).pathname === "/api/sop/feedback",
    );
    await panel.getByRole("button", { name: "应用筛选", exact: true }).click();
    const loaded = await response;
    expect(loaded.status()).toBe(200);
    return new URL(loaded.url()).searchParams;
  };

  // Repeat is an explicit manual review record; the linear SOP has no repeat transition.
  await panel.getByRole("button", { name: "新增反馈" }).click();
  await choose("反馈关联运行", "#" + firstRun.id + " " + firstRun.title);
  await choose("手动反馈类型", "重复执行");
  const repeatReason = "E2E 筛选排除：人工记录再次核对需求";
  await panel.getByLabel("反馈原因", { exact: true }).fill(repeatReason);
  await panel
    .getByLabel("反馈上下文", { exact: true })
    .fill("第二轮澄清复用了同一节点，保留人工复盘证据。");
  await panel.getByRole("button", { name: "记录反馈", exact: true }).click();
  await expect(items.filter({ hasText: repeatReason })).toHaveCount(1);

  await panel.getByRole("button", { name: "筛选", exact: true }).click();
  await choose("运行筛选", "#" + firstRun.id + " " + firstRun.title);
  expect((await apply()).get("runId")).toBe(String(firstRun.id));
  await expect(items).toHaveCount(3);
  await expect(items.filter({ hasText: otherRunReason })).toHaveCount(0);
  const summary = panel.getByLabel("受影响节点统计", { exact: true });
  await expect(summary).toContainText("需求接收与澄清：2");
  await expect(summary).toContainText("用户研究准备：1");

  await choose("反馈类型筛选", "缺少上下文");
  await choose("节点筛选", "需求接收与澄清");
  await choose("SOP 版本筛选", "SOP v" + firstRun.sopVersion);
  const day = evidence.createdAt.slice(0, 10);
  const dates = { from: day + "T00:00:00.000Z", to: day + "T23:59:59.999Z" };
  const setDate = async (label: string, value: string) => {
    const field = panel.getByLabel(label, { exact: true });
    await field.fill(value);
    await field.press("Enter");
  };
  await setDate("反馈开始日期", day);
  await setDate("反馈结束日期", day);
  const query = await apply();
  expect(Object.fromEntries(query)).toEqual({
    workflowId: "legacy-1",
    runId: String(firstRun.id),
    type: "missing_context",
    nodeId: "intake",
    sopVersion: String(firstRun.sopVersion),
    ...dates,
  });
  await expect(items).toHaveCount(1);
  await expect(items).toContainText(inputReason);
  await expect(summary).toContainText("需求接收与澄清：1");
  await expect(summary).not.toContainText("用户研究准备");
  const sourceDate = await page.evaluate(
    (value) => new Date(value).toLocaleString("zh-CN", { hour12: false }),
    evidence.sourceEventCreatedAt!,
  );
  await expect(items.locator("small")).toContainText(
    "来源事件：input · 已补充资料 · " + sourceDate,
  );

  await choose("节点筛选", "用户研究准备");
  await apply();
  await expect(items).toHaveCount(0);
  await expect(
    panel.getByText("没有符合条件的反馈", { exact: true }),
  ).toBeVisible();
  await choose("节点筛选", "需求接收与澄清");
  await choose("SOP 版本筛选", "SOP v" + secondRun.sopVersion);
  await apply();
  await expect(items).toHaveCount(0);
  await choose("SOP 版本筛选", "SOP v" + firstRun.sopVersion);
  const futureDay = new Date(Date.parse(dates.from) + 2 * 86400000)
    .toISOString()
    .slice(0, 10);
  await setDate("反馈开始日期", futureDay);
  await setDate("反馈结束日期", futureDay);
  await apply();
  await expect(items).toHaveCount(0);
  await setDate("反馈开始日期", day);
  await setDate("反馈结束日期", day);
  await apply();
  await expect(items).toHaveCount(1);

  const exportedResponse = page.waitForResponse(
    (value) => new URL(value.url()).pathname === "/api/sop/feedback/export",
  );
  await panel.getByRole("button", { name: "复制证据", exact: true }).click();
  const exported = await exportedResponse;
  expect(exported.status()).toBe(200);
  expect(Object.fromEntries(new URL(exported.url()).searchParams)).toEqual(
    Object.fromEntries(query),
  );
  await expect
    .poll(
      async () =>
        JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
          .items,
    )
    .toEqual([evidence]);
  const copied = JSON.parse(
    await page.evaluate(() => navigator.clipboard.readText()),
  );
  expect(copied.exportedAt).toEqual(expect.any(String));
  expect(copied.items).toEqual([evidence]);

  await items
    .getByRole("button", { name: "查看运行 #" + firstRun.id, exact: true })
    .click();
  await expect(page).toHaveURL(
    url + "/sop?workflowId=legacy-1&run=" + firstRun.id,
  );
  await expect(page.locator(".sop-current-section")).toContainText(
    "运行 #" + firstRun.id,
  );
  await expect(page.locator(".sop-run-header")).toContainText(firstRun.title);
});

test("SOP 历史版本可查看十二节点差异并恢复为草稿", async ({ page }) => {
  const stamp = Date.now();
  const current = (await (await api.get("/api/sop")).json()) as SopOverview;
  const firstDefinition: SopDefinitionInput = {
    ...current.template.draft,
    name: "E2E 历史版本 " + stamp + " 第一版",
    nodes: current.template.draft.nodes.map((node, index) => ({
      ...node,
      name: "历史第一版节点 " + (index + 1) + " · " + stamp,
      goal: "历史第一版目标 " + (index + 1) + " · " + stamp,
    })),
  };
  const firstSaveResponse = await api.patch("/api/sop/definition", {
    data: {
      expectedVersion: current.template.version,
      definition: firstDefinition,
    },
  });
  expect(firstSaveResponse.ok()).toBe(true);
  const firstSavedTemplate = (await firstSaveResponse.json()) as SopTemplate;
  const firstPublishResponse = await api.post("/api/sop/definition/publish", {
    data: { expectedVersion: firstSavedTemplate.version },
  });
  expect(firstPublishResponse.ok()).toBe(true);
  const firstTemplate = (await firstPublishResponse.json()) as SopTemplate;
  const firstVersion = firstTemplate.published!.version;
  const runResponse = await api.post("/api/sop/runs", {
    data: {
      title: `E2E 历史快照运行 ${Date.now()}`,
      brief: "验证历史版本恢复不会改写已开始运行的固定快照。",
    },
  });
  expect(runResponse.status()).toBe(201);
  const frozenRun = (await runResponse.json()) as SopRun;
  expect(frozenRun.sopVersion).toBe(firstVersion);
  expect(frozenRun.definition).toEqual(firstDefinition);

  const secondDefinition = JSON.parse(
    JSON.stringify(firstDefinition),
  ) as SopDefinitionInput;
  secondDefinition.name = "E2E 历史版本 " + stamp + " 第二版";
  secondDefinition.nodes.forEach(
    (node: { name: string; goal: string }, index: number) => {
      node.name = `${node.name} · 历史差异 ${index + 1}`;
      node.goal = `${node.goal}（历史差异 ${index + 1}）`;
    },
  );
  const saveResponse = await api.patch("/api/sop/definition", {
    data: {
      expectedVersion: firstTemplate.version,
      definition: secondDefinition,
    },
  });
  expect(saveResponse.ok()).toBe(true);
  const savedTemplate = (await saveResponse.json()) as SopTemplate;
  const secondPublishResponse = await api.post("/api/sop/definition/publish", {
    data: { expectedVersion: savedTemplate.version },
  });
  expect(secondPublishResponse.ok()).toBe(true);
  const secondTemplate = (await secondPublishResponse.json()) as SopTemplate;
  const secondVersion = secondTemplate.published!.version;

  await page.context().request.post(url + "/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  await page.goto(url + "/sop?workflowId=legacy-1");
  await chooseAction(page, "版本历史");
  const history = page.getByLabel("SOP 版本历史", { exact: true });
  await expect(history).toBeVisible();
  await expect(history.getByText("12 个节点", { exact: true })).toBeVisible();
  await expect(history.getByRole("heading", { level: 3 })).toHaveText(
    "v" + firstVersion + " → 当前发布 v" + secondVersion,
  );
  await history
    .locator(".el-select")
    .filter({
      has: page.getByRole("combobox", { name: "历史版本", exact: true }),
    })
    .click();
  await expect(
    page.getByRole("option", {
      name: new RegExp("^v" + secondVersion + " .*当前"),
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const rows = history.locator(".sop-version-diff-list > li");
  await expect(rows).toHaveCount(12);
  for (let index = 0; index < 12; index += 1) {
    const row = rows.nth(index);
    await expect(row.locator("summary")).toContainText(
      `${firstDefinition.nodes[index].name} → ${secondDefinition.nodes[index].name}`,
    );
    await row.locator("summary").click();
    await expect(row).toContainText(`旧：${firstDefinition.nodes[index].goal}`);
    await expect(row).toContainText(
      `新：${secondDefinition.nodes[index].goal}`,
    );
  }

  await page.locator(".sop-review-drawer .el-drawer__close-btn").click();
  await expect(page.locator(".sop-review-drawer")).not.toBeVisible();
  await chooseAction(page, "工作流设置");
  const editorName = page.getByLabel("工作流名称", { exact: true });
  const unsavedName = secondTemplate.draft.name + " · 未保存历史草稿";
  await editorName.fill(unsavedName);
  await chooseAction(page, "版本历史");
  await expect(
    history.getByText(/未保存修改/, { exact: false }).first(),
  ).toBeVisible();
  const restoreButton = history.getByRole("button", {
    name: "恢复为当前草稿",
    exact: true,
  });
  await expect(restoreButton).toBeDisabled();
  const refreshedVersion = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      `/api/sop/workflows/legacy-1/versions/${firstVersion}`,
  );
  await history.getByRole("button", { name: "刷新版本", exact: true }).click();
  expect((await refreshedVersion).status()).toBe(200);
  await expect(restoreButton).toBeDisabled();
  await page.locator(".sop-review-drawer .el-drawer__close-btn").click();
  await expect(page.locator(".sop-review-drawer")).not.toBeVisible();
  await expect(editorName).toHaveValue(unsavedName);
  const stillPublished = (await (
    await api.get("/api/sop")
  ).json()) as SopOverview;
  expect(stillPublished.template).toEqual(secondTemplate);
  await editorName.fill(secondTemplate.draft.name);
  await chooseAction(page, "版本历史");
  await expect(restoreButton).toBeEnabled();

  await restoreButton.click();
  const restoreDialog = page.getByRole("dialog", { name: "恢复为 SOP 草稿" });
  await expect(restoreDialog).toBeVisible();
  await expect(restoreDialog).toContainText("不会自动发布");
  await expect(restoreDialog).toContainText("已有运行仍使用原版本");
  const restoreResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      `/api/sop/workflows/legacy-1/versions/${firstVersion}/restore`,
  );
  await restoreDialog
    .getByRole("button", { name: "恢复到草稿", exact: true })
    .click();
  expect((await restoreResponse).status()).toBe(200);
  await expect(history).not.toBeVisible();
  await page.getByRole("button", { name: "节点配置", exact: true }).click();
  await expect(page.getByLabel("节点名称", { exact: true })).toHaveValue(
    firstDefinition.nodes[0].name,
  );
  await expect(
    page
      .locator(".sop-studio-heading")
      .getByText(`已发布 v${secondVersion}`, { exact: true }),
  ).toBeVisible();

  const restored = (await (await api.get("/api/sop")).json()) as SopOverview;
  expect(restored.template.version).toBe(secondTemplate.version + 1);
  expect(restored.template.published).toEqual(secondTemplate.published);
  expect(restored.template.draft).toEqual(firstDefinition);
  await expect(
    page
      .locator(".sop-studio-heading")
      .getByText("草稿 v" + restored.template.version, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeDisabled();
  // The comparison remains based on the current publication after draft restoration.
  await chooseAction(page, "版本历史");
  await expect(rows.nth(0).locator("summary")).toContainText(
    `${firstDefinition.nodes[0].name} → ${secondDefinition.nodes[0].name}`,
  );
  for (const [version, definition] of [
    [firstVersion, firstDefinition],
    [secondVersion, secondDefinition],
  ] as const) {
    const historyResponse = await api.get(
      "/api/sop/definition/versions/" + version,
    );
    expect(historyResponse.status()).toBe(200);
    expect((await historyResponse.json()).definition).toEqual(definition);
  }
  const afterRestoreRun = await run(frozenRun.id);
  expect(afterRestoreRun.sopVersion).toBe(firstVersion);
  expect(afterRestoreRun.definition).toEqual(firstDefinition);
  expect(afterRestoreRun.skills).toEqual(frozenRun.skills);
});

test("配置校验浮窗常驻且可关闭，点击异常可重复定位节点或工作流设置", async ({
  page,
}) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const overview = (await (await api.get("/api/sop")).json()) as SopOverview;
  const createdResponse = await api.post("/api/sop/workflows", {
    data: { name: "E2E 常驻配置校验" },
  });
  expect(createdResponse.status()).toBe(201);
  const created = (await createdResponse.json()) as SopWorkflowDetail;
  const definition: SopDefinitionInput = {
    name: created.name,
    description: "校验结果覆盖画布，不挤占工作空间。",
    nodes: overview.template.draft.nodes.slice(0, 3).map((node, index) => ({
      ...node,
      id: "validation-" + index,
      name: ["接收资料", "分析资料", "核对交付"][index]!,
      prompt: index === 2 ? "" : node.prompt,
      skillIds: [],
    })),
  };
  expect(
    (
      await api.patch("/api/sop/workflows/" + created.id, {
        data: { expectedVersion: created.draftVersion, definition },
      })
    ).ok(),
  ).toBe(true);
  await page.context().request.post(url + "/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  await page.goto(url + "/sop?workflowId=" + created.id);
  const canvas = page.locator(".sop-workflow-canvas");
  const viewport = canvas.locator(".sop-canvas-viewport");
  const target = canvas.locator(
    '.sop-canvas-node[data-node-id="validation-2"]',
  );
  const validation = page.getByRole("region", {
    name: "配置校验结果",
    exact: true,
  });
  const check = () =>
    page
      .locator(".sop-canvas-controls")
      .getByRole("button", { name: "校验配置", exact: true })
      .click();
  await expect(canvas.locator(".sop-canvas-node")).toHaveCount(3);
  await page.getByRole("button", { name: "适应画布", exact: true }).click();
  const before = (await canvas.boundingBox())!;
  await check();
  await expect(validation).toBeVisible();
  await expect(validation).toContainText("请先修正 1 项配置");
  const after = (await canvas.boundingBox())!;
  expect(after.y).toBeCloseTo(before.y, 0);
  expect(after.height).toBeCloseTo(before.height, 0);

  const nodeIssue = validation.getByRole("button", { name: /^节点 3：/ });
  const targetIsInCanvas = async () => {
    const bounds = (await viewport.boundingBox())!;
    const nodeBounds = (await target.boundingBox())!;
    return (
      nodeBounds.x >= bounds.x &&
      nodeBounds.y >= bounds.y &&
      nodeBounds.x + nodeBounds.width <= bounds.x + bounds.width &&
      nodeBounds.y + nodeBounds.height <= bounds.y + bounds.height
    );
  };
  await page.getByRole("button", { name: "关闭配置面板", exact: true }).click();
  await nodeIssue.click();
  await expect(page.getByLabel("节点名称", { exact: true })).toHaveValue(
    "核对交付",
  );
  await expect.poll(targetIsInCanvas).toBe(true);

  // A repeated issue click must locate the same selected node after real panning.
  const bounds = (await viewport.boundingBox())!;
  await page.mouse.move(bounds.x + 25, bounds.y + bounds.height - 90);
  await page.mouse.wheel(2500, 0);
  await expect.poll(targetIsInCanvas).toBe(false);
  await nodeIssue.click();
  await expect.poll(targetIsInCanvas).toBe(true);
  await expect(target).toHaveClass(/is-selected/);

  // Both result states remain beyond the transient message timeout.
  await page.waitForTimeout(4000);
  await expect(validation).toBeVisible();
  await validation
    .getByRole("button", { name: "关闭校验结果", exact: true })
    .click();
  await expect(validation).toBeHidden();
  await check();
  await expect(validation).toBeVisible();
  await page
    .getByLabel("节点提示词", { exact: true })
    .fill("核对实际交付结果。");
  await check();
  await expect(validation).toContainText("配置校验通过，可以保存并发布");
  await page.waitForTimeout(4000);
  await expect(validation).toBeVisible();
  await validation
    .getByRole("button", { name: "关闭校验结果", exact: true })
    .click();
  await expect(validation).toBeHidden();

  // Definition-level errors target workflow settings instead of a node.
  await chooseAction(page, "工作流设置");
  await page.getByLabel("工作流名称", { exact: true }).fill("");
  await check();
  await expect(validation).toContainText("工作流名称不能为空");
  await page.getByRole("button", { name: "节点配置", exact: true }).click();
  await validation.getByRole("button", { name: /工作流名称不能为空/ }).click();
  await expect(page.getByLabel("工作流名称", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "工作流设置", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");

  // On phones the result and its close button stay usable above the inspector.
  await page.getByLabel("工作流名称", { exact: true }).fill(created.name);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("button", { name: "关闭配置面板", exact: true }).click();
  for (const name of ["添加节点", "更多操作", "保存草稿", "发布版本"]) {
    const action = page.getByRole("button", { name, exact: true });
    await expect(action).toBeVisible();
    const actionBounds = (await action.boundingBox())!;
    expect(actionBounds.x).toBeGreaterThanOrEqual(0);
    expect(actionBounds.y).toBeGreaterThanOrEqual(0);
    expect(actionBounds.x + actionBounds.width).toBeLessThanOrEqual(375);
    expect(actionBounds.y + actionBounds.height).toBeLessThanOrEqual(812);
    if (await action.isEnabled()) await action.click({ trial: true });
  }
  await check();
  await expect(validation).toContainText("配置校验通过，可以保存并发布");
  await validation
    .getByRole("button", { name: "关闭校验结果", exact: true })
    .click();
  await expect(validation).toBeHidden();
  await chooseAction(page, "工作流设置");
  await page.getByRole("button", { name: "节点配置", exact: true }).click();
  await page.getByLabel("节点提示词", { exact: true }).fill("");
  await page.getByRole("button", { name: "关闭配置面板", exact: true }).click();
  await check();
  await nodeIssue.click();
  await expect(page.getByLabel("节点名称", { exact: true })).toHaveValue(
    "核对交付",
  );
  await expect(page.getByLabel("节点名称", { exact: true })).toBeVisible();
  await validation
    .getByRole("button", { name: "关闭校验结果", exact: true })
    .click();
  await expect(validation).toBeHidden();
  expect(errors).toEqual([]);
});

test("短画布多项校验异常定位后节点完整显示且不被浮窗遮挡", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 650 });
  const overview = (await (await api.get("/api/sop")).json()) as SopOverview;
  const createdResponse = await api.post("/api/sop/workflows", {
    data: { name: "E2E 短画布异常定位" },
  });
  expect(createdResponse.status()).toBe(201);
  const created = (await createdResponse.json()) as SopWorkflowDetail;
  const definition: SopDefinitionInput = {
    name: created.name,
    description: "多项校验结果展开时，定位节点仍完整显示。",
    nodes: overview.template.draft.nodes.slice(0, 3).map((node, index) => ({
      ...node,
      id: "short-validation-" + index,
      name: ["接收资料", "分析资料", "核对交付"][index]!,
      goal: "",
      prompt: "",
      input: "",
      output: "",
      completion: "",
      skillIds: [],
    })),
  };
  expect(
    (
      await api.patch("/api/sop/workflows/" + created.id, {
        data: { expectedVersion: created.draftVersion, definition },
      })
    ).ok(),
  ).toBe(true);
  await page.context().request.post(url + "/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  await page.goto(url + "/sop?workflowId=" + created.id);
  const canvas = page.locator(".sop-workflow-canvas");
  const target = canvas.locator(
    '.sop-canvas-node[data-node-id="short-validation-2"]',
  );
  const validation = page.getByRole("region", {
    name: "配置校验结果",
    exact: true,
  });
  await expect(canvas.locator(".sop-canvas-node")).toHaveCount(3);
  await page.getByRole("button", { name: "适应画布", exact: true }).click();
  await page.getByRole("button", { name: "校验配置", exact: true }).click();
  await expect(validation).toContainText("请先修正 15 项配置");
  expect((await validation.boundingBox())!.height).toBeGreaterThan(240);
  await validation
    .getByRole("button", { name: /^节点 3：/ })
    .first()
    .click();
  await expect(page.getByLabel("节点名称", { exact: true })).toHaveValue(
    "核对交付",
  );
  await expect
    .poll(async () => {
      const panelBounds = (await validation.boundingBox())!;
      const nodeBounds = (await target.boundingBox())!;
      return panelBounds.y - (nodeBounds.y + nodeBounds.height);
    })
    .toBeGreaterThan(0);
  const canvasBounds = (await canvas.boundingBox())!;
  const targetBounds = (await target.boundingBox())!;
  expect(targetBounds.x).toBeGreaterThanOrEqual(canvasBounds.x);
  expect(targetBounds.y).toBeGreaterThanOrEqual(canvasBounds.y);
  expect(targetBounds.x + targetBounds.width).toBeLessThanOrEqual(
    canvasBounds.x + canvasBounds.width,
  );
  expect(targetBounds.y + targetBounds.height).toBeLessThanOrEqual(
    canvasBounds.y + canvasBounds.height,
  );
});

test("无限画布可拖动、平移缩放并按连线保存执行顺序", async ({ page }) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const overview = (await (await api.get("/api/sop")).json()) as SopOverview;
  const createdResponse = await api.post("/api/sop/workflows", {
    data: { name: "E2E 画布交互" },
  });
  expect(createdResponse.status()).toBe(201);
  const created = (await createdResponse.json()) as SopWorkflowDetail;
  const names = ["接收资料", "分析信息", "人工评审"];
  const definition: SopDefinitionInput = {
    name: created.name,
    description: "验证画布布局与实际执行顺序各自保存。",
    nodes: overview.template.draft.nodes.slice(0, 3).map((node, index) => ({
      ...node,
      id: "canvas-" + index,
      name: names[index]!,
      skillIds: [],
    })),
  };
  expect(
    (
      await api.patch("/api/sop/workflows/" + created.id, {
        data: { expectedVersion: created.draftVersion, definition },
      })
    ).ok(),
  ).toBe(true);
  const originalIds = definition.nodes.map((node) => node.id);
  const storedOrder = async () =>
    (
      (await (
        await api.get("/api/sop/workflows/" + created.id)
      ).json()) as SopWorkflowDetail
    ).template.draft.nodes.map((node) => node.id);
  await page.context().request.post(url + "/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  await page.goto(url + "/sop?workflowId=" + created.id);
  const canvas = page.locator(".sop-workflow-canvas");
  const viewport = canvas.locator(".sop-canvas-viewport");
  const node = (id: string) =>
    canvas.locator(`.sop-canvas-node[data-node-id="${id}"]`);
  await expect(canvas.locator(".sop-canvas-node")).toHaveCount(3);
  await page.getByRole("button", { name: "适应画布", exact: true }).click();
  await expect.poll(async () => canvasLayout(page, created.id)).not.toBeNull();
  const before = (await canvasLayout(page, created.id))!;

  // A real pointer drag updates layout without silently changing execution order.
  const handle = node(originalIds[0]!).locator(".sop-canvas-node-select");
  const box = (await handle.boundingBox())!;
  expect(box).toBeTruthy();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 55,
    box.y + box.height / 2 + 65,
    {
      steps: 8,
    },
  );
  await page.mouse.up();
  await expect
    .poll(
      async () =>
        (await canvasLayout(page, created.id))?.positions[originalIds[0]!],
    )
    .not.toEqual(before.positions[originalIds[0]!]);
  const moved = (await canvasLayout(page, created.id))!;
  expect(await storedOrder()).toEqual(originalIds);
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeDisabled();

  await expect(page.locator(".sop-editor-inspector")).toBeHidden();
  await page.locator(".sop-add-split .el-dropdown__caret-button").click();
  await expect(
    page.getByRole("menuitem", { name: "从节点模板插入" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await handle.click();
  await expect(page.locator(".sop-editor-inspector")).toBeVisible();
  await viewport.click({ position: { x: 12, y: 70 } });
  await expect(page.locator(".sop-editor-inspector")).toBeHidden();
  await page.getByRole("button", { name: "专注模式", exact: true }).click();
  await expect(page.locator(".sidebar")).toBeHidden();
  await expect(page.locator(".topbar")).toBeHidden();
  await expect(page.locator(".toolbox-fab")).toBeHidden();
  await expect
    .poll(async () => Math.round((await canvas.boundingBox())!.width))
    .toBe(page.viewportSize()!.width);
  await viewport.focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sidebar")).toBeVisible();
  // Right drag pans, unmodified wheel zooms, and the layout survives a full reload.
  const bounds = (await viewport.boundingBox())!;
  await page.mouse.move(bounds.x + 25, bounds.y + bounds.height - 105);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(bounds.x + 70, bounds.y + bounds.height - 80, {
    steps: 6,
  });
  await page.mouse.up({ button: "right" });
  await expect
    .poll(async () => (await canvasLayout(page, created.id))?.viewport.x)
    .not.toBe(moved.viewport.x);
  const zoomBefore = Number(await viewport.getAttribute("data-zoom"));
  await page.mouse.wheel(0, -100);
  await expect
    .poll(async () => Number(await viewport.getAttribute("data-zoom")))
    .toBeGreaterThan(zoomBefore);
  const retained = (await canvasLayout(page, created.id))!;
  await page.reload();
  await expect(canvas.locator(".sop-canvas-node")).toHaveCount(3);
  await expect
    .poll(async () => (await canvasLayout(page, created.id))?.positions)
    .toEqual(retained.positions);
  await expect
    .poll(async () => Number(await viewport.getAttribute("data-zoom")))
    .toBeCloseTo(retained.viewport.zoom, 3);

  // A copied workflow with the same stable IDs gets its own layout namespace.
  const copyResponse = await api.post(
    "/api/sop/workflows/" + created.id + "/copy",
    {
      data: { name: "E2E 画布布局隔离" },
    },
  );
  expect(copyResponse.status()).toBe(201);
  const copied = (await copyResponse.json()) as SopWorkflowDetail;
  await page.goto(url + "/sop?workflowId=" + copied.id);
  await expect(canvas.locator(".sop-canvas-node")).toHaveCount(3);
  await page.getByRole("button", { name: "适应画布", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await canvasLayout(page, copied.id))?.positions[originalIds[0]!],
    )
    .not.toEqual(retained.positions[originalIds[0]!]);
  await page.goto(url + "/sop?workflowId=" + created.id);
  await expect(canvas.locator(".sop-canvas-node")).toHaveCount(3);
  await expect
    .poll(async () => (await canvasLayout(page, created.id))?.positions)
    .toEqual(retained.positions);

  // Connection handles change the real chain; saving persists that order.
  await page.getByRole("button", { name: "适应画布", exact: true }).click();
  await page
    .getByRole("button", { name: "连接 接收资料 的输出", exact: true })
    .click();
  await page
    .getByRole("button", { name: "连接到 人工评审 的输入", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "保存草稿", exact: true }),
  ).toBeDisabled();
  await expect.poll(storedOrder).toEqual(originalIds);
  await expect(page.locator(".sop-wire-hit")).toHaveCount(3);

  // Keyboard movement does not change connections.
  const keyboardHandle = node(originalIds[2]!).locator(
    ".sop-canvas-node-select",
  );
  await keyboardHandle.focus();
  await keyboardHandle.press("Enter");
  await expect(page.getByLabel("节点名称", { exact: true })).toHaveValue(
    "人工评审",
  );
  const keyboardBefore = (await canvasLayout(page, created.id))!.positions[
    originalIds[2]!
  ]!;
  await keyboardHandle.press("ArrowRight");
  await expect
    .poll(
      async () =>
        (await canvasLayout(page, created.id))?.positions[originalIds[2]!]?.x,
    )
    .toBeGreaterThan(keyboardBefore.x);
  await page.getByRole("button", { name: "自动排列节点", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await canvasLayout(page, created.id))?.positions[originalIds[2]!],
    )
    .not.toEqual(keyboardBefore);
  expect(await storedOrder()).toEqual(originalIds);

  await page.screenshot({
    path: "test-results/sop-canvas-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("button", { name: "关闭配置面板", exact: true }).click();
  await expect(canvas).toBeVisible();
  await page.getByRole("button", { name: "适应画布", exact: true }).click();
  await expect(page.locator(".sop-editor-inspector")).toBeHidden();
  for (const tool of await canvas
    .locator(".sop-canvas-controls button")
    .all()) {
    const toolBounds = (await tool.boundingBox())!;
    expect(toolBounds.x).toBeGreaterThanOrEqual(0);
    expect(toolBounds.y).toBeGreaterThanOrEqual(0);
    expect(toolBounds.x + toolBounds.width).toBeLessThanOrEqual(375);
    expect(toolBounds.y + toolBounds.height).toBeLessThanOrEqual(812);
  }
  const mobileHandle = node(originalIds[2]!).locator(".sop-canvas-node-select");
  const mobileBefore = (await canvasLayout(page, created.id))!.positions[
    originalIds[2]!
  ]!;
  const mobileBounds = (await mobileHandle.boundingBox())!;
  const mobileCenter = {
    x: mobileBounds.x + mobileBounds.width / 2,
    y: mobileBounds.y + mobileBounds.height / 2,
  };
  await page.mouse.move(mobileCenter.x, mobileCenter.y);
  await page.mouse.down();
  await expect(page.locator(".sop-editor-inspector")).toBeHidden();
  await page.mouse.move(mobileCenter.x + 25, mobileCenter.y + 16, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator(".sop-editor-inspector")).toBeHidden();
  await expect
    .poll(
      async () =>
        (await canvasLayout(page, created.id))?.positions[originalIds[2]!],
    )
    .not.toEqual(mobileBefore);
  expect(await storedOrder()).toEqual(originalIds);
  await mobileHandle.click();
  await expect(page.getByLabel("节点名称", { exact: true })).toHaveValue(
    "人工评审",
  );
  await expect(page.locator(".sop-editor-inspector")).toBeVisible();
  await page.getByRole("button", { name: "关闭配置面板", exact: true }).click();
  await mobileHandle.click();
  await expect(page.getByLabel("节点名称", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/sop-canvas-mobile.png",
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

test("关联需求的运行可双向跳转，记忆冲突后必须重新预览并明确确认", async ({
  page,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.context().request.post(url + "/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  const creation = await api.post("/api/requirements", {
    data: { name: "浏览器验收需求", proposedAt: "2026-12-14" },
  });
  expect(creation.status()).toBe(201);
  const { id: requirementId, requirementNo, name } = await creation.json();
  const memoryNode = await (
    await api.get(`/api/requirements/${requirementId}/memory`)
  ).json();
  const contentPath = `/api/artifacts/nodes/${memoryNode.id}/content`;
  const read = async () => (await api.get(contentPath)).json();
  const before = await read();
  const created = await api.post("/api/sop/workflows", {
    data: { name: "需求衔接验收" },
  });
  let workflow = (await created.json()) as SopWorkflowDetail;
  const saved = await api.patch(`/api/sop/workflows/${workflow.id}`, {
    data: {
      expectedVersion: workflow.draftVersion,
      definition: {
        name: workflow.name,
        description: "单节点验收",
        nodes: [
          {
            id: "linkage",
            name: "确认结论",
            goal: "核对需求",
            prompt: "根据材料输出结论",
            input: "验收材料",
            output: "已确认结论",
            completion: "用户确认",
            questions: "缺少材料时等待",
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
  workflow = await saved.json();
  const publication = await api.post(
    `/api/sop/workflows/${workflow.id}/publish`,
    { data: { expectedVersion: workflow.draftVersion } },
  );
  expect(publication.status()).toBe(200);
  const issued = await api.post("/api/sop/harness-bindings", {
    data: {
      name: "需求衔接专用授权",
      permissions: { execute: true, requirementRead: true, memorySync: true },
    },
  });
  expect(issued.status()).toBe(201);
  const { harnessToken: token } = await issued.json();
  const title = "个人需求的浏览器运行";
  const started = await bridge("start", token, {
    workflowId: workflow.id,
    title,
    brief: "临时测试简报",
    requirementId,
    idempotencyKey: "linkage-e2e-start",
  });
  expect(started.code).toBe(0);
  expect(started.data.requirement).toEqual({
    id: requirementId,
    requirementNo,
    name,
  });
  const runId = started.data.runId as number;
  await submit(token, runId, "review", "当前已确认交付物");
  const review = await execution(token, runId);
  const approval = await bridge("confirm", token, {
    runId,
    expectedVersion: review.run.version,
    revision: review.step!.revision,
    reason: "测试明确确认",
  });
  expect(approval.code).toBe(0);
  await page.goto(`${url}/sop?workflowId=${workflow.id}&run=${runId}`);
  const detail = page.locator(".sop-run-detail");
  await expect(detail.locator(".sop-linked-requirement a")).toContainText(
    requirementNo,
  );
  await page.getByRole("button", { name: "运行记录", exact: true }).click();
  await expect(
    page
      .locator(".sop-runs")
      .getByRole("link", { name: new RegExp(requirementNo) }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await detail.getByRole("button", { name: "预览同步已确认结论" }).click();
  const dialog = page.getByRole("dialog", { name: "预览并确认同步需求记忆" });
  await dialog.locator(".sop-memory-sync-binding").click();
  await page.getByRole("option", { name: /需求衔接专用授权/ }).click();
  const conclusion = "经人工核对后追加的结论";
  await dialog
    .getByRole("textbox", { name: "编辑将追加的结论" })
    .fill(conclusion);
  const preview = dialog.getByRole("button", { name: /^(生成预览|重新预览)$/ });
  const confirm = dialog.getByRole("button", {
    name: "我已核对，确认并追加需求记忆",
  });
  await preview.click();
  const block = dialog.locator(".sop-memory-sync-preview pre");
  await expect(block).toContainText(`sop-run:${runId}:node:linkage:revision:1`);
  await expect(block).toContainText(conclusion);
  await expect(dialog).toContainText(before.version);
  expect((await read()).version).toBe(before.version);
  const concurrent = await api.put(contentPath, {
    data: {
      content: before.content + "\n并发编辑保留",
      expectedVersion: before.version,
    },
  });
  expect(concurrent.ok()).toBe(true);
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText("重新预览");
  await expect(confirm).toHaveCount(0);
  expect((await read()).content).not.toContain(conclusion);
  await preview.click();
  await expect(block).toContainText(conclusion);
  await confirm.click();
  await expect(dialog).toBeHidden();
  const after = await read();
  expect(after.content).toContain("并发编辑保留");
  expect(after.content.split(conclusion)).toHaveLength(2);
  await detail.locator(".sop-linked-requirement a").click();
  await expect(page).toHaveURL(new RegExp(`/requirements/${requirementId}`));
  await page
    .locator(".sop-requirement-runs")
    .getByRole("link", { name: title })
    .click();
  await expect(detail.getByRole("heading", { name: title })).toBeVisible();
  expect(errors).toEqual([]);
});
