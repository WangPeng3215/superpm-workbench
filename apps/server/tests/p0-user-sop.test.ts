import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { runAsUser } from "../src/db/scope.js";
import { AuthService } from "../src/services/auth.js";
import { SopService } from "../src/services/sop.js";
import type { SopExecutionPackage, SopRun } from "@superpm/shared";

describe("P0 user SOP Harness validation", () => {
  let db: Database.Database;
  let service: SopService;
  const own = <T>(fn: () => T) => runAsUser({ userId: 1, isAdmin: true }, fn);

  beforeEach(() => {
    db = new Database(":memory:");
    migrate(db);
    new AuthService(db).ensureSeed();
    service = new SopService(db);
  });
  afterEach(() => db.close());

  it("runs the pasted product SOP through Harness controls without web confirmation", () => {
    const brief = readFileSync(
      "C:/Users/Mayn/.codex/attachments/8b1b1e17-e667-435b-837c-de3fd47b12bb/已粘贴的文本.txt",
      "utf8",
    );
    const template = own(() => service.overview().template);
    own(() => service.publish({ expectedVersion: template.version }));
    let run = own(() =>
      service.start({ title: "P0：superPM SOP 产品设计验证", brief }),
    );
    let grant = own(() => service.grant(run.id));
    const first = service.getExecution(grant.executionToken);
    expect(first.node?.id).toBe("intake");
    expect(first.run.brief).toContain("superPM");

    const receipts = (execution: SopExecutionPackage) =>
      execution.skills.map(({ id, digest }) => ({ id, digest }));
    const submitReview = (execution: SopExecutionPackage, key: string) => {
      run = service.submitExecution(grant.executionToken, {
        nodeId: execution.node!.id,
        expectedVersion: execution.run.version,
        content: `P0 fixture artifact for ${execution.node!.id}.`,
        status: "review",
        skillReceipts: receipts(execution),
        idempotencyKey: key,
      });
    };

    submitReview(first, "p0-user-sop-intake");
    run = service.approveExecution(grant.executionToken, {
      expectedVersion: run.version,
      revision: 1,
      reason: "P0 测试用户已明确确认本版需求澄清结果",
    });
    expect(run.currentNodeId).toBe("research-plan");

    run = service.skipExecution(grant.executionToken, {
      expectedVersion: run.version,
      reason: "P0 只验证 Harness 闭环，暂不伪造研究材料",
    });
    expect(run.currentNodeId).toBe("evidence");

    const beforePause = service.getExecution(grant.executionToken);
    submitReview(beforePause, "p0-user-sop-evidence");
    run = service.lifecycleExecution(grant.executionToken, {
      expectedVersion: run.version,
      action: "pause",
    });
    expect(run.status).toBe("paused");
    expect(() => service.getExecution(grant.executionToken)).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED" }),
    );

    run = own(() =>
      service.lifecycle(run.id, {
        expectedVersion: run.version,
        action: "resume",
      }),
    );
    grant = own(() => service.grant(run.id));
    const resumed = service.getExecution(grant.executionToken);
    expect(resumed.node?.id).toBe("evidence");
    expect(resumed.step?.status).toBe("review");
    expect(run.events.some((event) => event.type === "pause")).toBe(true);
    expect(run.events.some((event) => event.type === "resume")).toBe(true);
  });
});
