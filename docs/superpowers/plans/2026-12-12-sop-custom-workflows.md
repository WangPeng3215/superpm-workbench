# superPM 可自定义工作流编排 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将当前单账号固定 12 节点试跑扩展为多工作流产品，支持用户自定义线性节点、发布版本、按工作流启动 Harness 运行，并保持旧运行快照可继续查看和执行。

**Architecture:** 在账号隔离的工作流聚合中保存草稿、状态和当前发布定义，按工作流追加不可变发布历史；运行快照保存 workflowId、发布版定义、动态节点标识和 Skill 内容摘要。运行仍按发布定义数组顺序推进，不引入图引擎。现有 sop_templates 等数据作为迁移来源保留，迁移为每个已有账号的 legacy 工作流；旧运行缺少 workflowId 时由读取层映射到稳定的 legacy 标识。

**Tech Stack:** TypeScript、Zod、Fastify、SQLite/Drizzle SQL migrations、Vue 3、Element Plus、Vitest、Playwright。

---

## Product contract and file map

- 工作流 ID 使用字符串；新工作流由服务端生成 UUID。历史固定流程使用稳定 ID legacy-<userId>。节点 ID 使用稳定字符串；新节点由前端或服务端生成 UUID，旧的 12 个 slug 保持原样。
- 工作流状态为 active / inactive。停用仅阻止新运行；已有运行可继续。无发布版本和运行记录的草稿可删除；已发布或被运行引用的工作流必须归档/停用以保留历史。
- 节点字段包括 name、goal、prompt、input、output、deliveryFormat、completion、questions、skillIds、executionMode、skippable。executionMode 取 ai_auto、ai_review、human；deliveryFormat 首期只作为提示元数据，提交内容继续使用现有文本契约。Skill 可为空，数量受当前可用 Skill 目录约束，不额外设产品级固定上限；MCP 绑定和附件上传不在此阶段。新工作流的节点全部按列表顺序参与执行，不提供启用/停用开关；旧运行快照中的 enabled 字段只为兼容读取而保留。
- 运行的 Harness start 请求携带 workflowId、title、brief、idempotencyKey，可选 expectedSopVersion 和 startNodeId。版本省略时选择该工作流当前发布版；提供版本时必须等于当前发布版。旧版本需要先恢复为草稿再发布。指定 startNodeId 前面的步骤标为 not_started，Harness 不得把它们当作已有产物。
- ai_auto：Harness 按该已发布节点的说明执行并自评，成功后调用 confirm；superPM 不解释自然语言完成条件。ai_review：提交后等待用户明确确认。human：Harness 不代替用户完成工作，进入 waiting_external，用户提供实际结果后由 Harness 提交，再按节点配置推进。所有模式均不允许伪造用户输入、证据或测试结果。
- 必须更新内置 superpm-sop 指令及随执行包交付的适配器说明，使其按节点 executionMode 行事；只改 superPM 自有适配层，不改写上游 Skill 原文、许可证和来源资料，修改后重算并验证包 digest。
- 服务端职责按当前结构落在 apps/server/src/services/sop.ts 和 apps/server/src/routes/sop.ts；共享 schema/type 在 packages/shared/src/sop.ts；界面以 apps/web/src/pages/SopPage.vue 和 apps/web/src/features/sop/ 为主。若实现中发现某文件必须拆分，限于 SOP 边界创建小型模块，并在相应任务中更新文件清单。

## Task 1: Introduce dynamic workflow and node contracts

**Files:**

- Modify: packages/shared/src/sop.ts
- Modify: packages/shared/src/index.ts
- Test: packages/shared/tests/sop.test.ts
- Test: apps/web/tests/sop-model.test.ts

- [x] **Step 1: Add failing contract tests**

  Extend packages/shared/tests/sop.test.ts to verify: a two-node definition with dynamic IDs parses; an empty draft parses but cannot publish; duplicate IDs, malformed IDs, unknown executionMode and unknown Skill IDs fail; zero Skill IDs and zero Skill receipts pass; when the available catalog contains more than five Skills, a node may reference six distinct Skills; node order is preserved; legacy 12-node definition parses unchanged. Add cases for executionMode values ai_auto, ai_review, human and deliveryFormat metadata values text, markdown, html, docx, xlsx.

- [x] **Step 2: Run focused contract tests and confirm failure**

  Run: `npx vitest run packages/shared/tests/sop.test.ts apps/web/tests/sop-model.test.ts`

  Expected: FAIL because the current ID enum, exact 12-node count, fixed order and mandatory Skill/receipt rules reject the new cases.

