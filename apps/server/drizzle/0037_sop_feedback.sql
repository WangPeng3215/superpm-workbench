CREATE TABLE sop_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  run_id INTEGER NOT NULL,
  sop_version INTEGER NOT NULL CHECK(sop_version > 0),
  node_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('repeat','rejection','missing_context','prompt_change','skill_change','skip')),
  reason TEXT NOT NULL CHECK(length(trim(reason)) > 0),
  context TEXT NOT NULL CHECK(length(trim(context)) > 0),
  source_event_type TEXT,
  source_event_reason TEXT,
  source_event_created_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY(run_id,user_id) REFERENCES sop_runs(id,user_id),
  UNIQUE(id,user_id)
);
CREATE INDEX sop_feedback_owner_created ON sop_feedback(user_id,created_at DESC,id DESC);
CREATE INDEX sop_feedback_run_node ON sop_feedback(user_id,run_id,node_id,created_at DESC);
CREATE INDEX sop_feedback_version_type ON sop_feedback(user_id,sop_version,type,created_at DESC);
CREATE TRIGGER sop_feedback_no_update BEFORE UPDATE ON sop_feedback BEGIN SELECT RAISE(ABORT, 'SOP feedback is immutable'); END;
CREATE TRIGGER sop_feedback_no_delete BEFORE DELETE ON sop_feedback BEGIN SELECT RAISE(ABORT, 'SOP feedback is immutable'); END;
