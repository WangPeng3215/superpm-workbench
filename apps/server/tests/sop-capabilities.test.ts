import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { migrate } from "../src/db/migrate.js";
import { SCOPED_TABLES } from "../src/db/scope.js";
import { runAsUser } from "../src/db/scope.js";
import { AuthService } from "../src/services/auth.js";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as capabilities from "../src/services/sop-capabilities.js";
import { defaultSopNodes, sopDefinitionDraftSchema } from "@superpm/shared";

describe("private SOP capability migration", () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(":memory:");
    migrate(db);
  });
  afterEach(() => db.close());
  it("creates owner-scoped capabilities and immutable publication snapshots", () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all() as { name: string }[];
    expect(tables.map((row) => row.name)).toContain("sop_capabilities");
    expect(tables.map((row) => row.name)).toContain(
      "sop_workflow_capability_snapshots",
    );
    expect(SCOPED_TABLES.has("sop_capabilities")).toBe(true);
    expect(SCOPED_TABLES.has("sop_workflow_capability_snapshots")).toBe(true);
    const columns = db
      .prepare("PRAGMA table_info(sop_library_templates)")
      .all() as { name: string; dflt_value: string }[];
    expect(
      columns.find((row) => row.name === "format_version")?.dflt_value,
    ).toBe("1");
  });
});

