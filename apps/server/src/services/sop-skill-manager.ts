import type Database from "better-sqlite3";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { readdirSync, renameSync, rmSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { projectRoot } from "../config/index.js";
import {
  skillHarnesses,
  deploymentSchema,
  confirmDeploymentSchema,
  type SkillHarness,
  type LocalSkill,
  type SkillVersion,
  type SkillTarget,
  type SopSkill,
  type DeploymentPreview,
} from "@superpm/shared";
import {
  checkDirectory,
  statIfPresent,
  readPackage,
  materialize,
} from "./skill-packages.js";
import { getSopSkills } from "./sop-skills.js";
import { DomainError } from "./domain-error.js";
import type { SopCapabilityService } from "./sop-capabilities.js";

const folders: Record<SkillHarness, string> = {
  Codex: ".agents",
  Qoder: ".qoder",
  "Claude Code": ".claude",
  dsh: ".dsh",
  WorkBuddy: ".workbuddy",
};
const key = (path: string) =>
  process.platform === "win32" ? path.toLowerCase() : path;
const hash = (data: unknown) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
const conflict = () =>
  new DomainError("PREVIEW_CONFLICT", "目标或版本已变化，请重新预览", 409);
export interface SkillRoots {
  home?: string;
  project?: string;
}
export class SopSkillManagerService {
  constructor(
    private db: Database.Database,
    private caps: SopCapabilityService,
    private roots: SkillRoots = {},
  ) {}
  private root(h: SkillHarness) {
    return join(this.roots.home ?? homedir(), folders[h], "skills");
  }
  versions(id: string) {
    return this.db
      .prepare(
        "SELECT version,digest,created_at AS createdAt FROM sop_skill_versions WHERE user_id=? AND skill_id=? ORDER BY rowid DESC",
      )
      .all(this.caps.owner(), id) as SkillVersion[];
  }
  private version(id: string, digest: string) {
    const row = this.db
      .prepare(
        "SELECT content_json FROM sop_skill_versions WHERE user_id=? AND skill_id=? AND digest=?",
      )
      .get(this.caps.owner(), id, digest) as
      { content_json: string } | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "找不到完整版本", 404);
    return JSON.parse(row.content_json) as SopSkill;
  }
  scan(extra: string[] = []) {
    const owner = this.caps.owner();
    const registered = new Map<
      string,
      { id: string; digest: string; revision: number }
    >();
    for (const row of this.db
      .prepare(
        "SELECT id,digest,revision,json_extract(content_json,'$.originalDirectory') AS original,json_extract(content_json,'$.sourceDirectory') AS source FROM sop_capabilities WHERE user_id=? AND kind='skill'",
      )
      .all(owner) as {
      id: string;
      digest: string;
      revision: number;
      original: string;
      source: string;
    }[]) {
      if (row.original || row.source)
        registered.set(key(row.original || row.source), row);
    }
    const usedIds = new Set(getSopSkills().map((s) => s.id));
    for (const row of this.db
      .prepare("SELECT id FROM sop_capabilities WHERE user_id=?")
      .all(owner) as { id: string }[])
      usedIds.add(row.id);
    const managed = this.db.prepare(
      "SELECT 1 FROM sop_skill_deployments WHERE directory=?",
    );
    const results: LocalSkill[] = [];
    const seen = new Set<string>();
    const error = (directory: string, e: unknown) =>
      results.push({
        directory,
        id: "",
        name: directory,
        description: "",
        status: "error",
        error: e instanceof DomainError ? e.message : "无法读取目录",
      });
    const defaults = [
      ...skillHarnesses.map((h) => this.root(h)),
      join(this.roots.home ?? homedir(), ".codex", "skills"),
      join(this.roots.project ?? projectRoot, ".agents", "skills"),
    ];
    for (const root of [...defaults, ...extra]) {
      try {
        checkDirectory(root);
        if (!statIfPresent(root) && !extra.includes(root)) continue;
        for (const name of readdirSync(root)) {
          const directory = resolve(root, name);
          if (seen.has(key(directory))) continue;
          seen.add(key(directory));
          // Managed copies are outputs, never offer them as new sources.
          if (managed.get(key(directory))) continue;
          try {
            const stat = statIfPresent(directory);
            if (stat?.isSymbolicLink())
              throw new DomainError("INVALID_PACKAGE", "已跳过链接");
            if (
              !stat?.isDirectory() ||
              !statIfPresent(join(directory, "SKILL.md"))
            )
              continue;
            this.caps.assertSource(directory);
            const pkg = readPackage(directory);
            const old = registered.get(key(pkg.directory));
            const header =
              /^---\r?\n([\s\S]*?)\r?\n---/.exec(pkg.instructions)?.[1] ?? "";
            const field = (k: string) =>
              new RegExp("^" + k + ":[ \\t]*(.+)$", "m")
                .exec(header)?.[1]
                ?.trim()
                .replace(/^["']|["']$/g, "");
            const base = /^[a-zA-Z0-9][\w.-]{0,99}$/.test(name)
              ? name
              : "skill-" + hash(directory).slice(0, 12);
            let id = old?.id ?? base;
            if (!old && usedIds.has(id))
              id = base.slice(0, 86) + "-" + hash(key(directory)).slice(0, 12);
            usedIds.add(id);
            results.push({
              directory: pkg.directory,
              id,
              name: field("name") || name,
              description: field("description") || "",
              status: !old
                ? "new"
                : old.digest === pkg.digest
                  ? "registered"
                  : "changed",
              digest: pkg.digest,
              revision: old?.revision,
              fileCount: pkg.fileCount,
              totalBytes: pkg.totalBytes,
            });
          } catch (e) {
            error(directory, e);
          }
        }
      } catch (e) {
        error(root, e);
      }
    }
    return results;
  }
  private inspect(directory: string, user: number, id: string, digest: string) {
    const row = this.db
      .prepare(
        "SELECT digest FROM sop_skill_deployments WHERE directory=? AND user_id=? AND skill_id=?",
      )
      .get(key(directory), user, id) as { digest: string } | undefined;
    try {
      checkDirectory(directory);
      if (!statIfPresent(directory)) {
        if (
          !row &&
          this.db
            .prepare("SELECT 1 FROM sop_skill_deployments WHERE directory=?")
            .get(key(directory))
        )
          return { action: "conflict", reason: "目录已被占用" } as const;
        return { action: "create" } as const;
      }
      if (!row)
        return { action: "conflict", reason: "非当前账号管理的目录" } as const;
      const actual = readPackage(directory, true).digest;
      if (actual !== row.digest)
        return { action: "conflict", reason: "部署后已被外部修改" } as const;
      return {
        action: actual === digest ? "unchanged" : "update",
        actual,
      } as const;
    } catch {
      return {
        action: "conflict",
        reason: "目标不可读、含链接或额外文件",
      } as const;
    }
  }
  preview(input: unknown) {
    const selection = deploymentSchema.parse(input);
    const user = this.caps.owner();
    this.version(selection.id, selection.digest);
    const targets: (SkillTarget & { actual?: string })[] = [];
    for (const h of skillHarnesses) {
      if (!selection.harnesses.includes(h)) continue;
      const slug = selection.id.replace(/:/g, "_").replace(/\.+$/, "_");
      const directory = join(
        this.root(h),
        "superpm-" +
          (slug === selection.id
            ? slug
            : slug + "-" + hash(selection.id).slice(0, 12)),
      );
      const existing = targets.find((t) => key(t.directory) === key(directory));
      if (existing) {
        existing.harnesses.push(h);
        existing.shared = true;
        continue;
      }
      targets.push({
        directory,
        harnesses: [h],
        shared: h === "Codex",
        ...this.inspect(directory, user, selection.id, selection.digest),
      });
    }
    return { targets, digest: hash({ user, selection, targets }) };
  }
  deploy(input: unknown) {
    const { expectedDigest, ...selection } =
      confirmDeploymentSchema.parse(input);
    const user = this.caps.owner();
    const { id, digest } = selection;
    const changes: { directory: string; backup?: string; written: boolean }[] =
      [];
    let result: DeploymentPreview;
    try {
      result = this.db
        .transaction(() => {
          const plan = this.preview(selection);
          if (
            plan.digest !== expectedDigest ||
            plan.targets.some((t) => t.action === "conflict")
          )
            throw conflict();
          const skill = this.version(id, digest);
          for (const t of plan.targets) {
            const directory = t.directory;
            if (this.inspect(directory, user, id, digest).action !== t.action)
              throw conflict();
            if (t.action === "unchanged") continue;
            const change = {
              directory,
              written: false,
              backup: undefined as string | undefined,
            };
            changes.push(change);
            if (t.action === "update") {
              const backup = directory + ".backup-" + randomUUID();
              renameSync(directory, backup);
              change.backup = backup;
              // A different process may have edited or replaced the directory after preview.
              if (readPackage(backup, true).digest !== t.actual)
                throw conflict();
            }
            materialize(directory, skill);
            change.written = true;
            this.db
              .prepare(
                "INSERT INTO sop_skill_deployments(directory,user_id,skill_id,digest) VALUES(?,?,?,?) ON CONFLICT(directory) DO UPDATE SET digest=excluded.digest,deployed_at=CURRENT_TIMESTAMP WHERE user_id=excluded.user_id AND skill_id=excluded.skill_id",
              )
              .run(key(directory), user, id, digest);
          }
          return plan;
        })
        .immediate();
    } catch (e) {
      let failed = false;
      for (const c of changes.reverse()) {
        try {
          if (c.written) {
            if (readPackage(c.directory, true).digest !== digest)
              throw conflict();
            rmSync(c.directory, { recursive: true });
          }
          if (c.backup) {
            if (statIfPresent(c.directory)) throw conflict();
            renameSync(c.backup, c.directory);
          }
        } catch {
          failed = true;
        }
      }
      if (failed)
        throw new DomainError(
          "ROLLBACK_FAILED",
          "回滚未完成，请检查部署目录与备份",
          500,
        );
      throw e;
    }
    for (const c of changes)
      if (c.backup)
        try {
          rmSync(c.backup, { recursive: true });
        } catch {
          /* 保留旧版本，不能在提交后回滚 */
        }
    return result;
  }
}
