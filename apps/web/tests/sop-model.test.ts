import { describe, expect, it } from "vitest";
import { defaultSopNodes, type SopSkillSummary } from "@superpm/shared";
import {
  definitionIssues,
  readDefinitionDraft,
  saveDefinitionDraft,
  executionPrompt,
  diffSopDefinitions,
} from "../src/features/sop/model";

const definition = () => ({
  name: "产品 SOP",
  description: "",
  nodes: structuredClone(defaultSopNodes),
});
const skills = defaultSopNodes
  .flatMap((node) => node.skillIds)
  .map((id) => ({
    id,
    name: id,
    version: "1",
    digest: "a".repeat(64),
    source: "catalog",
    delivery: "managed",
  })) as SopSkillSummary[];

describe("SOP editing and review boundaries", () => {
  it("keeps MCP references in drafts and locates unavailable MCPs for publication", () => {
    const value = definition();
    value.nodes[0].mcpIds = ["my-mcp"];
    expect(definitionIssues(value, skills, "draft", [])).toEqual([]);
    expect(definitionIssues(value, skills, "publish", [])).toContainEqual({
      nodeIndex: 0,
      field: "mcpIds",
      message: expect.stringContaining("my-mcp"),
    });
    expect(
      definitionIssues(value, skills, "publish", [{ id: "my-mcp" } as any]),
    ).toEqual([]);
  });
  it("compares MCP references while treating legacy omission as an empty selection", () => {
    const oldValue = definition();
    const next = definition();
    next.nodes[0].mcpIds = [];
    expect(diffSopDefinitions(oldValue, next)[0].changes).toEqual([]);
    next.nodes[0].mcpIds = ["my-mcp"];
    expect(diffSopDefinitions(oldValue, next)[0].changes).toContainEqual({
      field: "mcpIds",
      label: "调用 MCP",
      oldValue: [],
      newValue: ["my-mcp"],
    });
  });
  it("preserves missing Skill references in drafts and rejects them only for publication", () => {
    const value = definition();
    value.nodes[0].skillIds = ["missing-imported-skill"];
    expect(definitionIssues(value, [], "draft")).toEqual([]);
    expect(
      definitionIssues(value, []).some((issue) => issue.field === "skillIds"),
    ).toBe(true);
  });
  it("compares arbitrary stable IDs including added removed moved and new node fields", () => {
    const a = { ...definition().nodes[0], id: "custom-a", name: "旧名称" };
    const b = { ...definition().nodes[1], id: "custom-b" };
    const c = { ...definition().nodes[2], id: "custom-c" };
    const oldValue = { ...definition(), nodes: [a, b, c] };
    const newValue = {
      ...definition(),
      nodes: [
        {
          ...c,
          name: "新名称",
          prompt: "新指令",
          deliveryFormat: "html" as const,
          executionMode: "human" as const,
        },
        a,
        { ...b, id: "custom-d" },
      ],
    };
    const diffs = diffSopDefinitions(oldValue, newValue);
    expect(diffs.map((item) => item.nodeId)).toEqual([
      "custom-c",
      "custom-a",
      "custom-d",
      "custom-b",
    ]);
    expect(diffs[0]).toMatchObject({
      oldIndex: 2,
      newIndex: 0,
      kind: "existing",
      moved: true,
    });
    expect(diffs[0].changes.map((item) => item.field)).toEqual([
      "name",
      "prompt",
      "deliveryFormat",
      "executionMode",
    ]);
    expect(diffs.find((item) => item.nodeId === "custom-d")).toMatchObject({
      kind: "added",
      oldIndex: null,
      newIndex: 2,
    });
    expect(diffs.find((item) => item.nodeId === "custom-b")).toMatchObject({
      kind: "removed",
      oldIndex: 1,
      newIndex: null,
    });
  });
  it("isolates arbitrary incomplete local drafts by account, workflow UUID and base version", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const empty = { name: "", description: "", nodes: [] };
    saveDefinitionDraft(storage, 8, "flow-a", 1, empty);
    expect(readDefinitionDraft(storage, 8, "flow-a", 1)).toEqual(empty);
    expect(readDefinitionDraft(storage, 8, "flow-b", 1)).toBeNull();
    expect(readDefinitionDraft(storage, 9, "flow-a", 1)).toBeNull();
    expect(readDefinitionDraft(storage, 8, "flow-a", 2)).toBeNull();
    const unfinished = {
      ...empty,
      nodes: [
        { ...definition().nodes[0], id: "custom-node", goal: "", skillIds: [] },
      ],
    };
    saveDefinitionDraft(storage, 8, "flow-a", 1, unfinished);
    expect(readDefinitionDraft(storage, 8, "flow-a", 1)).toEqual(unfinished);
  });

  it("allows empty drafts but reports complete publish requirements without requiring Skills", () => {
    expect(
      definitionIssues({ name: "", description: "", nodes: [] }, [], "draft"),
    ).toEqual([]);
    expect(
      definitionIssues({ name: "", description: "", nodes: [] }, []).map(
        (issue) => issue.field,
      ),
    ).toContain("nodes");
    const value = definition();
    value.nodes = [value.nodes[0]];
    value.nodes[0].skillIds = [];
    expect(definitionIssues(value, [])).toEqual([]);
    value.nodes[0].prompt = "";
    expect(
      definitionIssues(value, []).some(
        (issue) => issue.field === "prompt" && issue.nodeIndex === 0,
      ),
    ).toBe(true);
  });

  it("treats omitted legacy enabled as true and still detects false", () => {
    const oldValue = definition();
    const newValue = definition();
    newValue.nodes[0].enabled = true;
    expect(diffSopDefinitions(oldValue, newValue)[0].changes).toEqual([]);
    newValue.nodes[0].enabled = false;
    expect(diffSopDefinitions(oldValue, newValue)[0].changes).toMatchObject([
      { field: "enabled", oldValue: true, newValue: false },
    ]);
  });
  it("diffs all 12 historical nodes in stable order and reports only changed fields", () => {
    const oldDefinition = definition();
    const newDefinition = definition();
    oldDefinition.nodes[2].goal = "旧目标";
    oldDefinition.nodes[2].skillIds = ["research-synthesis"];
    newDefinition.nodes[2].goal = "新目标";
    newDefinition.nodes[2].skillIds = [
      "problem-statement",
      "research-synthesis",
    ];
    const diff = diffSopDefinitions(oldDefinition, newDefinition);
    expect(diff).toHaveLength(12);
    expect(diff.map((node) => node.nodeId)).toEqual(
      defaultSopNodes.map((node) => node.id),
    );
    expect(diff[0].changes).toEqual([]);
    expect(diff[2].changes.map((change) => change.field)).toEqual([
      "goal",
      "skillIds",
    ]);
    expect(diff[2].changes).toMatchObject([
      { field: "goal", oldValue: "旧目标", newValue: "新目标" },
      {
        field: "skillIds",
        oldValue: ["research-synthesis"],
        newValue: ["problem-statement", "research-synthesis"],
      },
    ]);
  });
  it("reports Skill references that are unavailable before saving", () => {
    const value = definition();
    value.nodes[1].skillIds = ["missing"];
    const errors = definitionIssues(value, skills);
    expect(
      errors.some(
        (issue) => issue.nodeIndex === 1 && issue.field === "skillIds",
      ),
    ).toBe(true);
  });

  it("keeps local drafts isolated by account and base version and ignores malformed storage", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const legacyLocalDraft = {
      ...definition(),
      nodes: definition().nodes.map((node) => ({ ...node, enabled: true })),
    };
    saveDefinitionDraft(
      storage,
      8,
      3,
      legacyLocalDraft as ReturnType<typeof definition>,
    );
    expect(readDefinitionDraft(storage, 8, 3)?.name).toBe("产品 SOP");
    expect(readDefinitionDraft(storage, 9, 3)).toBeNull();
    expect(readDefinitionDraft(storage, 8, 4)).toBeNull();
    const unfinished = definition();
    unfinished.nodes[0].goal = "";
    const unfinishedLegacyLocalDraft = {
      ...unfinished,
      nodes: unfinished.nodes.map((node) => ({ ...node, enabled: true })),
    };
    saveDefinitionDraft(
      storage,
      8,
      3,
      unfinishedLegacyLocalDraft as typeof unfinished,
    );
    expect(readDefinitionDraft(storage, 8, 3)?.nodes[0].goal).toBe("");
    values.set([...values.keys()][0], "{broken");
    expect(readDefinitionDraft(storage, 8, 3)).toBeNull();
  });

  it("copies Harness continuation guidance without embedding a credential", () => {
    const prompt = executionPrompt(7, "需求接收与澄清");
    expect(prompt).toContain("superpm-sop");
    expect(prompt).toContain("runId: 7");
    expect(prompt).toContain("需求接收与澄清");
    expect(prompt).toContain("本机安全配置");
    expect(prompt).not.toContain("executionToken");
    expect(prompt).toContain("ai_auto");
    expect(prompt).toContain("resultSource");
    expect(prompt).toContain("无需再次网页确认");
    expect(prompt).not.toMatch(/sop_[A-Za-z0-9_-]{20,}/);
  });
});