- [x] **Step 3: Replace fixed-node schema with dynamic definition schemas**

  In packages/shared/src/sop.ts, keep defaultSopNodes as an importable starter definition only. Define dynamic node IDs with a bounded safe-string schema, add prompt, deliveryFormat and executionMode, and make skillIds a unique array of IDs present in the current available Skill catalog, including an empty array. For new definitions, nodes always participate in order and expose only skippable; preserve legacy enabled fields in the legacy snapshot reader without exposing an editor toggle. Define separate draft and publish validators: draft supports zero nodes and incomplete required text; publish requires at least one node and complete node content. Keep the legacy 12 IDs valid. Change submit/return/feedback nodeId schemas from enums to the same bounded dynamic ID rule and permit empty skillReceipts only when no Skills are configured.

- [x] **Step 4: Add workflow and run types and prove the legacy contract remains valid**

  Add shared types for workflow summary/detail/status, per-workflow template/version, run.workflowId and run.workflowName, and the not_started step status. Keep old fields needed by the legacy HTTP response until later tasks migrate consumers. Export new schemas/types through packages/shared/src/index.ts and add assertions that the default legacy definition and old run JSON remain readable.

- [x] **Step 5: Re-run focused tests**

  Run: `npx vitest run packages/shared/tests/sop.test.ts apps/web/tests/sop-model.test.ts`

  Expected: PASS, including legacy definitions and dynamic IDs. Update type errors in test fixtures caused by dynamic nodeId types without weakening assertions.

## Task 2: Add account-scoped workflow storage and legacy backfill

**Files:**

- Create: apps/server/drizzle/0039_sop_workflows.sql
- Modify: apps/server/src/db/scope.ts
- Test: apps/server/tests/sop-workflows-migration.test.ts
- Test: apps/server/tests/sop.test.ts

- [x] **Step 1: Write migration tests against populated legacy SOP tables**

  Create a disposable database with migrations 0001–0038, two users, and distinct sop_templates rows containing draft and published JSON. Add multiple sop_template_versions and sop_runs snapshots for one account plus sop_feedback rows. Apply 0039 and assert: source tables/rows are unchanged; one active legacy workflow per account with an existing template is created as legacy-<userId>; drafts, current published version and every historical version are copied exactly; no workflow is created for a user who had no SOP template; run/feedback row counts and JSON are unchanged; a second migration-run simulation does not duplicate workflows or history.

- [x] **Step 2: Run the migration test and confirm failure**

  Run: `npx vitest run apps/server/tests/sop-workflows-migration.test.ts`

  Expected: FAIL because sop_workflows and sop_workflow_versions do not exist.

- [x] **Step 3: Create workflow tables and idempotent backfill**

  Add sop_workflows with stable text id, user_id, status, version, draft_json, nullable published_json, created_at and updated_at; enforce UNIQUE(id,user_id) and the owner scope. Add sop_workflow_versions keyed by (user_id,workflow_id,version), with published_at and immutable definition_json; use owner-composite foreign keys, indexes and update/delete rejection triggers. Use CREATE ... IF NOT EXISTS and INSERT OR IGNORE for safe retry of the data-copy portion. Copy existing SOP rows to legacy-<userId>; copy history snapshots without changing the source rows. Register both new business tables in SCOPED_TABLES.

- [x] **Step 4: Verify migration, isolation and immutability**

  Run: `npx vitest run apps/server/tests/sop-workflows-migration.test.ts apps/server/tests/sop.test.ts`

  Expected: PASS; assert foreign-key owner mismatch is rejected and version rows cannot be updated or deleted.

## Task 3: Implement workflow lifecycle and management APIs

**Files:**

- Modify: apps/server/src/services/sop.ts
- Modify: apps/server/src/routes/sop.ts
- Modify: packages/shared/src/sop.ts
- Test: apps/server/tests/sop-workflows.test.ts
- Test: apps/server/tests/sop-api.test.ts

- [x] **Step 1: Specify and test account-isolated workflow lifecycle**

  Add service/API tests for list, create empty draft, get by ID, save with expectedVersion, publish, list/detail versions, restore-to-draft, copy, disable/enable and delete rules. Verify user A cannot read, edit, publish, restore, copy, disable or delete user B’s workflow. Verify copy creates a distinct ID with the same editable draft but no publication history, run history or Harness secret. Verify a workflow with published history or runs cannot be deleted and can be disabled instead. Verify existing template and run records survive first-load legacy backfill without overwrite.

