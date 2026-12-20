import {
  readPackage,
  materialize,
  statIfPresent,
  checkDirectory,
} from "./skill-packages.js";
import { resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type Database from "better-sqlite3";
import {
  SOP_SKILL_MAX_BYTES,
  SOP_CAPABILITY_MAX_REQUIREMENTS,
  sopCapabilityCreateSchema,
  sopCapabilityIdSchema,
  sopCapabilityUpdateSchema,
  sopSkillPreviewInputSchema,
  sopSkillSnapshotSchema,
  sopMcpSchema,
  type SopCapability,
  type SopCapabilitySnapshot,
  type SopDefinitionInput,
  type SopMcp,
  type SopSkill,
  type SopSkillPreview,
} from "@superpm/shared";
import { currentUserScope } from "../db/scope.js";
import { DomainError } from "./domain-error.js";
import { getSopSkills, sopSkillDigest } from "./sop-skills.js";

interface CapabilityRow {
  id: string;
  kind: "skill" | "mcp";
  name: string;
  description: string;
  version: string;
  revision: number;
  enabled: number;
  digest: string;
  content_json: string;
  created_at: string;
  updated_at: string;
}
const columns =
  "id,kind,name,description,version,revision,enabled,digest,content_json,created_at,updated_at";
const invalid = (message: string): never => {
  throw new DomainError("VALIDATION_ERROR", message);
};
const conflict = (): never => {
  throw new DomainError("VERSION_CONFLICT", "能力已变化，请刷新后重试", 409);
};
const mcpDigest = (mcp: Pick<SopMcp, "serverKey" | "toolNames">) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        serverKey: mcp.serverKey,
        toolNames: [...mcp.toolNames].sort(),
      }),
    )
    .digest("hex");

/** Explicit account predicates also keep administrator registrations private. */
export class SopCapabilityService {
  constructor(
    private readonly db: Database.Database,
    private readonly workspace?: string,
  ) {}
  assertSource(directory: string, recursive = true) {
    if (!this.workspace) return;
    const vault = resolve(this.workspace, "skill-versions").toLowerCase();
    const source = resolve(directory).toLowerCase();
    if (
      source === vault ||
      source.startsWith(vault + sep) ||
      (recursive &&
        vault.startsWith(source.endsWith(sep) ? source : source + sep))
    )
      invalid("来源不能包含版本库或位于版本库内");
  }
  private capture(directory: string, full = false) {
    this.assertSource(directory, full);
    if (full) {
      if (!this.workspace) invalid("未配置版本库");
      return readPackage(directory);
    }
    return this.readSkill(directory);
  }

  list(): { capabilities: SopCapability[] } {
    return {
      capabilities: this.forOwner(this.owner()).map(
        ({ skill: _skill, mcp: _mcp, ...summary }) => summary,
      ),
    };
  }
  get(id: string): SopCapability {
    return this.getForOwner(this.owner(), id);
  }

  previewSkill(directory: string, full = false): SopSkillPreview {
    this.owner();
    const preview = this.capture(directory, full);
    return {
      directory: preview.directory,
      digest: preview.digest,
      instructions: preview.instructions,
      ...("fileCount" in preview
        ? { fileCount: preview.fileCount, totalBytes: preview.totalBytes }
        : {}),
    };
  }

