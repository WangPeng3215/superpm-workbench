import Database from "better-sqlite3";
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SCHEMA_VERSION, migrate } from "../src/db/migrate.js";
import { projectRoot } from "../src/config/index.js";

function tableColumns(db: Database.Database, table: string) {
  return (
    db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  ).map((row) => row.name);
}
function appliedVersions(db: Database.Database) {
  return (
    db
      .prepare("SELECT version FROM schema_migrations ORDER BY version")
      .all() as {
      version: number;
    }[]
  ).map((row) => row.version);
}
const migrationsDir = join(projectRoot, "apps/server/drizzle");
const ALL_VERSIONS = Array.from(
  { length: SCHEMA_VERSION },
  (_, index) => index + 1,
);
const LEGACY_FILES = [
  "0001_initial.sql",
  "0002_stage_workspace.sql",
  "0003_requirement_files.sql",
  "0004_file_entry_kinds.sql",
];
// 模拟"已有旧库"：手动执行 0001-0004 并补记 schema_migrations
function seedLegacyDatabase(db: Database.Database) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  for (const file of LEGACY_FILES)
    db.exec(readFileSync(join(migrationsDir, file), "utf8"));
  const mark = db.prepare(
    "INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)",
  );
  for (const version of [1, 2, 3, 4])
    mark.run(version, "2026-01-01T00:00:00.000Z");
}
function insertRequirement(db: Database.Database) {
  db.prepare(
    "INSERT INTO requirements(requirement_no, name, type, priority, description, description_html, status, current_stage, proposed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    "REQ-0001",
    "示例需求",
    "feature",
    "medium",
    "",
    "",
    "draft",
    "analysis",
    "2026-01-01",
    "2026-01-01T00:00:00.000Z",
    "2026-01-01T00:00:00.000Z",
  );
}
function insertLegacyFileRow(
  db: Database.Database,
  kind: string,
  isFinal: number,
) {
  const result = db
    .prepare(
      "INSERT INTO requirement_files(requirement_id, phase, category, name, file_name, kind, link_url, is_final, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      1,
      "analysis",
      "record",
      "示例资源",
      "example.md",
      kind,
      kind === "link" ? "https://example.com" : null,
      isFinal,
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z",
    );
  return Number(result.lastInsertRowid);
}

let workdir: string;
let db: Database.Database;
beforeEach(() => {
  workdir = mkdtempSync(join(tmpdir(), "superpm-migrate-"));
  db = new Database(join(workdir, "test.sqlite"));
});
afterEach(() => {
  db.close();
  rmSync(workdir, { recursive: true, force: true });
});

describe("migrations 0006（用户认证）", () => {
  it("新库初始化：users 与 app_meta 结构完整", () => {
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
    expect(tableColumns(db, "users")).toEqual([
      "id",
      "username",
      "display_name",
      "password_hash",
      "password_salt",
      "created_at",
      "updated_at",
      "status",
      "is_admin",
    ]);
    expect(tableColumns(db, "app_meta")).toEqual(["key", "value"]);
  });
  it("重复迁移与旧库升级均不产生重复结构", () => {
    seedLegacyDatabase(db);
    migrate(db);
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN ('users','app_meta')",
        )
        .get(),
    ).toEqual({ count: 2 });
  });
  it("username 唯一约束生效", () => {
    migrate(db);
    const now = "2026-01-01T00:00:00.000Z";
    const insert = db.prepare(
      "INSERT INTO users(username, display_name, password_hash, password_salt, created_at, updated_at) VALUES ('admin', '管理员', 'h', 's', ?, ?)",
    );
    insert.run(now, now);
    expect(() => insert.run(now, now)).toThrowError(/UNIQUE/i);
  });
});

describe("migrations 0008（问题正文富文本化与关联切换）", () => {
  it("新库：issues 含 description_html 列，issue_artifact_links 联合主键与索引齐备", () => {
    migrate(db);
    expect(tableColumns(db, "issues")).toContain("description_html");
    expect(tableColumns(db, "issue_artifact_links")).toEqual([
      "issue_id",
      "artifact_id",
      "relation_type",
      "created_at",
      "user_id",
    ]);
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND name='issue_artifact_links_artifact_idx'",
        )
        .all() as { name: string }[],
    ).toHaveLength(1);
    // 重复迁移不报错、不重复
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
  });
  it("存量映射：closed→resolved 补解决时间；design→ui、bug→defect→testing", () => {
    // 模拟已应用 0001-0007 的旧库：写入旧枚举数据后再执行迁移
    db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    const mark = db.prepare(
      "INSERT INTO schema_migrations(version, applied_at) VALUES (?, '2026-01-01T00:00:00.000Z')",
    );
    for (const [version, file] of [
      [1, "0001_initial.sql"],
      [2, "0002_stage_workspace.sql"],
      [3, "0003_requirement_files.sql"],
      [4, "0004_file_entry_kinds.sql"],
      [5, "0005_assets_and_issues.sql"],
      [6, "0006_users.sql"],
      [7, "0007_artifacts.sql"],
    ] as const) {
      db.exec(readFileSync(join(migrationsDir, file), "utf8"));
      mark.run(version);
    }
    insertRequirement(db);
    const now = "2026-01-02T00:00:00.000Z";
    const insert = db.prepare(
      "INSERT INTO issues(requirement_id, phase, title, description, issue_type, status, created_at, updated_at) VALUES (1, 'design', ?, '', ?, ?, ?, ?)",
    );
    insert.run("旧设计问题", "design", "closed", now, now);
    insert.run("旧开发问题", "development", "open", now, now);
    insert.run("旧缺陷", "bug", "open", now, now);
    // 迁移：0008 落地并完成存量映射
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
    const rows = db
      .prepare(
        "SELECT title, issue_type, status, resolved_at FROM issues ORDER BY id",
      )
      .all() as {
      title: string;
      issue_type: string;
      status: string;
      resolved_at: string | null;
    }[];
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      issue_type: "ui",
      status: "resolved",
      resolved_at: now,
    });
    // open 状态随后被 0009 映射为 pending
    expect(rows[1]).toMatchObject({
      issue_type: "development",
      status: "pending",
    });
    expect(rows[2]).toMatchObject({ issue_type: "testing", status: "pending" });
    // 新列默认空串
    expect(
      (
        db.prepare("SELECT description_html FROM issues").all() as {
          description_html: string;
        }[]
      ).every((row) => row.description_html === ""),
    ).toBe(true);
  });
});

