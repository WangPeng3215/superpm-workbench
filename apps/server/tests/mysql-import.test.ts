import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { projectRoot } from "../src/config/index.js";
import { importSqlite } from "../src/db/import-sqlite.js";
import { createScopedDatabase, runAsUser } from "../src/db/scope.js";
import { RequirementService } from "../src/services/requirements.js";
import { ProjectService } from "../src/services/projects.js";
import { DailyTaskService } from "../src/services/daily-tasks.js";
import { NoteService } from "../src/services/notes.js";
import { ArtifactService } from "../src/services/artifacts.js";
import { RequirementFileService } from "../src/services/requirement-files.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";

describe.skipIf(!mysqlTestEnabled)("one-time SQLite import", () => {
  it.each([27, 28])(
    "imports optimization status schema %i without changing source data",
    async (sourceVersion) => {
      const root = mkdtempSync(join(tmpdir(), "superpm-import-status-"));
      const migrations = join(root, "migrations");
      mkdirSync(migrations);
      const originalMigrations = join(projectRoot, "apps/server/drizzle");
      for (const file of readdirSync(originalMigrations)) {
        const version = Number(/^(\d+)_.*\.sql$/.exec(file)?.[1]);
        if (version <= sourceVersion)
          copyFileSync(join(originalMigrations, file), join(migrations, file));
      }
      const sourcePath = join(root, "source.sqlite");
      const source = new Database(sourcePath);
      migrate(source, migrations);
      expect(
        source
          .prepare("SELECT MAX(version) AS version FROM schema_migrations")
          .get(),
      ).toEqual({ version: sourceVersion });
      const createdAt = "2026-01-02T03:04:05.000Z";
      const updatedAt = "2026-02-03T04:05:06.000Z";
      source
        .prepare(
          "INSERT INTO users(id,username,display_name,password_hash,password_salt,created_at,updated_at) VALUES (17,'legacy','旧用户','hash','salt',?,?)",
        )
        .run(createdAt, updatedAt);
      source
        .prepare(
          "INSERT INTO requirements(id,requirement_no,name,type,priority,description,status,current_stage,proposed_at,created_at,updated_at,user_id) VALUES (35,'REQ-0042','关联需求','feature','P2','正文','not_started','analysis',?,?,?,17)",
        )
        .run(createdAt, createdAt, updatedAt);
      const statuses =
        sourceVersion === 27
          ? ["pending", "evaluating", "converted", "rejected", "postponed"]
          : ["pending", "rejected", "in_progress", "completed", "postponed"];
      const expectedRows = statuses.map((status, index) => ({
        id: 80 + index,
        name: `优化点 ${index} 🐬`,
        module: "需求管理",
        description: `第一段\n第二段 ${index}`,
        description_html: `<p>第一段</p><p>第二段 <strong>${index}</strong></p>`,
        remark: `备注 ${index}`,
        status: ["evaluating", "converted"].includes(status)
          ? "in_progress"
          : status,
        requirement_id: index === 2 ? 35 : null,
        created_at: createdAt,
        updated_at: updatedAt,
        user_id: 17,
      }));
      for (const [index, row] of expectedRows.entries())
        source
          .prepare(
            "INSERT INTO optimization_points(id,name,module,description,description_html,remark,status,requirement_id,created_at,updated_at,user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          )
          .run(
            row.id,
            row.name,
            row.module,
            row.description,
            row.description_html,
            row.remark,
            statuses[index],
            row.requirement_id,
            row.created_at,
            row.updated_at,
            row.user_id,
          );
      source.close();
      const before = readFileSync(sourcePath);
      const beforeFiles = readdirSync(root).sort();
      const db = await createMysqlTestDatabase();
      try {
        const report = await importSqlite({ sourcePath, target: db });
        expect(report.legacySchemaVersion).toBe(sourceVersion);
        expect(report.tables.optimization_points.rows).toBe(statuses.length);
        expect(
          await db
            .prepare(
              "SELECT id,name,module,description,description_html,remark,status,requirement_id,created_at,updated_at,user_id FROM optimization_points ORDER BY id",
            )
            .all(),
        ).toEqual(expectedRows);
        expect(readFileSync(sourcePath)).toEqual(before);
        expect(readdirSync(root).sort()).toEqual(beforeFiles);
      } finally {
        await db.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("preserves IDs, ownership, Unicode and source bytes and rejects a second import", async () => {
    const root = mkdtempSync(join(tmpdir(), "superpm-import-test-"));
    const sourcePath = join(root, "source.sqlite");
    const source = new Database(sourcePath);
    migrate(source);
    const now = new Date().toISOString();
    const directoryName = "REQ-0041 项目关联需求";
    const directoryPath = `requirements/${directoryName}`;
    const artifactPath = "研究资料/迁移验收.md";
    const filePath = `${directoryPath}/${artifactPath}`;
    const fileContent = "# 迁移验收\n中文与 emoji 🐬\n保留路径、作者及版本。\n";
    const fileSha256 = createHash("sha256").update(fileContent).digest("hex");
    const eventPayload = {
      requirementId: 36,
      fromUserId: 17,
      reason: "导入前已明确共享的需求 🐬",
    };
    source
      .prepare(
        "INSERT INTO users(id,username,display_name,password_hash,password_salt,created_at,updated_at) VALUES (17,'legacy','旧用户','hash','salt',?,?)",
      )
      .run(now, now);
    source
      .prepare(
        "INSERT INTO requirements(id,requirement_no,name,type,priority,description,status,current_stage,proposed_at,created_at,updated_at,user_id,version) VALUES (35,'REQ-0042','中文 🚀','feature','medium','正文','pending','analysis',?,?,?,17,9)",
      )
      .run(now, now, now);
    source
      .prepare(
        "INSERT INTO notes(id,title,content,user_id,created_at,updated_at) VALUES (28,'便签 🐬','保留所有换行与字符',17,?,?)",
      )
      .run(now, now);
    source
      .prepare(
        "INSERT INTO projects(id,project_no,name,owner_user_id,product_owner_user_id,created_by,created_at,updated_at) VALUES (21,'PRJ-0023','旧项目',17,17,17,?,?)",
      )
      .run(now, now);
    source
      .prepare(
        "INSERT INTO project_members(project_id,user_id,joined_at) VALUES (21,17,?)",
      )
      .run(now);
    source
      .prepare(
        "INSERT INTO project_member_roles(project_id,user_id,role) VALUES (21,17,'owner'),(21,17,'product_owner')",
      )
      .run();
    source
      .prepare(
        "INSERT INTO requirements(id,requirement_no,name,type,priority,description,status,current_stage,proposed_at,created_at,updated_at,user_id,project_id,assignee_user_id,developer_user_id,version) VALUES (36,'REQ-0041','项目关联需求','feature','P2','共享正文','not_started','analysis',?,?,?,17,21,17,17,6)",
      )
      .run(now, now, now);
    source
      .prepare(
        "INSERT INTO project_events(id,project_id,action,actor_user_id,actor_name_snapshot,payload,created_at) VALUES (61,21,'requirement_shared',17,'原作者快照',?,?)",
      )
      .run(JSON.stringify(eventPayload), now);
    source
      .prepare(
        "INSERT INTO requirement_directories(requirement_id,user_id,directory_name,relative_path,status,initialized_at,created_at,updated_at) VALUES (36,17,?,?,'completed',?,?,?)",
      )
      .run(directoryName, directoryPath, now, now, now);
    source
      .prepare(
        "INSERT INTO artifact_nodes(id,requirement_id,user_id,parent_id,node_type,name,relative_path,indexed_at,status,version,created_at,updated_at) VALUES (41,36,17,NULL,'folder','研究资料','研究资料',?,'normal',2,?,?)",
      )
      .run(now, now, now);
    source
      .prepare(
        "INSERT INTO artifact_nodes(id,requirement_id,user_id,parent_id,node_type,name,relative_path,extension,mime_type,size_bytes,indexed_at,content_hash,status,version,created_at,updated_at) VALUES (42,36,17,41,'file','迁移验收.md',?,'md','text/markdown',?,?,?,'normal',4,?,?)",
      )
      .run(
        artifactPath,
        Buffer.byteLength(fileContent),
        now,
        fileSha256,
        now,
        now,
      );
    source
      .prepare(
        "INSERT INTO requirement_files(id,requirement_id,user_id,phase,category,name,file_name,relative_path,mime_type,version,created_at,updated_at) VALUES (51,36,17,'analysis','record','迁移验收.md','迁移验收.md',?,'text/markdown',7,?,?)",
      )
      .run(filePath, now, now);
    source.close();
    const before = readFileSync(sourcePath);
    const workspace = join(root, "files");
    mkdirSync(workspace);
    writeFileSync(join(workspace, "证据.txt"), "中文证据 🐬");
    mkdirSync(join(workspace, directoryPath, "研究资料"), { recursive: true });
    writeFileSync(join(workspace, filePath), fileContent);
    const beforeFiles = readdirSync(root).sort();
    const db = await createMysqlTestDatabase();
    try {
      const report = await importSqlite({
        sourcePath,
        target: db,
        sourceWorkspacePath: workspace,
      });
      expect(report.tables.requirements.rows).toBe(2);
      expect(report.tables.project_events.rows).toBe(1);
      expect(report.tables.artifact_nodes.rows).toBe(2);
      expect(report.tables.requirement_files.rows).toBe(1);
      expect(
        await db
          .prepare(
            "SELECT id,user_id,version,name FROM requirements WHERE id=35",
          )
          .get(),
      ).toEqual({ id: 35, user_id: 17, version: 9, name: "中文 🚀" });
      expect(
        await db
          .prepare("SELECT value FROM app_sequences WHERE name='requirements'")
          .get(),
      ).toEqual({ value: 42 });
      expect(
        await db
          .prepare(
            "SELECT auth_version,version,must_change_password FROM users WHERE id=17",
          )
          .get(),
      ).toEqual({ auth_version: 1, version: 1, must_change_password: 0 });
      expect(readFileSync(sourcePath)).toEqual(before);
      expect(readdirSync(root).sort()).toEqual(beforeFiles);
      expect(report.workspace?.files).toEqual(
        expect.arrayContaining([
          {
            path: filePath,
            bytes: Buffer.byteLength(fileContent),
            sha256: fileSha256,
          },
          {
            path: "证据.txt",
            bytes: Buffer.byteLength("中文证据 🐬"),
            sha256: createHash("sha256").update("中文证据 🐬").digest("hex"),
          },
        ]),
      );
      expect(report.workspace?.files).toHaveLength(2);
      expect(
        await db
          .prepare(
            "SELECT id,user_id,project_id,assignee_user_id,developer_user_id,version FROM requirements WHERE id=36",
          )
          .get(),
      ).toEqual({
        id: 36,
        user_id: 17,
        project_id: 21,
        assignee_user_id: 17,
        developer_user_id: 17,
        version: 6,
      });
      expect(
        await db
          .prepare(
            "SELECT id,project_id,actor_user_id,actor_name_snapshot,payload,created_at FROM project_events WHERE id=61",
          )
          .get(),
      ).toEqual({
        id: 61,
        project_id: 21,
        actor_user_id: 17,
        actor_name_snapshot: "原作者快照",
        payload: JSON.stringify(eventPayload),
        created_at: now,
      });
      expect(
        await db
          .prepare(
            "SELECT id,parent_id,relative_path,content_hash,version FROM artifact_nodes WHERE id=42",
          )
          .get(),
      ).toEqual({
        id: 42,
        parent_id: 41,
        relative_path: artifactPath,
        content_hash: fileSha256,
        version: 4,
      });
      await runAsUser({ userId: 17, isAdmin: false }, async () => {
        const requirements = new RequirementService(db);
        const projects = new ProjectService(db);
        const scoped = createScopedDatabase(db);
        const notes = new NoteService(scoped, new DailyTaskService(scoped));
        expect(await requirements.get(35)).toMatchObject({
          id: 35,
          requirementNo: "REQ-0042",
          userId: 17,
          version: 9,
          name: "中文 🚀",
        });
        expect(await notes.get(28)).toMatchObject({
          id: 28,
          title: "便签 🐬",
          content: "保留所有换行与字符",
        });
        expect((await projects.get(21)).project.projectNo).toBe("PRJ-0023");
        expect(await requirements.get(36)).toMatchObject({
          id: 36,
          projectId: 21,
          version: 6,
        });
        expect((await projects.events(21, {})).items).toEqual([
          expect.objectContaining({
            id: 61,
            actorNameSnapshot: "原作者快照",
            payload: eventPayload,
          }),
        ]);
        const artifacts = new ArtifactService(db, workspace, requirements);
        expect(await artifacts.readText(42)).toMatchObject({
          content: fileContent,
          version: fileSha256,
          node: { id: 42, relativePath: artifactPath, version: 4 },
        });
        const files = new RequirementFileService(db, workspace, requirements);
        const listed = await files.list(36, "all", true);
        expect(listed.groups.flatMap((group) => group.files)).toEqual([
          expect.objectContaining({
            id: 51,
            requirementId: 36,
            relativePath: filePath,
            version: 7,
          }),
        ]);
        const created = await requirements.create({
          name: "导入后继续创建",
          proposedAt: "2026-11-21",
        });
        expect(created).toMatchObject({
          requirementNo: "REQ-0043",
          userId: 17,
        });
        expect(created.id).toBeGreaterThan(35);
        const createdProject = await projects.create({ name: "导入后新项目" });
        expect(createdProject.project.projectNo).toBe("PRJ-0024");
        expect(createdProject.project.id).toBeGreaterThan(21);
      });
      expect(readFileSync(sourcePath)).toEqual(before);
      expect(readFileSync(join(workspace, filePath), "utf8")).toBe(fileContent);
      await expect(importSqlite({ sourcePath, target: db })).rejects.toThrow(
        /empty/i,
      );
    } finally {
      await db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("rolls back the whole import if any target row cannot be preserved", async () => {
    const root = mkdtempSync(join(tmpdir(), "superpm-import-failure-"));
    const sourcePath = join(root, "source.sqlite");
    const source = new Database(sourcePath);
    migrate(source);
    const now = new Date().toISOString();
    source
      .prepare(
        "INSERT INTO app_meta(key,value) VALUES ('source_marker','must roll back')",
      )
      .run();
    source
      .prepare(
        "INSERT INTO online_tools(name,url,icon,category,created_at,updated_at) VALUES (?,'https://example.com','','other',?,?)",
      )
      .run("x".repeat(300), now, now);
    source.close();
    const db = await createMysqlTestDatabase();
    try {
      await expect(
        importSqlite({ sourcePath, target: db }),
      ).rejects.toMatchObject({ code: "ER_DATA_TOO_LONG" });
      expect(
        await db.prepare("SELECT COUNT(*) AS n FROM app_meta").get(),
      ).toEqual({ n: 0 });
      expect(
        await db.prepare("SELECT COUNT(*) AS n FROM online_tools").get(),
      ).toEqual({ n: 0 });
      expect(
        await db.prepare("SELECT @@FOREIGN_KEY_CHECKS AS enabled").get(),
      ).toEqual({ enabled: 1 });
    } finally {
      await db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
