import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { createMcpServer } from "../src/mcp/server.js";
import { DomainError } from "../src/services/domain-error.js";

const harnessToken = `sop_harness_${"h".repeat(43)}`;
async function fixture(writeEnabled = true, configuredHarnessToken?: string) {
  const sop = {
    listWorkflowsForHarness: vi.fn(() => ({ workflows: [] })),
    getWorkflowForHarness: vi.fn(() => ({ draftVersion: 1 })),
    updateWorkflowForHarness: vi.fn(() => ({ changed: true })),
    createWorkflowForHarness: vi.fn(() => ({ workflowId: "draft-1" })),
    getExecution: vi.fn(() => ({
      run: { id: 8, version: 3 },
      node: { id: "intake" },
      skills: [{ id: "grilling", instructions: "Ask one question at a time" }],
    })),
    submitExecution: vi.fn(() => ({
      id: 8,
      version: 4,
      currentNodeId: "intake",
    })),
    addInputExecution: vi.fn(() => ({
      id: 8,
      version: 5,
      currentNodeId: "intake",
    })),
    approveExecution: vi.fn(() => ({
      id: 8,
      version: 5,
      currentNodeId: "evidence",
    })),
    skipExecution: vi.fn(() => ({
      id: 8,
      version: 5,
      currentNodeId: "evidence",
    })),
    returnExecution: vi.fn(() => ({
      id: 8,
      version: 5,
      currentNodeId: "intake",
    })),
    lifecycleExecution: vi.fn(() => ({
      id: 8,
      version: 5,
      currentNodeId: "intake",
      status: "paused",
    })),
    reportCapabilitiesExecution: vi.fn(() => ({
      id: 8,
      version: 4,
      currentNodeId: "intake",
      status: "active",
    })),
    reportCapabilitiesForHarness: vi.fn((token: string) => ({
      id: 8,
      version: 4,
      currentNodeId: "intake",
      status: "active",
      harnessToken: token,
    })),
    startHarnessExecution: vi.fn((token: string, input: any) => ({
      id: 8,
      version: 1,
      status: "active",
      currentNodeId: "intake",
      harnessToken: token,
      requirement: input.requirementId && {
        id: input.requirementId,
        requirementNo: "REQ-0042",
        name: "选定需求",
        description: "不应复制到运行元数据的正文",
      },
      input,
    })),
    resumeHarnessExecution: vi.fn((token: string, input: any) => ({
      id: input.runId,
      version: 6,
      status: "active",
      currentNodeId: "intake",
      harnessToken: token,
    })),
    getExecutionForHarness: vi.fn((token: string, runId: number) => ({
      run: { id: runId, version: 3 },
      node: { id: "intake" },
      skills: [{ id: "grilling", instructions: "Ask one question at a time" }],
      harnessToken: token,
    })),
    submitExecutionForHarness: vi.fn((token: string, input: any) => ({
      id: input.runId,
      version: 4,
      currentNodeId: "intake",
      status: "active",
      harnessToken: token,
    })),
    addInputExecutionForHarness: vi.fn(() => ({
      id: 8,
      version: 5,
      currentNodeId: "intake",
    })),
    approveExecutionForHarness: vi.fn(() => ({
      id: 8,
      version: 5,
      currentNodeId: "evidence",
    })),
    skipExecutionForHarness: vi.fn(() => ({
      id: 8,
      version: 5,
      currentNodeId: "evidence",
    })),
    returnExecutionForHarness: vi.fn(() => ({
      id: 8,
      version: 5,
      currentNodeId: "intake",
    })),
    lifecycleExecutionForHarness: vi.fn(() => ({
      id: 8,
      version: 5,
      currentNodeId: "intake",
      status: "paused",
    })),
  };
  const logError = vi.fn();
  const server = createMcpServer({
    version: "test",
    getSystemInfo: () => ({
      name: "superpm",
      version: "test",
      schemaVersion: 34,
      transport: "stdio",
      capabilities: { readonly: true, write: writeEnabled },
    }),
    gateway: {
      tools: new Map(),
      writeEnabled,
      call: () => ({
        ok: false,
        error: { code: "NOT_FOUND", message: "Missing" },
      }),
    },
    sop,
    sopHarnessToken: configuredHarnessToken,
    logError,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "codex-sop-test", version: "1" });
  await Promise.all([server.connect(b), client.connect(a)]);
  return {
    client,
    sop,
    logError,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}
const executionToken = "sop_test_credential_123456789012345678901234567890";
const submission = {
  nodeId: "intake",
  expectedVersion: 3,
  status: "review",
  content: "# Requirement brief\nA real output",
  skillReceipts: [{ id: "grilling", digest: "a".repeat(64) }],
  idempotencyKey: "mcp-sop-submit-001",
};

describe("SOP MCP executor", () => {
  it("exposes workflow creation only to write-enabled harness clients and rejects forged ownership", async () => {
    const name = "sop.workflow.create";
    for (const f of [await fixture(false, harnessToken), await fixture(true)]) {
      try {
        expect(
          (await f.client.listTools()).tools.map((t) => t.name),
        ).not.toContain(name);
      } finally {
        await f.close();
      }
    }
    const f = await fixture(true, harnessToken);
    try {
      const payload = { name: "评审", idempotencyKey: "workflow-test-01" };
      expect(
        (
          await f.client.callTool({
            name,
            arguments: { ...payload, userId: 23 },
          })
        ).isError,
      ).toBe(true);
      expect(
        (
          await f.client.callTool({
            name,
            arguments: { ...payload, name: harnessToken },
          })
        ).isError,
      ).toBe(true);
      expect(f.sop.createWorkflowForHarness).not.toHaveBeenCalled();
      const response = await f.client.callTool({ name, arguments: payload });
      expect(response.structuredContent).toEqual({ workflowId: "draft-1" });
      expect(f.sop.createWorkflowForHarness).toHaveBeenCalledWith(
        harnessToken,
        expect.objectContaining(payload),
      );
    } finally {
      await f.close();
    }
  });
  it("reports capability availability through a hidden Harness binding and rejects caller identity", async () => {
    const f = await fixture(true, harnessToken);
    try {
      const listed = await f.client.listTools();
      const check = listed.tools.find(
        (tool) => tool.name === "superpm_sop_check_capabilities",
      );
      expect(check).toBeDefined();
      expect(check!.inputSchema.properties).not.toHaveProperty(
        "executionToken",
      );
      expect(check!.inputSchema.properties).not.toHaveProperty("bindingId");
      const payload = {
        runId: 8,
        expectedVersion: 3,
        nodeId: "intake",
        environmentId: "local-env",
        results: [
          {
            kind: "mcp",
            id: "research",
            digest: "a".repeat(64),
            status: "unavailable",
            reason: "Required tool missing",
          },
        ],
      };
      const result = await f.client.callTool({
        name: "superpm_sop_check_capabilities",
        arguments: payload,
      });
      expect(result.isError).not.toBe(true);
      expect(f.sop.reportCapabilitiesForHarness).toHaveBeenCalledWith(
        harnessToken,
        payload,
      );
      expect(JSON.stringify(result)).not.toContain(harnessToken);
      const forged = await f.client.callTool({
        name: "superpm_sop_check_capabilities",
        arguments: { ...payload, bindingId: harnessToken },
      });
      expect(forged.isError).toBe(true);
      expect(JSON.stringify(forged)).not.toContain(harnessToken);
      const leaking = await f.client.callTool({
        name: "superpm_sop_check_capabilities",
        arguments: {
          ...payload,
          results: [{ ...payload.results[0], reason: harnessToken }],
        },
      });
      expect(leaking.isError).toBe(true);
      expect(JSON.stringify(leaking)).not.toContain(harnessToken);
    } finally {
      await f.close();
    }
  });

  it("gates capability reports on local writes and supports legacy execution tokens", async () => {
    const readOnly = await fixture(false, harnessToken);
    try {
      expect(
        (await readOnly.client.listTools()).tools.map((tool) => tool.name),
      ).not.toContain("superpm_sop_check_capabilities");
    } finally {
      await readOnly.close();
    }
    const f = await fixture();
    try {
      const payload = {
        expectedVersion: 3,
        nodeId: "intake",
        environmentId: "legacy-env",
        results: [
          {
            kind: "skill",
            id: "local-method",
            digest: "a".repeat(64),
            status: "available",
            reason: "Resources verified",
          },
        ],
      };
      const result = await f.client.callTool({
        name: "superpm_sop_check_capabilities",
        arguments: { ...payload, executionToken },
      });
      expect(result.isError).not.toBe(true);
      expect(f.sop.reportCapabilitiesExecution).toHaveBeenCalledWith(
        executionToken,
        payload,
      );
      expect(JSON.stringify(result)).not.toContain(executionToken);
      const leaked = await f.client.callTool({
        name: "superpm_sop_check_capabilities",
        arguments: {
          ...payload,
          executionToken,
          results: [{ ...payload.results[0], status: executionToken }],
        },
      });
      expect(leaked.isError).toBe(true);
      expect(JSON.stringify(leaked)).not.toContain(executionToken);
      f.sop.reportCapabilitiesExecution.mockImplementation(() => {
        throw new DomainError(
          "CAPABILITY_ERROR",
          `Cannot use ${executionToken}`,
        );
      });
      const failed = await f.client.callTool({
        name: "superpm_sop_check_capabilities",
        arguments: { ...payload, executionToken },
      });
      expect(failed.isError).toBe(true);
      expect(JSON.stringify(failed)).not.toContain(executionToken);
    } finally {
      await f.close();
    }
  });
  it.each([false, true])(
    "accepts dynamic node IDs and zero or six Skill receipts (Harness=%s)",
    async (harness) => {
      const f = await fixture(true, harness ? harnessToken : undefined);
      try {
        const { tools } = await f.client.listTools();
        const schema = tools.find(
          (tool) => tool.name === "sop.execution.submit",
        )!.inputSchema;
        expect(schema.properties?.nodeId).not.toHaveProperty("enum");
        for (const count of [0, 6]) {
          const payload = {
            ...submission,
            nodeId: "a146155e-2d24-4a86-b427-cb286411c0e8",
            skillReceipts: Array.from({ length: count }, (_, index) => ({
              id: `skill-${index}`,
              digest: "a".repeat(64),
            })),
            ...(harness ? { runId: 8 } : { executionToken }),
          };
          const result = await f.client.callTool({
            name: "sop.execution.submit",
            arguments: payload,
          });
          expect(result.isError).toBeFalsy();
        }
        const returned = await f.client.callTool({
          name: "sop.execution.return",
          arguments: {
            ...(harness ? { runId: 8 } : { executionToken }),
            expectedVersion: 5,
            nodeId: "custom:first",
            reason: "实际返工",
          },
        });
        expect(returned.isError).toBeFalsy();
      } finally {
        await f.close();
      }
    },
  );

  it("loads pinned instructions and exposes Harness control tools", async () => {
    const f = await fixture();
    try {
      const { tools } = await f.client.listTools();
      expect(
        tools.find((t) => t.name === "sop.execution.get")?.annotations
          ?.readOnlyHint,
      ).toBe(true);
      expect(
        tools.find((t) => t.name === "sop.execution.submit")?.annotations
          ?.readOnlyHint,
      ).toBe(false);
      expect(tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining([
          "sop.execution.input",
          "sop.execution.confirm",
          "sop.execution.skip",
          "sop.execution.return",
          "sop.execution.lifecycle",
        ]),
      );
      const result = await f.client.callTool({
        name: "sop.execution.get",
        arguments: { executionToken },
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        skills: [{ instructions: "Ask one question at a time" }],
      });
      expect(JSON.stringify(result)).not.toContain(executionToken);
      const saved = await f.client.callTool({
        name: "sop.execution.submit",
        arguments: { executionToken, ...submission },
      });
      expect(saved.isError).toBeFalsy();
      expect(saved.structuredContent).toMatchObject({
        id: 8,
        version: 4,
        currentNodeId: "intake",
      });
      expect(f.sop.submitExecution).toHaveBeenCalledWith(
        executionToken,
        submission,
      );
    } finally {
      await f.close();
    }
  });

  it("lets the Harness submit, confirm, and control the current run without web confirmation", async () => {
    const f = await fixture();
    try {
      await f.client.callTool({
        name: "sop.execution.submit",
        arguments: { executionToken, ...submission },
      });
      const confirmed = await f.client.callTool({
        name: "sop.execution.confirm",
        arguments: { executionToken, expectedVersion: 4, revision: 1 },
      });
      expect(confirmed.isError).toBeFalsy();
      expect(confirmed.structuredContent).toMatchObject({
        id: 8,
        version: 5,
        currentNodeId: "evidence",
      });
      expect(f.sop.approveExecution).toHaveBeenCalledWith(executionToken, {
        expectedVersion: 4,
        revision: 1,
      });

      const input = await f.client.callTool({
        name: "sop.execution.input",
        arguments: {
          executionToken,
          expectedVersion: 5,
          content: "补充资料",
        },
      });
      expect(input.isError).toBeFalsy();
      expect(f.sop.addInputExecution).toHaveBeenCalledWith(executionToken, {
        expectedVersion: 5,
        content: "补充资料",
      });

      const skipped = await f.client.callTool({
        name: "sop.execution.skip",
        arguments: {
          executionToken,
          expectedVersion: 5,
          reason: "使用已有证据",
        },
      });
      expect(skipped.isError).toBeFalsy();
      expect(f.sop.skipExecution).toHaveBeenCalledWith(executionToken, {
        expectedVersion: 5,
        reason: "使用已有证据",
      });

      const returned = await f.client.callTool({
        name: "sop.execution.return",
        arguments: {
          executionToken,
          expectedVersion: 5,
          nodeId: "intake",
          reason: "重新澄清",
        },
      });
      expect(returned.isError).toBeFalsy();
      expect(f.sop.returnExecution).toHaveBeenCalledWith(executionToken, {
        expectedVersion: 5,
        nodeId: "intake",
        reason: "重新澄清",
      });

      const paused = await f.client.callTool({
        name: "sop.execution.lifecycle",
        arguments: {
          executionToken,
          expectedVersion: 5,
          action: "pause",
        },
      });
      expect(paused.isError).toBeFalsy();
      expect(f.sop.lifecycleExecution).toHaveBeenCalledWith(executionToken, {
        expectedVersion: 5,
        action: "pause",
      });
    } finally {
      await f.close();
    }
  });
  it("does not register submission while MCP writes are disabled", async () => {
    const f = await fixture(false, harnessToken);
    try {
      const names = (await f.client.listTools()).tools.map((t) => t.name);
      expect(names.filter((name) => name.startsWith("sop."))).toEqual([
        "sop.workflow.list",
        "sop.workflow.get",
        "sop.execution.get",
      ]);
      const get = await f.client.callTool({
        name: "sop.execution.get",
        arguments: { runId: 8 },
      });
      expect(get.isError).toBeFalsy();
      expect(f.sop.getExecutionForHarness).toHaveBeenCalledWith(
        harnessToken,
        8,
      );
    } finally {
      await f.close();
    }
  });

  it("forwards an explicitly selected requirement and only exposes its reference", async () => {
    const f = await fixture(true, harnessToken);
    try {
      const args = {
        title: "关联需求",
        brief: "执行已选择的需求",
        requirementId: 42,
        idempotencyKey: "selected-requirement-42",
      };
      const name = "sop.execution.start";
      const started = await f.client.callTool({ name, arguments: args });
      expect(f.sop.startHarnessExecution).toHaveBeenCalledWith(
        harnessToken,
        args,
      );
      expect(started.structuredContent).toHaveProperty("requirement", {
        id: 42,
        requirementNo: "REQ-0042",
        name: "选定需求",
      });
      expect(JSON.stringify(started)).not.toContain("不应复制");
      const tool = (await f.client.listTools()).tools.find(
        (t) => t.name === name,
      )!;
      expect(tool.inputSchema.properties).toHaveProperty("requirementId");
      expect(tool.description).toContain("sop.requirement.list");
      for (const extra of [
        { requirementId: 0 },
        { projectId: 2 },
        { userId: 1 },
      ]) {
        const invalid = await f.client.callTool({
          name,
          arguments: { ...args, ...extra },
        });
        expect(invalid.isError).toBe(true);
      }
      expect(f.sop.startHarnessExecution).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });

  it("starts and controls a run through runId while keeping the binding token out of tool inputs and results", async () => {
    const f = await fixture(true, harnessToken);
    try {
      const started = await f.client.callTool({
        name: "sop.execution.start",
        arguments: {
          title: "MCP Harness",
          brief: "start from the local binding",
          expectedSopVersion: 2,
          idempotencyKey: "harness-start-001",
        },
      });
      expect(started.isError).toBeFalsy();
      expect(started.structuredContent).not.toHaveProperty("requirement");
      expect(f.sop.startHarnessExecution).toHaveBeenCalledWith(
        harnessToken,
        expect.objectContaining({ title: "MCP Harness" }),
      );
      expect(JSON.stringify(started)).not.toContain(harnessToken);

      const resumed = await f.client.callTool({
        name: "sop.execution.resume",
        arguments: {
          runId: 8,
          expectedVersion: 5,
          idempotencyKey: "mcp-resume-001",
        },
      });
      expect(resumed.isError).toBeFalsy();
      expect(f.sop.resumeHarnessExecution).toHaveBeenCalledWith(harnessToken, {
        runId: 8,
        expectedVersion: 5,
        idempotencyKey: "mcp-resume-001",
      });
      expect(JSON.stringify(resumed)).not.toContain(harnessToken);

      const saved = await f.client.callTool({
        name: "sop.execution.submit",
        arguments: { runId: 8, ...submission },
      });
      expect(saved.isError).toBeFalsy();
      expect(f.sop.submitExecutionForHarness).toHaveBeenCalledWith(
        harnessToken,
        { runId: 8, ...submission },
      );
      expect(JSON.stringify(saved)).not.toContain(harnessToken);
    } finally {
      await f.close();
    }
  });
  it("does not echo Harness credentials from strict or enum schema validation errors", async () => {
    const f = await fixture(true, harnessToken);
    try {
      const strictResult = await f.client.callTool({
        name: "sop.execution.start",
        arguments: {
          title: "Harness schema check",
          brief: "local binding",
          idempotencyKey: "harness-schema-001",
          [harnessToken]: true,
        },
      });
      const enumResult = await f.client.callTool({
        name: "sop.execution.return",
        arguments: {
          runId: 8,
          expectedVersion: 5,
          nodeId: harnessToken,
          reason: "重新澄清",
        },
      });

      for (const result of [strictResult, enumResult]) {
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result)).not.toContain(harnessToken);
      }
      expect(f.sop.startHarnessExecution).not.toHaveBeenCalled();
      expect(f.sop.returnExecutionForHarness).not.toHaveBeenCalled();
      expect(f.logError).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });
  it("rejects unknown parameters before any service write", async () => {
    const f = await fixture();
    try {
      const result = await f.client.callTool({
        name: "sop.execution.submit",
        arguments: { executionToken, ...submission, approve: true },
      });
      expect(result.isError).toBe(true);
      expect(f.sop.submitExecution).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });
  it.each([
    ["nodeId", { nodeId: executionToken }],
    ["status", { status: executionToken }],
    ["unknown parameter", { [executionToken]: true }],
    [
      "receipt digest",
      { skillReceipts: [{ id: "grilling", digest: executionToken }] },
    ],
    [
      "unknown receipt parameter",
      {
        skillReceipts: [
          { ...submission.skillReceipts[0], [executionToken]: true },
        ],
      },
    ],
  ])(
    "rejects invalid %s without echoing credentials",
    async (_label, change) => {
      const f = await fixture();
      try {
        const result = await f.client.callTool({
          name: "sop.execution.submit",
          arguments: { executionToken, ...submission, ...change },
        });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result)).not.toContain(executionToken);
        expect(f.sop.submitExecution).not.toHaveBeenCalled();
        expect(f.logError).not.toHaveBeenCalled();
      } finally {
        await f.close();
      }
    },
  );
  it("rejects unknown read parameters without echoing credential keys", async () => {
    const f = await fixture();
    try {
      const result = await f.client.callTool({
        name: "sop.execution.get",
        arguments: { executionToken, [executionToken]: true },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain(executionToken);
      expect(f.sop.getExecution).not.toHaveBeenCalled();
      expect(f.logError).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it("rejects execution credentials in Harness control content", async () => {
    const f = await fixture();
    try {
      const result = await f.client.callTool({
        name: "sop.execution.input",
        arguments: {
          executionToken,
          expectedVersion: 4,
          content: executionToken,
        },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain(executionToken);
      expect(f.sop.addInputExecution).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });
  it("returns safe grant failures without logging credentials", async () => {
    const f = await fixture();
    try {
      f.sop.getExecution.mockImplementation(() => {
        throw new DomainError("SOP_GRANT_INVALID", "授权已失效", 403);
      });
      const result = await f.client.callTool({
        name: "sop.execution.get",
        arguments: { executionToken },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain("SOP_GRANT_INVALID");
      expect(JSON.stringify(result)).not.toContain(executionToken);
      expect(f.logError).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });
});