  create(input: unknown): SopCapability {
    const userId = this.owner();
    const parsed = sopCapabilityCreateSchema.parse(input);
    return this.db
      .transaction(() => {
        if (getSopSkills().some((skill) => skill.id === parsed.id))
          invalid("内置能力标识不能覆盖");
        if (this.row(userId, parsed.id)) invalid("能力标识已存在");
        let content: SopSkill | SopMcp;
        if (parsed.kind === "skill") {
          const preview = this.capture(parsed.directory, parsed.capturePackage);
          if (preview.digest !== parsed.expectedDigest)
            throw new DomainError(
              "PREVIEW_CONFLICT",
              "Skill 文件已变化，请重新预览",
              409,
            );
          content = this.localSkill(parsed, preview);
        } else {
          content = {
            id: parsed.id,
            name: parsed.name,
            description: parsed.description,
            version: parsed.version,
            serverKey: parsed.serverKey,
            toolNames: parsed.toolNames,
            digest: mcpDigest(parsed),
          };
        }
        const timestamp = new Date().toISOString();
        this.db
          .prepare(
            "INSERT INTO sop_capabilities(user_id,id,kind,name,description,version,revision,enabled,digest,content_json,created_at,updated_at) VALUES (?,?,?,?,?,?,1,?,?,?,?,?)",
          )
          .run(
            userId,
            parsed.id,
            parsed.kind,
            parsed.name,
            parsed.description,
            parsed.version,
            Number(parsed.enabled),
            content.digest,
            JSON.stringify(content),
            timestamp,
            timestamp,
          );
        return this.getForOwner(userId, parsed.id);
      })
      .immediate();
  }

  update(id: string, input: unknown): SopCapability {
    const userId = this.owner();
    const parsed = sopCapabilityUpdateSchema.parse(input);
    return this.db
      .transaction(() => {
        const previous = this.getForOwner(userId, id);
        if (previous.builtin) invalid("内置能力为只读");
        if (previous.revision !== parsed.expectedRevision) conflict();
        const metadata = {
          id,
          name: parsed.name ?? previous.name,
          description: parsed.description ?? previous.description,
          version: parsed.version ?? previous.version,
        };
        let content: SopSkill | SopMcp;
        if (previous.kind === "skill") {
          if (parsed.serverKey !== undefined || parsed.toolNames !== undefined)
            invalid("Skill 不能设置 MCP 连接要求");
          if (parsed.directory !== undefined) {
            const preview = this.capture(
              parsed.directory,
              parsed.capturePackage,
            );
            if (preview.digest !== parsed.expectedDigest)
              throw new DomainError(
                "PREVIEW_CONFLICT",
                "Skill 文件已变化，请重新预览",
                409,
              );
            content = this.localSkill(metadata, preview);
          } else content = { ...previous.skill!, ...metadata };
        } else {
          if (parsed.directory !== undefined)
            invalid("MCP 不能设置 Skill 目录");
          const requirements = {
            serverKey: parsed.serverKey ?? previous.mcp!.serverKey,
            toolNames: parsed.toolNames ?? previous.mcp!.toolNames,
          };
          content = {
            ...metadata,
            ...requirements,
            digest: mcpDigest(requirements),
          };
        }
        const result = this.db
          .prepare(
            "UPDATE sop_capabilities SET name=?,description=?,version=?,enabled=?,digest=?,content_json=?,revision=revision+1,updated_at=? WHERE user_id=? AND id=? AND revision=?",
          )
          .run(
            metadata.name,
            metadata.description,
            metadata.version,
            Number(parsed.enabled ?? previous.enabled),
            content.digest,
            JSON.stringify(content),
            new Date().toISOString(),
            userId,
            id,
            parsed.expectedRevision,
          );
        if (result.changes !== 1) conflict();
        return this.getForOwner(userId, id);
      })
      .immediate();
  }

  skillsForOwner(userId: number): SopSkill[] {
    return this.forOwner(userId)
      .filter((item) => item.enabled && item.kind === "skill")
      .map((item) => item.skill!);
  }
  mcpsForOwner(userId: number): SopMcp[] {
    return this.forOwner(userId)
      .filter((item) => item.enabled && item.kind === "mcp")
      .map((item) => item.mcp!);
  }