- [x] **Step 2: Run focused service/API tests and confirm failure**

  Run: `npx vitest run apps/server/tests/sop-workflows.test.ts apps/server/tests/sop-api.test.ts`

  Expected: FAIL because current service and routes expose only one account-wide template.

- [x] **Step 3: Implement per-workflow CRUD and version operations**

  Add service methods that always scope by user_id and workflow id. Empty drafts may save; publish validates the full definition, referenced Skills, unique node IDs and workflow state. Use optimistic expectedVersion checks for draft save, publish, restore and status changes. Copy creates a new active workflow with a cloned draft and fresh ID. Delete only workflows with no published history and no runs; archive/disable the rest. Routes use /api/sop/workflows and /api/sop/workflows/:workflowId for CRUD, /copy for duplication, /status for enable/disable and nested /versions endpoints for history/restore. Preserve current Harness binding routes.

- [x] **Step 4: Keep overview and error responses coherent**

  Return workflow summaries with node count, draft version, published version, status, run count and last-run time. Retain the current /api/sop overview temporarily as a compatibility envelope containing workflow list and Skill summaries; do not let it silently select a workflow when multiple workflows exist. Test missing IDs, inactive workflows, stale expectedVersion and invalid definitions with stable domain errors.

- [x] **Step 5: Re-run management API tests**

  Run: `npx vitest run apps/server/tests/sop-workflows.test.ts apps/server/tests/sop-api.test.ts`

  Expected: PASS, including account isolation, optimistic conflicts, cloning and safe delete/archive behavior.

## Task 4: Adapt run creation, node state transitions and Harness tools

**Files:**

- Modify: packages/shared/src/sop.ts
- Modify: apps/server/src/services/sop.ts
- Modify: apps/server/src/mcp/sop.ts
- Modify: scripts/sop-executor.mjs only if its request validation or command routing needs a new workflow field
- Modify: apps/server/src/sop/catalog.json
- Modify: .agents/skills/superpm-sop/SKILL.md
- Test: apps/server/tests/sop.test.ts
- Test: apps/server/tests/mcp-sop.test.ts
- Test: apps/server/tests/sop-bridge.test.ts
- Test: apps/server/tests/sop-skills.test.ts

- [x] **Step 1: Add failing multi-workflow execution tests**

  Test start with workflowId, expectedSopVersion and startNodeId; default latest version and mismatch conflict; inactive/unpublished workflow rejection; same idempotency key with identical request returns the same run; changed workflowId/startNodeId conflicts. Assert run stores workflow ID/name/version and frozen dynamic node definition/Skill snapshots. Starting at node 2 leaves node 1 not_started and currentNodeId at node 2. Test return/re-execution against dynamic IDs and preserve old fixed run JSON after reload.

- [x] **Step 2: Add failing execution-mode and empty-Skill tests**

  For ai_auto, the execution package tells the Harness to submit and confirm after its own completion check, recording the confirmation as workflow-configured automatic progression. For ai_review, submission remains in review until the user explicitly confirms through Harness or authenticated management action; require and audit a user-confirmation reason on the Harness confirmation path. For human, the package enters waiting_external and directs the Harness not to perform the work; accept the actual user-provided result through Harness or authenticated management action and retain its source before confirmation. Verify a no-Skill node can submit with an empty receipt array, while extra, missing or mismatched receipts are rejected. Verify skip behavior follows node.skippable for custom nodes.

- [x] **Step 3: Run execution contract tests and confirm failure**

  Run: `npx vitest run apps/server/tests/sop.test.ts apps/server/tests/mcp-sop.test.ts apps/server/tests/sop-bridge.test.ts`

  Expected: FAIL because start does not select a workflow, node IDs are enumerated and receipts require at least one Skill.

- [x] **Step 4: Implement workflow-bound run snapshots and transitions**

  Resolve workflow by (user_id, workflowId), reject inactive/unpublished definitions, and snapshot workflowId/name, published version, definition and exact Skill packages into each run. Include workflowId, expected version and starting node in idempotency hashes. Map pre-start nodes to not_started. Make currentNode lookup, submit, return, skip, confirm and feedback accept any validated stable node ID. On legacy JSON load, synthesize workflowId legacy-<ownerId> and derive display name from the frozen definition without rewriting the stored snapshot. Disable only affects new starts; paused runs retain resume behavior.