describe("migrations 0005（资产与问题管理）", () => {
  it("新库初始化：全部版本可执行且结构完整", () => {
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
    expect(tableColumns(db, "requirement_files")).toEqual(
      expect.arrayContaining([
        "resource_type",
        "storage_type",
        "relative_path",
        "text_content",
        "mime_type",
        "description",
        "status",
        "is_deleted",
      ]),
    );
    expect(tableColumns(db, "issues")).toEqual(
      expect.arrayContaining([
        "requirement_id",
        "stage",
        "issue_key",
        "title",
        "status",
        "description_html",
        "solution",
        "resolved_at",
        "closed_at",
        "is_deleted",
      ]),
    );
    expect(tableColumns(db, "issue_activities")).toEqual(
      expect.arrayContaining([
        "issue_id",
        "activity_type",
        "old_status",
        "new_status",
      ]),
    );
    expect(tableColumns(db, "issue_assets")).toEqual([
      "issue_id",
      "asset_id",
      "relation_type",
      "created_at",
      "user_id",
    ]);
    expect(tableColumns(db, "issue_artifact_links")).toEqual([
      "issue_id",
      "artifact_id",
      "relation_type",
      "created_at",
      "user_id",
    ]);
  });
  it("旧库升级：kind/is_final 正确映射为 resource_type/storage_type/status", () => {
    seedLegacyDatabase(db);
    insertRequirement(db);
    const fileRow = insertLegacyFileRow(db, "file", 1);
    const linkRow = insertLegacyFileRow(db, "link", 0);
    expect(appliedVersions(db)).toEqual([1, 2, 3, 4]);
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
    const rows = db
      .prepare(
        "SELECT id, resource_type, storage_type, status FROM requirement_files ORDER BY id",
      )
      .all() as {
      id: number;
      resource_type: string;
      storage_type: string;
      status: string;
    }[];
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === fileRow)).toMatchObject({
      resource_type: "file",
      storage_type: "local",
      status: "final",
    });
    expect(rows.find((row) => row.id === linkRow)).toMatchObject({
      resource_type: "link",
      storage_type: "external",
      status: "draft",
    });
  });
  it("旧库升级后建立的关联在重复迁移时保持完整", () => {
    seedLegacyDatabase(db);
    insertRequirement(db);
    const fileRow = insertLegacyFileRow(db, "file", 1);
    const linkRow = insertLegacyFileRow(db, "link", 0);
    migrate(db);
    // 升级完成后建立 issue + asset 关联（issues/issue_assets 为 0005 新表，旧库不可能已有）
    const now = "2026-01-02T00:00:00.000Z";
    const issue = db
      .prepare(
        "INSERT INTO issues(requirement_id, stage, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(1, "design", "关联保持示例", now, now);
    const issueId = Number(issue.lastInsertRowid);
    db.prepare(
      "INSERT INTO issue_assets(issue_id, asset_id, relation_type, created_at) VALUES (?, ?, 'evidence', ?)",
    ).run(issueId, fileRow, now);
    // 重复执行迁移：数据行数与关联均不丢失、不重复
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM requirement_files").get(),
    ).toEqual({ count: 2 });
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM issue_assets").get(),
    ).toEqual({ count: 1 });
    // 关联外键两侧记录仍可 JOIN 命中，旧行映射不受重复迁移影响
    const joined = db
      .prepare(
        "SELECT i.title, f.resource_type, f.status FROM issue_assets ia JOIN issues i ON i.id=ia.issue_id JOIN requirement_files f ON f.id=ia.asset_id",
      )
      .get() as {
      title: string;
      resource_type: string;
      status: string;
    };
    expect(joined).toEqual({
      title: "关联保持示例",
      resource_type: "file",
      status: "final",
    });
    expect(linkRow).toBeGreaterThan(0);
  });
  it("重复执行迁移不产生重复结构与记录", () => {
    migrate(db);
    const snapshot = tableColumns(db, "requirement_files");
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
    expect(tableColumns(db, "requirement_files")).toEqual(snapshot);
  });
  it("新索引与联合主键约束生效", () => {
    migrate(db);
    const indexes = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "assets_scope_idx",
        "issues_scope_idx",
        "activities_issue_idx",
        "issue_assets_asset_idx",
      ]),
    );
    insertRequirement(db);
    const issue = db
      .prepare(
        "INSERT INTO issues(requirement_id, stage, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        1,
        "design",
        "示例问题",
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z",
      );
    const issueId = Number(issue.lastInsertRowid);
    const asset = db
      .prepare(
        "INSERT INTO requirement_files(requirement_id, phase, category, name, file_name, resource_type, storage_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'file', 'local', 'draft', ?, ?)",
      )
      .run(
        1,
        "design",
        "uiAssets",
        "截图",
        "x.png",
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z",
      );
    const assetId = Number(asset.lastInsertRowid);
    const link = db.prepare(
      "INSERT INTO issue_assets(issue_id, asset_id, relation_type, created_at) VALUES (?, ?, 'evidence', ?)",
    );
    link.run(issueId, assetId, "2026-01-01T00:00:00.000Z");
    // 同一问题与产出物的重复关联被联合主键拒绝
    expect(() =>
      link.run(issueId, assetId, "2026-01-01T00:00:00.000Z"),
    ).toThrowError(/UNIQUE/i);
  });
  it("外键约束生效：非法引用被拒绝", () => {
    migrate(db);
    expect(() =>
      db
        .prepare(
          "INSERT INTO issues(requirement_id, stage, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(
          999,
          "design",
          "悬空问题",
          "2026-01-01T00:00:00.000Z",
          "2026-01-01T00:00:00.000Z",
        ),
    ).toThrowError(/FOREIGN KEY/i);
  });
  it("迁移失败明确报告且已完成部分可恢复", () => {
    // 注入临时迁移目录：0001 可执行，0002 非法 SQL
    const badDir = join(workdir, "drizzle");
    mkdirSync(badDir);
    writeFileSync(
      join(badDir, "0001_ok.sql"),
      "CREATE TABLE sample (id INTEGER PRIMARY KEY);",
    );
    writeFileSync(join(badDir, "0002_bad.sql"), "THIS IS NOT SQL;");
    expect(() => migrate(db, badDir)).toThrowError();
    // 0001 已提交；0002 回滚且未记录版本
    expect(appliedVersions(db)).toEqual([1]);
    const sample = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='sample'",
      )
      .all();
    expect(sample).toHaveLength(1);
    // 修复后可从断点继续
    writeFileSync(
      join(badDir, "0002_bad.sql"),
      "CREATE TABLE sample2 (id INTEGER PRIMARY KEY);",
    );
    migrate(db, badDir);
    expect(appliedVersions(db)).toEqual([1, 2]);
  });
  it("SCHEMA_VERSION 与已应用迁移数一致", () => {
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
  });
});