const own = <T>(fn: () => T) => runAsUser({ userId: 1, isAdmin: true }, fn);
const other = <T>(fn: () => T) => runAsUser({ userId: 2, isAdmin: false }, fn);
describe("private SOP capability registry", () => {
  let db: Database.Database;
  let service: InstanceType<typeof capabilities.SopCapabilityService>;
  let directory: string;
  const mcp = () => ({
    id: "research",
    kind: "mcp",
    name: "研究连接",
    description: "提供研究工具",
    version: "1",
    serverKey: "research_server",
    toolNames: ["search"],
  });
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
    service = new capabilities.SopCapabilityService(db);
    directory = mkdtempSync(join(tmpdir(), "sop-capability-"));
    writeFileSync(
      join(directory, "SKILL.md"),
      "# Local Skill\nCheck actual dependencies first.\n",
    );
  });
  afterEach(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  it("keeps account registrations private for administrators and permits account-local IDs", () => {
    const created = own(() => service.create(mcp()));
    expect(created).toMatchObject({
      id: "research",
      revision: 1,
      enabled: true,
      builtin: false,
    });
    expect(
      own(() => service.list()).capabilities.every(
        (item) => item.skill === undefined && item.mcp === undefined,
      ),
    ).toBe(true);
    expect(
      other(() => service.list()).capabilities.some(
        (item) => item.id === "research",
      ),
    ).toBe(false);
    expect(() => other(() => service.get("research"))).toThrow(/不存在/);
    other(() => service.create({ ...mcp(), name: "另一连接" }));
    expect(own(() => service.get("research")).name).toBe("研究连接");
    expect(other(() => service.get("research")).name).toBe("另一连接");
    expect(() => service.list()).toThrow(/登录/);
  });
  it("requires a real active account even for direct or administrator scopes", () => {
    for (const userId of [0, -1, 1.5, 999])
      expect(() =>
        runAsUser({ userId, isAdmin: true }, () => service.list()),
      ).toThrow(/登录/);
    db.prepare("UPDATE users SET status='disabled' WHERE id=1").run();
    expect(() => own(() => service.list())).toThrow(/登录/);
    expect(() => own(() => service.previewSkill(directory))).toThrow(/登录/);
  });
  it("previews only an explicit regular UTF-8 SKILL.md and rereads its digest on save", () => {
    const preview = own(() => service.previewSkill(directory));
    expect(preview).toMatchObject({
      directory,
      instructions: "# Local Skill\nCheck actual dependencies first.\n",
    });
    const input = {
      id: "local",
      kind: "skill",
      name: "本地",
      description: "",
      version: "1",
      directory,
      expectedDigest: preview.digest,
    };
    const result = own(() => service.create(input));
    expect(result.skill).toMatchObject({
      delivery: "managed",
      origin: "local_directory",
      sourceDirectory: directory,
      resources: [],
    });
    writeFileSync(join(directory, "SKILL.md"), "changed");
    expect(() =>
      own(() => service.create({ ...input, id: "changed" })),
    ).toThrow(/重新预览/);
    expect(own(() => service.get("local")).skill?.instructions).toBe(
      preview.instructions,
    );
    const latest = own(() => service.previewSkill(directory));
    const changed = own(() =>
      service.update("local", {
        expectedRevision: 1,
        version: "2",
        directory,
        expectedDigest: latest.digest,
      }),
    );
    expect(changed.skill).toMatchObject({
      instructions: "changed",
      version: "2",
      digest: latest.digest,
    });
    writeFileSync(join(directory, "SKILL.md"), "   \n");
    expect(() => own(() => service.previewSkill(directory))).toThrow(
      /不能为空/,
    );
    expect(() => own(() => service.previewSkill("relative"))).toThrow(
      /绝对目录/,
    );
    writeFileSync(join(directory, "SKILL.md"), Buffer.from([0xff]));
    expect(() => own(() => service.previewSkill(directory))).toThrow(/UTF-8/);
    writeFileSync(join(directory, "SKILL.md"), " ".repeat(512 * 1024 + 1));
    expect(() => own(() => service.previewSkill(directory))).toThrow(/512 KiB/);
    rmSync(join(directory, "SKILL.md"));
    mkdirSync(join(directory, "SKILL.md"));
    expect(() => own(() => service.previewSkill(directory))).toThrow(
      /普通文件/,
    );
  });
  it("rejects symlink entry files without reading their destination", () => {
    const target = join(directory, "target");
    mkdirSync(target);
    writeFileSync(join(target, "SKILL.md"), "private destination");
    rmSync(join(directory, "SKILL.md"));
    symlinkSync(
      target,
      join(directory, "SKILL.md"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(() => own(() => service.previewSkill(directory))).toThrow(
      /符号链接|普通文件/,
    );
  });
  it("checks revisions, immutable kinds and IDs, builtins and disabled catalogs", () => {
    own(() => service.create(mcp()));
    const result = own(() =>
      service.update("research", {
        expectedRevision: 1,
        enabled: false,
        name: "新版",
      }),
    );
    expect(result).toMatchObject({ revision: 2, enabled: false, name: "新版" });
    expect(service.mcpsForOwner(1)).toEqual([]);
    expect(() =>
      own(() =>
        service.update("research", { expectedRevision: 1, enabled: true }),
      ),
    ).toThrow(/已变化/);
    expect(() =>
      own(() =>
        service.update("research", { expectedRevision: 2, kind: "skill" }),
      ),
    ).toThrow();
    expect(() =>
      own(() =>
        service.update("grilling", { expectedRevision: 1, enabled: false }),
      ),
    ).toThrow(/内置/);
    expect(() =>
      own(() => service.create({ ...mcp(), id: "grilling" })),
    ).toThrow(/内置|已存在/);
    expect(() =>
      own(() => service.create({ ...mcp(), id: "bad", command: "run" })),
    ).toThrow();
  });
  it("freezes enabled referenced requirements and preserves history after later updates", () => {
    own(() => service.create(mcp()));
    const definition = {
      name: "flow",
      description: "",
      nodes: [{ ...defaultSopNodes[0], mcpIds: ["research"] }],
    };
    const frozen = service.freezePublication(1, "flow", 1, definition);
    expect(frozen.mcps[0]).toMatchObject({
      name: "研究连接",
      serverKey: "research_server",
    });
    own(() =>
      service.update("research", {
        expectedRevision: 1,
        name: "later",
        enabled: false,
      }),
    );
    expect(service.publicationSnapshot(1, "flow", 1)).toEqual(frozen);
    expect(service.publicationSnapshot(2, "flow", 1)).toBeNull();
    expect(() => service.freezePublication(1, "flow", 2, definition)).toThrow(
      /停用|不存在/,
    );
  });
  it("validates stored publication envelopes before dispatch", () => {
    db.prepare(
      "INSERT INTO sop_workflow_capability_snapshots(user_id,workflow_id,version,snapshot_json,created_at) VALUES (1,'invalid',1,?,?)",
    ).run(
      JSON.stringify({ skills: [], mcps: [{ id: "invalid" }] }),
      new Date().toISOString(),
    );
    expect(() => service.publicationSnapshot(1, "invalid", 1)).toThrow();
  });
  function seedMcps(count: number): string[] {
    const ids = Array.from({ length: count }, (_, index) => "mcp-" + index);
    const insert = db.prepare(
      "INSERT INTO sop_capabilities(user_id,id,kind,name,description,version,revision,enabled,digest,content_json,created_at,updated_at) VALUES (1,?,'mcp',?,'','1',1,1,?,?,?,?)",
    );
    const timestamp = new Date().toISOString();
    db.transaction(() => {
      ids.forEach((id) =>
        insert.run(
          id,
          id,
          "a".repeat(64),
          JSON.stringify({
            id,
            name: id,
            description: "",
            version: "1",
            digest: "a".repeat(64),
            serverKey: id,
            toolNames: ["search"],
          }),
          timestamp,
          timestamp,
        ),
      );
    })();
    return ids;
  }
  it("keeps a 501-MCP draft but blocks its publication before creating a snapshot", () => {
    const mcpIds = seedMcps(501);
    const definition = {
      name: "large draft",
      description: "",
      nodes: [{ ...defaultSopNodes[0], mcpIds }],
    };
    expect(sopDefinitionDraftSchema.safeParse(definition).success).toBe(true);
    expect(() =>
      service.freezePublication(1, "large", 1, definition),
    ).toThrowError(
      expect.objectContaining({
        code: "VALIDATION_ERROR",
        message: expect.stringMatching(/节点.*500/),
      }),
    );
    expect(service.publicationSnapshot(1, "large", 1)).toBeNull();
  });
  it("allows 500 external requirements per node without counting builtin Skills", () => {
    const mcpIds = seedMcps(500);
    const definition = {
      name: "bounded",
      description: "",
      nodes: [
        { ...defaultSopNodes[0], mcpIds },
        { ...defaultSopNodes[0], id: "second", mcpIds },
      ],
    };
    expect(
      service.freezePublication(1, "bounded", 1, definition).mcps,
    ).toHaveLength(500);
  });
  it("counts local Skills together with MCP requirements at publication", () => {
    const mcpIds = seedMcps(500);
    const preview = own(() => service.previewSkill(directory));
    own(() =>
      service.create({
        id: "local-limit",
        kind: "skill",
        name: "Local",
        version: "1",
        directory,
        expectedDigest: preview.digest,
      }),
    );
    const definition = {
      name: "mixed",
      description: "",
      nodes: [
        {
          ...defaultSopNodes[0],
          skillIds: ["grilling", "local-limit"],
          mcpIds,
        },
      ],
    };
    expect(() =>
      service.freezePublication(1, "mixed", 1, definition),
    ).toThrowError(
      expect.objectContaining({
        code: "VALIDATION_ERROR",
        message: expect.stringMatching(/500/),
      }),
    );
    definition.nodes[0].mcpIds = mcpIds.slice(0, 499);
    const snapshot = service.freezePublication(1, "mixed", 1, definition);
    expect(snapshot.mcps).toHaveLength(499);
    expect(snapshot.skills).toHaveLength(2);
  });
});
