import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createServiceContainer,
  type ServiceContainer,
} from "../src/services/container.js";
import { runAsUser } from "../src/db/scope.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";

describe.skipIf(!mysqlTestEnabled)(
  "MySQL literal search and nullable directories",
  () => {
    vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
    let services: ServiceContainer | undefined;
    let root: string | undefined;
    afterEach(async () => {
      await services?.close();
      if (root) rmSync(root, { recursive: true, force: true });
    });

    it("searches percent, underscore and escape characters literally across content domains", async () => {
      root = mkdtempSync(join(tmpdir(), "superpm-mysql-dialect-"));
      services = await createServiceContainer({
        database: await createMysqlTestDatabase(),
        databasePath: join(root, "unused.sqlite"),
        workspacePath: join(root, "workspace"),
      });
      const { user } = await services.auth.login("admin", "admin123");
      const s = services;
      await runAsUser({ userId: user.id, isAdmin: true }, async () => {
        const literal = "%_!";
        const note = await s.notes.create({
          title: "便签" + literal,
          content: "便签内容" + literal,
        });
        await s.notes.create({ title: "便签普通", content: "不匹配" });
        expect(
          (await s.notes.query({ q: literal })).items.map((item) => item.id),
        ).toEqual([note.id]);
        expect(
          (await s.notes.search({ q: literal })).items.map((item) => item.id),
        ).toEqual([note.id]);
        const meeting = await s.meetings.create({
          title: "会议" + literal,
          type: "weekly",
          meetingTime: "2026-11-21T10:00:00+08:00",
          contentHtml: "<p>" + literal + "</p>",
          requirementIds: [],
        });
        await s.meetings.create({
          title: "普通会议",
          type: "weekly",
          meetingTime: "2026-11-21T10:00:00+08:00",
          contentHtml: "<p>不匹配</p>",
          requirementIds: [],
        });
        expect(
          (await s.meetings.list({ q: literal })).map((item) => item.id),
        ).toEqual([meeting.id]);
        expect(
          (await s.meetings.query({ q: literal })).items.map((item) => item.id),
        ).toEqual([meeting.id]);
        expect(
          (await s.meetings.search({ q: literal })).items.map(
            (item) => item.id,
          ),
        ).toEqual([meeting.id]);
        const project = await s.projects.create({ name: "搜索项目" });
        const document = await s.projectDocuments.create(project.project.id, {
          kind: "decision",
          title: "决策" + literal,
          content: "内容" + literal,
        });
        await s.projectDocuments.create(project.project.id, {
          kind: "decision",
          title: "普通决策",
          content: "不匹配",
        });
        expect(
          (
            await s.projectDocuments.list(project.project.id, { q: literal })
          ).items.map((item) => item.id),
        ).toEqual([document.id]);
        const { requirement } = await s.requirements.createWithWorkspace({
          name: "目录需求",
          proposedAt: "2026-11-21",
        });
        const originalFolderIds = (
          await s.artifacts.listNodes(requirement.id, null)
        ).folders
          .map((item) => item.id)
          .sort((left, right) => left - right);
        const folder = await s.artifacts.createFolder(requirement.id, {
          parentId: null,
          name: "目录" + literal,
        });
        const file = await s.artifacts.createFile(requirement.id, {
          parentId: folder.id,
          name: "文件" + literal + ".md",
          initialContent: "正文",
        });
        expect(
          (await s.artifacts.listNodes(requirement.id, null)).folders
            .map((item) => item.id)
            .sort((left, right) => left - right),
        ).toEqual(
          [...originalFolderIds, folder.id].sort((left, right) => left - right),
        );
        expect(
          (await s.artifacts.listNodes(requirement.id, folder.id)).files.map(
            (item) => item.id,
          ),
        ).toEqual([file.id]);
        await expect(
          s.artifacts.createFile(requirement.id, {
            parentId: folder.id,
            name: file.name,
          }),
        ).rejects.toMatchObject({ code: "CONFLICT" });
        const found = await s.artifacts.listNodes(
          requirement.id,
          null,
          literal,
        );
        expect(found.files.map((item) => item.id)).toEqual([file.id]);
        expect(found.folders.map((item) => item.id)).toEqual([folder.id]);
        const nested = await s.artifacts.createFolder(requirement.id, {
          parentId: folder.id,
          name: "子目录",
        });
        await s.artifacts.createFile(requirement.id, {
          parentId: nested.id,
          name: "更深文件.md",
        });
        await s.artifacts.deleteNode(folder.id, true);
        expect(
          (await s.artifacts.listNodes(requirement.id, null)).folders
            .map((item) => item.id)
            .sort((left, right) => left - right),
        ).toEqual(originalFolderIds);
      });
    });
  },
);
