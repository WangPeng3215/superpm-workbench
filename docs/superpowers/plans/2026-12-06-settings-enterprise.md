# 系统设置参考图改版实施计划

## 追加调整：紧凑布局（2026-12-06）

- [x] 删除顶部独立「系统设置」大标题、图标和说明，将刷新按钮通过 actions 插槽并入版本卡。
- [x] 收紧页面、卡片、路径与日志的间距，缩小版本图形和版本字号；窄屏仍保留44px按钮与长文本换行。
- [x] 更新页头/刷新入口断言，已先确认旧实现失败；类型检查、生产构建及14项相关E2E通过。
- [x] 重跑3项隔离视觉QA：1440/1024/390/320px深浅色、长版本、读取失败与恢复，无被测溢出或对比度异常；额外覆盖版本操作按钮及其内部文字，并查看桌面和窄屏截图。只读审查无阻断发现。

截图沿用 runtime/qa/settings-reference-2026-12-06/，为隔离验收数据。本次未提交、推送、发布，未操作真实业务数据。

## 最新实施阶段（2026-12-06）

本阶段替代下方已完成的三分类方案。目标：移除整个功能模块分类，按参考图实现浅蓝B端单页，依次展示版本与更新、本地存储、更新日志。保留Vue/Element Plus和全部业务流程，无新依赖。

- [x] 更新设置行为回归：无分类、三块顺序、本地刷新保留检查结果且不触发远端、深链兼容、真实日志/空态；确认旧实现预期失败。
- [x] 父页面移除分类和模块列表，实现浅蓝页头、局部主题变量和本地刷新。
- [x] 存储卡改为标题、三列路径、底部版本/迁移入口；保留迁移和确认逻辑。
- [x] 更新组件改成版本卡、between插槽、真实日志卡；保留单实例状态/轮询及MCP确认。
- [x] 类型检查、构建、Prettier、git diff --check、设置相关E2E通过。
- [x] 桌面/窄屏、浅深色、长路径、状态和两种确认弹窗视觉检查，保存截图和测量。
- [x] 规格与质量审查，确认无后端、workspace、依赖、版本号和无关文件改动。

本次只改源码与隔离验收，不提交、不推送、不发布，不操作真实业务数据。保留原有无关提案文件。

### 本轮验收记录

2026-12-06：本轮 Web 类型检查、生产构建、限定文件 Prettier 与 git diff --check 通过。设置相关 E2E 14/14 通过（含登录准备），覆盖分类删除、三块顺序、真实日志/空态、本地刷新、深链、长路径与原迁移/旧数据提示；新回归已先观察旧实现失败。补充读取中→503→刷新恢复测试，首次日志未读取时不再误显示空态，修前失败、修后通过。

隔离视觉 QA 3/3 通过：1440/1024/390/320px × 浅深色共8种布局，未发现横向溢出、被测正文/有效按钮AA对比度不足或页面脚本错误；另测320/390px × 浅深色超长版本metadata共4种组合，修复并确认版本信息/下载按钮不再溢出。存储与MCP安装确认弹窗、骨架和读取失败状态已截图检查。修复了实体primary样式误伤link按钮及普通蓝色链接文字对比度问题，规格与代码质量复核通过。截图和测量保存在 runtime/qa/settings-reference-2026-12-06/，其中路径/更新历史/未来版本均为明确的隔离验收样例，不代表真实发布记录。未提交、推送、发布，未操作用户真实数据；下方保留历史阶段作为记录。

## 历史实施阶段（已完成，仅作记录）

> **For agentic workers:** Use subagent-driven-development to implement the independent panel tasks; preserve existing behavior and verify each task before completion.

**Goal:** 将系统设置改成清晰、稳重的 B 端界面，并按用户最新要求移除功能规划展示。

**Architecture:** 保留现有三个分类与组件生命周期，仅调整页面模板和局部样式。功能模块在前端过滤 available，不修改后端兼容接口；保留 MCP 已接入。StoragePanel 与 UpdatePanel 的脚本、API、确认与轮询流程不变。

**Tech Stack:** Vue 3、TypeScript、Element Plus、Ant Design Vue 图标、Playwright。

---

### 1. 验证功能规划移除

- [x] 在 tests/e2e/settings.spec.ts 添加浏览器回归，混合 available/planned 数据只显示 available，MCP 仍已接入。
- [x] 用当前正式源码构建并运行新用例，确认因规划条目仍展示而失败。
- [x] 正式实现后重跑为通过；添加更新深链、切分类保留检查结果、小屏长路径无溢出检查。

### 2. 设置页面框架与模块列表

目标：apps/web/src/pages/SettingsPage.vue。

- [x] 增加局部 settings-page 容器、标题说明和正常刷新按钮。
- [x] 分类按钮增加图标与说明，保留原 accessible name、aria-pressed、query 跳转。
- [x] 仅展示 info.modules.filter(module => module.status === 'available')；采用固定对齐的名称/状态表头。
- [x] 保留 UpdatePanel 常驻、StoragePanel info 就绪后挂载，再用 v-show 切换。
- [x] 提供局部骨架、焦点、小屏与 reduced-motion 样式，不修改全局主题或导航。

### 3. 本地存储分组

目标：apps/web/src/features/settings/StoragePanel.vue。

- [x] 模板整理为数据目录、运行信息、保存位置管理；用原生 dl 信息行替换描述表，完整路径可换行与选中。
- [x] 打开目录为次要操作，修改保存位置为普通描边操作；锁定原因、进度与错误留在管理区。
- [x] 保留全部脚本、文字契约、迁移弹窗与 PendingCleanupActions 组件行为；不改共享清理组件。

### 4. 版本与更新分组

目标：apps/web/src/features/settings/UpdatePanel.vue。

- [x] 组织当前版本、更新说明、检查结果、进度与上次更新，使用现有真实状态。
- [x] 检查前不显示「最新版本」结论，不增加外部请求，保留当前版本 x.y.z 的可访问文本。
- [x] 保留安装确认与 MCP 强制结束选择；弹窗宽度适配窄屏。
- [x] 脚本与轮询逻辑不修改，不添加新依赖。

### 5. 集成与验收

- [x] npm run typecheck -w @superpm/web。
- [x] npm run build -w @superpm/web。
- [x] npx playwright test tests/e2e/settings.spec.ts tests/e2e/workbench.spec.ts --grep 'settings|storage location dialog|post-migration cleanup'。
- [x] 使用隔离浏览器服务截取桌面/窄屏的三个分类、浅深色以及迁移弹窗，检查对比度和溢出。
- [x] 检查 git diff，确认无后端、workspace、版本号、发布资产和无关文件改动；本次不提交、不推送、不发布。

## 验收记录

2026-12-06：Web 类型检查、生产构建、Prettier 与 git diff --check 通过。设置相关浏览器测试 11/11 通过（含认证准备）。新增规划过滤测试已先在旧源码观察到预期失败，再在实现后通过。规格审查与代码质量审查均通过。另用隔离测试数据检查 1440 / 1024 / 390 / 320px × 浅深色 × 三个分类，共 24 种组合；未发现横向溢出、被测正文对比度不足或页面脚本错误，并检查迁移和更新确认弹窗。截图与测量保存在 runtime/qa/settings-enterprise-2026-12-06/。未提交、推送或发布，未操作真实业务数据。