- [x] **Step 5: Implement mode-aware Harness behavior without implicit natural-language evaluation**

  Keep completion judgement in the Harness. The server validates executionMode and legal transitions but never interprets completion text. ai_auto may confirm after Harness evaluation because that mode was configured and published; ai_review requires explicit user approval with its confirmation reason retained when Harness forwards it; human waits for real user-provided material, then Harness or authenticated management action submits and confirms it. Do not require a second web-only confirmation after the user has confirmed through Harness. Add explicit current-node mode and legal next actions to the execution package and prevent a submitted wait state from being treated as completion. Preserve pre-upgrade runs as ai_review instead of silently granting automatic progression.

- [x] **Step 6: Generalize MCP schemas, instructions and pinned adapters**

  Update start and submit schemas to accept workflowId, optional startNodeId and dynamic node IDs; preserve strict unknown-field rejection and credential redaction. Update superpm-sop/SKILL.md and each affected superPM-owned catalog adapter clause so they reference the current node contract and executionMode rather than fixed node numbers or mandatory per-node confirmation. Do not alter upstream Skill source/resource/license metadata. Recompute adapter digests and update catalog alignment tests; assert old package provenance and resource digests remain unchanged.

- [x] **Step 7: Run focused Harness and package checks**

  Run: `npx vitest run apps/server/tests/sop.test.ts apps/server/tests/mcp-sop.test.ts apps/server/tests/sop-bridge.test.ts apps/server/tests/sop-skills.test.ts`

  Expected: PASS with legacy and dynamic workflows, mode-specific state transitions, idempotency, auth redaction and catalog digest checks.

## Task 5: Build workflow list and dynamic editor

**Files:**

- Create: apps/web/src/features/sop/SopWorkflowList.vue
- Modify: apps/web/src/pages/SopPage.vue
- Modify: apps/web/src/api/sop.ts
- Modify: apps/web/src/features/sop/SopDefinitionEditor.vue
- Modify: apps/web/src/features/sop/model.ts
- Modify: apps/web/src/features/sop/sop.css
- Test: apps/web/tests/sop-api.test.ts
- Test: apps/web/tests/sop-model.test.ts
- Test: apps/web/tests/sop-components.test.ts
- Test: apps/web/tests/sop-navigation.test.ts

- [x] **Step 1: Add failing workflow-list and dynamic-editor tests**

  Verify empty account shows a create-workflow action; list supports selecting, creating, duplicating, disabling and opening each workflow; editor adds, deletes, duplicates and reorders nodes; generated IDs remain stable through reorder/save/reload; duplicate names are allowed but distinct IDs remain independently selectable. Test required-field validation, zero Skills, delivery-format metadata, mode selection, skippable toggle, local draft restore and concurrent version conflict behavior.

- [x] **Step 2: Run focused component tests and confirm failure**

  Run: `npx vitest run apps/web/tests/sop-api.test.ts apps/web/tests/sop-model.test.ts apps/web/tests/sop-components.test.ts apps/web/tests/sop-navigation.test.ts`

  Expected: FAIL because the current editor renders exactly 12 fixed nodes and offers no workflow selection or mutation controls.

- [x] **Step 3: Add workflow API client and list surface**

  Add typed client calls for workflow list/create/get/update/copy/status/delete and nested versions. In SopPage.vue add a workflow selector/list above configuration and trial tabs; persist workflowId in the query string when selected and preserve run=<id> deep links. An account with no workflow gets an empty state and can create a blank draft. Never infer workflow selection from display name.

- [x] **Step 4: Implement stable-ID node editing**

  Replace array-index assumptions in SopDefinitionEditor.vue and model.ts. Add controls to create a blank node, duplicate a node with a new UUID, delete a node, and move it up/down while preserving all other IDs and field values. Keep selection attached to node ID after reorder. Show live position and count instead of “12 steps”; show draft/published state and clear validation errors for empty/invalid publish.

- [x] **Step 5: Add node fields and execution-mode affordances**

  Add prompt, delivery format metadata, Skill selection from the current available catalog (including no Skills), executionMode selector, skippable setting and the goal/input/output/completion/questions fields. Describe each mode in user-facing language and explain that ai_auto allows Harness confirmation by published workflow configuration, ai_review waits for user confirmation, and human waits for an actual result entered by the user. Do not add an enabled toggle, MCP selectors or binary attachment controls.