describe("migrations 0009（问题枚举整备与正文 md 落盘）", () => {
  // 模拟已应用 0001-0008 的旧库
  function seedThrough0008(db: Database.Database) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    const mark = db.prepare(
      "INSERT INTO schema_migrations(version, applied_at) VALUES (?, '2026-01-01T00:00:00.000Z')",
    );
    const files = [
      "0001_initial.sql",
      "0002_stage_workspace.sql",
      "0003_requirement_files.sql",
      "0004_file_entry_kinds.sql",
      "0005_assets_and_issues.sql",
      "0006_users.sql",
      "0007_artifacts.sql",
      "0008_issues_md_and_artifact_links.sql",
    ];
    for (const [index, file] of files.entries()) {
      db.exec(readFileSync(join(migrationsDir, file), "utf8"));
      mark.run(index + 1);
    }
  }
  function insertLegacyIssue(
    db: Database.Database,
    fields: {
      title: string;
      description: string;
      descriptionHtml?: string;
      issueType?: string | null;
      status: string;
      isDeleted?: number;
    },
  ) {
    const result = db
      .prepare(
        "INSERT INTO issues(requirement_id, phase, title, description, description_html, issue_type, status, created_at, updated_at, is_deleted) VALUES (1, 'design', ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        fields.title,
        fields.description,
        fields.descriptionHtml ?? "",
        fields.issueType ?? null,
        fields.status,
        "2026-01-02T00:00:00.000Z",
        "2026-01-02T00:00:00.000Z",
        fields.isDeleted ?? 0,
      );
    return Number(result.lastInsertRowid);
  }

  it("存量映射：分类 testing/requirement/other 经 0009/0011 收敛，状态 open/in_progress/closed→pending/processing/resolved", () => {
    seedThrough0008(db);
    insertRequirement(db);
    insertLegacyIssue(db, {
      title: "旧测试问题",
      description: "纯文本",
      issueType: "testing",
      status: "open",
    });
    insertLegacyIssue(db, {
      title: "旧需求问题",
      description: "",
      issueType: "requirement",
      status: "in_progress",
    });
    insertLegacyIssue(db, {
      title: "旧其他问题",
      description: "",
      issueType: "other",
      status: "closed",
    });
    insertLegacyIssue(db, {
      title: "取值不变",
      description: "",
      issueType: "ui",
      status: "resolved",
    });
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
    const rows = db
      .prepare("SELECT issue_type, status, resolved_at FROM issues ORDER BY id")
      .all() as {
      issue_type: string | null;
      status: string;
      resolved_at: string | null;
    }[];
    expect(rows).toHaveLength(4);
    // testing→defect（0009）→testing（0011），最终与当前枚举一致
    expect(rows[0]).toMatchObject({ issue_type: "testing", status: "pending" });
    expect(rows[1]).toMatchObject({
      issue_type: "other",
      status: "processing",
    });
    // closed→resolved：解决时间以更新时间兜底；0011 对已解决行保留解决时间
    expect(rows[2]).toMatchObject({
      issue_type: "other",
      status: "resolved",
      resolved_at: "2026-01-02T00:00:00.000Z",
    });
    expect(rows[3]).toMatchObject({ issue_type: "ui", status: "resolved" });
  });
  it("正文引导：md 文件生成且优先取 description_html，软删行与已存在文件不受影响", () => {
    seedThrough0008(db);
    insertRequirement(db);
    insertLegacyIssue(db, {
      title: "富文本问题",
      description: "纯文本正文",
      descriptionHtml: "<p>富文本正文</p>",
      issueType: "ui",
      status: "open",
    });
    const plainId = insertLegacyIssue(db, {
      title: "纯文本问题",
      description: "仅纯文本正文",
      issueType: "ui",
      status: "open",
    });
    const deletedId = insertLegacyIssue(db, {
      title: "已删除问题",
      description: "已删除正文",
      issueType: "ui",
      status: "open",
      isDeleted: 1,
    });
    const workspace = join(workdir, "workspace");
    const issuesDir = join(workspace, "requirements", "1", "issues");
    mkdirSync(issuesDir, { recursive: true });
    writeFileSync(join(issuesDir, "1.md"), "外部已有内容", "utf8");
    migrate(db, migrationsDir, workspace);
    // description_html 优先，缺失回退纯文本；软删行不落盘
    expect(readFileSync(join(issuesDir, "1.md"), "utf8")).toBe("外部已有内容");
    expect(readFileSync(join(issuesDir, `${plainId}.md`), "utf8")).toBe(
      "仅纯文本正文",
    );
    expect(existsSync(join(issuesDir, `${deletedId}.md`))).toBe(false);
    // 重复迁移：不重写、不报错
    migrate(db, migrationsDir, workspace);
    expect(readFileSync(join(issuesDir, "1.md"), "utf8")).toBe("外部已有内容");
  });
});

