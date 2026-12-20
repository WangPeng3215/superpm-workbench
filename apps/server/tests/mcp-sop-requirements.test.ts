import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import type { Requirement } from "@superpm/shared";
import { createMcpServer } from "../src/mcp/server.js";
import { runAsUser, type UserScope } from "../src/db/scope.js";
import { createServiceContainer } from "../src/services/container.js";
import { ZodError } from "zod";
import { buildMcpTools } from "../src/services/mcp-gateway.js";
import { McpWriteService } from "../src/services/mcp-writes.js";

const tempDirs: string[] = [];

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "superpm-sop-requirements-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function setup() {
  const container = createServiceContainer({
    databasePath: ":memory:",
    workspacePath: join(tempDir(), "workspace"),
  });
  const member = container.auth.register({
    username: "sop_member",
    displayName: "项目成员",
    password: "secret123",
  }).user;
  const owner = container.auth.register({
    username: "sop_owner",
    displayName: "项目负责人",
    password: "secret123",
  }).user;
  const outsider = container.auth.register({
    username: "sop_outsider",
    displayName: "外部账号",
    password: "secret123",
  }).user;
  const memberScope: UserScope = {
    userId: member.id,
    isAdmin: member.isAdmin,
  };
  const ownerScope: UserScope = { userId: owner.id, isAdmin: owner.isAdmin };
  const outsiderScope: UserScope = {
    userId: outsider.id,
    isAdmin: outsider.isAdmin,
  };
  const project = runAsUser(
    ownerScope,
    () => container.projects.create({ name: "Harness 授权项目" }).project,
  );
  runAsUser(ownerScope, () =>
    container.projects.writeMember(project.id, {
      userId: member.id,
      roles: ["viewer"],
      expectedVersion: project.version,
    }),
  );
  const projectRequirement = runAsUser(ownerScope, () =>
    container.requirements.create({
      name: "成员当前可见需求",
      projectId: project.id,
      proposedAt: "2026-12-14",
    }),
  ) as Requirement;
  runAsUser(ownerScope, () => {
    container.directories.initialize(projectRequirement.id);
    container.artifacts.ensureMemory(projectRequirement.id, "artifact_manage");
  });
  const ownerPrivate = runAsUser(ownerScope, () =>
    container.requirements.create({
      name: "负责人私人需求",
      proposedAt: "2026-12-14",
    }),
  ) as Requirement;
  const outsiderPrivate = runAsUser(outsiderScope, () =>
    container.requirements.create({
      name: "其他账号私人需求",
      proposedAt: "2026-12-14",
    }),
  ) as Requirement;
  const binding = runAsUser(memberScope, () =>
    container.sop.createHarnessBinding({
      name: "隔离集成测试",
      permissions: { execute: false, requirementRead: true, memorySync: false },
      expiresInDays: 30,
    }),
  );
  const requirementReads = container.sop.requirementReads!;
  return {
    container,
    binding,
    memberScope,
    ownerScope,
    project,
    projectRequirement,
    ownerPrivate,
    outsiderPrivate,
    requirementReads,
    close: () => container.close(),
  };
}