- [x] **Step 6: Preserve editor concurrency and test responsive interaction**

  Key local drafts by accountId + workflowId + draft version, preserve dirty state while overview refreshes, keep expectedVersion checks, and avoid applying a response for a workflow that is no longer selected. Add component cases for switching workflows with unsaved edits, deleting the selected node, and selection after reorder.

  Run: `npx vitest run apps/web/tests/sop-api.test.ts apps/web/tests/sop-model.test.ts apps/web/tests/sop-components.test.ts apps/web/tests/sop-navigation.test.ts`

  Expected: PASS, including workflow switching, stable node selection and stale-response protection.

## Task 6: Generalize version history, run views and feedback

**Files:**

- Modify: apps/web/src/features/sop/SopVersionHistory.vue
- Modify: apps/web/src/features/sop/SopRunDetail.vue
- Modify: apps/web/src/features/sop/SopFeedbackPanel.vue
- Modify: apps/web/src/features/sop/model.ts
- Modify: apps/web/src/pages/SopPage.vue
- Modify: apps/web/src/api/sop.ts
- Modify: apps/server/src/services/sop.ts
- Test: apps/web/tests/sop-model.test.ts
- Test: apps/web/tests/sop-components.test.ts
- Test: apps/server/tests/sop.test.ts
- Test: apps/server/tests/sop-api.test.ts

- [x] **Step 1: Add failing dynamic history and feedback tests**

  Verify diff reports node add/remove/move/rename/field change; versions are isolated by workflow; restore only updates the selected workflow draft. Verify run list includes workflow name/version and filtering can target workflowId. Feedback accepts custom node IDs, derives node label from the associated run snapshot, offers node choices from the selected run, and never falls back to the fixed 12-node list for a custom run. Verify legacy feedback still displays old node labels.

- [x] **Step 2: Run focused history and feedback tests and confirm failure**

  Run: `npx vitest run apps/web/tests/sop-model.test.ts apps/web/tests/sop-components.test.ts apps/server/tests/sop.test.ts apps/server/tests/sop-api.test.ts`

  Expected: FAIL because history, run presentation and feedback still assume one fixed node set and one account-wide template.

- [x] **Step 3: Implement dynamic version comparisons and per-workflow history**

  Compare definitions by stable node ID; emit added, removed, moved and changed field entries. Pass workflowId to all history/restore calls. Preserve dirty editor protection and optimistic concurrency. Display actual node counts rather than 12.

- [x] **Step 4: Implement workflow-aware run and feedback presentation**

  Display workflow name and published version in run list/detail; calculate progress against run.steps.length; use snapshot node names for events, artifacts and manual feedback options. Show ai_review as waiting for explicit user confirmation and human as waiting for an actual user-provided result; retain the existing management actions and Harness flow without a mandatory second web confirmation. Legacy runs keep their existing controls. Filter feedback by workflow by resolving each row’s run workflowId. Preserve evidence export and append-only source event evidence.

- [x] **Step 5: Verify legacy display and historical execution compatibility**

  Load a fixture created from old run JSON with no workflowId and a legacy feedback node ID. Assert it resolves to the matching legacy workflow and displays from the frozen definition; verify a dynamic run reloads and continues through submit/confirm/return.

  Run: `npx vitest run apps/web/tests/sop-model.test.ts apps/web/tests/sop-components.test.ts apps/server/tests/sop.test.ts apps/server/tests/sop-api.test.ts`

  Expected: PASS with legacy and dynamic workflow histories and node labels.

## Task 7: Update product guidance and complete integrated verification

**Files:**

- Modify: docs/sop-mvp.md
- Modify: .agents/skills/superpm-sop/SKILL.md
- Modify: apps/server/src/sop/catalog.json only as covered in Task 4
- Modify: apps/web/src/features/sop/SopVersionHistory.vue and other SOP copy touched in prior tasks
- Test: apps/server/tests/sop-workflows-migration.test.ts
- Test: apps/server/tests/sop-workflows.test.ts
- Test: apps/server/tests/sop-api.test.ts
- Test: apps/server/tests/mcp-sop.test.ts
- Test: apps/web/tests/sop-components.test.ts
- Test: tests/e2e/sop.spec.ts

- [x] **Step 1: Update user documentation for multiple workflows**

  Replace fixed 12-node-only setup instructions in docs/sop-mvp.md with: create/select a workflow; configure nodes and execution modes; save and publish; create Harness binding; start with workflowId and optional expectedSopVersion/startNodeId; confirm how each mode behaves; preserve old run instructions for legacy runs. Document disabled workflow behavior, clone semantics, data migration and the fact that deliveryFormat does not add file upload.