describe("migrations 0012（MCP 写入确认与审计）", () => {
  it("确认令牌与审计表结构齐备，唯一约束与结果枚举生效", () => {
    migrate(db);
    expect(tableColumns(db, "mcp_write_confirmations")).toEqual([
      "id",
      "token_hash",
      "tool",
      "requirement_id",
      "target_type",
      "target_id",
      "params_hash",
      "idempotency_key",
      "expires_at",
      "used_at",
      "created_at",
      "user_id",
    ]);
    expect(tableColumns(db, "mcp_audit")).toEqual([
      "id",
      "tool",
      "requirement_id",
      "target_type",
      "target_id",
      "params_hash",
      "idempotency_key",
      "confirmation_id",
      "actor_name",
      "outcome",
      "error_code",
      "result_summary",
      "created_at",
      "user_id",
    ]);
    const indexes = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "mcp_write_confirmations_expires_idx",
        "mcp_audit_requirement_created_idx",
      ]),
    );
    const now = "2026-01-01T00:00:00.000Z";
    const expiresAt = "2026-01-01T00:05:00.000Z";
    const insertConfirmation = db.prepare(
      "INSERT INTO mcp_write_confirmations(token_hash, tool, requirement_id, target_type, target_id, params_hash, idempotency_key, expires_at, created_at) VALUES (?, 'issue.comment', 1, 'issue', '1', 'hash', ?, ?, ?)",
    );
    insertConfirmation.run("token-a", "idem-a", expiresAt, now);
    expect(() =>
      insertConfirmation.run("token-a", "idem-b", expiresAt, now),
    ).toThrowError(/UNIQUE/i);
    expect(() =>
      insertConfirmation.run("token-b", "idem-a", expiresAt, now),
    ).toThrowError(/UNIQUE/i);

    const insertAudit = db.prepare(
      "INSERT INTO mcp_audit(tool, requirement_id, target_type, target_id, params_hash, idempotency_key, confirmation_id, actor_name, outcome, result_summary, created_at) VALUES ('issue.comment', 1, 'issue', '1', 'hash', ?, 1, 'mcp:test', 'success', 'issue.comment #1', ?)",
    );
    insertAudit.run("idem-audit", now);
    expect(() => insertAudit.run("idem-audit", now)).toThrowError(/UNIQUE/i);
    expect(() =>
      db
        .prepare(
          "INSERT INTO mcp_audit(tool, params_hash, outcome, created_at) VALUES ('issue.comment', 'hash', 'unknown', ?)",
        )
        .run(now),
    ).toThrowError(/CHECK/i);
  });
});