  freezePublication(
    userId: number,
    workflowId: string,
    version: number,
    definition: SopDefinitionInput,
  ): SopCapabilitySnapshot {
    const skillIds = new Set(definition.nodes.flatMap((node) => node.skillIds));
    const mcpIds = new Set(
      definition.nodes.flatMap((node) => node.mcpIds ?? []),
    );
    const skills = this.skillsForOwner(userId);
    const mcps = this.mcpsForOwner(userId);
    for (const id of skillIds)
      if (!skills.some((skill) => skill.id === id))
        invalid(`Skill「${id}」不存在或已停用`);
    for (const id of mcpIds)
      if (!mcps.some((mcp) => mcp.id === id))
        invalid(`MCP「${id}」不存在或已停用`);
    const localSkillIds = new Set(
      skills
        .filter((skill) => skill.origin === "local_directory")
        .map((skill) => skill.id),
    );
    for (const node of definition.nodes) {
      const requirementCount =
        node.skillIds.filter((id) => localSkillIds.has(id)).length +
        (node.mcpIds?.length ?? 0);
      if (requirementCount > SOP_CAPABILITY_MAX_REQUIREMENTS)
        invalid(
          "节点「" +
            (node.name || node.id) +
            "」的本地 Skill 与 MCP 能力要求合计不能超过 " +
            SOP_CAPABILITY_MAX_REQUIREMENTS +
            " 项",
        );
    }
    const snapshot = {
      skills: skills.filter((skill) => skillIds.has(skill.id)),
      mcps: mcps.filter((mcp) => mcpIds.has(mcp.id)),
    };
    this.db
      .prepare(
        "INSERT INTO sop_workflow_capability_snapshots(user_id,workflow_id,version,snapshot_json,created_at) VALUES (?,?,?,?,?)",
      )
      .run(
        userId,
        workflowId,
        version,
        JSON.stringify(snapshot),
        new Date().toISOString(),
      );
    return snapshot;
  }
  publicationSnapshot(
    userId: number,
    workflowId: string,
    version: number,
  ): SopCapabilitySnapshot | null {
    const row = this.db
      .prepare(
        "SELECT snapshot_json FROM sop_workflow_capability_snapshots WHERE user_id=? AND workflow_id=? AND version=?",
      )
      .get(userId, workflowId, version) as
      { snapshot_json: string } | undefined;
    if (!row) return null;
    const snapshot = JSON.parse(row.snapshot_json) as SopCapabilitySnapshot;
    return {
      skills: snapshot.skills.map((skill) =>
        sopSkillSnapshotSchema.parse(skill),
      ),
      mcps: snapshot.mcps.map((mcp) => sopMcpSchema.parse(mcp)),
    };
  }

