import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
  getSopMissingSkills,
  getSopMissingMcps,
  sopConfigFileSchema,
  sopLibraryCreateSchema,
  sopLibraryUpdateSchema,
  sopLibraryVersionSchema,
  sopWorkflowIdSchema,
  type SopConfigFile,
  type SopConfigPreview,
  type SopLibraryTemplate,
  type SopLibraryTemplateSummary,
  type SopWorkflowDetail,
} from "@superpm/shared";
import { currentUserScope } from "../db/scope.js";
import { DomainError } from "./domain-error.js";
import type { SopService } from "./sop.js";

interface LibrarySummaryRow {
  id: string;
  kind: SopConfigFile["kind"];
  name: string;
  description: string;
  version: number;
  created_at: string;
  updated_at: string;
}
interface LibraryRow extends LibrarySummaryRow {
  content_json: string;
  format_version: number;
}
const summaryColumns = "id,kind,name,description,version,created_at,updated_at";
const columns = `${summaryColumns},content_json,format_version`;

/** The library has the same strict private ownership as SOP management, including admins. */
export class SopLibraryService {
  constructor(
    private readonly db: Database.Database,
    private readonly sop: SopService,
  ) {}

  list(): { templates: SopLibraryTemplateSummary[] } {
    const userId = this.owner();
    const rows = this.db
      .prepare(
        `SELECT ${summaryColumns} FROM sop_library_templates WHERE user_id=? ORDER BY updated_at DESC,id`,
      )
      .all(userId) as LibrarySummaryRow[];
    return { templates: rows.map((row) => this.summary(row)) };
  }

  get(id: string): SopLibraryTemplate {
    return this.forOwner(this.owner(), id);
  }

  create(input: unknown): SopLibraryTemplate {
    const userId = this.owner();
    const parsed = sopLibraryCreateSchema.parse(input);
    const id = randomUUID();
    const timestamp = new Date().toISOString();
    return this.db
      .transaction(() => {
        this.db
          .prepare(
            "INSERT INTO sop_library_templates(id,user_id,kind,name,description,version,content_json,created_at,updated_at,format_version) VALUES (?,?,?,?,?,1,?,?,?,?)",
          )
          .run(
            id,
            userId,
            parsed.config.kind,
            parsed.name,
            parsed.description,
            JSON.stringify(parsed.config.content),
            timestamp,
            timestamp,
            parsed.config.formatVersion,
          );
        return this.forOwner(userId, id);
      })
      .immediate();
  }

  update(id: string, input: unknown): SopLibraryTemplate {
    const userId = this.owner();
    const parsed = sopLibraryUpdateSchema.parse(input);
    return this.db
      .transaction(() => {
        const previous = this.forOwner(userId, id);
        this.version(previous.version, parsed.expectedVersion);
        if (parsed.config && parsed.config.kind !== previous.kind)
          throw new DomainError("VALIDATION_ERROR", "模板类型不能更改");
        const result = this.db
          .prepare(
            "UPDATE sop_library_templates SET name=?,description=?,content_json=?,format_version=?,version=version+1,updated_at=? WHERE user_id=? AND id=? AND version=?",
          )
          .run(
            parsed.name ?? previous.name,
            parsed.description ?? previous.description,
            JSON.stringify((parsed.config ?? previous.config).content),
            (parsed.config ?? previous.config).formatVersion,
            new Date().toISOString(),
            userId,
            id,
            parsed.expectedVersion,
          );
        if (result.changes !== 1) this.conflict();
        return this.forOwner(userId, id);
      })
      .immediate();
  }

  delete(id: string, input: unknown): void {
    const userId = this.owner();
    const parsed = sopLibraryVersionSchema.parse(input);
    this.db
      .transaction(() => {
        this.version(this.forOwner(userId, id).version, parsed.expectedVersion);
        const result = this.db
          .prepare(
            "DELETE FROM sop_library_templates WHERE user_id=? AND id=? AND version=?",
          )
          .run(userId, id, parsed.expectedVersion);
        if (result.changes !== 1) this.conflict();
      })
      .immediate();
  }

  apply(id: string, input: unknown): SopConfigPreview {
    const userId = this.owner();
    const parsed = sopLibraryVersionSchema.parse(input);
    return this.db.transaction(() => {
      const template = this.forOwner(userId, id);
      this.version(template.version, parsed.expectedVersion);
      return this.previewConfig(template.config);
    })();
  }

  createWorkflow(id: string, input: unknown): SopWorkflowDetail {
    const userId = this.owner();
    const parsed = sopLibraryVersionSchema.parse(input);
    return this.db
      .transaction(() => {
        const template = this.forOwner(userId, id);
        this.version(template.version, parsed.expectedVersion);
        return this.sop.createWorkflowFromConfig(template.config);
      })
      .immediate();
  }

  export(id: string): SopConfigFile {
    return this.forOwner(this.owner(), id).config;
  }

  preview(input: unknown): SopConfigPreview {
    this.owner();
    return this.previewConfig(sopConfigFileSchema.parse(input));
  }

  import(input: unknown): SopWorkflowDetail {
    this.owner();
    return this.sop.createWorkflowFromConfig(input);
  }

  exportConfig(input: unknown): SopConfigFile {
    this.owner();
    return sopConfigFileSchema.parse(input);
  }

  private previewConfig(config: SopConfigFile): SopConfigPreview {
    const userId = this.owner();
    return {
      config,
      missingSkills: getSopMissingSkills(
        config,
        this.sop.capabilities.skillsForOwner(userId).map((skill) => skill.id),
      ),
      ...(config.formatVersion === 2
        ? {
            missingMcps: getSopMissingMcps(
              config,
              this.sop.capabilities.mcpsForOwner(userId).map((mcp) => mcp.id),
            ),
          }
        : {}),
    };
  }

  private summary(row: LibrarySummaryRow): SopLibraryTemplateSummary {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      description: row.description,
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private forOwner(userId: number, id: string): SopLibraryTemplate {
    sopWorkflowIdSchema.parse(id);
    const row = this.db
      .prepare(
        `SELECT ${columns} FROM sop_library_templates WHERE user_id=? AND id=?`,
      )
      .get(userId, id) as LibraryRow | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "模板不存在", 404);
    const config = sopConfigFileSchema.parse({
      format: "superpm.sop-config",
      formatVersion: row.format_version,
      kind: row.kind,
      content: JSON.parse(row.content_json),
    });
    return { ...this.summary(row), config };
  }

  private owner(): number {
    const scope = currentUserScope();
    if (!scope || !Number.isSafeInteger(scope.userId) || scope.userId <= 0)
      throw new DomainError("UNAUTHORIZED", "请先登录", 401);
    if (
      !this.db
        .prepare("SELECT id FROM users WHERE id=? AND status='active'")
        .get(scope.userId)
    )
      throw new DomainError("UNAUTHORIZED", "请先登录", 401);
    return scope.userId;
  }

  private version(actual: number, expected: number): void {
    if (actual !== expected) this.conflict();
  }
  private conflict(): never {
    throw new DomainError(
      "VERSION_CONFLICT",
      "模板已在其他位置更新，请重新载入后重试",
      409,
    );
  }
}
