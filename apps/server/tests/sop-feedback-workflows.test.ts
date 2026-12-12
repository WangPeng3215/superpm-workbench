import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultSopNodes } from "@superpm/shared";
import { migrate } from "../src/db/migrate.js";
import { runAsUser } from "../src/db/scope.js";
import { AuthService } from "../src/services/auth.js";
import { SopService } from "../src/services/sop.js";

const own = <T>(fn: () => T) => runAsUser({ userId: 1, isAdmin: true }, fn);
describe("workflow snapshot feedback", () => {
  let db: Database.Database;
  let service: SopService;
  beforeEach(() => {
    db = new Database(":memory:");
    migrate(db);
    new AuthService(db).ensureSeed();
    service = new SopService(db);
  });
  afterEach(() => db.close());
  function start(name: string, nodeId = "custom-node") {
    return own(() => {
      let workflow = service.createWorkflow({ name });
      workflow = service.saveWorkflow(workflow.id, {
        expectedVersion: workflow.draftVersion,
        definition: {
          name,
          description: "",
          nodes: [
            {
              ...defaultSopNodes[0],
              id: nodeId,
              name: `${name}历史节点`,
              skillIds: [],
            },
          ],
        },
      });
      service.publishWorkflow(workflow.id, {
        expectedVersion: workflow.draftVersion,
      });
      const token = service.createHarnessBinding({
        name: "反馈测试",
      }).harnessToken;
      const result = service.startHarnessExecution(token, {
        workflowId: workflow.id,
        title: name,
        brief: "实际材料",
        idempotencyKey: `start-${workflow.id}`,
      });
      return service.getRun(result.runId);
    });
  }
  it("derives labels from the run snapshot and filters by workflow without mixing equal versions or node IDs", () => {
    const a = start("流程A");
    const b = start("流程B");
    const payload = {
      nodeId: "custom-node",
      type: "repeat",
      reason: "真实原因",
      context: "原始上下文",
    };
    const feedback = own(() => service.createFeedback(a.id, payload));
    own(() => service.createFeedback(b.id, payload));
    expect(feedback).toMatchObject({
      workflowId: a.workflowId,
      workflowName: "流程A",
      nodeName: "流程A历史节点",
    });
    own(() => {
      const current = service.getWorkflow(a.workflowId!);
      service.saveWorkflow(current.id, {
        expectedVersion: current.draftVersion,
        definition: { ...current.template.draft, name: "改名后", nodes: [] },
      });
    });
    const filtered = own(() =>
      service.listFeedback({
        workflowId: a.workflowId,
        sopVersion: a.sopVersion,
        nodeId: "custom-node",
      }),
    );
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]).toMatchObject({
      workflowId: a.workflowId,
      workflowName: "流程A",
      nodeName: "流程A历史节点",
    });
    const exported = JSON.parse(
      own(() => service.exportFeedback({ workflowId: a.workflowId })),
    );
    expect(exported.items).toEqual(filtered.items);
    expect(
      own(() => service.overview()).runs.find((item) => item.id === a.id),
    ).toMatchObject({ currentNodeName: "流程A历史节点" });
  });
  it("resolves legacy feedback from frozen old JSON without rewriting the run or source evidence", () => {
    let run = own(() => {
      const template = service.overview().template;
      service.publish({ expectedVersion: template.version });
      return service.start({ title: "旧运行", brief: "原始资料" });
    });
    const old = structuredClone(run);
    delete old.workflowId;
    delete old.workflowName;
    old.definition.nodes[0].name = "旧快照节点";
    const raw = JSON.stringify(old);
    db.prepare("UPDATE sop_runs SET document_json=? WHERE id=?").run(
      raw,
      run.id,
    );
    run = own(() =>
      service.addInput(run.id, {
        expectedVersion: run.version,
        content: "真实补充",
      }),
    );
    const afterMutation = (
      db
        .prepare("SELECT document_json FROM sop_runs WHERE id=?")
        .get(run.id) as { document_json: string }
    ).document_json;
    const list = own(() => service.listFeedback({ workflowId: "legacy-1" }));
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      workflowId: "legacy-1",
      nodeName: "旧快照节点",
      sourceEventType: "input",
      sourceEventReason: "已补充资料",
    });
    own(() => service.exportFeedback({ workflowId: "legacy-1" }));
    expect(
      (
        db
          .prepare("SELECT document_json FROM sop_runs WHERE id=?")
          .get(run.id) as { document_json: string }
      ).document_json,
    ).toBe(afterMutation);
  });
  it("keeps workflow-filtered feedback private even when another account knows the workflow and run IDs", () => {
    new AuthService(db).register({
      username: "feedback-other",
      password: "secret123",
      displayName: "其他账号",
    });
    const run = start("私有流程");
    const payload = {
      nodeId: "custom-node",
      type: "repeat",
      reason: "私有原因",
      context: "私有材料",
    };
    own(() => service.createFeedback(run.id, payload));
    const other = <T>(fn: () => T) =>
      runAsUser({ userId: 2, isAdmin: true }, fn);
    expect(
      other(() => service.listFeedback({ workflowId: run.workflowId })),
    ).toEqual({ items: [], counts: {} });
    expect(
      JSON.parse(
        other(() => service.exportFeedback({ workflowId: run.workflowId })),
      ).items,
    ).toEqual([]);
    expect(() =>
      other(() => service.createFeedback(run.id, payload)),
    ).toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
  });
  it("enriches feedback from a pre-upgrade run without normalizing its persisted JSON", () => {
    const run = start("旧工作流");
    own(() =>
      service.createFeedback(run.id, {
        nodeId: "custom-node",
        type: "repeat",
        reason: "原始原因",
        context: "原始材料",
      }),
    );
    const old = structuredClone(run);
    delete old.workflowId;
    delete old.workflowName;
    const raw = JSON.stringify(old);
    db.prepare("UPDATE sop_runs SET document_json=? WHERE id=?").run(
      raw,
      run.id,
    );
    const feedbackBefore = db.prepare("SELECT * FROM sop_feedback").all();
    expect(
      own(() => service.listFeedback({ workflowId: "legacy-1" })).items,
    ).toMatchObject([
      {
        workflowId: "legacy-1",
        workflowName: "旧工作流",
        nodeName: "旧工作流历史节点",
      },
    ]);
    own(() => service.exportFeedback({ workflowId: "legacy-1" }));
    expect(
      (
        db
          .prepare("SELECT document_json FROM sop_runs WHERE id=?")
          .get(run.id) as { document_json: string }
      ).document_json,
    ).toBe(raw);
    expect(db.prepare("SELECT * FROM sop_feedback").all()).toEqual(
      feedbackBefore,
    );
  });
});
