import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { build } from "esbuild";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { migrate } from "../src/db/migrate.js";
import { runAsUser } from "../src/db/scope.js";
import { AuthService } from "../src/services/auth.js";
import { SopService } from "../src/services/sop.js";

describe("SOP local execution bridge", () => {
  let appRoot: string;
  let directory: string;
  const executionToken = "sop_" + "A".repeat(43);
  const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));

  beforeAll(async () => {
    appRoot = mkdtempSync(join(tmpdir(), "superpm-sop-bridge-app-"));
    writeFileSync(
      join(appRoot, "package.json"),
      JSON.stringify({
        name: "superpm-workbench",
        version: "test",
        type: "module",
        workspaces: [],
      }),
    );
    mkdirSync(join(appRoot, "scripts"));
    cpSync(
      join(projectRoot, "scripts", "sop-executor.mjs"),
      join(appRoot, "scripts", "sop-executor.mjs"),
    );
    symlinkSync(
      join(projectRoot, "node_modules"),
      join(appRoot, "node_modules"),
      "junction",
    );
    cpSync(
      join(projectRoot, "apps", "server", "drizzle"),
      join(appRoot, "apps", "server", "drizzle"),
      { recursive: true },
    );
    await build({
      entryPoints: [
        join(projectRoot, "apps", "server", "src", "mcp", "stdio.ts"),
      ],
      outfile: join(appRoot, "apps", "server", "dist", "mcp", "stdio.js"),
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      external: ["better-sqlite3"],
      banner: {
        js: 'import{createRequire as __superpmCreateRequire}from"node:module";const require=__superpmCreateRequire(import.meta.url);',
      },
    });
  });
  afterAll(() => rmSync(appRoot, { recursive: true, force: true }));

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "superpm-sop-bridge-test-"));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  function legacyFixture() {
    const legacy = join(directory, "legacy");
    mkdirSync(join(legacy, "data"), { recursive: true });
    mkdirSync(join(legacy, "workspace", "prototype-workbench"), {
      recursive: true,
    });
    const db = new Database(join(legacy, "data", "superpm.sqlite"));
    db.exec(
      "CREATE TABLE source_fixture(value TEXT); INSERT INTO source_fixture VALUES ('preserve')",
    );
    db.close();
    writeFileSync(
      join(legacy, "workspace", "prototype-workbench", "preserve.txt"),
      "private prototype fixture",
    );
    return legacy;
  }

  function bridge(
    home: string,
    legacy: string,
    options: {
      thread?: string;
      command?: string;
      token?: string;
      submission?: unknown;
      dataDir?: string;
      workspaceDir?: string;
    } = {},
  ) {
    const args = [
      "scripts/sop-executor.mjs",
      options.command ?? (options.submission ? "submit" : "get"),
      "--home",
      home,
    ];
    if (options.submission) {
      const path = join(directory, "submission.json");
      writeFileSync(path, JSON.stringify(options.submission));
      args.push("--file", path);
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CODEX_THREAD_ID: options.thread ?? "bridge-a",
      SUPERPM_HOME: home,
      SUPERPM_HOME_SOURCE: "env",
      SUPERPM_DATA_DIR: options.dataDir ?? "data",
      SUPERPM_WORKSPACE_DIR: options.workspaceDir ?? "workspace",
      SUPERPM_LEGACY_ROOT: legacy,
      SUPERPM_CONFIG_DIR: join(directory, "config"),
    };
    if (options.dataDir === "") delete env.SUPERPM_DATA_DIR;
    if (options.workspaceDir === "") delete env.SUPERPM_WORKSPACE_DIR;
    return spawnSync(process.execPath, args, {
      cwd: appRoot,
      encoding: "utf8",
      input: (options.token ?? executionToken) + "\n",
      timeout: 12000,
      env,
    });
  }

  it("rejects an unknown home before copying any legacy data or creating the root", () => {
    const legacy = legacyFixture();
    const home = join(directory, "misspelled-home");
    const result = bridge(home, legacy);
    expect(result.status).toBe(1);
    expect(existsSync(home)).toBe(false);
    expect(result.stderr).toContain("SOP_HOME_UNAVAILABLE");
    expect(result.stdout + result.stderr).not.toContain(executionToken);
  });

  it("leaves an empty home untouched instead of migrating the prototype", () => {
    const legacy = legacyFixture();
    const home = join(directory, "empty-home");
    mkdirSync(home);
    const result = bridge(home, legacy);
    expect(result.status).toBe(1);
    expect(readdirSync(home)).toEqual([]);
    expect(result.stderr).toContain("SOP_HOME_UNAVAILABLE");
  });

  it("rejects a nonempty home with no configured database without creating logs or workspace", () => {
    const legacy = legacyFixture();
    const home = join(directory, "wrong-home");
    mkdirSync(home);
    writeFileSync(
      join(home, ".env"),
      "SUPERPM_DATA_DIR=absent-data\nSUPERPM_WORKSPACE_DIR=absent-workspace\n",
    );
    const result = bridge(home, legacy, { dataDir: "", workspaceDir: "" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("SOP_HOME_UNAVAILABLE");
    expect(readdirSync(home)).toEqual([".env"]);
  });

  it("rejects an unrelated SQLite database without migrating its schema", () => {
    const home = legacyFixture();
    const databasePath = join(home, "data", "superpm.sqlite");
    const original = readFileSync(databasePath);
    const result = bridge(home, join(directory, "unused-legacy"));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("SOP_HOME_UNAVAILABLE");
    expect(readFileSync(databasePath)).toEqual(original);
    expect(readdirSync(home).sort()).toEqual(["data", "workspace"]);
  });

  it("rejects a stale stdio build before it can run legacy home migration", () => {
    const home = legacyFixture();
    const entry = join(appRoot, "apps", "server", "dist", "mcp", "stdio.js");
    const current = readFileSync(entry);
    try {
      writeFileSync(entry, 'throw new Error("old stdio started");');
      const result = bridge(home, join(directory, "unused-legacy"));
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("BUILD_REQUIRED");
      expect(result.stdout + result.stderr).not.toContain("old stdio started");
    } finally {
      writeFileSync(entry, current);
    }
  });

  it("gets and submits the authorized run using existing .env paths and stdin credentials", () => {
    const home = join(directory, "ready-home");
    mkdirSync(join(home, "custom-data"), { recursive: true });
    mkdirSync(join(home, "custom-workspace"));
    writeFileSync(
      join(home, ".env"),
      "SUPERPM_DATA_DIR=custom-data\nSUPERPM_WORKSPACE_DIR=custom-workspace\n",
    );
    const db = new Database(join(home, "custom-data", "superpm.sqlite"));
    try {
      migrate(db);
      new AuthService(db).ensureSeed();
      const service = new SopService(db);
      const own = <T>(fn: () => T) =>
        runAsUser({ userId: 1, isAdmin: true }, fn);
      const template = own(() => service.overview().template);
      own(() => service.publish({ expectedVersion: template.version }));
      const run = own(() =>
        service.start({
          title: "Bridge fixture",
          brief: "Temporary isolated SOP run",
        }),
      );
      const { executionToken: token } = own(() => service.grant(run.id));
      const options = { token, dataDir: "", workspaceDir: "" };
      const legacy = legacyFixture();
      const loaded = bridge(home, legacy, options);
      expect(loaded.status, loaded.stderr).toBe(0);
      const execution = JSON.parse(loaded.stdout);
      expect(execution.run).toMatchObject({
        id: run.id,
        version: run.version,
        currentNodeId: "intake",
      });
      const saved = bridge(home, legacy, {
        ...options,
        submission: {
          nodeId: execution.node.id,
          expectedVersion: execution.run.version,
          content: "# Isolated bridge output\nReady for review",
          status: "review",
          skillReceipts: execution.skills.map(
            (skill: { id: string; digest: string }) => ({
              id: skill.id,
              digest: skill.digest,
            }),
          ),
          idempotencyKey: "bridge-fixture-submit-001",
        },
      });
      expect(saved.status, saved.stderr).toBe(0);
      expect(JSON.parse(saved.stdout)).toMatchObject({
        id: run.id,
        version: run.version + 1,
        currentNodeId: "intake",
        status: "active",
      });
      expect(own(() => service.getRun(run.id)).steps[0].status).toBe("review");
      expect(
        loaded.stdout + loaded.stderr + saved.stdout + saved.stderr,
      ).not.toContain(token);
      expect(existsSync(join(home, "data"))).toBe(false);
      expect(existsSync(join(home, "workspace"))).toBe(false);
      expect(existsSync(join(home, "migration-state.json"))).toBe(false);
      expect(
        existsSync(join(home, "custom-workspace", "prototype-workbench")),
      ).toBe(false);
    } finally {
      db.close();
    }
  });

  it("confirms a submitted node through the local Harness bridge without web approval", () => {
    const home = join(directory, "confirm-home");
    mkdirSync(join(home, "data"), { recursive: true });
    mkdirSync(join(home, "workspace"));
    const db = new Database(join(home, "data", "superpm.sqlite"));
    try {
      migrate(db);
      new AuthService(db).ensureSeed();
      const service = new SopService(db);
      const own = <T>(fn: () => T) =>
        runAsUser({ userId: 1, isAdmin: true }, fn);
      const template = own(() => service.overview().template);
      own(() => service.publish({ expectedVersion: template.version }));
      let run = own(() =>
        service.start({ title: "Bridge confirm", brief: "P0 harness path" }),
      );
      const { executionToken: token } = own(() => service.grant(run.id));
      const legacy = legacyFixture();
      const loaded = bridge(home, legacy, { token });
      expect(loaded.status, loaded.stderr).toBe(0);
      const execution = JSON.parse(loaded.stdout);
      const submitted = bridge(home, legacy, {
        token,
        submission: {
          nodeId: execution.node.id,
          expectedVersion: execution.run.version,
          content: "# Bridge output\nReady for review",
          status: "review",
          skillReceipts: execution.skills.map(
            (skill: { id: string; digest: string }) => ({
              id: skill.id,
              digest: skill.digest,
            }),
          ),
          idempotencyKey: "bridge-confirm-submit-001",
        },
      });
      expect(submitted.status, submitted.stderr).toBe(0);
      run = own(() => service.getRun(run.id));
      const confirmed = bridge(home, legacy, {
        command: "confirm",
        token,
        submission: {
          expectedVersion: run.version,
          revision: 1,
          reason: "测试用户在本次对话明确确认成果",
        },
      });
      expect(confirmed.status, confirmed.stderr).toBe(0);
      expect(JSON.parse(confirmed.stdout)).toMatchObject({
        id: run.id,
        currentNodeId: "research-plan",
      });
      expect(own(() => service.getRun(run.id)).currentNodeId).toBe(
        "research-plan",
      );
    } finally {
      db.close();
    }
  });

  it("starts and reads a run through the Harness binding without putting the binding in MCP arguments", () => {
    const home = join(directory, "harness-home");
    mkdirSync(join(home, "data"), { recursive: true });
    mkdirSync(join(home, "workspace"));
    const db = new Database(join(home, "data", "superpm.sqlite"));
    try {
      migrate(db);
      new AuthService(db).ensureSeed();
      const service = new SopService(db);
      const own = <T>(fn: () => T) =>
        runAsUser({ userId: 1, isAdmin: true }, fn);
      const template = own(() => service.overview().template);
      own(() => service.publish({ expectedVersion: template.version }));
      const binding = own(() =>
        service.createHarnessBinding({
          name: "bridge",
          expiresInDays: 30,
          permissions: {
            execute: true,
            requirementRead: false,
            memorySync: false,
            workflowCreate: true,
            workflowEdit: true,
          },
        }),
      );
      const legacy = legacyFixture();
      const draft = bridge(home, legacy, {
        command: "create-workflow",
        token: binding.harnessToken,
        submission: {
          name: "桥接新建",
          idempotencyKey: "bridge-workflow-test",
          nodes: [
            {
              id: "review",
              name: "评审",
              goal: "明确结论",
              prompt: "逐条核对",
              input: "需求",
              output: "结论",
              completion: "已确认",
            },
          ],
        },
      });
      expect(draft.status, draft.stderr + draft.stdout).toBe(0);
      const created = JSON.parse(draft.stdout);
      expect(created).toMatchObject({ created: true, nodeCount: 1 });
      const call = (command: string, submission?: unknown) => {
        const reply = bridge(home, legacy, {
          command,
          token: binding.harnessToken,
          submission,
        });
        expect(reply.status, reply.stderr + reply.stdout).toBe(0);
        return JSON.parse(reply.stdout);
      };
      const workflowId = created.workflowId;
      expect(call("list-workflows").workflows).toContainEqual(
        expect.objectContaining({ workflowId }),
      );
      const { draftVersion } = call("get-workflow", { workflowId });
      expect(
        call("update-workflow", {
          workflowId,
          expectedVersion: draftVersion,
          nodeChanges: [{ id: "review", goal: "核验结论" }],
        }),
      ).toMatchObject({ changed: true, draftVersion: draftVersion + 1 });
      expect(
        own(() => service.getWorkflow(workflowId)).template.draft.nodes[0]
          ?.goal,
      ).toBe("核验结论");
      expect(
        own(() => service.getWorkflow(created.workflowId)).template.draft
          .nodes[0]?.executionMode,
      ).toBe("ai_review");
      const started = bridge(home, legacy, {
        command: "start",
        token: binding.harnessToken,
        submission: {
          title: "Harness bridge",
          brief: "启动并读取",
          expectedSopVersion: 2,
          idempotencyKey: "bridge-harness-start-001",
        },
      });
      expect(started.status, started.stderr).toBe(0);
      const metadata = JSON.parse(started.stdout);
      expect(metadata).toMatchObject({
        runId: expect.any(Number),
        title: "Harness bridge",
        status: "active",
        currentNodeId: "intake",
      });
      expect(started.stdout + started.stderr).not.toContain(
        binding.harnessToken,
      );

      const loaded = bridge(home, legacy, {
        command: "get",
        token: binding.harnessToken,
        submission: { runId: metadata.runId },
      });
      expect(loaded.status, loaded.stderr).toBe(0);
      expect(JSON.parse(loaded.stdout).run.id).toBe(metadata.runId);
      expect(loaded.stdout + loaded.stderr).not.toContain(binding.harnessToken);
      const current = bridge(home, legacy, {
        command: "current",
        token: binding.harnessToken,
      });
      expect(current.status, current.stderr).toBe(0);
      expect(JSON.parse(current.stdout).run).toEqual(metadata);
      const takeover = bridge(home, legacy, {
        command: "takeover",
        thread: "bridge-b",
        token: binding.harnessToken,
        submission: { runId: metadata.runId },
      });
      expect(takeover.status, takeover.stderr).toBe(0);
      expect(own(() => service.getRun(metadata.runId)).takeover?.label).toBe(
        JSON.parse(takeover.stdout).label,
      );
    } finally {
      db.close();
    }
  });

  it("checks frozen capabilities through both stdin credential modes without a skill receipt", () => {
    const home = join(directory, "capability-home");
    mkdirSync(join(home, "data"), { recursive: true });
    mkdirSync(join(home, "workspace"));
    const db = new Database(join(home, "data", "superpm.sqlite"));
    try {
      migrate(db);
      new AuthService(db).ensureSeed();
      const service = new SopService(db);
      const own = <T>(fn: () => T) =>
        runAsUser({ userId: 1, isAdmin: true }, fn);
      const capability = own(() =>
        service.capabilities.create({
          kind: "mcp",
          id: "bridge-mcp",
          name: "Bridge MCP",
          version: "1",
          serverKey: "bridge-research",
          toolNames: ["research.query"],
        }),
      );
      const template = own(() => service.overview().template);
      const saved = own(() =>
        service.saveDefinition({
          expectedVersion: template.version,
          definition: {
            ...template.draft,
            nodes: template.draft.nodes.map((node, index) => ({
              ...node,
              mcpIds: index === 0 ? [capability.id] : [],
            })),
          },
        }),
      );
      own(() => service.publish({ expectedVersion: saved.version }));
      const binding = own(() =>
        service.createHarnessBinding({ name: "Bridge capabilities" }),
      );
      const started = service.startHarnessExecution(binding.harnessToken, {
        title: "Capability bridge",
        brief: "Frozen requirements",
        idempotencyKey: "bridge-capability-start",
      });
      const execution = service.getExecutionForHarness(
        binding.harnessToken,
        started.runId,
      );
      const report = {
        runId: started.runId,
        expectedVersion: execution.run.version,
        nodeId: execution.node!.id,
        environmentId: "bridge-env",
        results: execution.capabilityRequirements!.map((item) => ({
          ...item,
          status: "unavailable",
          reason: "Required tool is not configured",
        })),
      };
      const unavailable = bridge(home, join(directory, "unused-legacy"), {
        command: "check-capabilities",
        token: binding.harnessToken,
        submission: report,
      });
      expect(unavailable.status, unavailable.stderr + unavailable.stdout).toBe(
        0,
      );
      const waiting = own(() => service.getRun(started.runId));
      expect(waiting.steps[0]).toMatchObject({
        status: "waiting_external",
        revision: 0,
        submissions: [],
      });
      const grant = own(() => service.grant(started.runId));
      const { runId: _runId, ...legacyReport } = report;
      const available = bridge(home, join(directory, "unused-legacy"), {
        command: "check-capabilities",
        token: grant.executionToken,
        submission: {
          ...legacyReport,
          expectedVersion: waiting.version,
          results: report.results.map((item) => ({
            ...item,
            status: "available",
            reason: "Tool is now configured",
          })),
        },
      });
      expect(available.status, available.stderr + available.stdout).toBe(0);
      const checked = own(() => service.getRun(started.runId));
      expect(checked.capabilityChecks).toHaveLength(2);
      expect(checked.steps[0].status).toBe("working");
      for (const secret of [binding.harnessToken, grant.executionToken])
        expect(
          unavailable.stdout +
            unavailable.stderr +
            available.stdout +
            available.stderr,
        ).not.toContain(secret);
    } finally {
      db.close();
    }
  });
});
