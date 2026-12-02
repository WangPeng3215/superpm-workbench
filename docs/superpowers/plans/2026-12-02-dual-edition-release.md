# superPM 双版本开发与发布计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 同仓独立构建并分别交付 MySQL 完整版 `superPM-workbench` 与 SQLite 个人版 `superPM-workbench-lite`，保持用户日常 SQLite 环境不变。

**Architecture:** 完整版继续使用当前 `apps/server` 的 MySQL 与团队实现；从提交 `6bdba29897b47450ad094509333b39333d73469f` 的 SQLite 基线导出 `apps/server-lite`，不复制运行数据或个人配置。共享前端按构建版本关闭个人版协作入口，后端同时执行单人边界；两种发布包、数据默认目录、配置指针和更新清单按产品隔离。首版不做跨数据库 SQL 适配层。

**Tech Stack:** TypeScript、Fastify、better-sqlite3 / MySQL、Vue 3、Vite、Vitest、Playwright、GitHub Actions。

---

## 已确认约束与验收

- 采用用户确认的“先保证两个版本可用”路线，保留两套后端实现，后续再提取共享代码。
- Lite 保留项目、需求、任务、项目资料、交付、会议、便签和本机 MCP；关闭注册、团队、成员、角色与多人任务分配。
- Full 保留团队与权限，仍支持云端和私有部署；Lite 只绑定本机回环。
- 不修改或停止 `D:/project/superPMWorkbench`；不操作正式 MySQL 服务；不修改 `workspace/prototype-workbench`。
- 既有未提交 MySQL 成果需保留；只精确暂存源码、测试、文档和发布配置，排除验证输出、数据、凭据。
- 不能把现有 SQLite 安装通过自动更新换成 MySQL 产品；两个新产品拒绝跨产品更新。

## Task 1: 独立 SQLite Lite 后端

**Files:** Create `apps/server-lite/{package.json,tsconfig.json,build.mjs,src/**,drizzle/**,tests/**}`。

- [x] 先增加 `apps/server-lite/tests/lite-edition.test.ts`，测试真实 SQLite 建库、健康信息包含 `{ edition: "lite", databaseEngine: "sqlite" }`、单人登录、注册和管理接口拒绝访问、个人项目创建与读取、多人字段拒绝、重启持久化与本机监听限制。
- [x] 运行 `npx vitest run apps/server-lite/tests/lite-edition.test.ts`，确认预期失败后再实现边界。
- [x] 用 `git show 6bdba29897b47450ad094509333b39333d73469f:<path>` 只导出该提交的 server 源码、SQLite migrations 与构建配置到新目录；包名设置为 `@superpm/server-lite`，禁止读取日常目录的数据或配置。
- [x] 个人模式固定一个本机拥有者，保留归属和项目访问上下文；HTTP 与 MCP 共用该个人身份。注册、用户管理、项目成员/角色、交接和分配入口返回明确的产品能力错误。
- [x] 各入口在配置读取前固定 Lite 产品身份；开发默认数据根为独立 `.local/lite`，发布默认目录由产品隔离规则决定；健康信息公开 edition 和 databaseEngine。
- [x] 构建输出到 `apps/server-lite/dist`，前端使用 `apps/web/dist-lite`，发布时仍可映射到统一安装包目录结构；运行本任务测试、typecheck 和 build。

## Task 2: 共享前端的两个构建

**Files:** Modify `apps/web/vite.config.ts`, `apps/web/src/router/index.ts`, `apps/web/src/components/layout/{AppSidebar,AppTopbar}.vue`, `apps/web/src/pages/{SettingsPage,ProjectDetailPage,LoginPage}.vue` and relevant project task/member components; create edition helper and tests.

- [x] 新增产品能力测试，断言 Lite 保留项目路由而关闭 team、permissions、项目成员和多人分配入口；Full 保留当前行为。先运行测试确认失败。
- [x] Vite 定义 `__APP_EDITION__`，值为 `full | lite`；默认 Full，Lite 的构建目录为 `dist-lite`，Full 为现有 `dist`。
- [x] 用集中能力常量控制相关菜单、路由和按钮；不重做页面布局，不删除个人项目能力。版本名称、登录提示与系统设置准确区分数据库和产品。
- [x] 执行前端 typecheck、能力单测和两个版本的 Vite build，检查 Lite 直达团队路由被拒绝。

