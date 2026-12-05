-- 优化点状态独立于正式需求关联；历史评估中/已转需求都只能视为处理中。
CREATE TABLE optimization_points_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  module TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  description_html TEXT NOT NULL DEFAULT '',
  remark TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'rejected', 'in_progress', 'completed', 'postponed')),
  requirement_id INTEGER REFERENCES requirements(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  user_id INTEGER NOT NULL DEFAULT 0
);

INSERT INTO optimization_points_new
  (id, name, module, description, description_html, remark, status, requirement_id, created_at, updated_at, user_id)
SELECT id, name, module, description, description_html, remark,
  CASE WHEN status IN ('evaluating', 'converted') THEN 'in_progress' ELSE status END,
  requirement_id, created_at, updated_at, user_id
FROM optimization_points;

-- 保留已删除记录留下的自增高水位，避免重用历史 ID（也涵盖空表）。
INSERT INTO sqlite_sequence(name, seq)
SELECT 'optimization_points_new', seq FROM sqlite_sequence
WHERE name = 'optimization_points'
  AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'optimization_points_new');
UPDATE sqlite_sequence
SET seq = MAX(seq, COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'optimization_points'), 0))
WHERE name = 'optimization_points_new';

DROP TABLE optimization_points;
ALTER TABLE optimization_points_new RENAME TO optimization_points;

CREATE INDEX idx_optimization_points_updated ON optimization_points(updated_at DESC, id DESC);
CREATE INDEX idx_optimization_points_status_updated ON optimization_points(status, updated_at DESC);
CREATE INDEX idx_optimization_points_requirement ON optimization_points(requirement_id);
CREATE INDEX optimization_points_user_idx ON optimization_points(user_id, updated_at DESC);
