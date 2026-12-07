# 便签与 Todo 统一实施计划

**Goal:** 一个入口创建便签或 Todo，双视图，需求编辑器弹窗，Todo 双状态、双方永久删除，切页签保留完整弹窗状态。

**Architecture:** notes/todo_entries 保持各自唯一物理记录，统一 personal-items API；0033 给 notes 加兼容版本触发器；前端复用需求编辑器和现有 KeepAlive/editing-session。

**Tech Stack:** 现有 Vue3、ElementPlus、Tiptap、Markdown 转换、SQLite、Zod、Vitest、Playwright，不新增依赖。用户已明确流程，直接并行实施，不再请求重复方案审批；不提交发布。

- [x] root：packages/shared/src/personal-items.ts 与 tests/personal-items.test.ts，先 red 再实现严格创建、版本更新、双类型和状态契约，3项通过。
- [x] backend：0033、personal-items service/routes、container/app 与 server 测试；覆盖联合数据、复合身份、权限、旧API触发版本、409及原表物理删除。API先red后green，全部server 69文件525项通过。
- [x] frontend：统一 PersonalListsPage/usePersonalItems、独立 personal-items API、App/router 缓存和工具箱入口；复用 InlineRichTextEditor，移除旧便签页入口，列表/卡片共数据、类型选择、状态切换、删除、弹窗缓存。先 red 后实现，web 38文件235项及类型检查通过。
- [x] legacy-browser：notes.spec.ts、notes-regression.spec.ts 和 home.spec.ts 便签快捷段按统一流程更新，保留失败/冲突/重试/数据兼容保护；已冻结，统一由root运行浏览器。
- [x] root：重写 personal-lists.spec.ts 为9项当前流程回归，重点零刷新切tab、编辑器同实例及撤销/滚动/模式、需求引用子弹窗恢复、删除、打开编辑后无改动不重写Markdown。已先确认旧UI下新用例 red；与6项失败回归及auth一起16项green。
- [x] root/audit：复核删除与迟到响应、个人权限、无自动重写、tab失活隐藏与账号清理。修复超限草稿保留与保存中切类型竞态，独立复核无阻断性问题。
- [x] root：全库typecheck/Vitest/build，相关6文件E2E，目标Prettier和git diff --check；查看桌面/390px浅深色截图，补记实测结果。

验证命令：npm run typecheck；npm test；npm run build；npx playwright test tests/e2e/personal-lists.spec.ts tests/e2e/notes.spec.ts tests/e2e/notes-regression.spec.ts tests/e2e/home.spec.ts tests/e2e/workbench.spec.ts tests/e2e/settings.spec.ts --project=e2e。只有root运行3012浏览器服务，始终使用临时SQLite，不接触真实workspace。

最终实测（2026-12-07）：全库121文件893项单元测试通过；全库类型检查、生产构建通过；上述6文件与auth共61项浏览器测试全部通过（1.6分钟）。已检查列表、便签视图、桌面编辑弹窗、390px页面与浅深色编辑弹窗共6张截图，均无横向溢出。目标文件Prettier与git diff --check通过。

浏览器首轮发现两处测试前提与实际产品不一致：新建mock不应携带旧便签标题；首页不创建顶部页签，因此切换测试改用真实存在的“会议记录”页签。修正测试后，专项16项及最终61项均通过，未为迎合测试改变产品行为。未提交、推送、发布，未操作真实用户数据库、个人原型或安装版服务。
