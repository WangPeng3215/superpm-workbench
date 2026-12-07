# 独立 Markdown 待办实施计划

> 分配互不重叠的 shared、server、web 与独立只读审查；用户已明确新增和详情编辑流程，继续直接修改。仅开发，不提交或发布。

**Goal:** 顶部模糊搜索和添加按钮，弹窗创建/查看/编辑独立Markdown待办，同批数据支持列表和便签视图。

**Architecture:** shared独立条目契约；server本人作用域CRUD和0032增量表；web重用净化渲染实现双视图和编辑弹窗；旧文字便签兼容。

**Tech Stack:** 现有Vue3、ElementPlus、TypeScript、marked、DOMPurify、Fastify、SQLite、Zod、Vitest与Playwright，不新增依赖。

- [x] root：先写独立条目schema红测，再实现Create/Update/Query/Summary契约；4项通过。
- [x] backend：重写TodoService/routes与4个测试文件；0032保留旧数据并整份迁移旧文档；验证独立CRUD、全文搜索、隔离、409和迁移。
- [x] frontend：替换整份文档与快速输入界面，完成搜索/添加按钮、列表/便签切换、Markdown弹窗新增/详情编辑、需求关联与保存保护；先red再green。
- [x] root：替换待办E2E并保留旧notes/home/settings回归，先build再启动隔离浏览器。
- [x] audit：复核所有权、长正文、迟到请求、关闭保护、迁移及Markdown链接安全；修复初始列表/搜索pending与upsert交错问题，独立补验4组异步断言。
- [x] root：全库typecheck、Vitest、生产build、相关E2E、目标格式与diffcheck，检查桌面/390px浅深色截图。

验证只使用临时SQLite和隔离3012测试服务，不操作实际数据库/workspace。不把上一版860项单测和61项E2E作为本轮结果。

2026-12-06最终验证：

- 全库typecheck通过；Vitest 113文件、862项通过；web/server生产build通过。
- 六个相关E2E文件共63项通过（含登录准备和10项待办用例），覆盖旧便签、首页、工作台和系统设置回归。
- 桌面列表/便签及390px浅深色详情无横向溢出，已逐张查看截图；禁用截图中的过渡动画后补跑布局用例，2项通过（含登录准备）。
- 浏览器首轮发现完成勾选在请求期间立即跳回旧状态，已修复为保留勾选并禁用、失败后回滚；pending/503回归先red后green。
- 目标文件Prettier检查和git diff --check通过。日志保存在runtime/qa/todo-entries-*.log。

未操作真实数据库、个人原型或安装版服务；未提交、推送或发布。
