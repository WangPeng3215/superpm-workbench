-- Reusable configuration belongs to one account; instances never reference it live.
CREATE TABLE IF NOT EXISTS sop_library_templates (
  id TEXT PRIMARY KEY NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN ('node','workflow')),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  content_json TEXT NOT NULL CHECK(json_valid(content_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sop_library_templates_owner_updated
  ON sop_library_templates(user_id,updated_at DESC,id);