  private readSkill(input: string): SopSkillPreview {
    const { directory } = sopSkillPreviewInputSchema.parse({
      directory: input,
    });
    if (!isAbsolute(directory)) invalid("请提供 Skill 的绝对目录");
    let fd: number | undefined;
    try {
      const resolved = realpathSync(directory);
      this.assertSource(resolved, false);
      if (!lstatSync(resolved).isDirectory()) invalid("Skill 来源必须是目录");
      const file = join(resolved, "SKILL.md");
      const stat = lstatSync(file);
      if (stat.isSymbolicLink() || !stat.isFile())
        invalid("SKILL.md 必须是非符号链接的普通文件");
      const distance = relative(resolved, realpathSync(file));
      if (distance !== "SKILL.md") invalid("Skill 入口必须位于指定目录");
      if (stat.size > SOP_SKILL_MAX_BYTES) invalid("SKILL.md 不能超过 512 KiB");
      fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const opened = fstatSync(fd);
      if (
        !opened.isFile() ||
        opened.dev !== stat.dev ||
        opened.ino !== stat.ino
      )
        invalid("SKILL.md 已变化，请重新预览");
      if (opened.size > SOP_SKILL_MAX_BYTES)
        invalid("SKILL.md 不能超过 512 KiB");
      const bytes = readFileSync(fd);
      if (bytes.length > SOP_SKILL_MAX_BYTES)
        invalid("SKILL.md 不能超过 512 KiB");
      let instructions: string;
      try {
        instructions = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        invalid("SKILL.md 必须是有效 UTF-8 文本");
      }
      if (!instructions!.trim()) invalid("SKILL.md 正文不能为空");
      return {
        directory: resolved,
        instructions: instructions!,
        digest: sopSkillDigest({ instructions: instructions!, resources: [] }),
      };
    } catch (error) {
      if (error instanceof DomainError) throw error;
      return invalid("无法读取指定目录中的 SKILL.md 普通文件");
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  private localSkill(
    metadata: Pick<SopSkill, "id" | "name" | "version">,
    preview: SopSkillPreview | ReturnType<typeof readPackage>,
  ): SopSkill {
    if ("resources" in preview) {
      const user = this.owner();
      const path = join(
        this.workspace!,
        "skill-versions",
        String(user),
        createHash("sha256").update(metadata.id).digest("hex"),
        preview.digest,
      );
      checkDirectory(path);
      if (!statIfPresent(path)) materialize(path, preview);
      else if (readPackage(path, true).digest !== preview.digest)
        invalid("版本库内容已被修改");
      const skill: SopSkill = {
        id: metadata.id,
        name: metadata.name,
        version: metadata.version,
        digest: preview.digest,
        packageDigest: preview.digest,
        source: "本地完整快照",
        instructions: preview.instructions,
        resources: preview.resources,
        delivery: "managed",
        origin: "local_directory",
        originalDirectory: preview.directory,
        sourceDirectory: path,
      };
      this.db
        .prepare(
          "INSERT INTO sop_skill_versions(user_id,skill_id,digest,version,content_json) VALUES(?,?,?,?,?) ON CONFLICT(user_id,skill_id,digest) DO NOTHING",
        )
        .run(
          user,
          metadata.id,
          skill.digest,
          skill.version,
          JSON.stringify(skill),
        );
      return skill;
    }
    return {
      id: metadata.id,
      name: metadata.name,
      version: metadata.version,
      digest: preview.digest,
      source: "用户登记的本地 Skill",
      instructions: preview.instructions,
      resources: [],
      delivery: "managed",
      origin: "local_directory",
      sourceDirectory: preview.directory,
    };
  }
  private row(userId: number, id: string): CapabilityRow | undefined {
    return this.db
      .prepare(
        `SELECT ${columns} FROM sop_capabilities WHERE user_id=? AND id=?`,
      )
      .get(userId, id) as CapabilityRow | undefined;
  }
  private forOwner(userId: number): SopCapability[] {
    const builtins: SopCapability[] = getSopSkills().map((skill) => ({
      id: skill.id,
      kind: "skill",
      name: skill.name,
      description: skill.source,
      version: skill.version,
      revision: 1,
      enabled: true,
      builtin: true,
      digest: skill.digest,
      skill,
    }));
    const rows = this.db
      .prepare(
        `SELECT ${columns} FROM sop_capabilities WHERE user_id=? ORDER BY updated_at DESC,id`,
      )
      .all(userId) as CapabilityRow[];
    return [...builtins, ...rows.map((row) => this.fromRow(row))];
  }
  private getForOwner(userId: number, id: string): SopCapability {
    sopCapabilityIdSchema.parse(id);
    const builtin = getSopSkills().find((skill) => skill.id === id);
    if (builtin)
      return {
        id,
        kind: "skill",
        name: builtin.name,
        description: builtin.source,
        version: builtin.version,
        revision: 1,
        enabled: true,
        builtin: true,
        digest: builtin.digest,
        skill: builtin,
      };
    const row = this.row(userId, id);
    if (!row) throw new DomainError("NOT_FOUND", "能力不存在", 404);
    return this.fromRow(row);
  }
  private fromRow(row: CapabilityRow): SopCapability {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      description: row.description,
      version: row.version,
      revision: row.revision,
      enabled: Boolean(row.enabled),
      builtin: false,
      digest: row.digest,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.kind === "skill"
        ? { skill: JSON.parse(row.content_json) as SopSkill }
        : { mcp: JSON.parse(row.content_json) as SopMcp }),
    };
  }
  owner(): number {
    const scope = currentUserScope();
    if (
      !scope ||
      !Number.isSafeInteger(scope.userId) ||
      scope.userId <= 0 ||
      !this.db
        .prepare("SELECT id FROM users WHERE id=? AND status='active'")
        .get(scope.userId)
    )
      throw new DomainError("UNAUTHORIZED", "请先登录再管理能力", 401);
    return scope.userId;
  }
}