- [x] **Step 2: Extend Playwright flow for a custom workflow**

  Update tests/e2e/sop.spec.ts to create a blank workflow, add/reorder/delete/duplicate nodes, configure a zero-Skill human node and an ai_review node, publish, bind Harness, start that specific workflow, assert starting-node prefix state, submit dynamic IDs, confirm/return, pause/resume, create a second workflow, and verify the first run snapshot is unchanged. Keep a legacy 12-node fixture test and existing credential redaction assertions.

- [x] **Step 3: Run migration, focused unit/API and MCP test suites**

  Run: `npx vitest run apps/server/tests/sop-workflows-migration.test.ts apps/server/tests/sop-workflows.test.ts apps/server/tests/sop.test.ts apps/server/tests/sop-api.test.ts apps/server/tests/mcp-sop.test.ts apps/server/tests/sop-bridge.test.ts apps/server/tests/sop-skills.test.ts packages/shared/tests/sop.test.ts apps/web/tests/sop-api.test.ts apps/web/tests/sop-model.test.ts apps/web/tests/sop-components.test.ts apps/web/tests/sop-navigation.test.ts`

  Expected: PASS with no failing SOP contract, migration, isolation, feedback or component tests.

- [x] **Step 4: Run typecheck, web build, all unit tests and SOP E2E**

  Run: `npm run typecheck`, then `npm run build -w @superpm/web`, then `npx vitest run`, then `npm run build` and `npx playwright test tests/e2e/sop.spec.ts --project=e2e`.

  Expected: every command exits 0; the SOP E2E run passes all workflow, run, mode, legacy, and authorization cases. Report actual test counts from output.

- [x] **Step 5: Review the complete diff and operational boundary**

  Run `git diff --check` plus `git status --short` and inspect all new SOP migration, source and documentation files. Confirm no unrelated workspace/prototype files, real credential literals, upstream Skill source/license changes, generated screenshots or test data were added to the deliverable. Do not run release/install/deploy, commit, push or tag without separate authorization.

## Completion evidence — 2026-12-12

- Tasks 1–7 are implemented and reviewed in the isolated `sop-custom-workflows` worktree. This completes the approved first-stage scope: multiple private workflows and customizable linear orchestration.
- `npm run typecheck`: PASS. `npm run build`: PASS, including both web and server production builds.
- `npx vitest run`: 138 test files, 1124 tests PASS after the final behavior fixes.
- Final focused rerun, including the Task 7 unit/API/MCP gate plus Harness migration and MCP-server integration tests: 14 test files, 204 tests PASS.
- `npx playwright test tests/e2e/sop.spec.ts --project=e2e`: 5 tests PASS (43.8s), comprising authentication setup, the custom 13-node workflow, legacy Harness execution, feedback, and legacy history/restore. The custom flow covers all three execution modes, zero Skills, stable IDs, starting-node prefix state, pause/disable/resume, return, immutable cross-workflow run snapshots, credential redaction and mobile layout.
- Scoped Prettier check and `git diff --check`: PASS. Final independent Task 7 and scope review: no blocking findings.
- Upstream Skill provenance and non-adapter resources remain unchanged. No prototype, real workspace data, deployment installation, commit, push, merge, tag or release was performed. Deployment to `D:\project\superpm-deploy` remains a separately authorized operation.

## Dependencies and risk controls

- Task 1 precedes all other tasks because every layer currently validates a fixed node enum and count.
- Task 2 precedes Task 3 and provides per-account legacy backfill; verify an actual disposable copy of a pre-0039 database before any user-facing update.
- Task 3 and Task 4 must agree on workflowId, expectedSopVersion, startNodeId, executionMode and the mode-specific state transitions before the UI binds to them.
- Task 5 depends on Tasks 1 and 3. Task 6 depends on Tasks 1–4. Task 7 is the integrated release gate.
- Main risks are legacy snapshot compatibility, stale fixed-node assumptions in components/catalog adapters, and accidental auto-confirmation of ai_review/human nodes. Test each mode independently and preserve immutable snapshots.
- This plan creates no code or database changes by itself. Implementation execution should use a suitable isolated worktree based on the actual SOP source workspace; the currently attached REQ-0048 1.5.0 worktree does not contain the SOP implementation. Repository rules prohibit commit/release/install/deploy without separate explicit authorization; this plan therefore has no commit step.
