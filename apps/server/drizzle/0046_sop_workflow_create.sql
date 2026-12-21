ALTER TABLE sop_harness_bindings ADD COLUMN can_create_workflow INTEGER NOT NULL DEFAULT 0 CHECK(can_create_workflow IN (0,1));

CREATE TABLE sop_workflow_create_requests (
  binding_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  PRIMARY KEY(binding_id,idempotency_key),
  FOREIGN KEY(binding_id,user_id) REFERENCES sop_harness_bindings(id,user_id),
  FOREIGN KEY(workflow_id,user_id) REFERENCES sop_workflows(id,user_id) ON DELETE CASCADE
);