describe("migrations 0011（问题记录模型）", () => {
  // 模拟已应用 0001-0010 的旧库
  function seedThrough0010(db: Database.Database) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    const mark = db.prepare(
      "INSERT INTO schema_migrations(version, applied_at) VALUES (?, '2026-01-01T00:00:00.000Z')",
    );
    const files = [
      "0001_initial.sql",
      "0002_stage_workspace.sql",
      "0003_requirement_files.sql",
      "0004_file_entry_kinds.sql",
      "0005_assets_and_issues.sql",
      "0006_users.sql",
      "0007_artifacts.sql",
      "0008_issues_md_and_artifact_links.sql",
      "0009_issue_enum_and_md.sql",
      "0010_requirement_directories.sql",
    ];
    for (const [index, file] of files.entries()) {
      db.exec(readFileSync(join(migrationsDir, file), "utf8"));
      mark.run(index + 1);
    }
  }
  const legacyNow = "2026-01-02T00:00:00.000Z";
  function insertLegacyIssue(
    db: Database.Database,
    fields: {
      title: string;
      stage?: string;
      issueType?: string | null;
      status: string;
      resolvedAt?: string | null;
    },
  ) {
    const result = db
      .prepare(
        "INSERT INTO issues(requirement_id, phase, title, description, issue_type, status, resolved_at, created_at, updated_at) VALUES (1, ?, ?, '旧正文', ?, ?, ?, ?, ?)",
      )
      .run(
        fields.stage ?? "design",
        fields.title,
        fields.issueType ?? null,
        fields.status,
        fields.resolvedAt ?? null,
        legacyNow,
        legacyNow,
      );
    return Number(result.lastInsertRowid);
  }

  it("阶段列改为 stage；类型 defect→testing、change/question→other；状态与解决时间收敛", () => {
    seedThrough0010(db);
    insertRequirement(db);
    const ui = insertLegacyIssue(db, {
      title: "UI 问题",
      stage: "design",
      issueType: "ui",
      status: "pending",
    });
    const opened = insertLegacyIssue(db, {
      title: "待处理开发问题",
      stage: "development",
      issueType: "development",
      status: "open",
      resolvedAt: legacyNow,
    });
    const testing = insertLegacyIssue(db, {
      title: "测试中问题",
      stage: "development",
      issueType: "defect",
      status: "testing",
    });
    const change = insertLegacyIssue(db, {
      title: "变更问题",
      stage: "analysis",
      issueType: "change",
      status: "resolved",
      resolvedAt: legacyNow,
    });
    const question = insertLegacyIssue(db, {
      title: "提问",
      issueType: "question",
      status: "resolved",
    });
    const uncategorized = insertLegacyIssue(db, {
      title: "无分类问题",
      issueType: null,
      status: "pending",
    });
    db.prepare(
      "INSERT INTO issue_activities(issue_id, activity_type, content, old_status, new_status, created_at) VALUES (?, 'status_change', '', 'open', 'testing', ?)",
    ).run(ui, legacyNow);
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
    expect(tableColumns(db, "issues")).toContain("stage");
    expect(tableColumns(db, "issues")).not.toContain("phase");
    const rows = db
      .prepare(
        "SELECT id, stage, issue_type, status, resolved_at, description FROM issues ORDER BY id",
      )
      .all() as {
      id: number;
      stage: string;
      issue_type: string | null;
      status: string;
      resolved_at: string | null;
      description: string;
    }[];
    expect(rows).toHaveLength(6);
    // 阶段值原样保留
    expect(rows[0]).toMatchObject({
      id: ui,
      stage: "design",
      issue_type: "ui",
      status: "pending",
      resolved_at: null,
    });
    // open→pending，非已解决行清除解决时间
    expect(rows[1]).toMatchObject({
      id: opened,
      stage: "development",
      issue_type: "development",
      status: "pending",
      resolved_at: null,
    });
    expect(rows[2]).toMatchObject({
      id: testing,
      issue_type: "testing",
      status: "processing",
    });
    expect(rows[3]).toMatchObject({
      id: change,
      stage: "analysis",
      issue_type: "other",
      status: "resolved",
      resolved_at: legacyNow,
    });
    expect(rows[4]).toMatchObject({
      id: question,
      issue_type: "other",
      status: "resolved",
      resolved_at: null,
    });
    expect(rows[5]).toMatchObject({
      id: uncategorized,
      issue_type: null,
      status: "pending",
    });
    // 正文列不被迁移改写
    expect(rows.every((row) => row.description === "旧正文")).toBe(true);
    // 活动里的旧状态同步为新枚举
    expect(
      db
        .prepare(
          "SELECT old_status, new_status FROM issue_activities WHERE issue_id=?",
        )
        .get(ui),
    ).toEqual({ old_status: "pending", new_status: "processing" });
    // 列表索引就位
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND name='issues_requirement_updated_idx'",
        )
        .all(),
    ).toHaveLength(1);
    // 重复迁移不报错、版本不重复
    migrate(db);
    expect(appliedVersions(db)).toEqual(ALL_VERSIONS);
  });
});

describe("migrations 0013（文件与链接最终版标记）", () => {
  it("两类记录新增 is_final，默认 0", () => {
    migrate(db);
    for (const table of ["artifact_nodes", "artifact_links"]) {
      const column = (
        db.prepare(`PRAGMA table_info(${table})`).all() as {
          name: string;
          dflt_value: string | null;
        }[]
      ).find((item) => item.name === "is_final");
      expect(column).toMatchObject({ name: "is_final", dflt_value: "0" });
    }
  });
});

