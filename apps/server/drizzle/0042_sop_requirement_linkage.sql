-- Independent Harness capabilities are scoped separately so execution,
-- requirement reads, and memory sync can be revoked without changing the token.
ALTER TABLE sop_harness_bindings
  ADD COLUMN can_execute INTEGER NOT NULL DEFAULT 1 CHECK(can_execute IN (0,1));
ALTER TABLE sop_harness_bindings
  ADD COLUMN can_read_requirements INTEGER NOT NULL DEFAULT 0 CHECK(can_read_requirements IN (0,1));
ALTER TABLE sop_harness_bindings
  ADD COLUMN can_sync_memory INTEGER NOT NULL DEFAULT 0 CHECK(can_sync_memory IN (0,1));
UPDATE sop_harness_bindings
SET can_execute=1, can_read_requirements=0, can_sync_memory=0
WHERE scope='sop:execute';

-- A pending memory sync retains only the exact user-confirmation block and
-- hashes/metadata needed to make retries safe. It never snapshots the target
-- requirement or its existing memory.
CREATE TABLE sop_requirement_sync_operations (
  operation_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  run_id INTEGER NOT NULL,
  binding_id INTEGER NOT NULL,
  requirement_id INTEGER NOT NULL,
  target_hash TEXT NOT NULL,
  node_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  append_block TEXT,
  append_block_hash TEXT NOT NULL,
  expected_memory_version TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','completed','conflict','expired')),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 120),
  expires_at TEXT NOT NULL,
  confirmed_at TEXT,
  result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
  created_at TEXT NOT NULL,
  CHECK((status='pending' AND append_block IS NOT NULL) OR (status<>'pending' AND append_block IS NULL)),
  FOREIGN KEY(binding_id, user_id)
    REFERENCES sop_harness_bindings(id, user_id),
  FOREIGN KEY(run_id, user_id)
    REFERENCES sop_runs(id, user_id),
  UNIQUE(user_id, operation_id),
  UNIQUE(user_id, idempotency_key)
);
CREATE INDEX sop_requirement_sync_operations_owner_status
  ON sop_requirement_sync_operations(user_id, status, created_at DESC);
CREATE INDEX sop_requirement_sync_operations_run
  ON sop_requirement_sync_operations(run_id, user_id, created_at DESC);
