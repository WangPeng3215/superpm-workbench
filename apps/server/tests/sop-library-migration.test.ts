import Database from "better-sqlite3";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { SCOPED_TABLES } from "../src/db/scope.js";
import { AuthService } from "../src/services/auth.js";

describe("SOP private library migration", () => {
  it("adds an owner-scoped library and replays without changing prior SOP bytes or templates", () => {
    const db = new Database(":memory:");
    // This fixture tests the 0040 boundary, independently of later ALTERs.
    const migrations = mkdtempSync(join(tmpdir(), "superpm-library-schema40-"));
    const source = join(process.cwd(), "apps/server/drizzle");
    for (const file of readdirSync(source))
      if (/^\d+_.*\.sql$/.test(file) && Number(file.split("_")[0]) <= 40)
        copyFileSync(join(source, file), join(migrations, file));
    try {
      migrate(db, migrations);
      new AuthService(db).ensureSeed();
      expect(SCOPED_TABLES.has("sop_library_templates")).toBe(true);
      db.exec(
        "DROP TABLE sop_library_templates; DELETE FROM schema_migrations WHERE version=40",
      );
      const legacy = '  { "name": "legacy bytes" }\n';
      db.prepare(
        "INSERT INTO sop_templates(user_id,version,draft_json,published_json) VALUES (1,1,?,NULL)",
      ).run(legacy);
      const tables = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name<>'schema_migrations' ORDER BY name",
        )
        .all() as { name: string }[];
      const oldRows = tables.map(({ name }) => ({
        name,
        rows: db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all(),
      }));
      const oldSchema = db
        .prepare(
          "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND tbl_name<>'schema_migrations' ORDER BY type,name",
        )
        .all();
      migrate(db, migrations);
      for (const { name, rows } of oldRows)
        expect(
          db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all(),
          name,
        ).toEqual(rows);
      expect(
        db
          .prepare(
            "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND tbl_name NOT IN ('schema_migrations','sop_library_templates') ORDER BY type,name",
          )
          .all(),
      ).toEqual(oldSchema);
      const timestamp = "2026-12-13T00:00:00.000Z";
      db.prepare(
        "INSERT INTO sop_library_templates(id,user_id,kind,name,description,version,content_json,created_at,updated_at) VALUES ('private',1,'node','保存内容','',2,'{}',?,?)",
      ).run(timestamp, timestamp);
      const before = db.prepare("SELECT * FROM sop_library_templates").all();
      const sql = readFileSync(
        join(
          process.cwd(),
          "apps/server/drizzle/0040_sop_library_templates.sql",
        ),
        "utf8",
      );
      db.exec(sql);
      db.exec(sql);
      migrate(db, migrations);
      expect(db.prepare("SELECT * FROM sop_library_templates").all()).toEqual(
        before,
      );
      expect(
        db
          .prepare("SELECT draft_json FROM sop_templates WHERE user_id=1")
          .get(),
      ).toEqual({ draft_json: legacy });
      for (const invalid of [
        "INSERT INTO sop_library_templates VALUES ('x',999,'node','n','',1,'{}','t','t')",
        "INSERT INTO sop_library_templates VALUES ('x',1,'run','n','',1,'{}','t','t')",
        "INSERT INTO sop_library_templates VALUES ('x',1,'node','n','',0,'{}','t','t')",
        "INSERT INTO sop_library_templates VALUES ('x',1,'node','n','',1,'broken','t','t')",
      ])
        expect(() => db.exec(invalid)).toThrow();
    } finally {
      db.close();
      rmSync(migrations, { recursive: true, force: true });
    }
  });
});
