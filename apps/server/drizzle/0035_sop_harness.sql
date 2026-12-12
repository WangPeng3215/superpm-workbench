-- A Harness binding is an account-scoped capability used by the local MCP process.
-- Only a token hash is persisted; raw secrets are shown once when created.
CREATE TABLE sop_harness_bindings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
  scope TEXT NOT NULL CHECK(scope = 'sop:execute'),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT,
  UNIQUE(id, user_id)
);
CREATE INDEX sop_harness_bindings_owner_created
  ON sop_harness_bindings(user_id, created_at DESC, id DESC);

-- Start retries are idempotent without persisting a raw execution credential.
CREATE TABLE sop_harness_start_idempotency (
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
CREATE INDEX sop_harness_start_idempotency_owner
  ON sop_harness_start_idempotency(user_id, created_at DESC);
CREATE TRIGGER sop_harness_start_idempotency_no_update
  BEFORE UPDATE ON sop_harness_start_idempotency
  BEGIN SELECT RAISE(ABORT, 'SOP Harness idempotency records are immutable'); END;
CREATE TRIGGER sop_harness_start_idempotency_no_delete
  BEFORE DELETE ON sop_harness_start_idempotency
  BEGIN SELECT RAISE(ABORT, 'SOP Harness idempotency records are immutable'); END;

-- Legacy web-issued run grants remain unbound; Harness-issued grants point to
-- their parent binding so its revocation can invalidate every child grant.
ALTER TABLE sop_execution_grants
  ADD COLUMN harness_binding_id INTEGER REFERENCES sop_harness_bindings(id);
CREATE INDEX sop_execution_grants_harness_binding
  ON sop_execution_grants(harness_binding_id);
CREATE TRIGGER sop_execution_grants_harness_owner_insert
  BEFORE INSERT ON sop_execution_grants
  WHEN NEW.harness_binding_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM sop_harness_bindings
      WHERE id = NEW.harness_binding_id AND user_id = NEW.user_id
    )
  BEGIN SELECT RAISE(ABORT, 'SOP Harness grant owner mismatch'); END;
CREATE TRIGGER sop_execution_grants_harness_owner_update
  BEFORE UPDATE OF harness_binding_id, user_id ON sop_execution_grants
  WHEN NEW.harness_binding_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM sop_harness_bindings
      WHERE id = NEW.harness_binding_id AND user_id = NEW.user_id
    )
  BEGIN SELECT RAISE(ABORT, 'SOP Harness grant owner mismatch'); END;
