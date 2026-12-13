# SOP 能力管理实施计划

设计：`../specs/2026-12-13-sop-capability-registry-design.md`。在现有隔离工作树实施，采用 writing-plans 和 subagent-driven-development；测试先证明缺失行为，再实现，任务完成后独立审查。

目标：账号私有能力登记、节点 MCP 绑定、发布快照、Harness 执行环境检查形成闭环。栈：现有 Vue/Element Plus、Fastify、better-sqlite3、Zod、Vitest、Playwright，不增加第三方依赖。

- [x] 1. 契约与登记：新增 shared/sop-capabilities.ts，扩展 sop.ts 的可选 MCP/能力快照/检查契约；sop-library.ts 严格读 v1、导出 v2。0041迁移建立私有目录、发布能力快照和模板格式版本；scope.ts 注册业务表。新增 SopCapabilityService 和独立 HTTP 路由，由 SopService/registerSopRoutes 接线，避免修改开发 main 已有改动的 app.ts。测试 `npx vitest run packages/shared/tests/sop*.test.ts apps/server/tests/sop-capabilities*.test.ts`，先观察功能断言失败，再使其通过。
- [x] 2. 执行集成：sop.ts 合并账号目录、校验发布、事务冻结能力、旧发布兼容、运行固定 MCP 和按授权/节点轮次/environmentId 检查；新增 reportCapabilitiesForHarness/reportCapabilitiesExecution，MCP 注册 superpm_sop_check_capabilities，bridge 增加 check-capabilities。检查失败直接等待，不假造 Skill 回执；review 提交受检查约束。测试身份隔离、错误摘要/遗漏、旧报告/环境/轮次、停用和旧快照。
- [x] 3. 前端：独立 SopCapabilityCenter.vue 和 sop-capabilities.css、API，SopPage 紧凑入口与目录刷新；编辑器节点 MCP 多选，model.ts 校验/差异；SopRunDetail 展示要求与检查。先补组件行为失败测试，覆盖登记预览、文件变更、更新停用、未保存保护和 MCP 异常定位。
- [x] 4. 模板集成：SopLibraryService 读写保存 format_version，使用账号目录诊断 Skill/MCP 缺失，创建/复制/导入仍保留独立 ID；v1/v2 往返及白名单回归。
- [x] 5. 集成与审查：独立浏览器夹具验证 Skill/MCP 登记、绑定、发布固定、检查阻断及重试显示；审查规格符合性和代码安全/兼容性，修复所有 P1/P2。运行相关共享/server/web测试、npm run typecheck、npm run build、scoped prettier 和 git diff --check。
- [x] 6. 文档与开发环境：更新 SOP 执行 Skill/ADMIN/使用说明，写验收证据；按既有提交/合并授权提交任务路径并快进 main。先核验 main 无关文件21项原始哈希与暂存区，合并后再次核对；仅检查/重载 superPM 开发服务，不更新安装版，不 push/tag/release/deploy。功能提交 `ccb4cb2` 已快进 main；main 全量 150 文件/1302 项、类型检查、构建通过，服务 schema 41 和能力中心资源已确认。

并行边界：代理A负责shared、迁移、scope、能力目录服务及独立路由；代理B负责SopService运行/MCP/bridge与执行测试；代理C负责前端组件/API/测试。主代理负责模板服务接线、整体审查、浏览器与整合。共享契约先书面约定再写调用代码；不得并发修改同一文件。