## Task 3: 产品身份、数据隔离与发布产物

**Files:** Create `packages/shared/src/product.ts` and product tests; modify `packages/shared/src/{data-root,data-root-contract,update-contract,index}.ts`, `scripts/release/build-release.mjs`, `scripts/install/**`, `.github/workflows/{ci,release}.yml`, update service tests and selected backend update services.

- [x] 测试两产品的默认 data home/config 路径不相同，更新清单名称不匹配时拒绝，打包命名和输入目录按 edition 选择。运行定向测试确认失败。
- [x] 定义统一产品标识 `superpm-workbench` / `superpm-workbench-lite`，显式携带 edition 与 database engine；新路径不复用旧版 `%LOCALAPPDATA%/superPM`。
- [x] 发布脚本支持 `--edition full|lite`：Full 打包当前 MySQL 后端和 migrations，Lite 打包独立 SQLite 后端、SQLite migrations 与必要原生模块；只包含发布必需文件。
- [x] Windows 自包含包与更新包命名包含产品；安装元数据、更新器、启动器和 MCP 指向对应产品，默认端口和数据目录分开；禁止跨产品覆盖和自动数据迁移。
- [x] GitHub 两个 Release 使用可区分 tag，更新查找限定对应产品。新 Release 不替换旧 SQLite 版的全仓 latest 清单；新增产品通过测试过的独立渠道检查更新。
- [x] CI 分别 build/typecheck/test 两版；不得用“跳过全部 MySQL 测试”代替数据库验证。

## Task 4: 根命令、集成与使用文档

**Files:** Modify root `package.json`, `package-lock.json`, `vitest.config.ts`, `README.md`, `.env.example`; create `docs/dual-edition.md`, `docs/releases/1.4.0.md`, `docs/reviews/2026-12-02-dual-edition-validation.md`。

- [x] 根命令明确提供 `dev:lite`, `build:lite`, `start:lite`, `build:full`, `start:full`；`build` 能构建两种后端和前端产物，开发默认不接触日常实例。
- [x] 更新 lockfile 注册新 workspace；测试配置包含 Lite 测试。所有 workspace 版本统一为 1.4.0，保留旧 tag。
- [x] 文档写明版本矩阵、SQLite 与 MySQL 的区别、独立启动/数据/MCP/备份方式、旧 SQLite 数据只读保护与手动迁移边界、当前尚未验证的环境。
- [x] Full 健康接口标出 `{ edition: "full", databaseEngine: "mysql" }`，补充相应测试。

## Task 5: 验收、审查与 GitHub 交付

- [x] 运行 `npm run typecheck`、全部不需要外部 MySQL 的单测、Lite 真实 SQLite API 与 MCP 验证。记录命令与结果，不把历史验证当作本轮通过。
- [x] 在隔离 MySQL 测试实例验证当前 Full 登录、团队、项目与发布 bundle；只绑定 `127.0.0.1`，不操作 MySQL80 正式服务。
- [x] 分别构建两个安装包，解包检查必需文件、产品元数据与迁移；确认无 workspace、原型、.env、数据库文件或令牌。启动解包产物完成浏览器和 API 冒烟。
- [x] 独立代理先做需求覆盖审查，再做代码质量审查；修复影响使用或发布的问题，复测相关行为。
- [ ] 审查 `git diff --check`、精确 staging 清单与 secret/运行数据排除项；完成获授权的提交、推送与两个产品的 GitHub Release。
- [ ] 读回远端 tag、Release 资产名称与校验信息后才报告发布成功；若外部发布被阻断，报告实际已完成产物与具体阻断原因。

## 进度记录

- 2026-12-02：用户确认同仓两套后端、独立构建发布。现有 MySQL 工作保留，SQLite 基线固定为 6bdba29897b47450ad094509333b39333d73469f。
