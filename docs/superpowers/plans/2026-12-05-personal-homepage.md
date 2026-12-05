# Personal Homepage Implementation Plan

> 首版已完成的实施记录。后续三块聚焦改版见 [当前计划](2026-12-05-personal-homepage-focus.md)。

> **For agentic workers:** Use subagent-driven-development to implement the tasks below. User has approved development; execute continuously without another approval gate.

**Goal:** 实现以今日任务和待处理事项为核心的个人首页及可靠的页签回退。

**Architecture:** 增加共享首页响应类型与鉴权聚合接口，复用现有权限、每日任务和项目状态逻辑。前端增加独立懒加载首页，以现有列表/编辑器承接操作；首页不产生工作页签。

**Tech Stack:** Vue 3、TypeScript、Element Plus、Fastify、SQLite、Vitest、Playwright。

---

### Task 1: 聚合接口与权限测试

**Files:** shared 首页类型及 index 导出，server 的 home service、container、app 和专属 tests。

- [x] 先新增用例：未登录 401、合法/非法日期、当前账号个人数据（含管理员）、项目权限与操作能力、完成/取消过滤、排序/上限/总数。运行 `npx vitest run apps/server/tests/home.test.ts`，确认因首页能力缺失失败。
- [x] 实现 `GET /api/home` 与共享类型：today、pending、attention、recent，每段含 items 与 total。使用业务日期，显式限定个人所有者，复用项目访问能力，返回可操作路由。
- [x] 重跑专属测试及 HTTP 安全测试，确认全部通过。保留 app.ts 现有 MCP available 修正。

### Task 2: 路由、侧栏和页签

**Files:** router/index.ts、stores/tabs.ts、App.vue、AppSidebar.vue、AppTopbar.vue、LoginPage.vue 及对应 unit tests。

- [x] 先验证新增失败用例：`syncRoute('/home')` 不创建工作签；最后关闭返回 `/home`；现有相邻签/固定签策略不变。
- [x] 增加懒加载 HomePage，根入口、未知路由、默认登录目的地转首页；侧栏/品牌可回首页；批量关闭保留编辑检查。
- [x] 运行导航单测，调整受影响的浏览器回退断言。

### Task 3: 页面与真实创建入口

**Files:** HomePage.vue、api/home.ts、必要的现有创建/选中深链接处理、tests/e2e/home.spec.ts。

- [x] 先写浏览器用例，验证根地址展示四块内容、真实今日任务与业务跳转、新建动作。在实现前运行首页用例，确认当前页面缺少首页而失败。
- [x] 实现顶部新建入口和双列区块；日期使用服务端返回值；有限列表、状态/计划时段/所属项目信息、完整页面链接。
- [x] 复用现有新建需求行、任务弹窗与便签草稿，路由参数消费后移除，避免刷新重复创建。
- [x] 验证加载、空态、失败重试、长文本、移动布局与明暗主题。

### Task 4: 回归、审查与交付

- [x] `npm test`、`npm run typecheck`、`npm run build`、相关/完整 Playwright 用例；审阅输出并修复实际失败。
- [x] 查看首页桌面和窄屏截图；检查无横向溢出、内容可读、按钮可用。
- [x] 独立检查需求覆盖和代码质量，修复后复核；`git diff --check`、仅对目标文件 Prettier。
- [x] 更新本计划状态，汇报验证证据；不提交、不推送、不打标签或发布。

## 完成与验证记录

2026-12-05 本地实现完成，需求复核与独立代码质量审查均通过。

- `npm test`：105 个测试文件、817 项测试通过。包括账号隔离、日期排序、总数与截断、创建入口、导航和真实 App 缓存集成回归。
- `npm run typecheck`、`npm run build`：全部工作区类型检查与前后端构建通过。
- `npx playwright test`：全量 141 项通过，耗时 6.6 分钟。首轮发现的两条旧导航预期已更新，随后重跑全量通过；保留未保存会议的确认保护。
- 首页四条浏览器用例覆盖真实每日任务、三种创建入口、项目任务与交付深链接、需求风险、最近更新、加载与失败重试、空态、窄屏及深色主题。
- 已检查桌面与移动截图，包括移动端关注事项和最近更新区域；无横向溢出，内容可读。截图保存在忽略的 `test-results/` 中。
- 30 个目标文件通过 Prettier 检查；三个既有 Vue 文件在 HEAD 中原本即有格式差异，仅整理新增逻辑并保留无关段落格式。`git diff --check` 通过。
- 保留既有 MCP 模块状态修正与无关设计文档；未提交或发布，未操作个人 `workspace/`、原型、安装版配置或数据迁移。
