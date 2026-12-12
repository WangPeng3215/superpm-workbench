-- Resume retries are scoped to a Harness binding and persist only request hashes.
CREATE TABLE sop_harness_resume_idempotency (
  binding_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 120),
  request_hash TEXT NOT NULL,
  run_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(binding_id, user_id)
    REFERENCES sop_harness_bindings(id, user_id),
  FOREIGN KEY(run_id, user_id)
    REFERENCES sop_runs(id, user_id),
  UNIQUE(binding_id, idempotency_key)
);
CREATE INDEX sop_harness_resume_idempotency_owner
  ON sop_harness_resume_idempotency(user_id, created_at DESC);
CREATE TRIGGER sop_harness_resume_idempotency_no_update
  BEFORE UPDATE ON sop_harness_resume_idempotency
  BEGIN SELECT RAISE(ABORT, 'SOP Harness idempotency records are immutable'); END;
CREATE TRIGGER sop_harness_resume_idempotency_no_delete
  BEFORE DELETE ON sop_harness_resume_idempotency
  BEGIN SELECT RAISE(ABORT, 'SOP Harness idempotency records are immutable'); END;
