import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { acquireRuntimeLease } from "../src/db/maintenance.js";
import { createScopedDatabase, runAsUser } from "../src/db/scope.js";
import { RequirementService } from "../src/services/requirements.js";
import { ProjectService } from "../src/services/projects.js";
import { DailyTaskService } from "../src/services/daily-tasks.js";
import { NoteService } from "../src/services/notes.js";
import {
  createServerBackup,
  restoreServerBackup,
} from "../src/services/server-backups.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";

describe.skipIf(!mysqlTestEnabled)("offline server backup and restore", () => {
  it("round-trips every logical table and business file while excluding personal prototypes", async () => {
    const root = await mkdtemp(join(tmpdir(), "superpm-server-backup-"));
    const source = await createMysqlTestDatabase();
    const target = await createMysqlTestDatabase();
    const workspace = join(root, "workspace");
    const destination = join(root, "restored");
    const backup = join(root, "backup");
    try {
      await mkdir(join(workspace, "business"), { recursive: true });
      await mkdir(join(workspace, "prototype-workbench"));
      await mkdir(destination);
      await writeFile(join(workspace, "business", "证据.txt"), "保留证据 🐬");
      await writeFile(
        join(workspace, "prototype-workbench", "private.txt"),
        "personal prototype",
      );
      const now = new Date().toISOString();
      await source
        .prepare(
          "INSERT INTO users(id,username,display_name,password_hash,password_salt,version,auth_version,created_at,updated_at) VALUES (17,'fixture','备份用户','hash','salt',9,3,?,?)",
        )
        .run(now, now);
      await source
        .prepare(
          "INSERT INTO notes(id,title,content,user_id,created_at,updated_at) VALUES (31,'中文标题','line one',17,?,?)",
        )
        .run(now, now);
      await source
        .prepare("UPDATE app_sequences SET value=73 WHERE name='requirements'")
        .run();
      await source
        .prepare("UPDATE app_sequences SET value=1 WHERE name='projects'")
        .run();
      await source
        .prepare(
          "INSERT INTO requirements(id,requirement_no,name,type,priority,description,status,current_stage,proposed_at,created_at,updated_at,user_id,version) VALUES (35,'REQ-0073','备份需求 🐬','feature','P2','保留需求正文','not_started','analysis','2026-11-21',?,?,17,9)",
        )
        .run(now, now);
      await source
        .prepare(
          "INSERT INTO projects(id,project_no,name,owner_user_id,product_owner_user_id,created_by,created_at,updated_at) VALUES (21,'PRJ-0001','Project',17,17,17,?,?)",
        )
        .run(now, now);
      await source
        .prepare(
          "INSERT INTO project_members(project_id,user_id,joined_at) VALUES (21,17,?)",
        )
        .run(now);
      await source
        .prepare(
          "INSERT INTO project_member_roles(project_id,user_id,role) VALUES (21,17,'owner'),(21,17,'product_owner')",
        )
        .run();
      await source
        .prepare(
          "INSERT INTO deliveries(id,project_id,name,created_by,created_at,updated_at) VALUES (22,21,'Delivery',17,?,?)",
        )
        .run(now, now);
      await source
        .prepare(
          "UPDATE deliveries SET acceptance_owner_user_id=NULL WHERE id=22",
        )
        .run();
      await source
        .prepare(
          "INSERT INTO delivery_scope_versions(id,delivery_id,scope_version,confirmed_by,confirmed_at) VALUES (44,22,1,17,?)",
        )
        .run(now);
      await source
        .prepare(
          "INSERT INTO delivery_acceptance_rounds(id,delivery_id,scope_version_id,round_no,delivery_version,status,submitted_by,submitted_at) VALUES (45,22,44,1,1,'pending',17,?)",
        )
        .run(now);
      const snapshot = Buffer.from([0, 1, 255, 128, 10, 0]);
      await source
        .prepare(
          "INSERT INTO delivery_acceptance_evidence(id,round_id,kind,source_kind,label,content,snapshot_content,immutable,content_hash,created_by,created_at) VALUES (46,45,'text','manual','Evidence','snapshot',?,1,?,17,?)",
        )
        .run(
          snapshot,
          createHash("sha256").update(snapshot).digest("hex"),
          now,
        );
      await source
        .prepare(
          "UPDATE delivery_acceptance_rounds SET status='superseded',completed_by=17,completed_at=? WHERE id=45",
        )
        .run(now);
      const manifest = await createServerBackup({
        db: source,
        workspacePath: workspace,
        backupDir: backup,
        version: "test",
        offline: true,
      });
      expect(manifest.files.map((file) => file.path)).toEqual([
        "business/证据.txt",
      ]);
      expect(
        manifest.database.tables.find((table) => table.name === "notes")?.rows,
      ).toBe(1);
      const result = await restoreServerBackup({
        db: target,
        backupDir: backup,
        targetWorkspacePath: destination,
        expectedDatabase: target.databaseName,
        offline: true,
      });
      expect(result.database).toBe(target.databaseName);
      expect(
        await target.prepare("SELECT id,user_id,title FROM notes").get(),
      ).toEqual({ id: 31, user_id: 17, title: "中文标题" });
      expect(
        await target
          .prepare("SELECT version,auth_version FROM users WHERE id=17")
          .get(),
      ).toEqual({ version: 9, auth_version: 3 });
      expect(
        await target
          .prepare("SELECT value FROM app_sequences WHERE name='requirements'")
          .get(),
      ).toEqual({ value: 73 });
      expect(
        await target
          .prepare(
            "SELECT acceptance_owner_user_id FROM deliveries WHERE id=22",
          )
          .get(),
      ).toEqual({ acceptance_owner_user_id: null });
      expect(
        await target
          .prepare("SELECT status FROM delivery_acceptance_rounds WHERE id=45")
          .get(),
      ).toEqual({ status: "superseded" });
      expect(
        (
          await target
            .prepare(
              "SELECT snapshot_content FROM delivery_acceptance_evidence WHERE id=46",
            )
            .get<{ snapshot_content: Buffer }>()
        )?.snapshot_content,
      ).toEqual(snapshot);
      expect(
        await readFile(join(destination, "business", "证据.txt"), "utf8"),
      ).toBe("保留证据 🐬");
      expect(await readdir(destination)).toEqual(["business"]);
      expect(
        await readFile(
          join(workspace, "prototype-workbench", "private.txt"),
          "utf8",
        ),
      ).toBe("personal prototype");
      await runAsUser({ userId: 17, isAdmin: false }, async () => {
        const requirements = new RequirementService(target);
        const projects = new ProjectService(target);
        const scoped = createScopedDatabase(target);
        const notes = new NoteService(scoped, new DailyTaskService(scoped));
        expect(await requirements.get(35)).toMatchObject({
          id: 35,
          requirementNo: "REQ-0073",
          userId: 17,
          version: 9,
          description: "保留需求正文",
        });
        expect(await notes.get(31)).toMatchObject({
          id: 31,
          title: "中文标题",
          content: "line one",
        });
        expect((await projects.get(21)).project.projectNo).toBe("PRJ-0001");
        const created = await requirements.create({
          name: "恢复后继续创建",
          proposedAt: "2026-11-21",
        });
        expect(created).toMatchObject({
          requirementNo: "REQ-0074",
          userId: 17,
        });
        expect(created.id).toBeGreaterThan(35);
        const createdProject = await projects.create({ name: "恢复后新项目" });
        expect(createdProject.project.projectNo).toBe("PRJ-0002");
        expect(createdProject.project.id).toBeGreaterThan(21);
      });
      await expect(
        restoreServerBackup({
          db: target,
          backupDir: backup,
          targetWorkspacePath: destination,
          expectedDatabase: target.databaseName,
          offline: true,
        }),
      ).rejects.toThrow(/empty|空/);
    } finally {
      await source.close();
      await target.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 60000);
  it("refuses maintenance while a runtime is active and rejects damaged backup before writing", async () => {
    const root = await mkdtemp(
      join(tmpdir(), "superpm-server-backup-invalid-"),
    );
    const source = await createMysqlTestDatabase();
    const target = await createMysqlTestDatabase();
    const workspace = join(root, "workspace");
    const destination = join(root, "restored");
    const backup = join(root, "backup");
    let release: undefined | (() => Promise<void>);
    try {
      await mkdir(workspace);
      await mkdir(destination);
      await writeFile(join(workspace, "evidence.txt"), "original");
      release = await acquireRuntimeLease(source);
      await expect(
        createServerBackup({
          db: source,
          workspacePath: workspace,
          backupDir: backup,
          version: "test",
          offline: true,
        }),
      ).rejects.toThrow(/停止/);
      await release();
      release = undefined;
      await createServerBackup({
        db: source,
        workspacePath: workspace,
        backupDir: backup,
        version: "test",
        offline: true,
      });
      await writeFile(join(backup, "files", "evidence.txt"), "changed");
      await expect(
        restoreServerBackup({
          db: target,
          backupDir: backup,
          targetWorkspacePath: destination,
          expectedDatabase: target.databaseName,
          offline: true,
        }),
      ).rejects.toThrow(/hash|checksum/i);
      expect(
        await target.prepare("SELECT COUNT(*) AS n FROM users").get(),
      ).toEqual({ n: 0 });
      expect(await readdir(destination)).toEqual([]);
    } finally {
      await release?.();
      await source.close();
      await target.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 60000);
  it("rejects relationally invalid snapshots with every imported table rolled back", async () => {
    const root = await mkdtemp(
      join(tmpdir(), "superpm-server-backup-rollback-"),
    );
    const source = await createMysqlTestDatabase();
    const target = await createMysqlTestDatabase();
    const workspace = join(root, "workspace");
    const destination = join(root, "restored");
    const backup = join(root, "backup");
    try {
      await mkdir(workspace);
      await mkdir(destination);
      const now = new Date().toISOString();
      await source
        .prepare(
          "INSERT INTO app_meta(`key`,value) VALUES ('rollback_marker','preserve nothing on failure')",
        )
        .run();
      await source
        .prepare(
          "INSERT INTO users(id,username,display_name,password_hash,password_salt,created_at,updated_at) VALUES (17,'fixture','User','hash','salt',?,?)",
        )
        .run(now, now);
      await source
        .prepare(
          "INSERT INTO projects(project_no,name,owner_user_id,product_owner_user_id,created_by,created_at,updated_at) VALUES ('PRJ-0001','Project',17,17,17,?,?)",
        )
        .run(now, now);
      const manifest = await createServerBackup({
        db: source,
        workspacePath: workspace,
        backupDir: backup,
        version: "test",
        offline: true,
      });
      const users = manifest.database.tables.find(
        (table) => table.name === "users",
      )!;
      await writeFile(join(backup, ...users.file.split("/")), "");
      users.rows = 0;
      users.bytes = 0;
      users.sha256 = createHash("sha256").digest("hex");
      await writeFile(join(backup, "manifest.json"), JSON.stringify(manifest));
      await expect(
        restoreServerBackup({
          db: target,
          backupDir: backup,
          targetWorkspacePath: destination,
          expectedDatabase: target.databaseName,
          offline: true,
        }),
      ).rejects.toThrow(/relation failed validation/);
      expect(
        await target.prepare("SELECT COUNT(*) AS n FROM app_meta").get(),
      ).toEqual({ n: 0 });
      expect(
        await target.prepare("SELECT COUNT(*) AS n FROM projects").get(),
      ).toEqual({ n: 0 });
      expect(
        await target
          .prepare(
            "SELECT @@FOREIGN_KEY_CHECKS AS enabled,@superpm_importing AS importing",
          )
          .get(),
      ).toEqual({ enabled: 1, importing: 0 });
      expect(await readdir(destination)).toEqual([]);
    } finally {
      await source.close();
      await target.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 60000);
});
