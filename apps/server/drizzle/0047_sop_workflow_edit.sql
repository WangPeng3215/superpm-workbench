ALTER TABLE sop_harness_bindings ADD COLUMN can_edit_workflow INTEGER NOT NULL DEFAULT 0 CHECK(can_edit_workflow IN (0,1));
