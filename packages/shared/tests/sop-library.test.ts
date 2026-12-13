import { describe, expect, it } from "vitest";
import { defaultSopNodes } from "../src/sop.js";
import {
  SOP_CONFIG_MAX_BYTES,
  sopConfigFileSchema,
  sopLibraryCreateSchema,
  sopLibraryUpdateSchema,
  toSopNodeConfig,
  toSopWorkflowConfig,
  instantiateSopWorkflow,
  getSopMissingSkills,
} from "../src/sop-library.js";

const definition = () => ({
  name: "可迁移流程",
  description: "有序且独立",
  nodes: defaultSopNodes.slice(0, 2).map((node) => ({ ...node })),
});

describe("portable SOP configuration and library contracts", () => {
  it("exports only editable fields, omitting instance and execution metadata", () => {
    const source = { ...definition(), userId: 12, token: "secret", runs: [] };
    const file = toSopWorkflowConfig(source);
    expect(file).toMatchObject({
      format: "superpm.sop-config",
      formatVersion: 2,
      kind: "workflow",
      content: { name: source.name, description: source.description },
    });
    expect(Object.keys(file.content)).toEqual(["name", "description", "nodes"]);
    expect(file.content.nodes[0]).toEqual(
      toSopNodeConfig(source.nodes[0]).content,
    );
    expect(file.content.nodes[0]).not.toHaveProperty("id");
    expect(file.content.nodes[0]).not.toHaveProperty("enabled");
    expect(JSON.stringify(file)).not.toContain("secret");
    source.nodes[0].skillIds.push("later");
    expect(file.content.nodes[0].skillIds).not.toContain("later");
  });

  it("rejects unsupported versions and forbidden fields at every boundary", () => {
    const file = toSopWorkflowConfig(definition());
    for (const invalid of [
      { ...file, formatVersion: 3 },
      { ...file, format: "other" },
      { ...file, token: "secret" },
      { ...file, content: { ...file.content, userId: 1 } },
      {
        ...file,
        content: {
          ...file.content,
          nodes: [{ ...file.content.nodes[0], id: "source" }],
        },
      },
      {
        ...file,
        content: {
          ...file.content,
          nodes: [{ ...file.content.nodes[0], skillIds: ["a", "a"] }],
        },
      },
    ])
      expect(sopConfigFileSchema.safeParse(invalid).success).toBe(false);
  });

  it("permits incomplete reusable drafts and reports missing dependencies by position", () => {
    const file = toSopWorkflowConfig(definition());
    file.content.nodes[0].prompt = "";
    file.content.nodes[0].skillIds = ["known", "missing"];
    file.content.nodes[1].skillIds = ["missing"];
    expect(sopConfigFileSchema.parse(file)).toEqual(file);
    expect(getSopMissingSkills(file, ["known"])).toEqual([
      { nodeIndex: 0, missingSkillIds: ["missing"] },
      { nodeIndex: 1, missingSkillIds: ["missing"] },
    ]);
    expect(
      getSopMissingSkills(
        toSopNodeConfig({ ...defaultSopNodes[0], skillIds: ["absent"] }),
        [],
      ),
    ).toEqual([{ nodeIndex: 0, missingSkillIds: ["absent"] }]);
  });

  it("instantiates fresh node identities and deep copies configuration", () => {
    const file = toSopWorkflowConfig(definition());
    let id = 0;
    const first = instantiateSopWorkflow(file.content, () => `new-${++id}`);
    const second = instantiateSopWorkflow(file.content, () => `new-${++id}`);
    expect(first.nodes.map((node) => node.id)).toEqual(["new-1", "new-2"]);
    expect(second.nodes.map((node) => node.id)).toEqual(["new-3", "new-4"]);
    first.nodes[0].skillIds.push("extra");
    expect(second.nodes[0].skillIds).not.toContain("extra");
    expect(file.content.nodes[0].skillIds).not.toContain("extra");
    expect(first.name).toBe(file.content.name);
  });

  it("requires explicit template names and versions without accepting ownership data", () => {
    const value = {
      name: "复用节点",
      description: "",
      config: toSopNodeConfig(defaultSopNodes[0]),
    };
    expect(sopLibraryCreateSchema.parse(value)).toEqual(value);
    expect(
      sopLibraryCreateSchema.safeParse({ ...value, name: " " }).success,
    ).toBe(false);
    expect(
      sopLibraryCreateSchema.safeParse({ ...value, userId: 2 }).success,
    ).toBe(false);
    expect(
      sopLibraryUpdateSchema.safeParse({ expectedVersion: 1, name: "新名称" })
        .success,
    ).toBe(true);
    expect(sopLibraryUpdateSchema.safeParse({ name: "新名称" }).success).toBe(
      false,
    );
    expect(
      sopLibraryUpdateSchema.safeParse({ expectedVersion: 1 }).success,
    ).toBe(false);
  });

  it("bounds UTF-8 transport size without constraining historical snapshots", () => {
    const file = toSopWorkflowConfig(definition());
    const node = { ...file.content.nodes[0], prompt: "字".repeat(10000) };
    const large = {
      ...file,
      content: {
        ...file.content,
        nodes: Array.from({ length: 80 }, () => node),
      },
    };
    expect(
      new TextEncoder().encode(JSON.stringify(large)).length,
    ).toBeGreaterThan(SOP_CONFIG_MAX_BYTES);
    expect(sopConfigFileSchema.safeParse(large).success).toBe(false);
  });

  it("applies the same file bound to a node export with many dependency references", () => {
    const node = {
      ...defaultSopNodes[0],
      skillIds: Array.from(
        { length: 22000 },
        (_, index) => `${index}-${"s".repeat(94)}`,
      ),
    };
    expect(() => toSopNodeConfig(node)).toThrow(/2 MiB/);
  });
});
