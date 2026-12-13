import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { defaultSopNodes, type SopDefinitionInput } from "@superpm/shared";
import { migrate } from "../src/db/migrate.js";
import { createScopedDatabase, runAsUser } from "../src/db/scope.js";
import { AuthService } from "../src/services/auth.js";
import { SopService } from "../src/services/sop.js";

const own = <T>(fn: () => T) => runAsUser({ userId: 1, isAdmin: true }, fn);
const other = <T>(fn: () => T) => runAsUser({ userId: 2, isAdmin: false }, fn);
const definition = (): SopDefinitionInput => ({
  name: "自定义流程",
  description: "线性顺序",
  nodes: defaultSopNodes
    .slice(0, 2)
    .map(({ enabled: _enabled, ...node }, index) => ({
      ...node,
      id: `custom-${index}`,
      skillIds: [],
    })),
});

describe("account-scoped workflow lifecycle", () => {
  let db: Database.Database;
  let service: SopService;
  beforeEach(() => {
    db = new Database(":memory:");
    migrate(db);
    const auth = new AuthService(db);
    auth.ensureSeed();
    auth.register({
      username: "second",
      password: "secret123",
      displayName: "另一账号",
    });
    service = new SopService(createScopedDatabase(db));
  });
  afterEach(() => db.close());

  it("lists fresh accounts without materializing the legacy starter", () => {
    expect(own(() => service.listWorkflows())).toEqual({ workflows: [] });
    const overview = own(() => service.overview());
    expect(overview.workflows).toEqual([]);
    expect(overview.template.draft.nodes).toHaveLength(12);
    expect(db.prepare("SELECT count(*) AS n FROM sop_templates").get()).toEqual(
      { n: 0 },
    );
    expect(db.prepare("SELECT count(*) AS n FROM sop_workflows").get()).toEqual(
      { n: 0 },
    );
  });

  it("creates an empty draft, saves incomplete work, and detects stale revisions", () => {
    let workflow = own(() => service.createWorkflow({ name: "草稿" }));
    expect(workflow.id).toMatch(/^[a-f0-9-]{36}$/);
    expect(workflow).toMatchObject({
      name: "草稿",
      draftVersion: 1,
      publishedVersion: null,
      nodeCount: 0,
      status: "active",
      runCount: 0,
      lastRunAt: null,
    });
    expect(workflow.template).toMatchObject({
      workflowId: workflow.id,
      version: 1,
      draft: { name: "草稿", description: "", nodes: [] },
      published: null,
    });
    expect(own(() => service.getWorkflow(workflow.id))).toEqual(workflow);
    const incomplete = definition();
    incomplete.nodes[0].prompt = "";
    workflow = own(() =>
      service.saveWorkflow(workflow.id, {
        expectedVersion: 1,
        definition: incomplete,
      }),
    );
    expect(workflow.draftVersion).toBe(2);
    expect(() =>
      own(() =>
        service.saveWorkflow(workflow.id, {
          expectedVersion: 1,
          definition: definition(),
        }),
      ),
    ).toThrowError(
      expect.objectContaining({ code: "VERSION_CONFLICT", status: 409 }),
    );
    expect(() =>
      own(() => service.publishWorkflow(workflow.id, { expectedVersion: 2 })),
    ).toThrow();
    expect(own(() => service.getWorkflow(workflow.id)).draftVersion).toBe(2);
  });

  it("publishes immutable snapshots and restores history as a new editable draft", () => {
    let workflow = own(() => service.createWorkflow());
    expect(() =>
      own(() => service.publishWorkflow(workflow.id, { expectedVersion: 1 })),
    ).toThrow();
    workflow = own(() =>
      service.saveWorkflow(workflow.id, {
        expectedVersion: 1,
        definition: definition(),
      }),
    );
    workflow = own(() =>
      service.publishWorkflow(workflow.id, { expectedVersion: 2 }),
    );
    expect(workflow.publishedVersion).toBe(3);
    const first = own(() => service.getWorkflowVersion(workflow.id, 3));
    const changed = definition();
    changed.name = "第二版";
    changed.nodes.reverse();
    workflow = own(() =>
      service.saveWorkflow(workflow.id, {
        expectedVersion: 3,
        definition: changed,
      }),
    );
    workflow = own(() =>
      service.publishWorkflow(workflow.id, { expectedVersion: 4 }),
    );
    expect(
      own(() => service.listWorkflowVersions(workflow.id)).versions.map(
        (item) => item.version,
      ),
    ).toEqual([5, 3]);
    workflow = own(() =>
      service.restoreWorkflowVersion(workflow.id, 3, { expectedVersion: 5 }),
    );
    expect(workflow).toMatchObject({
      draftVersion: 6,
      publishedVersion: 5,
      name: "自定义流程",
    });
    expect(workflow.template.draft).toEqual(first.definition);
    expect(own(() => service.getWorkflowVersion(workflow.id, 3))).toEqual(
      first,
    );
    expect(() =>
      own(() =>
        service.restoreWorkflowVersion(workflow.id, 3, { expectedVersion: 5 }),
      ),
    ).toThrowError(expect.objectContaining({ status: 409 }));
    expect(() =>
      own(() => service.getWorkflowVersion(workflow.id, 99)),
    ).toThrowError(expect.objectContaining({ status: 404 }));
  });

  it("validates draft structure and preserves missing dependencies for correction before publication", () => {
    const workflow = own(() => service.createWorkflow());
    for (const invalid of [
      {
        ...definition(),
        nodes: [definition().nodes[0], definition().nodes[0]],
      },
      { ...definition(), nodes: [{ ...definition().nodes[0], enabled: true }] },
    ]) {
      expect(() =>
        own(() =>
          service.saveWorkflow(workflow.id, {
            expectedVersion: 1,
            definition: invalid,
          }),
        ),
      ).toThrow();
    }
    expect(own(() => service.getWorkflow(workflow.id)).draftVersion).toBe(1);
    const missing = {
      ...definition(),
      nodes: [{ ...definition().nodes[0], skillIds: ["missing-skill"] }],
    };
    const saved = own(() =>
      service.saveWorkflow(workflow.id, {
        expectedVersion: 1,
        definition: missing,
      }),
    );
    expect(saved.template.draft).toEqual(missing);
    expect(() =>
      own(() => service.publishWorkflow(workflow.id, { expectedVersion: 2 })),
    ).toThrow();
  });

  it("copies only editable draft content into a fresh active workflow", () => {
    let source = own(() => service.createWorkflow());
    source = own(() =>
      service.saveWorkflow(source.id, {
        expectedVersion: 1,
        definition: definition(),
      }),
    );
    source = own(() =>
      service.publishWorkflow(source.id, { expectedVersion: 2 }),
    );
    source = own(() =>
      service.setWorkflowStatus(source.id, {
        expectedVersion: 3,
        status: "inactive",
      }),
    );
    const timestamp = "2026-12-12T01:02:03.000Z";
    db.prepare(
      "INSERT INTO sop_runs(user_id,version,status,document_json,created_at,updated_at) VALUES (1,1,'active',?,?,?)",
    ).run(JSON.stringify({ workflowId: source.id }), timestamp, timestamp);
    expect(own(() => service.getWorkflow(source.id)).runCount).toBe(1);
    own(() => service.createHarnessBinding({ name: "private" }));
    const cloned = own(() => service.copyWorkflow(source.id));
    expect(cloned.id).not.toBe(source.id);
    expect(cloned).toMatchObject({
      status: "active",
      draftVersion: 1,
      publishedVersion: null,
      runCount: 0,
      lastRunAt: null,
    });
    expect(cloned.template.draft).toEqual(source.template.draft);
    expect(own(() => service.listWorkflowVersions(cloned.id))).toEqual({
      versions: [],
    });
    expect(JSON.stringify(cloned)).not.toMatch(
      /harnessToken|executionToken|token_hash/,
    );
  });

  it("requires expectedVersion for status and deletion, archives published workflows", () => {
    let workflow = own(() => service.createWorkflow());
    workflow = own(() =>
      service.setWorkflowStatus(workflow.id, {
        expectedVersion: 1,
        status: "inactive",
      }),
    );
    expect(() =>
      own(() =>
        service.setWorkflowStatus(workflow.id, {
          expectedVersion: 1,
          status: "active",
        }),
      ),
    ).toThrowError(expect.objectContaining({ status: 409 }));
    expect(() =>
      own(() => service.publishWorkflow(workflow.id, { expectedVersion: 2 })),
    ).toThrowError(
      expect.objectContaining({ code: "WORKFLOW_INACTIVE", status: 409 }),
    );
    workflow = own(() =>
      service.setWorkflowStatus(workflow.id, {
        expectedVersion: 2,
        status: "active",
      }),
    );
    expect(() =>
      own(() => service.deleteWorkflow(workflow.id, { expectedVersion: 2 })),
    ).toThrowError(expect.objectContaining({ status: 409 }));
    own(() => service.deleteWorkflow(workflow.id, { expectedVersion: 3 }));
    expect(() => own(() => service.getWorkflow(workflow.id))).toThrowError(
      expect.objectContaining({ status: 404 }),
    );
    workflow = own(() => service.createWorkflow());
    workflow = own(() =>
      service.saveWorkflow(workflow.id, {
        expectedVersion: 1,
        definition: definition(),
      }),
    );
    workflow = own(() =>
      service.publishWorkflow(workflow.id, { expectedVersion: 2 }),
    );
    expect(() =>
      own(() => service.deleteWorkflow(workflow.id, { expectedVersion: 3 })),
    ).toThrowError(
      expect.objectContaining({ code: "WORKFLOW_IN_USE", status: 409 }),
    );
    expect(
      own(() =>
        service.setWorkflowStatus(workflow.id, {
          expectedVersion: 3,
          status: "inactive",
        }),
      ).status,
    ).toBe("inactive");
  });

  it("counts only the owner's workflow runs and prevents deleting referenced drafts", () => {
    const a = own(() => service.createWorkflow({ name: "A" }));
    const b = own(() => service.createWorkflow({ name: "B" }));
    const timestamp = "2026-12-12T01:02:03.000Z";
    const insert = db.prepare(
      "INSERT INTO sop_runs(user_id,version,status,document_json,created_at,updated_at) VALUES (?,1,'active',?,?,?)",
    );
    insert.run(1, JSON.stringify({ workflowId: a.id }), timestamp, timestamp);
    insert.run(1, JSON.stringify({ workflowId: a.id }), timestamp, timestamp);
    insert.run(2, JSON.stringify({ workflowId: a.id }), timestamp, timestamp);
    expect(own(() => service.getWorkflow(a.id))).toMatchObject({
      runCount: 2,
      lastRunAt: timestamp,
    });
    expect(own(() => service.getWorkflow(b.id))).toMatchObject({
      runCount: 0,
      lastRunAt: null,
    });
    expect(() =>
      own(() => service.deleteWorkflow(a.id, { expectedVersion: 1 })),
    ).toThrowError(expect.objectContaining({ status: 409 }));
  });

  it("does not allow administrators to access any other account's workflow operation", () => {
    let target = other(() => service.createWorkflow());
    target = other(() =>
      service.saveWorkflow(target.id, {
        expectedVersion: 1,
        definition: definition(),
      }),
    );
    target = other(() =>
      service.publishWorkflow(target.id, { expectedVersion: 2 }),
    );
    for (const operation of [
      () => service.getWorkflow(target.id),
      () =>
        service.saveWorkflow(target.id, {
          expectedVersion: 3,
          definition: definition(),
        }),
      () => service.publishWorkflow(target.id, { expectedVersion: 3 }),
      () => service.listWorkflowVersions(target.id),
      () => service.getWorkflowVersion(target.id, 3),
      () =>
        service.restoreWorkflowVersion(target.id, 3, { expectedVersion: 3 }),
      () => service.copyWorkflow(target.id),
      () =>
        service.setWorkflowStatus(target.id, {
          expectedVersion: 3,
          status: "inactive",
        }),
      () => service.deleteWorkflow(target.id, { expectedVersion: 3 }),
    ])
      expect(() => own(operation)).toThrowError(
        expect.objectContaining({ code: "NOT_FOUND", status: 404 }),
      );
    expect(own(() => service.listWorkflows())).toEqual({ workflows: [] });
    expect(other(() => service.getWorkflow(target.id))).toEqual(target);
  });

  it("keeps legacy source bytes unchanged and restores legacy snapshots without enabled", () => {
    const oldDefinition = {
      name: "历史",
      description: "旧数据",
      nodes: defaultSopNodes.map(
        ({
          prompt: _prompt,
          deliveryFormat: _format,
          executionMode: _mode,
          ...node
        }) => ({ ...node, enabled: true }),
      ),
    };
    const rawDraft = `  ${JSON.stringify(oldDefinition)}\n`;
    const published = JSON.stringify({
      version: 2,
      definition: oldDefinition,
      publishedAt: "2026-11-01T00:00:00.000Z",
    });
    db.prepare(
      "INSERT INTO sop_templates(user_id,version,draft_json,published_json) VALUES (1,2,?,?)",
    ).run(rawDraft, published);
    db.prepare(
      "INSERT INTO sop_template_versions(user_id,version,published_at,definition_json) VALUES (1,2,?,?)",
    ).run("2026-11-01T00:00:00.000Z", JSON.stringify(oldDefinition));
    // The explicit compatibility adapter may be first used after the migration.
    expect(own(() => service.listWorkflows())).toEqual({ workflows: [] });
    const legacy = own(() =>
      service.saveDefinition({ expectedVersion: 2, definition: definition() }),
    );
    expect(legacy.version).toBe(3);
    expect(
      db
        .prepare(
          "SELECT draft_json,published_json,version FROM sop_templates WHERE user_id=1",
        )
        .get(),
    ).toEqual({ draft_json: rawDraft, published_json: published, version: 2 });
    let workflow = own(() => service.getWorkflow("legacy-1"));
    workflow = own(() =>
      service.restoreWorkflowVersion(workflow.id, 2, { expectedVersion: 3 }),
    );
    expect(workflow.template.draft.nodes).toHaveLength(12);
    expect(workflow.template.draft.nodes[0]).toMatchObject({
      executionMode: "ai_review",
      deliveryFormat: "markdown",
    });
    expect(workflow.template.draft.nodes[0]).not.toHaveProperty("enabled");
    expect(own(() => service.overview()).template.version).toBe(4);
    const snapshot = db
      .prepare(
        "SELECT draft_json,published_json,version FROM sop_templates WHERE user_id=1",
      )
      .get();
    own(() => service.overview());
    own(() => service.getWorkflow("legacy-1"));
    expect(
      db
        .prepare(
          "SELECT draft_json,published_json,version FROM sop_templates WHERE user_id=1",
        )
        .get(),
    ).toEqual(snapshot);
  });

  it("maps missing workflow IDs to legacy counts without rewriting old run JSON", () => {
    const rawRun = '  { "title": "旧运行" }\n';
    const timestamp = "2026-11-01T01:02:03.000Z";
    db.prepare(
      "INSERT INTO sop_runs(user_id,version,status,document_json,created_at,updated_at) VALUES (1,1,'active',?,?,?)",
    ).run(rawRun, timestamp, timestamp);
    own(() => service.publish({ expectedVersion: 1 }));
    expect(own(() => service.getWorkflow("legacy-1"))).toMatchObject({
      runCount: 1,
      lastRunAt: timestamp,
    });
    expect(
      db.prepare("SELECT document_json FROM sop_runs WHERE user_id=1").get(),
    ).toEqual({ document_json: rawRun });
    const custom = own(() => service.createWorkflow());
    expect(custom.runCount).toBe(0);
  });

  it("opens, saves and publishes migrated legacy drafts through strict workflow management", () => {
    db.exec(
      "DROP TABLE sop_workflow_versions; DROP TABLE sop_workflows; DELETE FROM schema_migrations WHERE version=39",
    );
    const oldDefinition = {
      name: "迁移的工作流",
      description: "保持历史快照",
      nodes: defaultSopNodes.map(
        (
          {
            prompt: _prompt,
            deliveryFormat: _format,
            executionMode: _mode,
            ...node
          },
          index,
        ) => ({ ...node, enabled: index !== 1 }),
      ),
    };
    const rawDraft = "  " + JSON.stringify(oldDefinition) + "\n";
    const rawHistory = " " + JSON.stringify(oldDefinition) + " ";
    const publishedAt = "2026-11-01T00:00:00.000Z";
    const rawPublished = JSON.stringify({
      version: 2,
      definition: oldDefinition,
      publishedAt,
    });
    const rawRun =
      " " +
      JSON.stringify({
        id: 1,
        title: "旧运行",
        brief: "保留原始快照",
        version: 1,
        sopVersion: 2,
        status: "paused",
        definition: oldDefinition,
        skills: [],
        currentNodeId: "intake",
        steps: oldDefinition.nodes.map((node) => ({
          nodeId: node.id,
          status: "pending",
          revision: 0,
          acceptedRevision: null,
          submissions: [],
          inputs: [],
        })),
        events: [],
        createdAt: publishedAt,
        updatedAt: publishedAt,
      }) +
      " ";
    db.prepare(
      "INSERT INTO sop_templates(user_id,version,draft_json,published_json) VALUES (1,2,?,?)",
    ).run(rawDraft, rawPublished);
    db.prepare(
      "INSERT INTO sop_template_versions(user_id,version,published_at,definition_json) VALUES (1,2,?,?)",
    ).run(publishedAt, rawHistory);
    db.prepare(
      "INSERT INTO sop_runs(user_id,version,status,document_json,created_at,updated_at) VALUES (1,1,'paused',?,?,?)",
    ).run(rawRun, publishedAt, publishedAt);
    migrate(db);
    const archivalSnapshot = () => ({
      source: db.prepare("SELECT * FROM sop_templates WHERE user_id=1").get(),
      sourceHistory: db
        .prepare("SELECT * FROM sop_template_versions WHERE user_id=1")
        .all(),
      workflowHistory: db
        .prepare(
          "SELECT * FROM sop_workflow_versions WHERE user_id=1 AND workflow_id='legacy-1' AND version=2",
        )
        .get(),
      runs: db.prepare("SELECT * FROM sop_runs WHERE user_id=1").all(),
    });
    const frozen = archivalSnapshot();
    const migrated = own(() => service.getWorkflow("legacy-1"));
    expect(migrated.template.draft.nodes[1]).not.toHaveProperty("enabled");
    expect(migrated.template.draft.nodes[1]).toMatchObject({
      executionMode: "ai_review",
      deliveryFormat: "markdown",
    });
    expect(migrated.template.published?.definition.nodes[1].enabled).toBe(
      false,
    );
    expect(own(() => service.overview()).template.draft.nodes[1].enabled).toBe(
      false,
    );
    expect(
      db
        .prepare(
          "SELECT draft_json FROM sop_workflows WHERE user_id=1 AND id='legacy-1'",
        )
        .get(),
    ).toEqual({ draft_json: rawDraft });
    expect(archivalSnapshot()).toEqual(frozen);
    // Publishing directly after migration must pass without a preparatory save.
    let workflow = own(() =>
      service.publishWorkflow("legacy-1", { expectedVersion: 2 }),
    );
    expect(workflow.template.published?.definition.nodes[1]).not.toHaveProperty(
      "enabled",
    );
    workflow = own(() =>
      service.saveWorkflow(workflow.id, {
        expectedVersion: 3,
        definition: migrated.template.draft,
      }),
    );
    workflow = own(() =>
      service.publishWorkflow(workflow.id, { expectedVersion: 4 }),
    );
    expect(workflow.publishedVersion).toBe(5);
    expect(workflow.template.draft).toEqual(migrated.template.draft);
    expect(archivalSnapshot()).toEqual(frozen);
    // The separate compatibility adapter still supports old disabled optional nodes.
    const legacy = own(() => service.overview()).template;
    legacy.draft.nodes[1].enabled = false;
    const savedLegacy = own(() =>
      service.saveDefinition({ expectedVersion: 5, definition: legacy.draft }),
    );
    const publishedLegacy = own(() =>
      service.publish({ expectedVersion: savedLegacy.version }),
    );
    expect(publishedLegacy.published?.definition.nodes[1].enabled).toBe(false);
    expect(archivalSnapshot()).toEqual(frozen);
  });
});
