import { describe, expect, it } from "vitest";
import * as shared from "../src/index.js";
import { defaultSopNodes, sopNodeSchema } from "../src/sop.js";
import {
  sopConfigFileSchema,
  toSopNodeConfig,
  instantiateSopWorkflow,
} from "../src/sop-library.js";

describe("SOP capability contracts", () => {
  it("preserves optional MCP references while rejecting duplicates", () => {
    const node = { ...defaultSopNodes[0], mcpIds: ["research"] };
    expect(sopNodeSchema.safeParse(node).success).toBe(true);
    expect(sopNodeSchema.parse(defaultSopNodes[0])).not.toHaveProperty(
      "mcpIds",
    );
    expect(
      sopNodeSchema.safeParse({ ...node, mcpIds: ["a", "a"] }).success,
    ).toBe(false);
    const definition = { name: "Flow", description: "", nodes: [node] };
    expect(
      shared
        .sopDefinitionPublishSchemaForSkills(node.skillIds, [])
        .safeParse(definition).success,
    ).toBe(false);
    expect(
      shared
        .sopDefinitionPublishSchemaForSkills(node.skillIds, ["research"])
        .safeParse(definition).success,
    ).toBe(true);
  });
  it("exports v2 MCP IDs without private capability data and reads strict v1", () => {
    const node = {
      ...defaultSopNodes[0],
      mcpIds: ["research"],
      sourceDirectory: "private",
      serverKey: "secret",
    };
    const file = toSopNodeConfig(node);
    expect(file.formatVersion).toBe(2);
    expect(file.content).toHaveProperty("mcpIds", ["research"]);
    expect(JSON.stringify(file)).not.toContain("private");
    expect(JSON.stringify(file)).not.toContain("secret");
    expect(
      sopConfigFileSchema.safeParse({ ...file, formatVersion: 1 }).success,
    ).toBe(false);
    const legacy = toSopNodeConfig(defaultSopNodes[0]);
    expect(
      sopConfigFileSchema.safeParse({ ...legacy, formatVersion: 1 }).success,
    ).toBe(true);
    const instantiated = instantiateSopWorkflow(
      { name: "x", description: "", nodes: [file.content] },
      () => "fresh",
    );
    expect(instantiated.nodes[0]).toHaveProperty("mcpIds", ["research"]);
  });
  it("exposes strict registry and environment report schemas", () => {
    expect(shared).toHaveProperty("sopCapabilityCreateSchema");
    expect(shared).toHaveProperty("sopCapabilityReportSchema");
  });
  it("rejects ownership, connection secrets and supplied authorization identities", () => {
    const mcp = {
      id: "lookup",
      kind: "mcp",
      name: "Lookup",
      description: "",
      version: "1",
      serverKey: "lookup",
      toolNames: ["find"],
    };
    expect(shared.sopCapabilityCreateSchema.safeParse(mcp).success).toBe(true);
    for (const extra of [
      { userId: 2 },
      { command: "run" },
      { url: "https://secret" },
      { env: {} },
    ])
      expect(
        shared.sopCapabilityCreateSchema.safeParse({ ...mcp, ...extra })
          .success,
      ).toBe(false);
    expect(
      shared.sopCapabilityCreateSchema.safeParse({
        ...mcp,
        serverKey: "https://secret",
      }).success,
    ).toBe(false);
    expect(
      shared.sopCapabilityUpdateSchema.safeParse({
        expectedRevision: 1,
        id: "other",
      }).success,
    ).toBe(false);
    expect(
      shared.sopCapabilityUpdateSchema.safeParse({
        expectedRevision: 1,
        directory: "C:/local",
      }).success,
    ).toBe(false);
    const report = {
      expectedVersion: 1,
      nodeId: "node",
      environmentId: "laptop:local",
      results: [
        {
          kind: "mcp",
          id: "lookup",
          digest: "a".repeat(64),
          status: "unavailable",
          reason: "Tool not configured",
        },
      ],
    };
    expect(shared.sopCapabilityReportSchema.safeParse(report).success).toBe(
      true,
    );
    expect(
      shared.sopCapabilityReportSchema.safeParse({ ...report, bindingId: 1 })
        .success,
    ).toBe(false);
    expect(
      shared.sopCapabilityReportSchema.safeParse({
        ...report,
        environmentId: "https://token@example.test",
      }).success,
    ).toBe(false);
  });
});