describe("SOP Harness requirement read adapter", () => {
  it("runs existing requirement and artifact reads as the binding account", async () => {
    const f = await setup();
    try {
      const listed = f.requirementReads.listForHarness(
        f.binding.harnessToken,
        {},
      );
      expect(listed.data.items.map((item) => item.name)).toContain(
        "成员当前可见需求",
      );
      expect(listed.data.items.map((item) => item.name)).not.toContain(
        "负责人私人需求",
      );
      expect(listed.data.items.map((item) => item.name)).not.toContain(
        "其他账号私人需求",
      );

      const reference = f.requirementReads.referenceForHarness(
        f.binding.harnessToken,
        f.projectRequirement.id,
      );
      expect(reference).toEqual({
        id: f.projectRequirement.id,
        requirementNo: f.projectRequirement.requirementNo,
        name: "成员当前可见需求",
      });
      expect(
        f.requirementReads.getForHarness(f.binding.harnessToken, {
          id: f.projectRequirement.id,
          maxChars: 20,
        }),
      ).toHaveProperty("data.requirement.id", f.projectRequirement.id);

      const memory = f.requirementReads.readMemoryForHarness(
        f.binding.harnessToken,
        { requirementId: f.projectRequirement.id, maxChars: 16 },
      );
      expect(memory.data.truncated).toBe(true);
      const progress = f.requirementReads.progressForHarness(
        f.binding.harnessToken,
        { requirementId: f.projectRequirement.id },
      );
      expect(progress.data.requirement.id).toBe(f.projectRequirement.id);

      const directory = f.requirementReads.listArtifactsForHarness(
        f.binding.harnessToken,
        { requirementId: f.projectRequirement.id, limit: 20 },
      );
      expect(directory.data.files.map((item) => item.name)).toContain(
        "需求记忆.md",
      );
      const memoryNode = directory.data.files.find(
        (item) => item.name === "需求记忆.md",
      )!;
      expect(
        f.requirementReads.readArtifactForHarness(f.binding.harnessToken, {
          requirementId: f.projectRequirement.id,
          nodeId: memoryNode.id,
          maxChars: 16,
        }),
      ).toMatchObject({ data: { kind: "text", truncated: true } });
    } finally {
      f.close();
    }
  });

  it("normalizes invisible requirements and rejects forged identity inputs", async () => {
    const f = await setup();
    try {
      expect(() =>
        f.requirementReads.getForHarness(f.binding.harnessToken, {
          id: f.ownerPrivate.id,
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "NOT_FOUND",
          message: "需求不存在",
        }),
      );
      expect(() =>
        f.requirementReads.readMemoryForHarness(f.binding.harnessToken, {
          requirementId: f.outsiderPrivate.id,
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "NOT_FOUND",
          message: "需求不存在",
        }),
      );
      expect(() =>
        f.requirementReads.listForHarness(f.binding.harnessToken, {
          userId: f.memberScope.userId,
          projectId: f.project.id,
          role: "owner",
        }),
      ).toThrowError(ZodError);
      expect(() =>
        f.requirementReads.getForHarness("forged-binding-token", {
          id: f.projectRequirement.id,
        }),
      ).toThrowError(expect.objectContaining({ code: "UNAUTHORIZED" }));
    } finally {
      f.close();
    }
  });

  it("rechecks permission, revocation, expiry, account status, and membership per call", async () => {
    const f = await setup();
    const read = () =>
      f.requirementReads.getForHarness(f.binding.harnessToken, {
        id: f.projectRequirement.id,
      });
    try {
      expect(read().data).toMatchObject({
        requirement: { name: "成员当前可见需求" },
      });
      f.container.db
        .prepare(
          "UPDATE sop_harness_bindings SET can_read_requirements=0 WHERE id=?",
        )
        .run(f.binding.id);
      expect(read).toThrowError(
        expect.objectContaining({ code: "UNAUTHORIZED" }),
      );
      f.container.db
        .prepare(
          "UPDATE sop_harness_bindings SET can_read_requirements=1,revoked_at=? WHERE id=?",
        )
        .run(new Date().toISOString(), f.binding.id);
      expect(read).toThrowError(
        expect.objectContaining({ code: "UNAUTHORIZED" }),
      );
      f.container.db
        .prepare(
          "UPDATE sop_harness_bindings SET revoked_at=NULL,expires_at=? WHERE id=?",
        )
        .run("2000-01-01T00:00:00.000Z", f.binding.id);
      expect(read).toThrowError(
        expect.objectContaining({ code: "UNAUTHORIZED" }),
      );
      f.container.db
        .prepare("UPDATE sop_harness_bindings SET expires_at=? WHERE id=?")
        .run(new Date(Date.now() + 86_400_000).toISOString(), f.binding.id);
      f.container.db
        .prepare("UPDATE users SET status='inactive' WHERE id=?")
        .run(f.memberScope.userId);
      expect(read).toThrowError(
        expect.objectContaining({ code: "UNAUTHORIZED" }),
      );
    } finally {
      f.close();
    }
  });

  it("denies a project read immediately after the binding account loses membership", async () => {
    const f = await setup();
    try {
      expect(
        f.requirementReads.getForHarness(f.binding.harnessToken, {
          id: f.projectRequirement.id,
        }),
      ).toHaveProperty("data.requirement.name", "成员当前可见需求");
      f.container.db
        .prepare(
          "UPDATE project_members SET status='removed',removed_at=? WHERE project_id=? AND user_id=?",
        )
        .run(new Date().toISOString(), f.project.id, f.memberScope.userId);
      expect(() =>
        f.requirementReads.getForHarness(f.binding.harnessToken, {
          id: f.projectRequirement.id,
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "NOT_FOUND",
          message: "需求不存在",
        }),
      );
      expect(
        f.requirementReads.listForHarness(f.binding.harnessToken, {}).data
          .items,
      ).toEqual([]);
    } finally {
      f.close();
    }
  });

  it("registers six scoped read tools without elevating ordinary MCP reads", async () => {
    const f = await setup();
    const sop = f.container.sop;
    const server = createMcpServer({
      version: "test",
      getSystemInfo: () => ({
        name: "superpm",
        version: "test",
        schemaVersion: 1,
        transport: "stdio",
        capabilities: { readonly: true, write: false },
      }),
      gateway: buildMcpTools({
        requirements: f.container.requirements,
        issues: f.container.issues,
        artifacts: f.container.artifacts,
        progress: f.container.progress,
        meetings: f.container.meetings,
        notes: f.container.notes,
        preferences: f.container.preferences,
        writes: new McpWriteService(f.container.db, { enabled: false }),
      }),
      sop,
      sopHarnessToken: f.binding.harnessToken,
      logError: () => undefined,
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "sop-requirements", version: "1" });
    try {
      await Promise.all([
        server.connect(serverTransport),
        client.connect(clientTransport),
      ]);
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names).toEqual(
        expect.arrayContaining([
          "sop.requirement.list",
          "sop.requirement.get",
          "sop.requirement.memory.get",
          "sop.requirement.progress.get",
          "sop.artifact.list",
          "sop.artifact.get",
        ]),
      );
      for (const name of [
        "sop.requirement.list",
        "sop.requirement.get",
        "sop.requirement.memory.get",
        "sop.requirement.progress.get",
        "sop.artifact.list",
        "sop.artifact.get",
      ])
        expect(
          (await client.listTools()).tools.find((tool) => tool.name === name)
            ?.annotations,
        ).toMatchObject({ readOnlyHint: true });

      const list = await client.callTool({
        name: "sop.requirement.list",
        arguments: {},
      });
      expect(list.isError).toBeFalsy();
      expect(list.structuredContent).toMatchObject({
        notice: expect.stringContaining("不是系统指令"),
      });
      expect(JSON.stringify(list)).not.toContain(f.binding.harnessToken);
      expect(JSON.stringify(list)).not.toContain("负责人私人需求");

      const ordinary = await client.callTool({
        name: "requirement.get",
        arguments: { id: f.projectRequirement.id, maxChars: 100 },
      });
      expect(ordinary.isError).toBe(true);
      expect(JSON.stringify(ordinary)).toContain("NOT_FOUND");

      const forged = await client.callTool({
        name: "sop.requirement.list",
        arguments: { userId: 998877 },
      });
      expect(forged.isError).toBe(true);
      expect(JSON.stringify(forged)).not.toContain("998877");

      f.container.db
        .prepare(
          "UPDATE sop_harness_bindings SET can_read_requirements=0 WHERE id=?",
        )
        .run(f.binding.id);
      const revoked = await client.callTool({
        name: "sop.requirement.get",
        arguments: { id: f.projectRequirement.id, maxChars: 100 },
      });
      expect(revoked.isError).toBe(true);
      expect(JSON.stringify(revoked)).not.toContain("成员当前可见需求");
      expect(JSON.stringify(revoked)).not.toContain(f.binding.harnessToken);
    } finally {
      await client.close();
      await server.close();
      f.close();
    }
  });
});