describe("migrations 0014（每日任务与工时）", () => {
  it("创建任务、工时与修正审计表，并限制单条活动计时", () => {
    migrate(db);
    for (const table of [
      "daily_tasks",
      "daily_time_entries",
      "daily_time_entry_audits",
    ])
      expect(tableColumns(db, table).length).toBeGreaterThan(0);
    expect(tableColumns(db, "daily_tasks")).toEqual(
      expect.arrayContaining([
        "plan_date",
        "estimated_minutes",
        "status",
        "sort_order",
        "deleted_at",
      ]),
    );
    expect(tableColumns(db, "daily_time_entries")).toEqual(
      expect.arrayContaining([
        "task_id",
        "started_at",
        "ended_at",
        "duration_seconds",
        "end_reason",
      ]),
    );
    // plan_date 索引与活动计时部分唯一索引就位
    const indexes = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name IN ('daily_tasks','daily_time_entries')",
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "idx_daily_tasks_plan_date",
        "idx_daily_time_entries_active",
      ]),
    );
    const timestamp = "2026-10-24T01:00:00.000Z";
    db.prepare(
      `INSERT INTO daily_tasks
        (title, description, plan_date, estimated_minutes, status, sort_order, created_at, updated_at)
       VALUES ('任务', '', '2026-10-24', 60, 'pending', 0, ?, ?)`,
    ).run(timestamp, timestamp);
    const insertEntry = db.prepare(
      `INSERT INTO daily_time_entries
        (task_id, started_at, duration_seconds, status, created_at, updated_at)
       VALUES (1, ?, 0, 'active', ?, ?)`,
    );
    insertEntry.run(timestamp, timestamp, timestamp);
    expect(() => insertEntry.run(timestamp, timestamp, timestamp)).toThrow();
  });
});

describe("migrations 0015（在线工具箱）", () => {
  it("创建工具表并约束名称唯一与启停/收藏默认值", () => {
    migrate(db);
    expect(tableColumns(db, "online_tools")).toEqual(
      expect.arrayContaining([
        "name",
        "url",
        "icon",
        "category",
        "description",
        "enabled",
        "is_favorite",
        "sort_order",
        "created_at",
        "updated_at",
      ]),
    );
    const indexes = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='online_tools'",
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "idx_online_tools_name",
        "idx_online_tools_favorite",
      ]),
    );
    const timestamp = "2026-10-25T01:00:00.000Z";
    const insert = db.prepare(
      `INSERT INTO online_tools (name, url, category, created_at, updated_at)
       VALUES (?, ?, 'other', ?, ?)`,
    );
    insert.run("示例工具", "https://example.com", timestamp, timestamp);
    const row = db
      .prepare(
        "SELECT enabled, is_favorite, sort_order FROM online_tools WHERE name = '示例工具'",
      )
      .get() as {
      enabled: number;
      is_favorite: number;
      sort_order: number;
    };
    expect(row).toEqual({ enabled: 1, is_favorite: 0, sort_order: 0 });
    expect(() =>
      insert.run("示例工具", "https://example.org", timestamp, timestamp),
    ).toThrow();
  });
});

describe("migrations 0016（会议记录）", () => {
  it("创建会议与需求关联表，索引、唯一约束与外键级联生效", () => {
    migrate(db);
    expect(tableColumns(db, "meetings")).toEqual([
      "id",
      "title",
      "meeting_type",
      "meeting_time",
      "content_html",
      "created_at",
      "updated_at",
      "user_id",
    ]);
    expect(tableColumns(db, "meeting_requirements")).toEqual([
      "meeting_id",
      "requirement_id",
      "created_at",
      "user_id",
    ]);
    const indexes = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name IN ('meetings','meeting_requirements')",
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "idx_meetings_time",
        "idx_meetings_type_time",
        "idx_meeting_requirements_requirement",
      ]),
    );

    insertRequirement(db);
    const timestamp = "2026-10-26T02:00:00.000Z";
    const insertMeeting = db.prepare(
      `INSERT INTO meetings (title, meeting_type, meeting_time, content_html, created_at, updated_at)
       VALUES (?, ?, ?, '<p>记录</p>', ?, ?)`,
    );
    const meetingId = Number(
      insertMeeting.run("周例会", "weekly", timestamp, timestamp, timestamp)
        .lastInsertRowid,
    );
    // 类型枚举与标题必填约束
    expect(() =>
      insertMeeting.run("非法类型", "invalid", timestamp, timestamp, timestamp),
    ).toThrowError(/CHECK/i);
    expect(() =>
      insertMeeting.run("", "weekly", timestamp, timestamp, timestamp),
    ).not.toThrow();
    // 关联联合主键拒绝重复
    const insertLink = db.prepare(
      "INSERT INTO meeting_requirements (meeting_id, requirement_id, created_at) VALUES (?, 1, ?)",
    );
    insertLink.run(meetingId, timestamp);
    expect(() => insertLink.run(meetingId, timestamp)).toThrowError(/UNIQUE/i);
    // 删除会议级联清理关联
    db.prepare("DELETE FROM meetings WHERE id = ?").run(meetingId);
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM meeting_requirements").get(),
    ).toEqual({ count: 0 });
    // 非法需求引用被外键拒绝
    expect(() => insertLink.run(meetingId, timestamp)).toThrowError(
      /FOREIGN KEY/i,
    );
  });
});

