CREATE TABLE sop_skill_versions (
  user_id INTEGER NOT NULL REFERENCES users(id),
  skill_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  version TEXT NOT NULL,
  content_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id, skill_id, digest)
);
CREATE TABLE sop_skill_deployments (
  directory TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  skill_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  deployed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id,skill_id,digest) REFERENCES sop_skill_versions(user_id,skill_id,digest)
);
