-- MySQL 8.0.17+ baseline of SQLite schema 0027 plus internal team administration.
-- Independent migration history; do not run the SQLite migration chain against MySQL.
CREATE TABLE `app_meta` (
  `key` VARCHAR(255) NOT NULL,
  `value` LONGTEXT NOT NULL,
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `artifact_links` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `requirement_id` INT NOT NULL,
  `folder_node_id` INT NULL,
  `name` LONGTEXT NOT NULL,
  `url` LONGTEXT NOT NULL,
  `description` LONGTEXT NULL,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `is_final` INT NOT NULL DEFAULT 0,
  `user_id` INT NOT NULL DEFAULT 0,
  `version` INT NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  KEY `artifact_links_user_idx` (`user_id`,`requirement_id`),
  KEY `artifact_links_folder_idx` (`requirement_id`,`folder_node_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `artifact_nodes` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `requirement_id` INT NOT NULL,
  `parent_id` INT NULL,
  `node_type` LONGTEXT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `relative_path` VARCHAR(700) NOT NULL,
  `extension` LONGTEXT NULL,
  `mime_type` LONGTEXT NULL,
  `size_bytes` INT NULL,
  `modified_at` LONGTEXT NULL,
  `indexed_at` LONGTEXT NOT NULL,
  `content_hash` LONGTEXT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('normal'),
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `is_final` INT NOT NULL DEFAULT 0,
  `user_id` INT NOT NULL DEFAULT 0,
  `version` INT NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  KEY `artifact_nodes_user_idx` (`user_id`,`requirement_id`),
  KEY `artifact_nodes_parent_idx` (`requirement_id`,`parent_id`),
  UNIQUE KEY `artifact_nodes_path_idx` (`requirement_id`,`relative_path`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `daily_tasks` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `title` LONGTEXT NOT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `plan_date` VARCHAR(40) NOT NULL,
  `requirement_id` INT NULL,
  `planned_start_at` LONGTEXT NULL,
  `planned_end_at` LONGTEXT NULL,
  `estimated_minutes` INT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `sort_order` INT NOT NULL DEFAULT 0,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `deleted_at` LONGTEXT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  `project_task_id` INT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_daily_tasks_0` CHECK (estimated_minutes > 0),
  CONSTRAINT `ck_daily_tasks_1` CHECK (status IN ('pending', 'in_progress', 'completed')),
  `__unique_0` INT GENERATED ALWAYS AS (CASE WHEN project_task_id IS NOT NULL AND deleted_at IS NULL THEN 1 ELSE NULL END) STORED,
  UNIQUE KEY `daily_tasks_project_task_plan_idx` (`user_id`,`project_task_id`,`plan_date`,`__unique_0`),
  KEY `daily_tasks_user_idx` (`user_id`,`plan_date`),
  KEY `idx_daily_tasks_requirement` (`requirement_id`),
  KEY `idx_daily_tasks_plan_date` (`plan_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `daily_time_entries` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `task_id` INT NOT NULL,
  `started_at` VARCHAR(40) NOT NULL,
  `ended_at` LONGTEXT NULL,
  `duration_seconds` INT NOT NULL DEFAULT 0,
  `status` LONGTEXT NOT NULL DEFAULT ('active'),
  `end_reason` LONGTEXT NULL,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  `project_id` INT NULL,
  `project_task_id` INT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_daily_time_entries_0` CHECK (duration_seconds >= 0),
  CONSTRAINT `ck_daily_time_entries_1` CHECK (status IN ('active', 'completed')),
  CONSTRAINT `ck_daily_time_entries_2` CHECK (end_reason IN ('manual', 'auto_18_00', 'daily_limit')),
  KEY `daily_time_entries_project_idx` (`project_id`,`project_task_id`,`started_at`,`id`),
  `__unique_1` INT GENERATED ALWAYS AS (CASE WHEN status = 'active' THEN 1 ELSE NULL END) STORED,
  UNIQUE KEY `idx_daily_time_entries_active` (`user_id`,`__unique_1`),
  KEY `daily_time_entries_user_idx` (`user_id`,`started_at`),
  KEY `idx_daily_time_entries_started` (`started_at`),
  KEY `idx_daily_time_entries_task` (`task_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `daily_time_entry_audits` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `entry_id` INT NOT NULL,
  `before_started_at` LONGTEXT NOT NULL,
  `before_ended_at` LONGTEXT NULL,
  `after_started_at` LONGTEXT NOT NULL,
  `after_ended_at` LONGTEXT NULL,
  `reason` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `daily_time_entry_audits_user_idx` (`user_id`,`entry_id`),
  KEY `idx_daily_time_entry_audits_entry` (`entry_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `deliveries` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `project_id` INT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `is_default` INT NOT NULL DEFAULT 0,
  `status` LONGTEXT NOT NULL DEFAULT ('planning'),
  `version` INT NOT NULL DEFAULT 1,
  `created_by` INT NOT NULL,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `planned_delivery_date` LONGTEXT NULL,
  `actual_delivery_date` LONGTEXT NULL,
  `acceptance_owner_user_id` INT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `current_scope_version_id` INT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_deliveries_0` CHECK (is_default IN (0,1)),
  `__unique_0` INT GENERATED ALWAYS AS (CASE WHEN is_default=1 THEN 1 ELSE NULL END) STORED,
  UNIQUE KEY `deliveries_default_idx` (`project_id`,`__unique_0`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `delivery_acceptance_customer_confirmations` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `round_id` INT NOT NULL,
  `confirmed_by_name` LONGTEXT NOT NULL,
  `confirmed_by_role` LONGTEXT NOT NULL,
  `confirmed_at` LONGTEXT NOT NULL,
  `evidence_kind` LONGTEXT NOT NULL,
  `evidence_label` LONGTEXT NOT NULL,
  `evidence_content` LONGTEXT NULL,
  `evidence_url` LONGTEXT NULL,
  `evidence_mime_type` LONGTEXT NULL,
  `evidence_snapshot_content` LONGBLOB NULL,
  `evidence_content_hash` LONGTEXT NULL,
  `recorded_by` INT NOT NULL,
  `recorded_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_delivery_acceptance_customer_confirmations_0` CHECK (evidence_kind IN ('text','url','file')),
  CONSTRAINT `ck_delivery_acceptance_customer_confirmations_1` CHECK ((evidence_kind='text' AND evidence_content IS NOT NULL AND evidence_url IS NULL AND evidence_snapshot_content IS NOT NULL AND evidence_content_hash IS NOT NULL) OR (evidence_kind='url' AND evidence_content IS NULL AND evidence_url IS NOT NULL AND evidence_snapshot_content IS NULL AND evidence_content_hash IS NULL) OR (evidence_kind='file' AND evidence_content IS NULL AND evidence_url IS NULL AND evidence_snapshot_content IS NOT NULL AND evidence_content_hash IS NOT NULL)),
  UNIQUE KEY `uq_delivery_acceptance_customer_confirmations_0` (`round_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `delivery_acceptance_evidence` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `round_id` INT NOT NULL,
  `kind` LONGTEXT NOT NULL,
  `source_kind` VARCHAR(255) NOT NULL,
  `source_resource_id` INT NULL,
  `label` LONGTEXT NOT NULL,
  `content` LONGTEXT NULL,
  `url` LONGTEXT NULL,
  `mime_type` LONGTEXT NULL,
  `snapshot_content` LONGBLOB NULL,
  `immutable` INT NOT NULL DEFAULT 0,
  `content_hash` LONGTEXT NULL,
  `created_by` INT NOT NULL,
  `created_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_delivery_acceptance_evidence_0` CHECK (kind IN ('text','url','file')),
  CONSTRAINT `ck_delivery_acceptance_evidence_1` CHECK (source_kind IN ('manual','external_url','requirement_file')),
  CONSTRAINT `ck_delivery_acceptance_evidence_2` CHECK (immutable IN (0,1)),
  CONSTRAINT `ck_delivery_acceptance_evidence_3` CHECK ((kind='text' AND source_kind='manual' AND source_resource_id IS NULL AND content IS NOT NULL AND url IS NULL AND immutable=1 AND content_hash IS NOT NULL AND snapshot_content IS NOT NULL) OR (kind='url' AND source_kind='external_url' AND source_resource_id IS NULL AND content IS NULL AND url IS NOT NULL AND immutable=0 AND content_hash IS NULL AND snapshot_content IS NULL) OR (kind='file' AND source_kind='requirement_file' AND source_resource_id IS NOT NULL AND content IS NULL AND url IS NULL AND immutable=1 AND content_hash IS NOT NULL AND snapshot_content IS NOT NULL)),
  UNIQUE KEY `delivery_acceptance_evidence_source_idx` (`round_id`,`source_kind`,`source_resource_id`),
  KEY `delivery_acceptance_evidence_round_idx` (`round_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `delivery_acceptance_items` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `round_id` INT NOT NULL,
  `scope_item_id` INT NOT NULL,
  `requirement_id` INT NOT NULL,
  `requirement_no` LONGTEXT NOT NULL,
  `requirement_name` LONGTEXT NOT NULL,
  `acceptance_criteria` LONGTEXT NOT NULL DEFAULT (''),
  `result` LONGTEXT NOT NULL,
  `reason` LONGTEXT NOT NULL DEFAULT (''),
  `recorded_by` INT NOT NULL,
  `recorded_at` LONGTEXT NOT NULL,
  `issue_id` INT NULL,
  `issue_version` INT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_delivery_acceptance_items_0` CHECK (result IN ('passed','failed')),
  CONSTRAINT `ck_delivery_acceptance_items_1` CHECK (result='passed' OR char_length(trim(reason)) > 0),
  KEY `delivery_acceptance_items_issue_idx` (`issue_id`,`issue_version`),
  KEY `delivery_acceptance_items_round_idx` (`round_id`,`id`),
  UNIQUE KEY `uq_delivery_acceptance_items_2` (`round_id`,`scope_item_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `delivery_acceptance_rounds` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `delivery_id` INT NOT NULL,
  `scope_version_id` INT NOT NULL,
  `round_no` INT NOT NULL,
  `delivery_version` INT NOT NULL,
  `status` LONGTEXT NOT NULL,
  `delivery_notes` LONGTEXT NOT NULL DEFAULT (''),
  `submitted_by` INT NOT NULL,
  `submitted_at` LONGTEXT NOT NULL,
  `completed_by` INT NULL,
  `completed_at` LONGTEXT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_delivery_acceptance_rounds_0` CHECK (round_no > 0),
  CONSTRAINT `ck_delivery_acceptance_rounds_1` CHECK (delivery_version > 0),
  CONSTRAINT `ck_delivery_acceptance_rounds_2` CHECK (status IN ('pending','passed','failed','superseded')),
  `__unique_0` INT GENERATED ALWAYS AS (CASE WHEN status='pending' THEN 1 ELSE NULL END) STORED,
  UNIQUE KEY `delivery_acceptance_rounds_pending_idx` (`delivery_id`,`__unique_0`),
  KEY `delivery_acceptance_rounds_delivery_idx` (`delivery_id`,`round_no`),
  UNIQUE KEY `uq_delivery_acceptance_rounds_2` (`delivery_id`,`round_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `delivery_assignments` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `project_id` INT NOT NULL,
  `delivery_id` INT NOT NULL,
  `requirement_id` INT NOT NULL,
  `scope_item_id` INT NOT NULL,
  `released_at` VARCHAR(40) NULL,
  `created_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  KEY `delivery_assignments_delivery_idx` (`delivery_id`,`released_at`,`requirement_id`),
  `__unique_1` INT GENERATED ALWAYS AS (CASE WHEN released_at IS NULL THEN 1 ELSE NULL END) STORED,
  UNIQUE KEY `delivery_assignments_active_requirement_idx` (`requirement_id`,`__unique_1`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `delivery_blocking_issues` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `delivery_id` INT NOT NULL,
  `issue_id` INT NOT NULL,
  `issue_version` INT NOT NULL,
  `impact` LONGTEXT NOT NULL DEFAULT (''),
  `created_by` INT NOT NULL,
  `created_at` LONGTEXT NOT NULL,
  `resolved_at` LONGTEXT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_delivery_blocking_issues_0` CHECK (issue_version > 0),
  KEY `delivery_blocking_issue_delivery_idx` (`delivery_id`,`id`),
  `__unique_1` INT GENERATED ALWAYS AS (CASE WHEN resolved_at IS NULL THEN 1 ELSE NULL END) STORED,
  UNIQUE KEY `delivery_blocking_issue_active_idx` (`delivery_id`,`issue_id`,`__unique_1`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `delivery_risk_acceptances` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `blocking_issue_id` INT NOT NULL,
  `issue_version` INT NOT NULL,
  `reason` LONGTEXT NOT NULL,
  `evidence_kind` LONGTEXT NOT NULL,
  `evidence_label` LONGTEXT NOT NULL,
  `evidence_content` LONGTEXT NULL,
  `evidence_url` LONGTEXT NULL,
  `evidence_mime_type` LONGTEXT NULL,
  `evidence_snapshot_content` LONGBLOB NULL,
  `evidence_content_hash` LONGTEXT NULL,
  `accepted_by` INT NOT NULL,
  `accepted_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_delivery_risk_acceptances_0` CHECK (issue_version > 0),
  CONSTRAINT `ck_delivery_risk_acceptances_1` CHECK (evidence_kind IN ('text','url','file')),
  CONSTRAINT `ck_delivery_risk_acceptances_2` CHECK ((evidence_kind='text' AND evidence_content IS NOT NULL AND evidence_url IS NULL AND evidence_snapshot_content IS NOT NULL AND evidence_content_hash IS NOT NULL) OR (evidence_kind='url' AND evidence_content IS NULL AND evidence_url IS NOT NULL AND evidence_snapshot_content IS NULL AND evidence_content_hash IS NULL) OR (evidence_kind='file' AND evidence_content IS NULL AND evidence_url IS NULL AND evidence_snapshot_content IS NOT NULL AND evidence_content_hash IS NOT NULL)),
  KEY `delivery_risk_acceptances_issue_idx` (`blocking_issue_id`,`issue_version`),
  UNIQUE KEY `uq_delivery_risk_acceptances_1` (`blocking_issue_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `delivery_scope_changes` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `delivery_id` INT NOT NULL,
  `scope_version_id` INT NOT NULL,
  `change_type` LONGTEXT NOT NULL,
  `requirement_id` INT NOT NULL,
  `original_scope_item_id` INT NULL,
  `reason` LONGTEXT NOT NULL,
  `follow_up_delivery_id` INT NULL,
  `follow_up_owner_user_id` INT NULL,
  `follow_up_date` LONGTEXT NULL,
  `created_by` INT NOT NULL,
  `created_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_delivery_scope_changes_0` CHECK (change_type IN ('add','remove','postpone','waive')),
  KEY `delivery_scope_changes_delivery_idx` (`delivery_id`,`scope_version_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `delivery_scope_items` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `scope_version_id` INT NOT NULL,
  `requirement_id` INT NOT NULL,
  `requirement_no` LONGTEXT NOT NULL,
  `requirement_name` LONGTEXT NOT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `description_html` LONGTEXT NOT NULL DEFAULT (''),
  `acceptance_criteria` LONGTEXT NOT NULL DEFAULT (''),
  `requirement_version` INT NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_delivery_scope_items_0` CHECK (requirement_version > 0),
  KEY `delivery_scope_items_requirement_idx` (`requirement_id`,`scope_version_id`),
  UNIQUE KEY `uq_delivery_scope_items_1` (`scope_version_id`,`requirement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `delivery_scope_versions` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `delivery_id` INT NOT NULL,
  `scope_version` INT NOT NULL,
  `confirmed_by` INT NOT NULL,
  `confirmed_at` LONGTEXT NOT NULL,
  `change_reason` LONGTEXT NOT NULL DEFAULT (''),
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_delivery_scope_versions_0` CHECK (scope_version > 0),
  KEY `delivery_scope_versions_delivery_idx` (`delivery_id`,`scope_version`),
  UNIQUE KEY `uq_delivery_scope_versions_1` (`delivery_id`,`scope_version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `issue_activities` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `issue_id` INT NOT NULL,
  `activity_type` LONGTEXT NOT NULL,
  `content` LONGTEXT NOT NULL DEFAULT (''),
  `old_status` LONGTEXT NULL,
  `new_status` LONGTEXT NULL,
  `actor_type` LONGTEXT NULL,
  `actor_name` LONGTEXT NULL,
  `created_at` VARCHAR(40) NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `issue_activities_user_idx` (`user_id`,`issue_id`),
  KEY `activities_issue_idx` (`issue_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `issue_artifact_links` (
  `issue_id` INT NOT NULL,
  `artifact_id` INT NOT NULL,
  `relation_type` LONGTEXT NOT NULL DEFAULT ('reference'),
  `created_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`issue_id`,`artifact_id`),
  KEY `issue_artifact_links_user_idx` (`user_id`),
  KEY `issue_artifact_links_artifact_idx` (`artifact_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `issue_assets` (
  `issue_id` INT NOT NULL,
  `asset_id` INT NOT NULL,
  `relation_type` LONGTEXT NOT NULL DEFAULT ('reference'),
  `created_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`issue_id`,`asset_id`),
  KEY `issue_assets_user_idx` (`user_id`),
  KEY `issue_assets_asset_idx` (`asset_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `issues` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `requirement_id` INT NOT NULL,
  `stage` VARCHAR(255) NOT NULL,
  `issue_key` LONGTEXT NULL,
  `title` LONGTEXT NOT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `issue_type` LONGTEXT NULL,
  `status` VARCHAR(255) NOT NULL DEFAULT 'open',
  `solution` LONGTEXT NULL,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` VARCHAR(40) NOT NULL,
  `resolved_at` LONGTEXT NULL,
  `closed_at` LONGTEXT NULL,
  `is_deleted` INT NOT NULL DEFAULT 0,
  `description_html` LONGTEXT NOT NULL DEFAULT (''),
  `user_id` INT NOT NULL DEFAULT 0,
  `version` INT NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  KEY `issues_user_idx` (`user_id`,`requirement_id`),
  KEY `issues_requirement_updated_idx` (`requirement_id`,`updated_at`),
  KEY `issues_scope_idx` (`requirement_id`,`stage`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `mcp_audit` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `tool` LONGTEXT NOT NULL,
  `requirement_id` INT NULL,
  `target_type` LONGTEXT NULL,
  `target_id` LONGTEXT NULL,
  `params_hash` LONGTEXT NOT NULL,
  `idempotency_key` VARCHAR(255) NULL,
  `confirmation_id` INT NULL,
  `actor_name` LONGTEXT NULL,
  `outcome` LONGTEXT NOT NULL,
  `error_code` LONGTEXT NULL,
  `result_summary` LONGTEXT NULL,
  `created_at` VARCHAR(40) NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_mcp_audit_0` CHECK (outcome IN ('prepared', 'success', 'error')),
  KEY `mcp_audit_user_idx` (`user_id`),
  KEY `mcp_audit_requirement_created_idx` (`requirement_id`,`created_at`),
  UNIQUE KEY `uq_mcp_audit_2` (`idempotency_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `mcp_write_confirmations` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `token_hash` VARCHAR(255) NOT NULL,
  `tool` LONGTEXT NOT NULL,
  `requirement_id` INT NOT NULL,
  `target_type` LONGTEXT NOT NULL,
  `target_id` LONGTEXT NOT NULL,
  `params_hash` LONGTEXT NOT NULL,
  `idempotency_key` VARCHAR(255) NOT NULL,
  `expires_at` VARCHAR(40) NOT NULL,
  `used_at` LONGTEXT NULL,
  `created_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `mcp_write_confirmations_user_idx` (`user_id`),
  KEY `mcp_write_confirmations_expires_idx` (`expires_at`),
  UNIQUE KEY `uq_mcp_write_confirmations_2` (`idempotency_key`),
  UNIQUE KEY `uq_mcp_write_confirmations_3` (`token_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `meeting_requirements` (
  `meeting_id` INT NOT NULL,
  `requirement_id` INT NOT NULL,
  `created_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`meeting_id`,`requirement_id`),
  KEY `meeting_requirements_user_idx` (`user_id`),
  KEY `idx_meeting_requirements_requirement` (`requirement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `meetings` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `title` LONGTEXT NOT NULL,
  `meeting_type` VARCHAR(255) NOT NULL,
  `meeting_time` VARCHAR(40) NOT NULL,
  `content_html` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_meetings_0` CHECK (meeting_type IN ('weekly', 'group', 'requirement', 'training')),
  KEY `meetings_user_idx` (`user_id`,`meeting_time`),
  KEY `idx_meetings_type_time` (`meeting_type`,`meeting_time`),
  KEY `idx_meetings_time` (`meeting_time`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `notes` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `title` LONGTEXT NOT NULL DEFAULT (''),
  `content` LONGTEXT NOT NULL DEFAULT (''),
  `type` LONGTEXT NOT NULL DEFAULT ('inspiration'),
  `color` LONGTEXT NOT NULL DEFAULT ('yellow'),
  `is_pinned` INT NOT NULL DEFAULT 0,
  `is_archived` INT NOT NULL DEFAULT 0,
  `converted_task_id` INT NULL,
  `created_at` VARCHAR(40) NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `archived_at` LONGTEXT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_notes_0` CHECK (type IN ('inspiration', 'work_memo')),
  CONSTRAINT `ck_notes_1` CHECK (color IN ('yellow', 'pink', 'blue', 'green', 'purple', 'slate')),
  CONSTRAINT `ck_notes_2` CHECK (is_pinned IN (0, 1)),
  CONSTRAINT `ck_notes_3` CHECK (is_archived IN (0, 1)),
  KEY `notes_user_idx` (`user_id`,`is_archived`,`is_pinned`),
  KEY `idx_notes_converted_task` (`converted_task_id`),
  KEY `idx_notes_archived_pinned_created` (`is_archived`,`is_pinned`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `online_tools` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(255) NOT NULL,
  `url` LONGTEXT NOT NULL,
  `icon` LONGTEXT NULL,
  `category` LONGTEXT NOT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `enabled` INT NOT NULL DEFAULT 1,
  `is_favorite` INT NOT NULL DEFAULT 0,
  `sort_order` INT NOT NULL DEFAULT 0,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_online_tools_0` CHECK (enabled IN (0, 1)),
  CONSTRAINT `ck_online_tools_1` CHECK (is_favorite IN (0, 1)),
  UNIQUE KEY `idx_online_tools_name` (`user_id`,`name`),
  KEY `online_tools_user_idx` (`user_id`),
  KEY `idx_online_tools_favorite` (`is_favorite`,`sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `optimization_points` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `name` LONGTEXT NOT NULL,
  `module` LONGTEXT NOT NULL DEFAULT (''),
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `description_html` LONGTEXT NOT NULL DEFAULT (''),
  `remark` LONGTEXT NOT NULL DEFAULT (''),
  `status` VARCHAR(255) NOT NULL DEFAULT 'pending',
  `requirement_id` INT NULL,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` VARCHAR(40) NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_optimization_points_0` CHECK (status IN ('pending', 'evaluating', 'postponed', 'rejected', 'converted')),
  KEY `optimization_points_user_idx` (`user_id`,`updated_at`),
  KEY `idx_optimization_points_requirement` (`requirement_id`),
  KEY `idx_optimization_points_status_updated` (`status`,`updated_at`),
  KEY `idx_optimization_points_updated` (`updated_at`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `project_closures` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `project_id` INT NOT NULL,
  `action` LONGTEXT NOT NULL,
  `from_status` LONGTEXT NOT NULL,
  `to_status` LONGTEXT NOT NULL,
  `reason` LONGTEXT NOT NULL DEFAULT (''),
  `check_summary` LONGTEXT NOT NULL DEFAULT ('{}'),
  `actor_user_id` INT NOT NULL,
  `actor_name_snapshot` LONGTEXT NOT NULL,
  `created_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_project_closures_0` CHECK (action IN ('close','reopen')),
  KEY `project_closures_project_idx` (`project_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `project_commands` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `project_id` INT NULL,
  `actor_user_id` INT NOT NULL,
  `command` VARCHAR(255) NOT NULL,
  `idempotency_key` VARCHAR(255) NOT NULL,
  `request_hash` LONGTEXT NOT NULL,
  `response` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_commands_0` (`actor_user_id`,`command`,`idempotency_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `project_documents` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `project_id` INT NOT NULL,
  `kind` VARCHAR(255) NOT NULL,
  `title` LONGTEXT NOT NULL,
  `content` LONGTEXT NOT NULL DEFAULT (''),
  `url` LONGTEXT NULL,
  `meeting_time` LONGTEXT NULL,
  `version` INT NOT NULL DEFAULT 1,
  `created_by` INT NOT NULL,
  `updated_by` INT NOT NULL,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` VARCHAR(40) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_project_documents_0` CHECK (kind IN ('note','decision','meeting','link')),
  CONSTRAINT `ck_project_documents_1` CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  CONSTRAINT `ck_project_documents_2` CHECK (version > 0),
  CONSTRAINT `ck_project_documents_3` CHECK (kind <> 'link' OR (url IS NOT NULL AND char_length(trim(url)) > 0)),
  CONSTRAINT `ck_project_documents_4` CHECK (kind = 'link' OR url IS NULL),
  CONSTRAINT `ck_project_documents_5` CHECK (kind = 'meeting' OR meeting_time IS NULL),
  KEY `project_documents_kind_idx` (`project_id`,`kind`,`id`),
  KEY `project_documents_project_idx` (`project_id`,`updated_at`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `project_events` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `project_id` INT NOT NULL,
  `action` LONGTEXT NOT NULL,
  `actor_user_id` INT NULL,
  `actor_name_snapshot` LONGTEXT NOT NULL,
  `payload` LONGTEXT NOT NULL DEFAULT ('{}'),
  `created_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  KEY `project_events_cursor_idx` (`project_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `project_member_roles` (
  `project_id` INT NOT NULL,
  `user_id` INT NOT NULL,
  `role` VARCHAR(255) NOT NULL,
  PRIMARY KEY (`project_id`,`user_id`,`role`),
  CONSTRAINT `ck_project_member_roles_0` CHECK (role IN ('owner','product_owner','contributor','viewer')),
  KEY `project_roles_project_role_idx` (`project_id`,`role`,`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `project_members` (
  `project_id` INT NOT NULL,
  `user_id` INT NOT NULL,
  `status` VARCHAR(255) NOT NULL DEFAULT 'active',
  `joined_at` LONGTEXT NOT NULL,
  `removed_at` LONGTEXT NULL,
  PRIMARY KEY (`project_id`,`user_id`),
  CONSTRAINT `ck_project_members_0` CHECK (status IN ('active','removed')),
  KEY `project_members_user_status_idx` (`user_id`,`status`,`project_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `project_task_actions` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `task_id` INT NOT NULL,
  `action` LONGTEXT NOT NULL,
  `actor_user_id` INT NOT NULL,
  `actor_name_snapshot` LONGTEXT NOT NULL,
  `reason` LONGTEXT NOT NULL DEFAULT (''),
  `payload_json` LONGTEXT NOT NULL DEFAULT ('{}'),
  `created_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_project_task_actions_0` CHECK (action IN ('created','edit','start','block','resume','submit','approve','return','cancel','reopen')),
  KEY `project_task_actions_task_idx` (`task_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `project_task_reviews` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `submission_id` INT NOT NULL,
  `reviewer_user_id` INT NOT NULL,
  `result` LONGTEXT NOT NULL,
  `reason` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_project_task_reviews_0` CHECK (result IN ('approved','returned')),
  UNIQUE KEY `uq_project_task_reviews_0` (`submission_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `project_task_submissions` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `task_id` INT NOT NULL,
  `submitted_by` INT NOT NULL,
  `summary` LONGTEXT NOT NULL DEFAULT (''),
  `evidence_json` LONGTEXT NOT NULL DEFAULT ('[]'),
  `created_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  KEY `project_task_submissions_task_idx` (`task_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `project_tasks` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `project_id` INT NOT NULL,
  `requirement_id` INT NULL,
  `title` LONGTEXT NOT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `type` LONGTEXT NOT NULL,
  `assignee_user_id` INT NOT NULL,
  `confirmer_user_id` INT NOT NULL,
  `due_date` LONGTEXT NULL,
  `status` VARCHAR(255) NOT NULL DEFAULT 'pending',
  `previous_status` LONGTEXT NULL,
  `version` INT NOT NULL DEFAULT 1,
  `created_by` INT NOT NULL,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_project_tasks_0` CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  CONSTRAINT `ck_project_tasks_1` CHECK (type IN ('design','development','testing','deployment','other')),
  CONSTRAINT `ck_project_tasks_2` CHECK (status IN ('pending','in_progress','pending_confirmation','completed','blocked','cancelled')),
  CONSTRAINT `ck_project_tasks_3` CHECK (previous_status IN ('pending','in_progress')),
  CONSTRAINT `ck_project_tasks_4` CHECK (version>0),
  KEY `project_tasks_requirement_idx` (`project_id`,`requirement_id`,`status`,`id`),
  KEY `project_tasks_confirmer_idx` (`project_id`,`confirmer_user_id`,`status`,`id`),
  KEY `project_tasks_assignee_idx` (`project_id`,`assignee_user_id`,`status`,`id`),
  KEY `project_tasks_project_status_idx` (`project_id`,`status`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `projects` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `project_no` VARCHAR(255) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `goal` LONGTEXT NOT NULL DEFAULT (''),
  `scope_summary` LONGTEXT NOT NULL DEFAULT (''),
  `customer_name` LONGTEXT NOT NULL DEFAULT (''),
  `customer_contact` LONGTEXT NOT NULL DEFAULT (''),
  `planned_start_date` LONGTEXT NULL,
  `target_delivery_date` LONGTEXT NULL,
  `owner_user_id` INT NOT NULL,
  `product_owner_user_id` INT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('planning'),
  `previous_status` LONGTEXT NULL,
  `version` INT NOT NULL DEFAULT 1,
  `archived_at` VARCHAR(40) NULL,
  `created_by` INT NOT NULL,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` VARCHAR(40) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_projects_0` CHECK (status IN ('planning','active','awaiting_acceptance','closed','paused','cancelled')),
  CONSTRAINT `ck_projects_1` CHECK (version>0),
  KEY `projects_archive_updated_idx` (`archived_at`,`updated_at`,`id`),
  UNIQUE KEY `uq_projects_1` (`project_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `requirement_audit` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `requirement_id` INT NOT NULL,
  `action` LONGTEXT NOT NULL,
  `payload` LONGTEXT NOT NULL,
  `created_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  `actor_user_id` INT NULL,
  PRIMARY KEY (`id`),
  KEY `requirement_audit_user_idx` (`user_id`,`requirement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `requirement_directories` (
  `requirement_id` INT NOT NULL,
  `directory_name` LONGTEXT NOT NULL,
  `relative_path` VARCHAR(700) NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('pending'),
  `failure_stage` LONGTEXT NULL,
  `failure_reason` LONGTEXT NULL,
  `initialized_at` LONGTEXT NULL,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`requirement_id`),
  KEY `requirement_directories_user_idx` (`user_id`),
  UNIQUE KEY `requirement_directories_path_idx` (`relative_path`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `requirement_files` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `requirement_id` INT NOT NULL,
  `phase` VARCHAR(255) NOT NULL,
  `category` VARCHAR(255) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `file_name` LONGTEXT NOT NULL,
  `is_final` INT NOT NULL DEFAULT 0,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `kind` LONGTEXT NOT NULL DEFAULT ('file'),
  `link_url` LONGTEXT NULL,
  `resource_type` LONGTEXT NOT NULL DEFAULT ('file'),
  `storage_type` LONGTEXT NOT NULL DEFAULT ('local'),
  `relative_path` LONGTEXT NULL,
  `text_content` LONGTEXT NULL,
  `mime_type` LONGTEXT NULL,
  `description` LONGTEXT NULL,
  `status` VARCHAR(255) NOT NULL DEFAULT 'draft',
  `is_deleted` INT NOT NULL DEFAULT 0,
  `user_id` INT NOT NULL DEFAULT 0,
  `version` INT NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  KEY `requirement_files_user_idx` (`user_id`,`requirement_id`),
  KEY `assets_scope_idx` (`requirement_id`,`phase`,`status`),
  KEY `requirement_files_scope_idx` (`requirement_id`,`phase`,`category`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `requirement_history` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `requirement_id` INT NOT NULL,
  `from_stage` LONGTEXT NOT NULL,
  `to_stage` LONGTEXT NOT NULL,
  `actor` LONGTEXT NOT NULL,
  `note` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  `actor_user_id` INT NULL,
  PRIMARY KEY (`id`),
  KEY `requirement_history_user_idx` (`user_id`,`requirement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `requirement_workspaces` (
  `requirement_id` INT NOT NULL,
  `content` LONGTEXT NOT NULL,
  `version` INT NOT NULL DEFAULT 1,
  `updated_at` LONGTEXT NOT NULL,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`requirement_id`),
  KEY `requirement_workspaces_user_idx` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `requirements` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `requirement_no` VARCHAR(255) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `type` LONGTEXT NOT NULL,
  `priority` LONGTEXT NOT NULL,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `status` LONGTEXT NOT NULL,
  `current_stage` LONGTEXT NOT NULL,
  `parent_id` INT NULL,
  `proposed_at` LONGTEXT NOT NULL,
  `expected_at` LONGTEXT NULL,
  `started_at` LONGTEXT NULL,
  `completed_at` LONGTEXT NULL,
  `planned_release_at` LONGTEXT NULL,
  `released_at` LONGTEXT NULL,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `deleted_at` VARCHAR(40) NULL,
  `description_html` LONGTEXT NOT NULL DEFAULT (''),
  `user_id` INT NOT NULL DEFAULT 0,
  `pinned` INT NOT NULL DEFAULT 0,
  `project_id` INT NULL,
  `assignee_user_id` INT NULL,
  `developer_user_id` INT NULL,
  `acceptance_criteria` LONGTEXT NOT NULL DEFAULT (''),
  `version` INT NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  KEY `requirements_project_parent_idx` (`project_id`,`parent_id`),
  KEY `requirements_project_deleted_idx` (`project_id`,`deleted_at`,`id`),
  KEY `requirements_user_deleted_idx` (`user_id`,`deleted_at`),
  KEY `requirements_user_idx` (`user_id`),
  KEY `requirements_parent_idx` (`parent_id`),
  UNIQUE KEY `uq_requirements_5` (`requirement_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE `users` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `username` VARCHAR(255) NOT NULL,
  `display_name` LONGTEXT NOT NULL,
  `password_hash` LONGTEXT NOT NULL,
  `password_salt` LONGTEXT NOT NULL,
  `created_at` LONGTEXT NOT NULL,
  `updated_at` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('active'),
  `is_admin` INT NOT NULL DEFAULT 0,
  `auth_version` INT NOT NULL DEFAULT 1,
  `version` INT NOT NULL DEFAULT 1,
  `must_change_password` INT NOT NULL DEFAULT 0 CHECK (`must_change_password` IN (0,1)),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_0` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE app_sequences (name VARCHAR(64) NOT NULL PRIMARY KEY, value BIGINT NOT NULL DEFAULT 0) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

INSERT INTO app_sequences (name,value) VALUES ('requirements',0),('projects',0);

-- statement-breakpoint

CREATE TABLE teams (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, name VARCHAR(200) NOT NULL, description LONGTEXT NOT NULL DEFAULT (''), status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')), version INT NOT NULL DEFAULT 1, created_at VARCHAR(32) NOT NULL, updated_at VARCHAR(32) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE team_members (team_id INT NOT NULL, user_id INT NOT NULL, role VARCHAR(20) NOT NULL CHECK (role IN ('team_admin','member')), version INT NOT NULL DEFAULT 1, joined_at VARCHAR(32) NOT NULL, updated_at VARCHAR(32) NOT NULL, PRIMARY KEY (team_id,user_id), FOREIGN KEY (team_id) REFERENCES teams (id), FOREIGN KEY (user_id) REFERENCES users (id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE team_admin_audit (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, team_id INT NOT NULL, actor_user_id INT NOT NULL, actor_name_snapshot LONGTEXT NOT NULL, action VARCHAR(100) NOT NULL, target_user_id INT NULL, reason LONGTEXT NOT NULL DEFAULT (''), payload_json LONGTEXT NOT NULL DEFAULT ('{}'), created_at VARCHAR(32) NOT NULL, KEY team_admin_audit_team_idx (team_id,id), FOREIGN KEY (team_id) REFERENCES teams (id), FOREIGN KEY (actor_user_id) REFERENCES users (id), FOREIGN KEY (target_user_id) REFERENCES users (id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

CREATE TABLE auth_sessions (id VARCHAR(128) NOT NULL PRIMARY KEY, user_id INT NOT NULL, auth_version INT NOT NULL, expires_at VARCHAR(32) NOT NULL, revoked_at VARCHAR(32) NULL, created_at VARCHAR(32) NOT NULL, KEY auth_sessions_user_idx (user_id,revoked_at), FOREIGN KEY (user_id) REFERENCES users (id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- statement-breakpoint

ALTER TABLE `artifact_links` ADD CONSTRAINT `fk_artifact_links_0` FOREIGN KEY (`folder_node_id`) REFERENCES `artifact_nodes` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `artifact_links` ADD CONSTRAINT `fk_artifact_links_1` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `artifact_nodes` ADD CONSTRAINT `fk_artifact_nodes_0` FOREIGN KEY (`parent_id`) REFERENCES `artifact_nodes` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `artifact_nodes` ADD CONSTRAINT `fk_artifact_nodes_1` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `daily_tasks` ADD CONSTRAINT `fk_daily_tasks_0` FOREIGN KEY (`project_task_id`) REFERENCES `project_tasks` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `daily_tasks` ADD CONSTRAINT `fk_daily_tasks_1` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `daily_time_entries` ADD CONSTRAINT `fk_daily_time_entries_0` FOREIGN KEY (`project_task_id`) REFERENCES `project_tasks` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `daily_time_entries` ADD CONSTRAINT `fk_daily_time_entries_1` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `daily_time_entries` ADD CONSTRAINT `fk_daily_time_entries_2` FOREIGN KEY (`task_id`) REFERENCES `daily_tasks` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `daily_time_entry_audits` ADD CONSTRAINT `fk_daily_time_entry_audits_0` FOREIGN KEY (`entry_id`) REFERENCES `daily_time_entries` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `deliveries` ADD CONSTRAINT `fk_deliveries_0` FOREIGN KEY (`current_scope_version_id`) REFERENCES `delivery_scope_versions` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `deliveries` ADD CONSTRAINT `fk_deliveries_1` FOREIGN KEY (`acceptance_owner_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `deliveries` ADD CONSTRAINT `fk_deliveries_2` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `deliveries` ADD CONSTRAINT `fk_deliveries_3` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_customer_confirmations` ADD CONSTRAINT `fk_delivery_acceptance_customer_confirmations_0` FOREIGN KEY (`recorded_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_customer_confirmations` ADD CONSTRAINT `fk_delivery_acceptance_customer_confirmations_1` FOREIGN KEY (`round_id`) REFERENCES `delivery_acceptance_rounds` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_evidence` ADD CONSTRAINT `fk_delivery_acceptance_evidence_0` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_evidence` ADD CONSTRAINT `fk_delivery_acceptance_evidence_1` FOREIGN KEY (`round_id`) REFERENCES `delivery_acceptance_rounds` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_items` ADD CONSTRAINT `fk_delivery_acceptance_items_0` FOREIGN KEY (`issue_id`) REFERENCES `issues` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_items` ADD CONSTRAINT `fk_delivery_acceptance_items_1` FOREIGN KEY (`recorded_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_items` ADD CONSTRAINT `fk_delivery_acceptance_items_2` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_items` ADD CONSTRAINT `fk_delivery_acceptance_items_3` FOREIGN KEY (`scope_item_id`) REFERENCES `delivery_scope_items` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_items` ADD CONSTRAINT `fk_delivery_acceptance_items_4` FOREIGN KEY (`round_id`) REFERENCES `delivery_acceptance_rounds` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_rounds` ADD CONSTRAINT `fk_delivery_acceptance_rounds_0` FOREIGN KEY (`completed_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_rounds` ADD CONSTRAINT `fk_delivery_acceptance_rounds_1` FOREIGN KEY (`submitted_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_rounds` ADD CONSTRAINT `fk_delivery_acceptance_rounds_2` FOREIGN KEY (`scope_version_id`) REFERENCES `delivery_scope_versions` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_acceptance_rounds` ADD CONSTRAINT `fk_delivery_acceptance_rounds_3` FOREIGN KEY (`delivery_id`) REFERENCES `deliveries` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_assignments` ADD CONSTRAINT `fk_delivery_assignments_0` FOREIGN KEY (`scope_item_id`) REFERENCES `delivery_scope_items` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_assignments` ADD CONSTRAINT `fk_delivery_assignments_1` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_assignments` ADD CONSTRAINT `fk_delivery_assignments_2` FOREIGN KEY (`delivery_id`) REFERENCES `deliveries` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_assignments` ADD CONSTRAINT `fk_delivery_assignments_3` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_blocking_issues` ADD CONSTRAINT `fk_delivery_blocking_issues_0` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_blocking_issues` ADD CONSTRAINT `fk_delivery_blocking_issues_1` FOREIGN KEY (`issue_id`) REFERENCES `issues` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_blocking_issues` ADD CONSTRAINT `fk_delivery_blocking_issues_2` FOREIGN KEY (`delivery_id`) REFERENCES `deliveries` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_risk_acceptances` ADD CONSTRAINT `fk_delivery_risk_acceptances_0` FOREIGN KEY (`accepted_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_risk_acceptances` ADD CONSTRAINT `fk_delivery_risk_acceptances_1` FOREIGN KEY (`blocking_issue_id`) REFERENCES `delivery_blocking_issues` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_scope_changes` ADD CONSTRAINT `fk_delivery_scope_changes_0` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_scope_changes` ADD CONSTRAINT `fk_delivery_scope_changes_1` FOREIGN KEY (`follow_up_owner_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_scope_changes` ADD CONSTRAINT `fk_delivery_scope_changes_2` FOREIGN KEY (`follow_up_delivery_id`) REFERENCES `deliveries` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_scope_changes` ADD CONSTRAINT `fk_delivery_scope_changes_3` FOREIGN KEY (`original_scope_item_id`) REFERENCES `delivery_scope_items` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_scope_changes` ADD CONSTRAINT `fk_delivery_scope_changes_4` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_scope_changes` ADD CONSTRAINT `fk_delivery_scope_changes_5` FOREIGN KEY (`scope_version_id`) REFERENCES `delivery_scope_versions` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_scope_changes` ADD CONSTRAINT `fk_delivery_scope_changes_6` FOREIGN KEY (`delivery_id`) REFERENCES `deliveries` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_scope_items` ADD CONSTRAINT `fk_delivery_scope_items_0` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_scope_items` ADD CONSTRAINT `fk_delivery_scope_items_1` FOREIGN KEY (`scope_version_id`) REFERENCES `delivery_scope_versions` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_scope_versions` ADD CONSTRAINT `fk_delivery_scope_versions_0` FOREIGN KEY (`confirmed_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `delivery_scope_versions` ADD CONSTRAINT `fk_delivery_scope_versions_1` FOREIGN KEY (`delivery_id`) REFERENCES `deliveries` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `issue_activities` ADD CONSTRAINT `fk_issue_activities_0` FOREIGN KEY (`issue_id`) REFERENCES `issues` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `issue_artifact_links` ADD CONSTRAINT `fk_issue_artifact_links_0` FOREIGN KEY (`artifact_id`) REFERENCES `artifact_nodes` (`id`) ON UPDATE NO ACTION ON DELETE CASCADE;

-- statement-breakpoint

ALTER TABLE `issue_artifact_links` ADD CONSTRAINT `fk_issue_artifact_links_1` FOREIGN KEY (`issue_id`) REFERENCES `issues` (`id`) ON UPDATE NO ACTION ON DELETE CASCADE;

-- statement-breakpoint

ALTER TABLE `issue_assets` ADD CONSTRAINT `fk_issue_assets_0` FOREIGN KEY (`asset_id`) REFERENCES `requirement_files` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `issue_assets` ADD CONSTRAINT `fk_issue_assets_1` FOREIGN KEY (`issue_id`) REFERENCES `issues` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `issues` ADD CONSTRAINT `fk_issues_0` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `mcp_audit` ADD CONSTRAINT `fk_mcp_audit_0` FOREIGN KEY (`confirmation_id`) REFERENCES `mcp_write_confirmations` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `meeting_requirements` ADD CONSTRAINT `fk_meeting_requirements_0` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE CASCADE;

-- statement-breakpoint

ALTER TABLE `meeting_requirements` ADD CONSTRAINT `fk_meeting_requirements_1` FOREIGN KEY (`meeting_id`) REFERENCES `meetings` (`id`) ON UPDATE NO ACTION ON DELETE CASCADE;

-- statement-breakpoint

ALTER TABLE `notes` ADD CONSTRAINT `fk_notes_0` FOREIGN KEY (`converted_task_id`) REFERENCES `daily_tasks` (`id`) ON UPDATE NO ACTION ON DELETE SET NULL;

-- statement-breakpoint

ALTER TABLE `optimization_points` ADD CONSTRAINT `fk_optimization_points_0` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE SET NULL;

-- statement-breakpoint

ALTER TABLE `project_closures` ADD CONSTRAINT `fk_project_closures_0` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_closures` ADD CONSTRAINT `fk_project_closures_1` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_commands` ADD CONSTRAINT `fk_project_commands_0` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_commands` ADD CONSTRAINT `fk_project_commands_1` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_documents` ADD CONSTRAINT `fk_project_documents_0` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_documents` ADD CONSTRAINT `fk_project_documents_1` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_documents` ADD CONSTRAINT `fk_project_documents_2` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_events` ADD CONSTRAINT `fk_project_events_0` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_events` ADD CONSTRAINT `fk_project_events_1` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_member_roles` ADD CONSTRAINT `fk_project_member_roles_0` FOREIGN KEY (`project_id`,`user_id`) REFERENCES `project_members` (`project_id`,`user_id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_members` ADD CONSTRAINT `fk_project_members_0` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_members` ADD CONSTRAINT `fk_project_members_1` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_task_actions` ADD CONSTRAINT `fk_project_task_actions_0` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_task_actions` ADD CONSTRAINT `fk_project_task_actions_1` FOREIGN KEY (`task_id`) REFERENCES `project_tasks` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_task_reviews` ADD CONSTRAINT `fk_project_task_reviews_0` FOREIGN KEY (`reviewer_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_task_reviews` ADD CONSTRAINT `fk_project_task_reviews_1` FOREIGN KEY (`submission_id`) REFERENCES `project_task_submissions` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_task_submissions` ADD CONSTRAINT `fk_project_task_submissions_0` FOREIGN KEY (`submitted_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_task_submissions` ADD CONSTRAINT `fk_project_task_submissions_1` FOREIGN KEY (`task_id`) REFERENCES `project_tasks` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_tasks` ADD CONSTRAINT `fk_project_tasks_0` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_tasks` ADD CONSTRAINT `fk_project_tasks_1` FOREIGN KEY (`confirmer_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_tasks` ADD CONSTRAINT `fk_project_tasks_2` FOREIGN KEY (`assignee_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_tasks` ADD CONSTRAINT `fk_project_tasks_3` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `project_tasks` ADD CONSTRAINT `fk_project_tasks_4` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `projects` ADD CONSTRAINT `fk_projects_0` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `projects` ADD CONSTRAINT `fk_projects_1` FOREIGN KEY (`product_owner_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `projects` ADD CONSTRAINT `fk_projects_2` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `requirement_audit` ADD CONSTRAINT `fk_requirement_audit_0` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `requirement_audit` ADD CONSTRAINT `fk_requirement_audit_1` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `requirement_directories` ADD CONSTRAINT `fk_requirement_directories_0` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `requirement_files` ADD CONSTRAINT `fk_requirement_files_0` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `requirement_history` ADD CONSTRAINT `fk_requirement_history_0` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `requirement_history` ADD CONSTRAINT `fk_requirement_history_1` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `requirement_workspaces` ADD CONSTRAINT `fk_requirement_workspaces_0` FOREIGN KEY (`requirement_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `requirements` ADD CONSTRAINT `fk_requirements_0` FOREIGN KEY (`developer_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `requirements` ADD CONSTRAINT `fk_requirements_1` FOREIGN KEY (`assignee_user_id`) REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `requirements` ADD CONSTRAINT `fk_requirements_2` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

ALTER TABLE `requirements` ADD CONSTRAINT `fk_requirements_3` FOREIGN KEY (`parent_id`) REFERENCES `requirements` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION;

-- statement-breakpoint

CREATE TRIGGER deliveries_default_acceptance_owner BEFORE INSERT ON deliveries FOR EACH ROW BEGIN IF COALESCE(@superpm_importing,0)=0 AND NEW.acceptance_owner_user_id IS NULL THEN SET NEW.acceptance_owner_user_id = (SELECT product_owner_user_id FROM projects WHERE id=NEW.project_id); END IF; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_acceptance_evidence_no_delete` BEFORE DELETE ON `delivery_acceptance_evidence` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='delivery acceptance evidence is immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_acceptance_evidence_no_update` BEFORE UPDATE ON `delivery_acceptance_evidence` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='delivery acceptance evidence is immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_acceptance_evidence_pending_only` BEFORE INSERT ON `delivery_acceptance_evidence` FOR EACH ROW BEGIN IF COALESCE(@superpm_importing,0)=0 AND ((SELECT status FROM delivery_acceptance_rounds WHERE id=NEW.round_id) <> 'pending') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='acceptance evidence must be submitted with a pending round'; END IF; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_acceptance_items_no_delete` BEFORE DELETE ON `delivery_acceptance_items` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='delivery acceptance items are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_acceptance_items_no_update` BEFORE UPDATE ON `delivery_acceptance_items` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='delivery acceptance items are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_acceptance_items_pending_scope_only` BEFORE INSERT ON `delivery_acceptance_items` FOR EACH ROW BEGIN IF COALESCE(@superpm_importing,0)=0 AND ((SELECT status FROM delivery_acceptance_rounds WHERE id=NEW.round_id) <> 'pending'    OR (SELECT scope_version_id FROM delivery_acceptance_rounds WHERE id=NEW.round_id) <>       (SELECT scope_version_id FROM delivery_scope_items WHERE id=NEW.scope_item_id)    OR (SELECT requirement_id FROM delivery_scope_items WHERE id=NEW.scope_item_id) <> NEW.requirement_id) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='acceptance item must match the pending round scope'; END IF; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_acceptance_rounds_no_delete` BEFORE DELETE ON `delivery_acceptance_rounds` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='delivery acceptance rounds are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_acceptance_rounds_scope_matches_delivery` BEFORE INSERT ON `delivery_acceptance_rounds` FOR EACH ROW BEGIN IF COALESCE(@superpm_importing,0)=0 AND ((SELECT delivery_id FROM delivery_scope_versions WHERE id=NEW.scope_version_id) <> NEW.delivery_id    OR NEW.status <> 'pending') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='acceptance round must start pending for its delivery scope'; END IF; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_acceptance_rounds_valid_transition` BEFORE UPDATE ON `delivery_acceptance_rounds` FOR EACH ROW BEGIN IF (OLD.status <> 'pending'    OR NEW.status = 'pending'    OR NEW.delivery_id <> OLD.delivery_id    OR NEW.scope_version_id <> OLD.scope_version_id    OR NEW.round_no <> OLD.round_no    OR NEW.delivery_version <> OLD.delivery_version    OR NEW.delivery_notes <> OLD.delivery_notes    OR NEW.submitted_by <> OLD.submitted_by    OR NEW.submitted_at <> OLD.submitted_at    OR NEW.completed_by IS NULL    OR NEW.completed_at IS NULL    OR (NEW.status = 'superseded' AND EXISTS(SELECT 1 FROM delivery_acceptance_items WHERE round_id=OLD.id))    OR (NEW.status = 'passed' AND (      (SELECT count(*) FROM delivery_acceptance_items WHERE round_id=OLD.id) <>      (SELECT count(*) FROM delivery_scope_items WHERE scope_version_id=OLD.scope_version_id)      OR EXISTS(SELECT 1 FROM delivery_acceptance_items WHERE round_id=OLD.id AND result<>'passed')    ))    OR (NEW.status = 'failed' AND (      (SELECT count(*) FROM delivery_acceptance_items WHERE round_id=OLD.id) <>      (SELECT count(*) FROM delivery_scope_items WHERE scope_version_id=OLD.scope_version_id)      OR NOT EXISTS(SELECT 1 FROM delivery_acceptance_items WHERE round_id=OLD.id AND result='failed')    ))) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='invalid acceptance round transition'; END IF; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_customer_confirmation_no_delete` BEFORE DELETE ON `delivery_acceptance_customer_confirmations` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='customer confirmation is immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_customer_confirmation_no_update` BEFORE UPDATE ON `delivery_acceptance_customer_confirmations` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='customer confirmation is immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_risk_acceptance_no_delete` BEFORE DELETE ON `delivery_risk_acceptances` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='risk acceptance is immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_risk_acceptance_no_update` BEFORE UPDATE ON `delivery_risk_acceptances` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='risk acceptance is immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_scope_changes_no_delete` BEFORE DELETE ON `delivery_scope_changes` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='delivery scope changes are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_scope_changes_no_update` BEFORE UPDATE ON `delivery_scope_changes` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='delivery scope changes are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_scope_items_no_delete` BEFORE DELETE ON `delivery_scope_items` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='delivery scope items are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_scope_items_no_update` BEFORE UPDATE ON `delivery_scope_items` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='delivery scope items are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_scope_versions_no_delete` BEFORE DELETE ON `delivery_scope_versions` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='delivery scope versions are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `delivery_scope_versions_no_update` BEFORE UPDATE ON `delivery_scope_versions` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='delivery scope versions are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `project_task_actions_no_delete` BEFORE DELETE ON `project_task_actions` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='project task actions are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `project_task_actions_no_update` BEFORE UPDATE ON `project_task_actions` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='project task actions are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `project_task_reviews_no_delete` BEFORE DELETE ON `project_task_reviews` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='project task reviews are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `project_task_reviews_no_update` BEFORE UPDATE ON `project_task_reviews` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='project task reviews are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `project_task_submissions_no_delete` BEFORE DELETE ON `project_task_submissions` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='project task submissions are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER `project_task_submissions_no_update` BEFORE UPDATE ON `project_task_submissions` FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='project task submissions are immutable'; END;

-- statement-breakpoint

CREATE TRIGGER team_admin_audit_no_update BEFORE UPDATE ON team_admin_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='team administrator audit is immutable';

-- statement-breakpoint

CREATE TRIGGER team_admin_audit_no_delete BEFORE DELETE ON team_admin_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='team administrator audit is immutable';
