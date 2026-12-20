-- Session activity is not a revision of the workflow document.
CREATE TABLE sop_run_sessions (
  run_id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  binding_id INTEGER NOT NULL,
  session_key TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  FOREIGN KEY(run_id,user_id) REFERENCES sop_runs(id,user_id) ON DELETE CASCADE,
  FOREIGN KEY(binding_id,user_id) REFERENCES sop_harness_bindings(id,user_id)
);
CREATE INDEX sop_session_lookup ON sop_run_sessions(user_id,session_key,last_active_at DESC);
CREATE TABLE sop_session_requests (
  run_id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  binding_id INTEGER NOT NULL,
  session_key TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  FOREIGN KEY(run_id,user_id) REFERENCES sop_runs(id,user_id) ON DELETE CASCADE,
  FOREIGN KEY(binding_id,user_id) REFERENCES sop_harness_bindings(id,user_id)
);
