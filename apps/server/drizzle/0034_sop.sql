-- SOP is private to its login owner, independent of requirements and projects.
CREATE TABLE sop_templates (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  version INTEGER NOT NULL CHECK(version > 0),
  draft_json TEXT NOT NULL,
  published_json TEXT
);
CREATE TABLE sop_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  version INTEGER NOT NULL CHECK(version > 0),
  status TEXT NOT NULL CHECK(status IN ('active','paused','completed','cancelled')),
  document_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id,user_id)
);
CREATE INDEX sop_runs_owner_updated ON sop_runs(user_id,updated_at DESC,id DESC);
CREATE TABLE sop_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  node_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  content TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  submission_json TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(run_id,user_id) REFERENCES sop_runs(id,user_id),
  UNIQUE(run_id,node_id,revision),
  UNIQUE(run_id,idempotency_key)
);
CREATE TRIGGER sop_submissions_no_update BEFORE UPDATE ON sop_submissions BEGIN SELECT RAISE(ABORT, 'SOP submissions are immutable'); END;
CREATE TRIGGER sop_submissions_no_delete BEFORE DELETE ON sop_submissions BEGIN SELECT RAISE(ABORT, 'SOP submissions are immutable'); END;
CREATE TABLE sop_execution_grants (
  token_hash TEXT PRIMARY KEY,
  run_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY(run_id,user_id) REFERENCES sop_runs(id,user_id)
);
CREATE INDEX sop_execution_grants_run ON sop_execution_grants(run_id,user_id);