describe("migrations 0017（便签）", () => {
  it("创建便签表并约束枚举、归档默认值与目标任务外键", () => {
    migrate(db);
    expect(tableColumns(db, "notes")).toEqual([
      "id",
      "title",
      "content",
      "type",
      "color",
      "is_pinned",
      "is_archived",
      "converted_task_id",
      "created_at",
      "updated_at",
      "archived_at",
      "user_id",
      "version",
    ]);
    const indexes = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='notes'",
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "idx_notes_archived_pinned_created",
        "idx_notes_converted_task",
      ]),
    );
    const timestamp = "2026-10-26T03:00:00.000Z";
    const insert = db.prepare(
      `INSERT INTO notes (title, content, type, color, created_at, updated_at)
       VALUES (?, '', ?, ?, ?, ?)`,
    );
    insert.run("保持灵感", "inspiration", "blue", timestamp, timestamp);
    const row = db
      .prepare(
        "SELECT is_pinned, is_archived, archived_at FROM notes WHERE title = '保持灵感'",
      )
      .get() as {
      is_pinned: number;
      is_archived: number;
      archived_at: string | null;
    };
    expect(row).toEqual({ is_pinned: 0, is_archived: 0, archived_at: null });
    expect(() =>
      insert.run("非法类型", "invalid", "blue", timestamp, timestamp),
    ).toThrowError(/CHECK/i);
    expect(() =>
      insert.run("非法颜色", "inspiration", "neon", timestamp, timestamp),
    ).toThrowError(/CHECK/i);
    // 目标任务被物理删除时只清空引用，便签本身保留
    db.prepare(
      `INSERT INTO daily_tasks
        (title, description, plan_date, estimated_minutes, status, sort_order, created_at, updated_at)
       VALUES ('目标任务', '', '2026-10-26', 30, 'pending', 0, ?, ?)`,
    ).run(timestamp, timestamp);
    db.prepare(
      "UPDATE notes SET converted_task_id = 1 WHERE title = '保持灵感'",
    ).run();
    db.prepare("DELETE FROM daily_tasks WHERE id = 1").run();
    expect(
      db
        .prepare("SELECT converted_task_id FROM notes WHERE title = '保持灵感'")
        .get(),
    ).toEqual({ converted_task_id: null });
  });
});

describe("migrations 0018（优化点）", () => {
  // 0019 会把「优化思路」并入正文并重建表，这里断言的是最终形态
  it("创建优化点表并约束状态枚举、模块默认值与需求关联", () => {
    migrate(db);
    expect(tableColumns(db, "optimization_points")).toEqual([
      "id",
      "name",
      "module",
      "description",
      "description_html",
      "remark",
      "status",
      "requirement_id",
      "created_at",
      "updated_at",
      "user_id",
    ]);
    const indexes = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='optimization_points'",
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "idx_optimization_points_updated",
        "idx_optimization_points_status_updated",
        "idx_optimization_points_requirement",
      ]),
    );
    const timestamp = "2026-11-09T03:00:00.000Z";
    const insert = db.prepare(
      `INSERT INTO optimization_points (name, description, created_at, updated_at)
       VALUES (?, ?, ?, ?)`,
    );
    insert.run("导出入口不明显", "导出藏在二级菜单", timestamp, timestamp);
    expect(
      db
        .prepare(
          "SELECT module, description_html, remark, status, requirement_id FROM optimization_points WHERE name = '导出入口不明显'",
        )
        .get(),
    ).toEqual({
      module: "",
      description_html: "",
      remark: "",
      status: "pending",
      requirement_id: null,
    });
    expect(() =>
      db
        .prepare(
          "UPDATE optimization_points SET status = 'invalid' WHERE name = '导出入口不明显'",
        )
        .run(),
    ).toThrowError(/CHECK/i);
    // 关联正式需求被物理删除时只清空引用，优化点记录保留
    db.prepare(
      `INSERT INTO requirements (requirement_no, name, type, priority, description, status, current_stage, proposed_at, created_at, updated_at)
       VALUES ('REQ-0001', '导出优化', 'improvement', 'P2', '', 'not_started', 'analysis', '2026-11-09', ?, ?)`,
    ).run(timestamp, timestamp);
    const requirementId = Number(
      (
        db
          .prepare(
            "SELECT id FROM requirements WHERE requirement_no = 'REQ-0001'",
          )
          .get() as { id: number }
      ).id,
    );
    db.prepare(
      "UPDATE optimization_points SET requirement_id = ?, status = 'in_progress' WHERE name = '导出入口不明显'",
    ).run(requirementId);
    db.prepare("DELETE FROM requirements WHERE id = ?").run(requirementId);
    expect(
      db
        .prepare(
          "SELECT requirement_id, status FROM optimization_points WHERE name = '导出入口不明显'",
        )
        .get(),
    ).toEqual({ requirement_id: null, status: "in_progress" });
  });
});

