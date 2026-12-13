import Database from "better-sqlite3";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultSopNodes, type SopRun } from "@superpm/shared";
import { migrate } from "../src/db/migrate.js";
import { runAsUser } from "../src/db/scope.js";
import { AuthService } from "../src/services/auth.js";
import { SopService } from "../src/services/sop.js";

const own = <T>(fn: () => T) => runAsUser({ userId: 1, isAdmin: true }, fn);
const other = <T>(fn: () => T) => runAsUser({ userId: 2, isAdmin: false }, fn);

describe("frozen SOP execution capability checks", () => {
  let db: Database.Database;
  let service: SopService;
  let directory: string;
  let token: string;

  beforeEach(() => {
    db = new Database(":memory:");
    migrate(db);
    const auth = new AuthService(db);
    auth.ensureSeed();
    auth.register({
      username: "other",
      password: "secret123",
      displayName: "其他账号",
    });
    service = new SopService(db);
    directory = mkdtempSync(join(tmpdir(), "sop-capability-execution-"));
    writeFileSync(
      join(directory, "SKILL.md"),
      "# Local method\nRead required local resources before execution.",
    );
    token = own(
      () => service.createHarnessBinding({ name: "Harness A" }).harnessToken,
    );
  });
  afterEach(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function setup() {
    return own(() => {
      const preview = service.capabilities.previewSkill(directory);
      const skill = service.capabilities.create({
        kind: "skill",
        id: "local-method",
        name: "Local method",
        version: "1",
        directory,
        expectedDigest: preview.digest,
      });
      const mcp = service.capabilities.create({
        kind: "mcp",
        id: "research-mcp",
        name: "Research MCP",
        version: "1",
        serverKey: "research",
        toolNames: ["research.search"],
      });
      const workflow = service.createWorkflow({
        name: "External capabilities",
      });
      const saved = service.saveWorkflow(workflow.id, {
        expectedVersion: workflow.draftVersion,
        definition: {
          name: workflow.name,
          description: "Frozen external requirements",
          nodes: [
            {
              ...structuredClone(defaultSopNodes[0]),
              id: "external:first",
              executionMode: "ai_auto",
              skillIds: [skill.id],
              mcpIds: [mcp.id],
            },
            {
              ...structuredClone(defaultSopNodes[0]),
              id: "external:second",
              skillIds: [],
              mcpIds: [],
            },
          ],
        },
      });
      const published = service.publishWorkflow(workflow.id, {
        expectedVersion: saved.draftVersion,
      });
      return { published, skill, mcp };
    });
  }
  function start(workflowId: string): SopRun {
    const metadata = service.startHarnessExecution(token, {
      workflowId,
      title: "真实任务",
      brief: "用户输入",
      idempotencyKey: `start-${workflowId}`,
    });
    return own(() => service.getRun(metadata.runId));
  }
  function report(
    run: SopRun,
    status: "available" | "unavailable" = "available",
    extra: Record<string, unknown> = {},
  ) {
    const execution = service.getExecutionForHarness(token, run.id);
    return service.reportCapabilitiesForHarness(token, {
      runId: run.id,
      nodeId: run.currentNodeId,
      expectedVersion: run.version,
      environmentId: "local-dev",
      results: execution.capabilityRequirements!.map((item) => ({
        ...item,
        status,
        reason:
          status === "available"
            ? "Dependency and tools verified"
            : "MCP connection is unavailable",
      })),
      ...extra,
    });
  }
  function submit(run: SopRun, extra: Record<string, unknown> = {}) {
    return service.submitExecutionForHarness(token, {
      runId: run.id,
      nodeId: run.currentNodeId,
      expectedVersion: run.version,
      content: "真实产出",
      status: "review",
      environmentId: "local-dev",
      skillReceipts: run.skills.map(({ id, digest }) => ({ id, digest })),
      idempotencyKey: `submit-${run.version}`,
      ...extra,
    });
  }

  it("starts new runs from publication snapshots after local capabilities change or are disabled", () => {
    const { published, skill, mcp } = setup();
    expect(
      own(() => service.overview().skills.find((item) => item.id === skill.id)),
    ).not.toHaveProperty("sourceDirectory");
    const original = start(published.id);
    own(() => {
      service.capabilities.update(skill.id, {
        expectedRevision: skill.revision,
        name: "Changed method",
        enabled: false,
      });
      service.capabilities.update(mcp.id, {
        expectedRevision: mcp.revision,
        name: "Changed MCP",
        enabled: false,
      });
    });
    const second = own(() =>
      service.start({
        workflowId: published.id,
        title: "Second run",
        brief: "Still frozen",
      }),
    );
    expect(second.skills).toEqual(original.skills);
    expect(second.mcps).toEqual(original.mcps);
    expect(original.mcps).toMatchObject([
      { name: "Research MCP", toolNames: ["research.search"] },
    ]);
    expect(() =>
      own(() =>
        service.publishWorkflow(published.id, {
          expectedVersion: published.draftVersion,
        }),
      ),
    ).toThrow();
  });

  it("requires exact environment checks before review and records unavailable without skill receipts", () => {
    const run = start(setup().published.id);
    const execution = service.getExecutionForHarness(token, run.id);
    expect(execution.mcps).toHaveLength(1);
    expect(execution.capabilityRequirements).toHaveLength(2);
    expect(execution.allowedActions).toContain("check_capabilities");
    expect(() => submit(run)).toThrowError(
      expect.objectContaining({ code: "CAPABILITY_CHECK_REQUIRED" }),
    );
    const unavailable = report(run, "unavailable");
    expect(unavailable.steps[0]).toMatchObject({
      status: "waiting_external",
      revision: 0,
      submissions: [],
    });
    expect(unavailable.capabilityChecks?.[0]).toMatchObject({
      environmentId: "local-dev",
      bindingId: expect.any(Number),
      authorizationId: expect.stringMatching(/^grant:/),
      generation: 0,
    });
    expect(() => submit(unavailable)).toThrowError(
      expect.objectContaining({ code: "CAPABILITY_CHECK_REQUIRED" }),
    );
    const checked = report(unavailable);
    expect(checked.steps[0].status).toBe("working");
    expect(() =>
      submit(checked, { environmentId: "other-machine" }),
    ).toThrowError(
      expect.objectContaining({ code: "CAPABILITY_CHECK_REQUIRED" }),
    );
    expect(() => submit(checked, { environmentId: undefined })).toThrowError(
      expect.objectContaining({ code: "CAPABILITY_CHECK_REQUIRED" }),
    );
    expect(submit(checked).steps[0].status).toBe("review");
  });

  it("rejects missing, duplicate, altered requirements and forged identities without mutating the run", () => {
    const run = start(setup().published.id);
    const requirements = service.getExecutionForHarness(
      token,
      run.id,
    ).capabilityRequirements!;
    const results = requirements.map((item) => ({
      ...item,
      status: "available",
      reason: "Verified",
    }));
    for (const invalid of [
      [],
      results.slice(1),
      [...results, results[0]],
      results.map((item, index) =>
        index ? item : { ...item, digest: "0".repeat(64) },
      ),
    ]) {
      expect(() => report(run, "available", { results: invalid })).toThrowError(
        expect.objectContaining({ code: "CAPABILITY_CHECK_MISMATCH" }),
      );
    }
    expect(() => report(run, "available", { bindingId: 99 })).toThrow();
    expect(() =>
      report(run, "available", { nodeId: "external:second" }),
    ).toThrowError(expect.objectContaining({ code: "NODE_CONFLICT" }));
    expect(() =>
      report(run, "available", {
        results: results.map((item) => ({ ...item, reason: token })),
      }),
    ).toThrowError(
      expect.objectContaining({ code: "EXECUTION_CREDENTIAL_DISCLOSURE" }),
    );
    expect(own(() => service.getRun(run.id)).version).toBe(run.version);
    expect(() =>
      service.reportCapabilitiesForHarness(
        other(
          () =>
            service.createHarnessBinding({ name: "Other owner" }).harnessToken,
        ),
        {
          runId: run.id,
          expectedVersion: run.version,
          nodeId: run.currentNodeId,
          environmentId: "local-dev",
          results,
        },
      ),
    ).toThrowError(expect.objectContaining({ code: "UNAUTHORIZED" }));
  });

  it("makes check retries versioned and rejects success from an earlier node attempt", () => {
    const run = start(setup().published.id);
    const checked = report(run);
    expect(() => report(run)).toThrowError(
      expect.objectContaining({ code: "VERSION_CONFLICT" }),
    );
    const submitted = submit(checked);
    const returned = service.returnExecutionForHarness(token, {
      runId: run.id,
      expectedVersion: submitted.version,
      nodeId: run.currentNodeId,
      reason: "需要重做",
    });
    expect(submit(checked)).toEqual(submitted);
    expect(own(() => service.getRun(run.id))).toMatchObject({
      version: returned.version,
      steps: [
        { revision: 1, status: "working", submissions: [{ revision: 1 }] },
        { revision: 0 },
      ],
    });
    expect(() => submit(returned)).toThrowError(
      expect.objectContaining({ code: "CAPABILITY_CHECK_REQUIRED" }),
    );
    expect(
      service.getExecutionForHarness(token, run.id).capabilityCheck,
    ).toBeUndefined();
    const rechecked = report(returned);
    expect(rechecked.capabilityChecks?.at(-1)?.generation).toBe(1);
    expect(submit(rechecked).steps[0].status).toBe("review");
  });

  it("requires a fresh check when the same binding resumes with a new authorization", () => {
    const run = report(start(setup().published.id));
    const paused = service.lifecycleExecutionForHarness(token, {
      runId: run.id,
      expectedVersion: run.version,
      action: "pause",
    });
    expect(() => report(paused)).toThrowError(
      expect.objectContaining({ code: "UNAUTHORIZED" }),
    );
    service.resumeHarnessExecution(token, {
      runId: run.id,
      expectedVersion: paused.version,
      idempotencyKey: "resume-new-capability-grant",
    });
    const resumed = own(() => service.getRun(run.id));
    expect(() => submit(resumed)).toThrowError(
      expect.objectContaining({ code: "CAPABILITY_CHECK_REQUIRED" }),
    );
    expect(submit(report(resumed)).steps[0].status).toBe("review");
  });

  it("uses the latest check for an authorization and rejects a later unavailable environment", () => {
    const run = report(start(setup().published.id));
    const unavailable = report(run, "unavailable");
    expect(() => submit(unavailable)).toThrowError(
      expect.objectContaining({ code: "CAPABILITY_CHECK_REQUIRED" }),
    );
    const different = report(unavailable, "available", {
      environmentId: "replacement-env",
    });
    expect(() => submit(different)).toThrowError(
      expect.objectContaining({ code: "CAPABILITY_CHECK_REQUIRED" }),
    );
    expect(
      submit(different, { environmentId: "replacement-env" }).steps[0].status,
    ).toBe("review");
  });

  it("delivers MCP requirements only for the current node and keeps prior reports outside the execution package", () => {
    const run = submit(report(start(setup().published.id)));
    const next = service.approveExecutionForHarness(token, {
      runId: run.id,
      expectedVersion: run.version,
      revision: 1,
    });
    const execution = service.getExecutionForHarness(token, next.id);
    expect(execution.mcps).toEqual([]);
    expect(execution.skills).toEqual([]);
    expect(execution.capabilityRequirements).toBeUndefined();
    expect(execution.capabilityCheck).toBeUndefined();
    expect(execution.run).not.toHaveProperty("capabilityChecks");
    expect(execution.allowedActions).not.toContain("check_capabilities");
  });

  it("keeps old publications on builtin resolution and freezes new publications atomically", () => {
    own(() => {
      const definition = service.overview().template.draft;
      const workflowId = "legacy-1";
      const published = {
        version: 2,
        definition,
        publishedAt: new Date().toISOString(),
      };
      db.prepare(
        "INSERT INTO sop_templates(user_id,version,draft_json,published_json) VALUES (1,2,?,?)",
      ).run(JSON.stringify(definition), JSON.stringify(published));
      const legacy = service.start({
        title: "Old publication",
        brief: "Compatibility path",
      });
      expect(legacy.skills).toHaveLength(
        new Set(definition.nodes.flatMap((node) => node.skillIds)).size,
      );
      expect(legacy.mcps).toBeUndefined();
      expect(legacy.capabilityChecks).toBeUndefined();
      expect(
        service.capabilities.publicationSnapshot(1, workflowId, 2),
      ).toBeNull();
      const created = service.createWorkflow({ name: "Unknown MCP" });
      const saved = service.saveWorkflow(created.id, {
        expectedVersion: created.draftVersion,
        definition: {
          name: created.name,
          description: "Unavailable requirement",
          nodes: [
            { ...structuredClone(defaultSopNodes[0]), mcpIds: ["unknown-mcp"] },
          ],
        },
      });
      expect(() =>
        service.publishWorkflow(created.id, {
          expectedVersion: saved.draftVersion,
        }),
      ).toThrow();
      expect(service.getWorkflow(created.id).draftVersion).toBe(
        saved.draftVersion,
      );
      expect(service.getWorkflow(created.id).publishedVersion).toBeNull();
      expect(
        service.capabilities.publicationSnapshot(
          1,
          created.id,
          saved.draftVersion + 1,
        ),
      ).toBeNull();
    });
  });

  it("refuses revoked or expired binding reports and preserves inactive node behavior", () => {
    const run = start(setup().published.id);
    const results = service
      .getExecutionForHarness(token, run.id)
      .capabilityRequirements!.map((item) => ({
        ...item,
        status: "available",
        reason: "Verified",
      }));
    const binding = own(() => service.listHarnessBindings().bindings[0]);
    db.prepare(
      "UPDATE sop_harness_bindings SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?",
    ).run(binding.id);
    expect(() =>
      service.reportCapabilitiesForHarness(token, {
        runId: run.id,
        nodeId: run.currentNodeId,
        expectedVersion: run.version,
        environmentId: "local-dev",
        results,
      }),
    ).toThrowError(expect.objectContaining({ code: "UNAUTHORIZED" }));
    db.prepare(
      "UPDATE sop_harness_bindings SET expires_at='2099-01-01T00:00:00.000Z' WHERE id=?",
    ).run(binding.id);
    own(() => service.revokeHarnessBinding(binding.id));
    expect(() =>
      service.reportCapabilitiesForHarness(token, {
        runId: run.id,
        nodeId: run.currentNodeId,
        expectedVersion: run.version,
        environmentId: "local-dev",
        results,
      }),
    ).toThrowError(expect.objectContaining({ code: "UNAUTHORIZED" }));
    expect(own(() => service.getRun(run.id)).capabilityChecks).toEqual([]);
  });

  it("supports legacy execution credentials and revocation while preserving strict waiting receipts", () => {
    const initial = start(setup().published.id);
    const grant = own(() => service.grant(initial.id));
    const execution = service.getExecution(grant.executionToken);
    const checked = service.reportCapabilitiesExecution(grant.executionToken, {
      nodeId: initial.currentNodeId,
      expectedVersion: initial.version,
      environmentId: "legacy-env",
      results: execution.capabilityRequirements!.map((item) => ({
        ...item,
        status: "available",
        reason: "Verified in legacy Harness",
      })),
    });
    expect(checked.capabilityChecks?.[0].bindingId).toBeUndefined();
    expect(() =>
      service.submitExecution(grant.executionToken, {
        nodeId: initial.currentNodeId,
        expectedVersion: checked.version,
        content: "等待真实结果",
        status: "waiting_external",
        skillReceipts: [],
        idempotencyKey: "legacy-waiting-receipts",
      }),
    ).toThrowError(expect.objectContaining({ code: "SKILL_RECEIPT_MISMATCH" }));
    own(() => service.revokeGrants(initial.id));
    expect(() =>
      service.reportCapabilitiesExecution(grant.executionToken, {
        nodeId: initial.currentNodeId,
        expectedVersion: checked.version,
        environmentId: "legacy-env",
        results: [],
      }),
    ).toThrowError(expect.objectContaining({ code: "UNAUTHORIZED" }));
  });
});
