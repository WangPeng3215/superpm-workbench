-- Published workflow definitions are append-only snapshots, scoped to one owner.
CREATE TABLE sop_template_versions (
  user_id INTEGER NOT NULL REFERENCES users(id),
  version INTEGER NOT NULL CHECK(version > 0),
  published_at TEXT NOT NULL,
  definition_json TEXT NOT NULL CHECK(json_valid(definition_json)),
  PRIMARY KEY(user_id, version)
);
CREATE INDEX sop_template_versions_owner_version
  ON sop_template_versions(user_id, version DESC);
CREATE TRIGGER sop_template_versions_no_update
  BEFORE UPDATE ON sop_template_versions
  BEGIN SELECT RAISE(ABORT, 'SOP template versions are immutable'); END;
CREATE TRIGGER sop_template_versions_no_delete
  BEFORE DELETE ON sop_template_versions
  BEGIN SELECT RAISE(ABORT, 'SOP template versions are immutable'); END;

-- Preserve the latest publication for databases that already have SOP data.
INSERT INTO sop_template_versions(user_id, version, published_at, definition_json)
SELECT user_id,
       json_extract(published_json, '$.version'),
       json_extract(published_json, '$.publishedAt'),
       json_extract(published_json, '$.definition')
FROM sop_templates
WHERE published_json IS NOT NULL;