describe("migrations 0019（优化点正文合并）", () => {
  // 0018 之后的旧库形状：有 solution 列、没有 description_html
  function legacyDatabase() {
    const scratch = new Database(":memory:");
    scratch.exec(
      `CREATE TABLE requirements (id INTEGER PRIMARY KEY AUTOINCREMENT);
       CREATE TABLE optimization_points (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         name TEXT NOT NULL,
         module TEXT NOT NULL DEFAULT '',
         description TEXT NOT NULL DEFAULT '',
         solution TEXT NOT NULL DEFAULT '',
         remark TEXT NOT NULL DEFAULT '',
         status TEXT NOT NULL DEFAULT 'pending',
         requirement_id INTEGER REFERENCES requirements(id) ON DELETE SET NULL,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL
       );`,
    );
    return scratch;
  }

  it("把优化思路并入正文、补上 HTML 列并去掉思路列", () => {
    const scratch = legacyDatabase();
    const timestamp = "2026-11-09T03:00:00.000Z";
    const insert = scratch.prepare(
      `INSERT INTO optimization_points (name, description, solution, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    insert.run(
      "两者都有",
      "导出入口不明显。",
      "提到工具栏。",
      timestamp,
      timestamp,
    );
    insert.run("只有思路", "", "补充最近打开分组。", timestamp, timestamp);
    insert.run("只有描述", "批量操作繁琐。", "", timestamp, timestamp);

    scratch.exec(
      readFileSync(
        join(migrationsDir, "0019_optimization_point_content.sql"),
        "utf8",
      ),
    );

    expect(tableColumns(scratch, "optimization_points")).toEqual([
      "id",
      "name",
      "module",
      "description",
      "description_html",
      "remark",
      "status",
      "requirement_id",
      "created_at",
      "updated_at",
    ]);
    const rows = scratch
      .prepare(
        "SELECT name, description, description_html FROM optimization_points ORDER BY id",
      )
      .all() as {
      name: string;
      description: string;
      description_html: string;
    }[];
    expect(rows[0].description).toBe(
      "导出入口不明显。\n\n## 优化思路\n\n提到工具栏。",
    );
    expect(rows[1].description).toBe("补充最近打开分组。");
    expect(rows[2].description).toBe("批量操作繁琐。");
    for (const row of rows) expect(row.description_html).toBe("");
    // 自增序列跟随保留的 id，不会因重建而回退
    const next = scratch
      .prepare(
        `INSERT INTO optimization_points (name, description, created_at, updated_at)
         VALUES ('新增', '新内容', ?, ?)`,
      )
      .run(timestamp, timestamp);
    expect(Number(next.lastInsertRowid)).toBe(4);
    scratch.close();
  });
});

describe("migrations 0020（用户隔离）", () => {
  // 模拟线上 1.0.1 的库：只应用到 0019，已有 admin 与若干业务数据
  function legacyDatabaseBeforeIsolation() {
    const scratch = new Database(":memory:");
    scratch.pragma("foreign_keys = ON");
    scratch.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    // 逐版本执行到 0019，模拟 1.0.1 的库
    const files = readdirSync(migrationsDir)
      .filter((file) => /^\d+_.*\.sql$/.test(file))
      .filter((file) => Number(file.split("_")[0]) <= 19)
      .sort();
    expect(files.length).toBe(19);
    for (const file of files) {
      scratch.exec(readFileSync(join(migrationsDir, file), "utf8"));
      scratch
        .prepare(
          "INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)",
        )
        .run(Number(file.split("_")[0]), "2026-11-01T00:00:00.000Z");
    }
    return scratch;
  }

  it("存量数据归属 admin，账号标记超管，活动计时改为按用户唯一", () => {
    const scratch = legacyDatabaseBeforeIsolation();
    const timestamp = "2026-11-01T00:00:00.000Z";
    scratch
      .prepare(
        "INSERT INTO users(username, display_name, password_hash, password_salt, created_at, updated_at) VALUES ('admin','管理员','h','s',?,?)",
      )
      .run(timestamp, timestamp);
    scratch
      .prepare(
        `INSERT INTO requirements
          (requirement_no, name, type, priority, description, status, current_stage, proposed_at, created_at, updated_at)
         VALUES ('REQ-0001','历史需求','feature','medium','', 'in_progress','requirement', ?, ?, ?)`,
      )
      .run(timestamp, timestamp, timestamp);
    scratch
      .prepare(
        "INSERT INTO notes(title, content, type, color, is_pinned, is_archived, created_at, updated_at) VALUES ('历史便签','正文','inspiration','yellow',0,0,?,?)",
      )
      .run(timestamp, timestamp);
    scratch
      .prepare(
        "INSERT INTO daily_tasks(title, description, plan_date, estimated_minutes, status, sort_order, created_at, updated_at) VALUES ('历史任务','', '2026-11-01', 30, 'pending', 0, ?, ?)",
      )
      .run(timestamp, timestamp);

    migrate(scratch);

    expect(appliedVersions(scratch)).toContain(20);
    expect(scratch.prepare("SELECT pinned FROM requirements").get()).toEqual({
      pinned: 0,
    });
    const admin = scratch
      .prepare("SELECT id, is_admin, status FROM users WHERE username='admin'")
      .get() as { id: number; is_admin: number; status: string };
    expect(admin).toEqual({ id: 1, is_admin: 1, status: "active" });

    for (const table of ["requirements", "notes", "daily_tasks"])
      expect(
        (
          scratch.prepare(`SELECT user_id FROM ${table}`).get() as {
            user_id: number;
          }
        ).user_id,
      ).toBe(admin.id);

    // 计时唯一约束改为「每个用户一条 active」：两个用户可同时计时
    scratch
      .prepare(
        "INSERT INTO users(username, display_name, password_hash, password_salt, status, is_admin, created_at, updated_at) VALUES ('second','第二人','h','s','active',0,?,?)",
      )
      .run(timestamp, timestamp);
    const insertEntry = scratch.prepare(
      `INSERT INTO daily_time_entries
        (task_id, started_at, duration_seconds, status, created_at, updated_at, user_id)
       VALUES (1, ?, 0, 'active', ?, ?, ?)`,
    );
    insertEntry.run(timestamp, timestamp, timestamp, 1);
    expect(() =>
      insertEntry.run(timestamp, timestamp, timestamp, 1),
    ).toThrowError(/UNIQUE/i);
    insertEntry.run(timestamp, timestamp, timestamp, 2);
    expect(
      (
        scratch
          .prepare(
            "SELECT COUNT(*) AS count FROM daily_time_entries WHERE status='active'",
          )
          .get() as { count: number }
      ).count,
    ).toBe(2);
    scratch.close();
  });
});
