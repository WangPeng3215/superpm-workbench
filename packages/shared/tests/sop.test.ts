import { describe, expect, it } from "vitest";
import {
  defaultSopNodes,
  sopDefinitionDraftSchema,
  sopDefinitionDraftSchemaForSkills,
  sopDefinitionPublishSchema,
  sopDefinitionPublishSchemaForSkills,
  sopDefinitionInputSchema,
  sopHarnessBindingCreateSchema,
  sopHarnessBindingPermissionsSchema,
  sopRequirementSyncPreviewSchema,
  sopRequirementSyncConfirmSchema,
  sopHarnessBindingIssuedSchema,
  sopHarnessBindingSchema,
  sopHarnessGetSchema,
  sopHarnessSubmitSchema,
  sopHarnessInputSchema,
  sopHarnessApproveSchema,
  sopHarnessSkipSchema,
  sopHarnessReturnSchema,
  sopHarnessLifecycleSchema,
  sopHarnessStartSchema,
  sopHarnessResumeSchema,
  sopSubmitSchema,
  sopNodeIdSchema,
  sopRunSchema,
  sopLegacyDefinitionSnapshotSchema,
  sopSubmitSchemaForNode,
  sopReturnSchema,
  sopFeedbackCreateSchema,
  sopFeedbackListSchema,
} from "../src/sop.js";

