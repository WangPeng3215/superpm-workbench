-- Draft revisions and publications belong to one stable workflow and account.
CREATE TABLE IF NOT EXISTS sop_workflows (
  id TEXT PRIMARY KEY NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK(status IN ('active','inactive')),
  version INTEGER NOT NULL CHECK(version > 0),
  draft_json TEXT NOT NULL CHECK(json_valid(draft_json)),
  published_json TEXT CHECK(published_json IS NULL OR json_valid(published_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id,user_id)
);
CREATE INDEX IF NOT EXISTS sop_workflows_owner_updated
  ON sop_workflows(user_id,updated_at DESC,id);

CREATE TABLE IF NOT EXISTS sop_workflow_versions (
  user_id INTEGER NOT NULL REFERENCES users(id),
  workflow_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  published_at TEXT NOT NULL,
  definition_json TEXT NOT NULL CHECK(json_valid(definition_json)),
  PRIMARY KEY(user_id,workflow_id,version),
  FOREIGN KEY(workflow_id,user_id) REFERENCES sop_workflows(id,user_id)
);
CREATE INDEX IF NOT EXISTS sop_workflow_versions_owner_version
  ON sop_workflow_versions(user_id,workflow_id,version DESC);
CREATE TRIGGER IF NOT EXISTS sop_workflow_versions_no_update
  BEFORE UPDATE ON sop_workflow_versions
  BEGIN SELECT RAISE(ABORT, 'SOP workflow versions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS sop_workflow_versions_no_delete
  BEFORE DELETE ON sop_workflow_versions
  BEGIN SELECT RAISE(ABORT, 'SOP workflow versions are immutable'); END;

-- Existing templates have no timestamps. Reuse their last publication time,
-- otherwise use this migration's ISO timestamp; never replace destination edits.
INSERT OR IGNORE INTO sop_workflows
  (id,user_id,status,version,draft_json,published_json,created_at,updated_at)
SELECT 'legacy-' || user_id, user_id, 'active', version, draft_json, published_json,
       COALESCE(json_extract(published_json, '$.publishedAt'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
       COALESCE(json_extract(published_json, '$.publishedAt'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM sop_templates;

-- Only template owners are eligible for legacy history, including on replay.
-- Match the stable legacy ID and its owner before copying a history row.
INSERT OR IGNORE INTO sop_workflow_versions
  (user_id,workflow_id,version,published_at,definition_json)
SELECT history.user_id, workflow.id, history.version, history.published_at, history.definition_json
FROM sop_template_versions AS history
JOIN sop_templates AS template
  ON template.user_id = history.user_id
JOIN sop_workflows AS workflow
  ON workflow.id = 'legacy-' || history.user_id
 AND workflow.user_id = history.user_id;
