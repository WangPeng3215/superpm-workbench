-- Private registrations never inherit the administrator's cross-account read scope.
CREATE TABLE sop_capabilities (
  user_id INTEGER NOT NULL REFERENCES users(id),
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('skill','mcp')),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  version TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  digest TEXT NOT NULL,
  content_json TEXT NOT NULL CHECK(json_valid(content_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id,id)
);
CREATE INDEX sop_capabilities_owner_updated ON sop_capabilities(user_id,updated_at DESC,id);
CREATE TABLE sop_workflow_capability_snapshots (
  user_id INTEGER NOT NULL REFERENCES users(id),
  workflow_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id,workflow_id,version)
);
ALTER TABLE sop_library_templates ADD COLUMN format_version INTEGER NOT NULL DEFAULT 1 CHECK(format_version IN (1,2));