describe("standalone product SOP", () => {
  it("exports a starter definition accepted by strict draft and publish schemas", () => {
    const starter = {
      name: "产品工作 SOP",
      description: "",
      nodes: defaultSopNodes,
    };
    expect(sopDefinitionDraftSchema.safeParse(starter).success).toBe(true);
    expect(sopDefinitionPublishSchema.safeParse(starter).success).toBe(true);
  });
  const makeNode = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    name: `节点 ${id}`,
    goal: "完成当前工作",
    prompt: "按约定执行并记录事实",
    input: "输入材料",
    output: "交付内容",
    deliveryFormat: "markdown",
    completion: "结果可核验",
    questions: "必要时先澄清",
    skillIds: [],
    executionMode: "ai_auto",
    skippable: false,
    ...overrides,
  });
  const makeDefinition = (nodes: ReturnType<typeof makeNode>[]) => ({
    name: "自定义流程",
    description: "",
    nodes,
  });

  it("accepts an ordered two-node draft with arbitrary stable IDs", () => {
    const value = makeDefinition([
      makeNode("collect-context"),
      makeNode("publish-result"),
    ]);
    expect(sopDefinitionDraftSchema.safeParse(value).success).toBe(true);
    expect(sopDefinitionPublishSchema.safeParse(value).success).toBe(true);
    expect(
      sopDefinitionDraftSchema.parse(value).nodes.map((node) => node.id),
    ).toEqual(["collect-context", "publish-result"]);
  });

  it("accepts an empty incomplete draft but rejects it for publication", () => {
    const empty = { name: "", description: "", nodes: [] };
    expect(sopDefinitionDraftSchema.safeParse(empty).success).toBe(true);
    expect(sopDefinitionPublishSchema.safeParse(empty).success).toBe(false);
    const incompleteNode = makeDefinition([
      makeNode("unfinished", {
        name: "",
        goal: "",
        prompt: "",
        input: "",
        output: "",
        completion: "",
      }),
    ]);
    expect(sopDefinitionDraftSchema.safeParse(incompleteNode).success).toBe(
      true,
    );
    expect(sopDefinitionPublishSchema.safeParse(incompleteNode).success).toBe(
      false,
    );
  });

  it("rejects duplicate or unsafe dynamic node IDs", () => {
    expect(
      sopDefinitionDraftSchema.safeParse(
        makeDefinition([makeNode("phase-a"), makeNode("phase-a")]),
      ).success,
    ).toBe(false);
    for (const id of [
      "",
      "has spaces",
      "../escape",
      "-starts-with-dash",
      "x".repeat(101),
    ])
      expect(sopNodeIdSchema.safeParse(id).success).toBe(false);
  });

  it("checks Skill references against the supplied catalog and supports six Skills", () => {
    const catalog = [
      "skill-a",
      "skill-b",
      "skill-c",
      "skill-d",
      "skill-e",
      "skill-f",
    ];
    const sixSkills = makeDefinition([
      makeNode("many-skills", { skillIds: catalog }),
    ]);
    expect(
      sopDefinitionPublishSchemaForSkills(catalog).safeParse(sixSkills).success,
    ).toBe(true);
    expect(
      sopDefinitionDraftSchemaForSkills(catalog).safeParse(
        makeDefinition([
          makeNode("unknown-skill", { skillIds: ["not-in-catalog"] }),
        ]),
      ).success,
    ).toBe(false);
    expect(
      sopDefinitionDraftSchemaForSkills(catalog).safeParse(
        makeDefinition([
          makeNode("duplicate-skill", { skillIds: ["skill-a", "skill-a"] }),
        ]),
      ).success,
    ).toBe(false);
    expect(
      sopDefinitionPublishSchemaForSkills(catalog).safeParse(
        makeDefinition([makeNode("no-skills")]),
      ).success,
    ).toBe(true);
  });

  it("accepts each execution mode and delivery format as node metadata", () => {
    const modes = ["ai_auto", "ai_review", "human"] as const;
    const formats = ["text", "markdown", "html", "docx", "xlsx"] as const;
    for (const executionMode of modes)
      expect(
        sopDefinitionPublishSchema.safeParse(
          makeDefinition([
            makeNode(`mode-${executionMode}`, { executionMode }),
          ]),
        ).success,
      ).toBe(true);
    for (const deliveryFormat of formats)
      expect(
        sopDefinitionPublishSchema.safeParse(
          makeDefinition([
            makeNode(`format-${deliveryFormat}`, { deliveryFormat }),
          ]),
        ).success,
      ).toBe(true);
    expect(
      sopDefinitionDraftSchema.safeParse(
        makeDefinition([
          makeNode("unknown-mode", { executionMode: "automatic" }),
        ]),
      ).success,
    ).toBe(false);
    expect(
      sopDefinitionDraftSchema.safeParse(
        makeDefinition([makeNode("unknown-format", { deliveryFormat: "pdf" })]),
      ).success,
    ).toBe(false);
    expect(
      sopDefinitionDraftSchema.safeParse(
        makeDefinition([makeNode("no-enabled-toggle", { enabled: false })]),
      ).success,
    ).toBe(false);
  });

  it("reads the legacy default definition and a stored run without workflow fields", () => {
    const legacyDefinition = {
      name: "标准产品流程",
      description: "",
      nodes: defaultSopNodes.map(
        ({
          prompt: _prompt,
          deliveryFormat: _format,
          executionMode: _mode,
          ...node
        }) => ({
          ...node,
          enabled: node.id !== "experiment",
        }),
      ),
    };
    const legacyRun = {
      id: 4,
      title: "旧运行",
      brief: "brief",
      version: 1,
      sopVersion: 1,
      status: "active",
      definition: legacyDefinition,
      skills: [],
      currentNodeId: "intake",
      steps: [],
      events: [],
      createdAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
    };
    expect(sopDefinitionInputSchema.safeParse(legacyDefinition).success).toBe(
      true,
    );
    expect(sopLegacyDefinitionSnapshotSchema.parse(legacyDefinition)).toEqual(
      legacyDefinition,
    );
    expect(
      sopDefinitionInputSchema.parse(legacyDefinition).nodes[4].enabled,
    ).toBe(false);
    expect(
      sopDefinitionInputSchema
        .parse(legacyDefinition)
        .nodes.every((node) => node.executionMode === "ai_review"),
    ).toBe(true);
    expect(sopRunSchema.safeParse(legacyRun).success).toBe(true);
    const requirement = { id: 42, requirementNo: "REQ-0042", name: "关联需求" };
    expect(
      sopRunSchema.parse({ ...legacyRun, requirement }).requirement,
    ).toEqual(requirement);
    expect(
      sopRunSchema.safeParse({
        ...legacyRun,
        requirement: { ...requirement, description: "不应复制正文" },
      }).success,
    ).toBe(false);
    expect(sopRunSchema.parse(legacyRun)).toMatchObject({
      id: 4,
      currentNodeId: "intake",
    });
  });

  it("requires exact node Skill receipts while supporting a zero-Skill node", () => {
    const request = {
      nodeId: "custom-node",
      expectedVersion: 1,
      content: "实际结果",
      status: "review",
      skillReceipts: [],
      idempotencyKey: "node-submit-001",
    };
    expect(
      sopSubmitSchemaForNode({ id: "custom-node", skillIds: [] }).safeParse(
        request,
      ).success,
    ).toBe(true);
    expect(
      sopSubmitSchemaForNode({
        id: "custom-node",
        skillIds: ["skill-a"],
      }).safeParse(request).success,
    ).toBe(false);
    expect(
      sopSubmitSchemaForNode({
        id: "custom-node",
        skillIds: ["skill-a"],
      }).safeParse({
        ...request,
        skillReceipts: [{ id: "skill-a", digest: "a".repeat(64) }],
      }).success,
    ).toBe(true);
    expect(
      sopSubmitSchemaForNode({ id: "custom-node", skillIds: [] }).safeParse({
        ...request,
        skillReceipts: [{ id: "skill-a", digest: "a".repeat(64) }],
      }).success,
    ).toBe(false);
  });

  it("accepts dynamic IDs for returns and feedback with the same bounded rule", () => {
    expect(
      sopReturnSchema.safeParse({
        expectedVersion: 1,
        nodeId: "custom-node",
        reason: "补充",
      }).success,
    ).toBe(true);
    expect(
      sopFeedbackCreateSchema.safeParse({
        nodeId: "custom-node",
        type: "repeat",
        reason: "返工",
        context: "真实记录",
      }).success,
    ).toBe(true);
    expect(
      sopFeedbackListSchema.safeParse({ nodeId: "custom-node" }).success,
    ).toBe(true);
    expect(
      sopFeedbackListSchema.safeParse({ nodeId: "../invalid" }).success,
    ).toBe(false);
  });

  it("ships twelve ordered nodes with fixed skills and explicit outputs", () => {
    expect(defaultSopNodes).toHaveLength(12);
    expect(new Set(defaultSopNodes.map((node) => node.id)).size).toBe(12);
    expect(defaultSopNodes[0].skillIds).toEqual(["grilling"]);
    expect(
      defaultSopNodes.every(
        (node) => node.skillIds.length && node.output && node.completion,
      ),
    ).toBe(true);
  });
  it("rejects unknown fields and duplicate skills while allowing an empty draft", () => {
    const valid = {
      name: "标准产品流程",
      description: "独立验证",
      nodes: defaultSopNodes,
    };
    expect(sopDefinitionInputSchema.safeParse(valid).success).toBe(true);
    expect(
      sopDefinitionInputSchema.safeParse({ ...valid, requirementId: 1 })
        .success,
    ).toBe(false);
    expect(
      sopDefinitionInputSchema.safeParse({ ...valid, nodes: [] }).success,
    ).toBe(true);
    expect(
      sopDefinitionInputSchema.safeParse({
        ...valid,
        nodes: valid.nodes.map((node, index) =>
          index ? node : { ...node, skillIds: ["grilling", "grilling"] },
        ),
      }).success,
    ).toBe(false);
  });
  it("requires version, content and an idempotency key while allowing a no-Skill submission", () => {
    expect(sopSubmitSchema.safeParse({ content: "产物" }).success).toBe(false);
    expect(
      sopSubmitSchema.safeParse({
        nodeId: "intake",
        expectedVersion: 1,
        content: "产物",
        status: "review",
        skillReceipts: [{ id: "grilling", digest: "a".repeat(64) }],
        idempotencyKey: "submission-001",
      }).success,
    ).toBe(true);
    expect(
      sopSubmitSchema.safeParse({
        nodeId: "custom-node",
        expectedVersion: 1,
        content: "交付物",
        status: "review",
        skillReceipts: [],
        idempotencyKey: "submission-no-skills-001",
      }).success,
    ).toBe(true);
  });
  it("allows only a label, bounded lifetime and explicit permissions when creating a Harness binding", () => {
    const permissions = {
      execute: false,
      requirementRead: true,
      memorySync: false,
    };
    expect(
      sopHarnessBindingCreateSchema.parse({ name: "Reader", permissions })
        .permissions,
    ).toEqual(permissions);
    for (const invalid of [
      { ...permissions, role: "owner" },
      { ...permissions, execute: 1 },
      { execute: true },
    ])
      expect(
        sopHarnessBindingCreateSchema.safeParse({
          name: "Reader",
          permissions: invalid,
        }).success,
      ).toBe(false);
    expect(
      sopHarnessBindingCreateSchema.safeParse({
        name: "Codex desktop",
        expiresInDays: 30,
      }).success,
    ).toBe(true);
    for (const extra of [
      { userId: 42 },
      { clientName: "trusted-agent" },
      { token: "caller-provided" },
      { scope: "admin" },
    ])
      expect(
        sopHarnessBindingCreateSchema.safeParse({
          name: "Codex desktop",
          expiresInDays: 30,
          ...extra,
        }).success,
      ).toBe(false);
    expect(
      sopHarnessBindingCreateSchema.safeParse({
        name: "",
        expiresInDays: 400,
      }).success,
    ).toBe(false);
  });
  it("accepts requirement linkage and strictly scoped Harness permissions", () => {
    const start = {
      title: "真实需求试跑",
      brief: "用户反馈与现有约束",
      idempotencyKey: "start-req-2026-001",
      requirementId: 42,
    };
    expect(sopHarnessStartSchema.parse(start).requirementId).toBe(42);
    expect(
      sopHarnessStartSchema.safeParse({ ...start, requirementId: 0 }).success,
    ).toBe(false);
    expect(
      sopHarnessStartSchema.safeParse({ ...start, userId: 7 }).success,
    ).toBe(false);

    expect(
      sopHarnessBindingPermissionsSchema.safeParse({
        execute: true,
        requirementRead: false,
        memorySync: true,
      }).success,
    ).toBe(true);
    for (const extra of [
      { userId: 7 },
      { projectId: 8 },
      { role: "owner" },
      { path: "requirements/42" },
      {
        execute: true,
        requirementRead: false,
        memorySync: true,
        unknown: true,
      },
    ])
      expect(
        sopHarnessBindingPermissionsSchema.safeParse({
          execute: true,
          requirementRead: false,
          memorySync: true,
          ...extra,
        }).success,
      ).toBe(false);
  });

  it("strictly validates requirement memory sync preview and confirmation inputs", () => {
    const preview = {
      bindingId: 7,
      requirementId: 42,
      nodeId: "intake",
      revision: 2,
      content: "已确认结论",
      idempotencyKey: "memory-sync-2026-001",
    };
    expect(sopRequirementSyncPreviewSchema.safeParse(preview).success).toBe(
      true,
    );
    for (const idempotencyKey of ["sync😀😀", "sync\0test"])
      expect(
        sopRequirementSyncPreviewSchema.safeParse({
          ...preview,
          idempotencyKey,
        }).success,
      ).toBe(false);
    for (const forbidden of [
      { userId: 1 },
      { projectId: 2 },
      { role: "owner" },
      { path: "../需求记忆.md" },
    ])
      expect(
        sopRequirementSyncPreviewSchema.safeParse({ ...preview, ...forbidden })
          .success,
      ).toBe(false);

    expect(
      sopRequirementSyncConfirmSchema.safeParse({ operationId: "op-2026-001" })
        .success,
    ).toBe(true);
    expect(
      sopRequirementSyncConfirmSchema.safeParse({
        operationId: "op-2026-001",
        requirementId: 42,
      }).success,
    ).toBe(false);
  });

  it("accepts an optional published-version pin and requires an idempotency key to start through Harness", () => {
    const request = {
      title: "真实需求试跑",
      brief: "用户反馈与现有约束",
      expectedSopVersion: 3,
      idempotencyKey: "start-req-2026-001",
    };
    expect(sopHarnessStartSchema.safeParse(request).success).toBe(true);
    const { expectedSopVersion: _version, ...withoutVersion } = request;
    expect(sopHarnessStartSchema.safeParse(withoutVersion).success).toBe(true);
    for (const extra of [{ userId: 7 }, { clientName: "superpm" }])
      expect(
        sopHarnessStartSchema.safeParse({ ...request, ...extra }).success,
      ).toBe(false);
    expect(
      sopHarnessStartSchema.safeParse({
        ...request,
        expectedSopVersion: 0,
      }).success,
    ).toBe(false);
  });
  it("requires a run identifier, optimistic version and idempotency key for Harness resume", () => {
    const request = {
      runId: 12,
      expectedVersion: 4,
      idempotencyKey: "resume-req-001",
    };
    expect(sopHarnessResumeSchema.safeParse(request).success).toBe(true);
    const { idempotencyKey: _key, ...withoutKey } = request;
    expect(sopHarnessResumeSchema.safeParse(withoutKey).success).toBe(false);
    expect(
      sopHarnessResumeSchema.safeParse({ ...request, userId: 9 }).success,
    ).toBe(false);
    expect(
      sopHarnessResumeSchema.safeParse({ ...request, clientName: "admin" })
        .success,
    ).toBe(false);
    expect(
      sopHarnessResumeSchema.safeParse({ ...request, runId: 0 }).success,
    ).toBe(false);
  });
  it("defines one-time binding output separately from safe binding metadata", () => {
    const metadata = {
      id: 5,
      name: "Codex",
      scope: "sop:execute",
      createdAt: "2026-12-10T00:00:00.000Z",
      expiresAt: "2027-01-09T00:00:00.000Z",
      revokedAt: null,
      lastUsedAt: null,
    };
    expect(sopHarnessBindingSchema.safeParse(metadata).success).toBe(true);
    expect(
      sopHarnessBindingSchema.safeParse({
        ...metadata,
        harnessToken: "sop_harness_" + "a".repeat(43),
      }).success,
    ).toBe(false);
    expect(
      sopHarnessBindingIssuedSchema.safeParse({
        ...metadata,
        harnessToken: "sop_harness_" + "A".repeat(43),
      }).success,
    ).toBe(true);
  });
  it("accepts run-scoped Harness operations without caller identity or bearer fields", () => {
    const request = { runId: 12 };
    expect(sopHarnessGetSchema.safeParse(request).success).toBe(true);
    const controls = [
      [sopHarnessInputSchema, { expectedVersion: 2, content: "补充材料" }],
      [sopHarnessApproveSchema, { expectedVersion: 2, revision: 1 }],
      [sopHarnessSkipSchema, { expectedVersion: 2, reason: "不适用" }],
      [
        sopHarnessReturnSchema,
        { expectedVersion: 2, nodeId: "intake", reason: "补充澄清" },
      ],
      [sopHarnessLifecycleSchema, { expectedVersion: 2, action: "pause" }],
      [
        sopHarnessSubmitSchema,
        {
          nodeId: "intake",
          expectedVersion: 2,
          content: "待评审结果",
          status: "review",
          skillReceipts: [{ id: "grilling", digest: "a".repeat(64) }],
          idempotencyKey: "submit-req-0001",
        },
      ],
    ] as const;
    for (const [schema, fields] of controls) {
      const valid = { ...request, ...fields };
      expect(schema.safeParse(valid).success).toBe(true);
      for (const forbidden of [
        { userId: 4 },
        { clientName: "forged" },
        { executionToken: "sop_secret" },
      ])
        expect(schema.safeParse({ ...valid, ...forbidden }).success).toBe(
          false,
        );
    }
  });
});
