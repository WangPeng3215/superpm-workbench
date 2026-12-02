import { describe, openTestDatabase } from "./mysql-legacy-helper.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import type Database from "../src/db/database.js";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runAsUser } from "../src/db/scope.js";
import { RequirementService } from "../src/services/requirements.js";
import { RequirementDirectoryResolver } from "../src/services/requirement-directory.js";
import { ArtifactService } from "../src/services/artifacts.js";
import { RequirementFileService } from "../src/services/requirement-files.js";
import { IssueService } from "../src/services/issues.js";
import { StageWorkspaceService } from "../src/services/stage-workspace.js";

describe("需求资源使用原生连接时的授权边界", () => {
  let db: Database.Database;
  let root: string;
  let workspace: string;
  let requirements: RequirementService;
  let directories: RequirementDirectoryResolver;
  let artifacts: ArtifactService;
  let files: RequirementFileService;
  let issues: IssueService;
  let stages: StageWorkspaceService;
  const as = <T>(userId: number, action: () => T) =>
    runAsUser({ userId, isAdmin: false }, action);
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "superpm-resource-access-"));
    workspace = join(root, "workspace");
    mkdirSync(workspace);
    db = await openTestDatabase(":memory:");

    for (const id of [1, 2, 3, 4, 5])
      await db
        .prepare(
          "INSERT INTO users(id,username,display_name,password_hash,password_salt,created_at,updated_at) VALUES (?,?,?,'x','x','now','now')",
        )
        .run(id, `user${id}`, `User ${id}`);
    directories = new RequirementDirectoryResolver(db, workspace);
    requirements = new RequirementService(db, directories);
    artifacts = new ArtifactService(db, workspace, requirements, directories);
    files = new RequirementFileService(
      db,
      workspace,
      requirements,
      directories,
    );
    issues = new IssueService(db, requirements, workspace, directories);
    stages = new StageWorkspaceService(
      db,
      workspace,
      requirements,
      directories,
    );
  });
  afterEach(async () => {
    await db.close();
    rmSync(root, { recursive: true, force: true });
  });
  function createRequirement(userId = 1) {
    return as(userId, async () => {
      const requirement = await requirements.create({
        name: "资源需求",
        proposedAt: "2026-11-19",
      });
      await directories.initialize(requirement.id);
      return requirement;
    });
  }
  async function share(requirementId: number) {
    await db
      .prepare(
        "INSERT INTO projects(id,project_no,name,owner_user_id,product_owner_user_id,created_by,created_at,updated_at) VALUES (1,'P1','项目',1,1,1,'now','now')",
      )
      .run();
    for (const [id, role] of [
      [1, "owner"],
      [2, "contributor"],
      [3, "viewer"],
      [4, "contributor"],
    ] as const) {
      await db
        .prepare(
          "INSERT INTO project_members(project_id,user_id,joined_at) VALUES (1,?,'now')",
        )
        .run(id);
      await db
        .prepare(
          "INSERT INTO project_member_roles(project_id,user_id,role) VALUES (1,?,?)",
        )
        .run(id, role);
    }
    await db
      .prepare(
        "UPDATE requirements SET project_id=1, assignee_user_id=2 WHERE id=?",
      )
      .run(requirementId);
  }
  const hash = (value: string) =>
    createHash("sha256").update(value).digest("hex");
  it("仅凭节点或链接ID不能读取或改动其他账号的私有资料", async () => {
    const req = await createRequirement();
    const node = await as(1, () =>
      artifacts.createFile(req.id, {
        name: "private.md",
        initialContent: "secret",
      }),
    );
    const link = await as(1, () =>
      artifacts.createLink(req.id, {
        name: "private link",
        url: "https://example.com",
      }),
    );
    const nodePath = await as(1, () =>
      directories.resolveReadOnly(req.id, node.relativePath),
    );
    for (const action of [
      () => artifacts.getNodeDetails(node.id),
      () => artifacts.readText(node.id),
      () => artifacts.raw(node.id),
      () => artifacts.renameNode(node.id, { name: "hijacked.md" }),
      () => artifacts.saveText(node.id, { content: "hijacked", force: true }),
      () => artifacts.setNodeFinal(node.id, { isFinal: true }),
      () => artifacts.deleteNode(node.id, true),
      () => artifacts.updateLink(link.id, { name: "hijacked" }),
      () => artifacts.setLinkFinal(link.id, { isFinal: true }),
      () => artifacts.deleteLink(link.id),
    ])
      await expect(as<unknown>(2, action)).rejects.toThrowError(
        expect.objectContaining({ code: "NOT_FOUND" }),
      );
    expect(readFileSync(nodePath, "utf8")).toBe("secret");
  });
  it("目录映射入口不能泄露或初始化其他账号的私有需求", async () => {
    const req = await createRequirement();
    for (const action of [
      () => directories.row(req.id),
      () => directories.state(req.id),
      () => directories.stateReadOnly(req.id),
      () => directories.ensureMapping(req.id),
      () => directories.initialize(req.id),
      () => directories.repair(req.id),
      () => directories.resolve(req.id, "new-folder", true),
    ])
      await expect(as<unknown>(2, action)).rejects.toThrowError(
        expect.objectContaining({ code: "NOT_FOUND" }),
      );
  });
  it("共享需求的只读成员读取资源不会写索引或补建目录", async () => {
    const req = await createRequirement();
    const node = await as(1, () =>
      artifacts.createFile(req.id, {
        name: "shared.md",
        initialContent: "old",
      }),
    );
    const path = await as(1, () =>
      directories.resolveReadOnly(req.id, node.relativePath),
    );
    await share(req.id);
    writeFileSync(path, "external change");
    const indexState = async () => ({
      nodes: await db.prepare("SELECT * FROM artifact_nodes ORDER BY id").all(),
      links: await db.prepare("SELECT * FROM artifact_links ORDER BY id").all(),
      files: await db
        .prepare("SELECT * FROM requirement_files ORDER BY id")
        .all(),
      directories: await db
        .prepare(
          "SELECT * FROM requirement_directories ORDER BY requirement_id",
        )
        .all(),
      workspaces: await db
        .prepare("SELECT * FROM requirement_workspaces ORDER BY requirement_id")
        .all(),
    });
    const before = await indexState();
    await as(3, async () => {
      expect((await artifacts.readText(node.id)).content).toBe(
        "external change",
      );
      await artifacts.listNodes(req.id, null);
      await artifacts.raw(node.id);
      await files.list(req.id, "analysis", true);
      await directories.state(req.id);
    });
    expect(await indexState()).toEqual(before);
    expect(
      await db.prepare("SELECT COUNT(*) n FROM requirement_files").get(),
    ).toEqual({ n: 0 });
  });
  it("共享写入按编辑、贡献和资料管理能力分别授权", async () => {
    const req = await createRequirement();
    const node = await as(1, () =>
      artifacts.createFile(req.id, {
        name: "shared.md",
        initialContent: "old",
      }),
    );
    const issue = await as(1, () => issues.create(req.id, { title: "问题" }));
    await share(req.id);
    for (const userId of [3, 4]) {
      for (const action of [
        () => artifacts.createFile(req.id, { name: "denied.md" }),
        () =>
          artifacts.saveText(node.id, {
            content: "denied",
            expectedVersion: hash("old"),
          }),
        () => stages.upload(req.id, { data: "eA==", mime: "image/png" }),
      ])
        await expect(as<unknown>(userId, action)).rejects.toThrowError(
          expect.objectContaining({ code: "FORBIDDEN" }),
        );
    }
    await expect(() =>
      as(2, () =>
        artifacts.renameNode(node.id, {
          name: "denied.md",
          expectedVersion: 1,
        }),
      ),
    ).rejects.toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    await expect(() =>
      as(3, () => issues.comment(req.id, issue.id, { content: "denied" })),
    ).rejects.toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    await as(4, () =>
      issues.comment(
        req.id,
        issue.id,
        { content: "allowed" },
        undefined,
        "allow-comment",
      ),
    );
    await as(2, () => artifacts.createFile(req.id, { name: "allowed.md" }));
  });
  it("共享正文写入必须匹配全文hash，force不能绕过", async () => {
    const req = await createRequirement();
    const node = await as(1, () =>
      artifacts.createFile(req.id, {
        name: "shared.md",
        initialContent: "old",
      }),
    );
    await share(req.id);
    await expect(() =>
      as(1, () => artifacts.saveText(node.id, { content: "new", force: true })),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "VERSION_REQUIRED", status: 428 }),
    );
    await expect(() =>
      as(1, () =>
        artifacts.saveText(node.id, {
          content: "new",
          force: true,
          expectedVersion: hash("wrong"),
        }),
      ),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "VERSION_CONFLICT", status: 409 }),
    );
    expect(await as(1, () => artifacts.readText(node.id))).toHaveProperty(
      "version",
      hash("old"),
    );
    await as(1, () =>
      artifacts.saveText(node.id, {
        content: "new",
        expectedVersion: hash("old"),
      }),
    );
    expect((await as(3, () => artifacts.readText(node.id))).content).toBe(
      "new",
    );
  });
  it("共享可变元数据有整数版本且旧版本不产生改动", async () => {
    const req = await createRequirement();
    const node = await as(1, () =>
      artifacts.createFile(req.id, { name: "shared.md" }),
    );
    const file = await as(1, () =>
      files.create(req.id, {
        phase: "analysis",
        category: "record",
        name: "text",
        resourceType: "text",
        textContent: "old",
      }),
    );
    const issue = await as(1, () => issues.create(req.id, { title: "问题" }));
    await share(req.id);
    for (const action of [
      () => artifacts.setNodeFinal(node.id, { isFinal: true }),
      () => files.update(req.id, file.id, { name: "new" }),
      () => issues.update(req.id, issue.id, { title: "new" }),
    ])
      await expect(as<unknown>(1, action)).rejects.toThrowError(
        expect.objectContaining({ code: "VERSION_REQUIRED" }),
      );
    expect(
      await as(1, () =>
        artifacts.setNodeFinal(node.id, { isFinal: true, expectedVersion: 1 }),
      ),
    ).toHaveProperty("version", 2);
    await expect(() =>
      as(1, () =>
        artifacts.setNodeFinal(node.id, { isFinal: false, expectedVersion: 1 }),
      ),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "VERSION_CONFLICT" }),
    );
    expect(
      await as(1, () =>
        files.update(req.id, file.id, { name: "new", expectedVersion: 1 }),
      ),
    ).toHaveProperty("version", 2);
    expect(
      await as(1, () =>
        issues.update(req.id, issue.id, { title: "new", expectedVersion: 1 }),
      ),
    ).toHaveProperty("version", 2);
  });
  it("共享需求记忆使用一致的版本错误码且失败不改正文", async () => {
    const req = await createRequirement();
    await as(1, () => artifacts.ensureMemory(req.id));
    const memory = await as(1, () => artifacts.readMemory(req.id));
    await share(req.id);
    await expect(() =>
      as(1, () =>
        artifacts.updateMemory(req.id, { mode: "replace", content: "new" }),
      ),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "VERSION_REQUIRED", status: 428 }),
    );
    await expect(() =>
      as(1, () =>
        artifacts.updateMemory(req.id, {
          mode: "replace",
          content: "new",
          expectedVersion: hash("stale"),
        }),
      ),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "VERSION_CONFLICT", status: 409 }),
    );
    expect((await as(1, () => artifacts.readMemory(req.id))).content).toBe(
      memory.content,
    );
  });
  it("正文索引保存失败时恢复产出物和旧文件的磁盘正文", async () => {
    const req = await createRequirement();
    const node = await as(1, () =>
      artifacts.createFile(req.id, {
        name: "shared.md",
        initialContent: "old node",
      }),
    );
    const file = await as(1, () =>
      files.create(req.id, {
        phase: "analysis",
        category: "record",
        name: "legacy.md",
        resourceType: "file",
        data: Buffer.from("old file").toString("base64"),
        mime: "text/markdown",
      }),
    );
    await share(req.id);
    await db.exec(
      "CREATE TRIGGER fail_node_update BEFORE UPDATE ON artifact_nodes FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='forced index failure'",
    );
    await expect(() =>
      as(1, () =>
        artifacts.saveText(node.id, {
          content: "new node",
          expectedVersion: hash("old node"),
        }),
      ),
    ).rejects.toThrow();
    expect((await as(3, () => artifacts.readText(node.id))).content).toBe(
      "old node",
    );
    await db.exec(
      "CREATE TRIGGER fail_file_update BEFORE UPDATE ON requirement_files FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='forced index failure'",
    );
    await expect(() =>
      as(1, () =>
        files.saveContent(req.id, file.id, {
          content: "new file",
          expectedVersion: hash("old file"),
        }),
      ),
    ).rejects.toThrow();
    expect((await as(3, () => files.content(req.id, file.id))).content).toBe(
      "old file",
    );
  });
  it("问题正文索引保存失败时恢复磁盘正文", async () => {
    const req = await createRequirement();
    const issue = await as(1, () =>
      issues.create(req.id, { title: "问题", description: "old description" }),
    );
    await share(req.id);
    await db.exec(
      "CREATE TRIGGER fail_issue_update BEFORE UPDATE ON issues FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='forced index failure'",
    );
    await expect(() =>
      as(1, () =>
        issues.saveDescription(req.id, issue.id, {
          content: "new description",
          expectedVersion: hash("old description"),
        }),
      ),
    ).rejects.toThrow();
    expect(
      (await as(3, () => issues.getDescription(req.id, issue.id))).content,
    ).toBe("old description");
  });
  it("共享讨论必须幂等且权限撤销后的重放仍被拒绝", async () => {
    const req = await createRequirement();
    const issue = await as(1, () => issues.create(req.id, { title: "问题" }));
    await share(req.id);
    await expect(() =>
      as(2, () => issues.comment(req.id, issue.id, { content: "讨论" })),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "IDEMPOTENCY_KEY_REQUIRED" }),
    );
    const add = () =>
      issues.comment(
        req.id,
        issue.id,
        { content: "讨论" },
        undefined,
        "comment-replay",
      );
    await as(2, add);
    await as(2, add);
    expect(
      (await as(3, () => issues.detail(req.id, issue.id))).activities.filter(
        (item) => item.activityType === "comment",
      ),
    ).toHaveLength(1);
    await expect(() =>
      as(2, () =>
        issues.comment(
          req.id,
          issue.id,
          { content: "不同" },
          undefined,
          "comment-replay",
        ),
      ),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }),
    );
    await db
      .prepare("UPDATE project_members SET status='removed' WHERE user_id=2")
      .run();
    await expect(() => as(2, add)).rejects.toThrowError(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });
  it("问题活动与关联使用真实操作者且共享历史不能伪造署名", async () => {
    const req = await createRequirement();
    await share(req.id);
    const issue = await as(2, () => issues.create(req.id, { title: "问题" }));
    const node = await as(2, () =>
      artifacts.createFile(req.id, { name: "evidence.md" }),
    );
    await as(2, () =>
      issues.linkAsset(req.id, issue.id, {
        assetId: node.id,
        relationType: "evidence",
      }),
    );
    await as(1, () =>
      issues.update(
        req.id,
        issue.id,
        { status: "processing", solution: "investigate", expectedVersion: 1 },
        { actorType: "ai", actorName: "forged actor" },
      ),
    );
    expect(
      await db
        .prepare(
          "SELECT user_id, actor_name FROM issue_activities WHERE issue_id=? ORDER BY id",
        )
        .all(issue.id),
    ).toEqual([
      { user_id: 2, actor_name: "User 2" },
      { user_id: 1, actor_name: "User 1" },
      { user_id: 1, actor_name: "User 1" },
    ]);
    expect(
      await db
        .prepare("SELECT user_id FROM issue_artifact_links WHERE issue_id=?")
        .get(issue.id),
    ).toEqual({ user_id: 2 });
  });
  it("执行成员只能编辑自己未确认的产物且资源拼接必须同需求", async () => {
    const req = await createRequirement();
    const other = await createRequirement();
    const foreign = await as(1, () =>
      artifacts.createFolder(other.id, { name: "foreign" }),
    );
    const ownerFile = await as(1, () =>
      artifacts.createFile(req.id, { name: "owner.md", initialContent: "old" }),
    );
    await share(req.id);
    await expect(() =>
      as(2, () =>
        artifacts.saveText(ownerFile.id, {
          content: "no",
          expectedVersion: hash("old"),
        }),
      ),
    ).rejects.toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    const own = await as(2, () =>
      artifacts.createFile(req.id, { name: "own.md", initialContent: "old" }),
    );
    await as(2, () =>
      artifacts.saveText(own.id, {
        content: "new",
        expectedVersion: hash("old"),
      }),
    );
    const current = (await as(1, () => artifacts.getNodeDetails(own.id))).node;
    await as(1, () =>
      artifacts.setNodeFinal(own.id, {
        isFinal: true,
        expectedVersion: current.version,
      }),
    );
    await expect(() =>
      as(2, () =>
        artifacts.saveText(own.id, {
          content: "no",
          expectedVersion: hash("new"),
        }),
      ),
    ).rejects.toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    await expect(() =>
      as(1, () =>
        artifacts.moveNode(own.id, {
          targetParentId: foreign.id,
          expectedVersion: current.version + 1,
        }),
      ),
    ).rejects.toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
  });
  it("执行成员不能借旧文件创建接口直接确认最终版或改写他人需求记忆", async () => {
    const req = await createRequirement();
    await as(1, () => artifacts.ensureMemory(req.id));
    const memory = await as(1, () => artifacts.readMemory(req.id));
    await share(req.id);
    await expect(() =>
      as(2, () =>
        files.create(req.id, {
          phase: "analysis",
          category: "record",
          name: "final",
          resourceType: "text",
          textContent: "x",
          isFinal: true,
        }),
      ),
    ).rejects.toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    await expect(() =>
      as(2, () =>
        artifacts.updateMemory(req.id, {
          mode: "replace",
          content: "x",
          expectedVersion: memory.version,
        }),
      ),
    ).rejects.toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
  });
});
