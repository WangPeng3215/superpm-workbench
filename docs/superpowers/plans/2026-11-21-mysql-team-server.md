# MySQL 与内部团队服务器版开发计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** 将 superPM 改造为可在本机模拟服务器部署、使用 MySQL、支持固定内部团队管理的版本。

**Architecture:** 保留 Fastify 单体和 Vue 前端；统一异步 SQL 接口、mysql2 连接池、事务连接作用域与嵌套保存点。业务文件采用持久目录，数据库导入和成套备份恢复使用独立命令。单团队空间管理账号和内置角色，项目授权沿用现有四种角色，管理员权限与业务内容访问分开。

**Tech Stack:** TypeScript、Fastify、Vue 3、mysql2、MySQL 8.0+、Vitest、Playwright、Docker Compose。实际版本以依赖锁及部署镜像配置为准。

---

## 执行范围与边界

- 用户于 2026-11-21 授权生成计划并执行；本计划覆盖方案 M0、M1、M2 和 M3 流程演练准备。真实项目、真人试用是后续人工验收，不能由自动化测试代替。
- 首页和产品经理业务工作流 Skill 按原方案后置。本轮 MCP 仅完成数据库异步适配、保持现有授权边界。
- 在隔离分支 `codex/mysql-team-server` 开发，不提交、推送、发布，不操作正式数据，不修改个人原型。
- 现有 MySQL80 服务不改配置、不清库；在临时目录和独立回环端口创建可销毁的验证实例。Docker 本机未安装，因此交付 Compose 配置并如实区分原生验证与容器验证。
- 不维护长期双数据库业务实现；SQLite 仅用于旧库迁移/校验与切换前回退。

## 依赖与文件职责

| 单元              | 文件                                                                           | 职责                                           |
| ----------------- | ------------------------------------------------------------------------------ | ---------------------------------------------- |
| SQL 协议与连接    | `apps/server/src/db/database.ts`、`mysql.ts`                                   | 异步 prepare/get/all/run、连接池、事务和保存点 |
| MySQL 基线与迁移  | `apps/server/drizzle-mysql/`、`apps/server/src/db/mysql-migrate.ts`            | 独立版本、DDL、约束、失败诊断                  |
| SQLite 一次性导入 | `apps/server/src/db/import-sqlite.ts`                                          | 只读源库、目标空库检查、关系与内容核对报告     |
| 业务异步适配      | `apps/server/src/services/`、`repositories/requirements.ts`                    | 显式 await、SQL 方言、编号与并发               |
| HTTP / MCP 集成   | `apps/server/src/app.ts`、`mcp/stdio.ts`、`services/mcp-*.ts`                  | 等待初始化、调用和关闭；无未处理 Promise       |
| 身份与权限        | `services/auth.ts`、`db/scope.ts`、`services/*-access.ts`                      | 会话撤销、个人隔离、项目授权                   |
| 团队管理          | `packages/shared/src/team.ts`、`services/team-management.ts`、`routes/team.ts` | 单团队配置、成员角色、账号管理、交接与审计     |
| 管理界面          | `apps/web/src/features/team/`、布局和路由                                      | 成员/角色/权限/交接的可操作入口                |
| 服务器交付        | `Dockerfile`、`compose.yaml`、`server-backup-cli.ts`、`docs/deploy-server.md`  | 构建部署、持久卷、配置、健康和恢复             |

## 数据和权限决定

1. 一个团队空间，用户具有 `team_admin` 或 `member` 团队角色；系统管理员负责安全恢复。项目另行分配 `owner/product_owner/contributor/viewer`。
2. 加入团队不自动加入项目。管理员不自动读取个人需求、便签、会议、日程或全部项目正文。
3. 带项目来源快照的工时继续按项目授权汇总，不混入纯个人计时。
4. 账号停用先撤权；团队管理员可通过有限、受审计入口完成项目/任务责任交接。紧急停用不因唯一负责人而受阻，移除/退出需完成交接。
5. 内置角色有固定权限目录、有效权限解释、分配/回收及审计。自定义角色等待实际使用证据。

## Task 1：隔离环境与回归基线

**Files:** 本文、`docs/reviews/2026-11-21-mysql-team-server-validation.md`。

- [x] 安装锁定依赖，运行 `npm test`、`npm run typecheck`，记录改造前结果。
- [x] 以现有 mysqld 二进制在临时数据根初始化独立实例，绑定 `127.0.0.1` 非默认端口；记录版本和测试库前缀，不输出凭据。
- [x] 保存方案副本和本计划，明确全部测试仅使用隔离数据。

## Task 2：异步 SQL 接口和事务

**Files:** Create `apps/server/src/db/database.ts`、`mysql.ts`；Test `apps/server/tests/mysql-database.test.ts`。

- [x] 先编写并运行真实 MySQL 测试，验证缺失接口时失败。测试行为：参数绑定、空查询、插入ID、事务异常回滚、嵌套回滚、并行请求的连接隔离、关闭后错误。
- [x] 实现下列协议，保留现有调用形状减少无关改动：

```ts
export interface SqlRunResult {
  changes: number;
  lastInsertRowid: number;
}
export interface SqlStatement {
  get<T = Record<string, unknown>>(
    ...params: unknown[]
  ): Promise<T | undefined>;
  all<T = Record<string, unknown>>(...params: unknown[]): Promise<T[]>;
  run(...params: unknown[]): Promise<SqlRunResult>;
}
export type SqlTransaction<T> = (() => Promise<T>) & {
  immediate(): Promise<T>;
};
export interface SqlDatabase {
  prepare(sql: string): SqlStatement;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: () => T | Promise<T>): SqlTransaction<T>;
  connection<T>(fn: () => T | Promise<T>): Promise<T>;
  isolatedConnection<T>(fn: () => T | Promise<T>): Promise<T>;
  close(): Promise<void>;
}
```

- [x] 外层事务固定 PoolConnection，内层使用 SAVEPOINT；`immediate()` 使用同 schema 的 MySQL 命名锁串行化业务写入，保持到最外层提交或回滚；普通事务保留独立连接并行能力。
- [x] 再次运行数据库测试，验证失败事务不留下数据，两个并行事务不共享连接作用域。

## Task 3：独立 MySQL 迁移基线

**Files:** Create `apps/server/drizzle-mysql/0001_baseline.sql`、`apps/server/src/db/mysql-migrate.ts`；Test `apps/server/tests/mysql-migrations.test.ts`。

- [x] 先测试空库初始化、重复执行、外键与唯一约束；包含单用户活动计时、默认交付、活动分配、待验收轮次、不可变历史。
- [x] 从当前完整结构编写 MySQL 基线；长正文用可容纳原内容的类型，索引字段控制长度，标识符转义，字符集 utf8mb4。
- [x] SQLite 部分唯一索引用可空生成列和唯一索引等价实现；历史不可变与验收状态条件用 MySQL 触发器/约束保留。
- [x] 迁移使用数据库命名锁，记录版本和校验摘要；失败时明确报告未完成的版本，避免假定 DDL 可整体事务回滚。
- [x] 运行约束测试并检查 information_schema；SQL 基线与 SQLite 导入结构逐表对齐。

## Task 4：需求仓储与业务服务异步化

**Files:** Modify `apps/server/src/repositories/requirements.ts`、`apps/server/src/services/{requirements,requirement-directory,stage-workspace,requirement-files,issues,artifacts,requirement-progress,daily-tasks,notes,meetings,online-tools,optimization-points,projects,project-tasks,project-worklog,deliveries,project-documents}.ts`。

- [x] 将核心业务集成测试的数据库夹具迁移到独立 MySQL schema，保留原断言；先运行需求创建/重启/事务/版本冲突回归确认新后端缺失时失败。
- [x] prepared 执行返回值逐处 await；传递异步返回值的方法改为 Promise；数组异步处理按顺序或明确 Promise.all，禁止把 Promise 当作布尔判断或同步回调结果。
- [x] 仓储采用新 SQL 协议，字段映射保持 API 不变；新编号通过数据库锁保护的序列表分配。
- [x] 将 ON CONFLICT、INSERT OR、cast integer、SQLite introspection 改为目标数据库的显式语法；业务 SQL 不依赖运行时通用方言翻译。
- [x] 在每个领域执行原有行为回归，再运行并发创建、同版本写竞争和重复请求用例。

## Task 5：入口、计时器、MCP 与关闭

**Files:** Modify `apps/server/src/services/container.ts`、`app.ts`、`index.ts`、`mcp/stdio.ts`、`services/mcp-{gateway,writes,read-executor,write-executor}.ts`（存在的文件按当前结构）、`db/migrate-cli.ts`。

- [x] 编写入口初始化/健康检查/关闭与 MCP 查询回归，验证数据库失败能被等待和报告。
- [x] 容器异步初始化，调用方等待；HTTP handler、定时补偿、MCP executor、生命周期钩子等待业务 Promise。
- [x] 计时后台任务避免重入，失败写日志，关闭时清理计时器和连接池。
- [x] MCP 保持当前写开关、确认、幂等、审计和无可信项目身份时拒绝项目域的行为。
- [x] 运行类型检查、相关 HTTP / MCP 和关闭测试。

## Task 6：账号与会话撤销

**Files:** Modify `apps/server/src/services/auth.ts`、`app.ts`；Test `apps/server/tests/auth-sessions.test.ts`、`auth-registration.test.ts`、`auth-seed.test.ts`、`team-management.test.ts`。

- [x] 先编写退出后令牌失效、改密后全部旧会话失效、停用再启用旧令牌失效测试。
- [x] 用户增加认证版本；会话签名绑定版本和随机会话ID，服务端可撤销单会话；验证每次读取用户状态及版本。
- [x] 修改密码/重置/停用/关键角色变更递增认证版本；退出撤销当前会话。旧格式令牌拒绝。
- [x] 服务器模式首次启动必须配置管理员口令；受控账号创建替代默认公开注册，Cookie Secure 可按HTTPS配置。
- [x] 验证撤销、恢复及既有登录功能，错误响应不泄露口令或数据库连接凭据。

## Task 7：收紧既有内容访问旁路

**Files:** Modify `db/scope.ts`、`services/project-access.ts`、`requirement-access.ts`、`projects.ts`、`repositories/requirements.ts`、`project-documents.ts`。

- [x] 先更新策略测试：系统管理员无项目角色读取项目返回404；管理员不能读取他人私有资源；会议复制只能复制本人可见内容。
- [x] 去除 isAdmin 对业务读取的默认豁免，保留系统维护入口的显式检查；不要通过前端隐藏替代服务端授权。
- [x] 项目成员与账号状态每次重验，保持项目工时摘要和个人正文分离。
- [x] 验证普通账号与管理账号的隔离、撤权和现有项目协作回归。

## Task 8：团队与人员管理服务/API

**Files:** Create `packages/shared/src/team.ts`、`apps/server/src/services/team-management.ts`、`routes/team.ts`；Modify shared export、容器和app注册；Test `apps/server/tests/team-management.test.ts`、`team-routes.test.ts`。

- [x] 先编写普通成员403、管理员创建账号/分配团队角色/停启/重置/撤销会话、最后管理员保护、审计记录用例。
- [x] 提供 `/api/team`、`/api/team/users`、`/api/team/roles`、`/api/team/permissions`、`/api/team/audit`；写入使用严格schema与版本号。
- [x] 账号创建不返回会话Token，口令不出现在列表和审计；角色固定为 team_admin/member，系统管理员身份不得由团队角色升级获得。
- [x] 审计与业务修改同事务；重复创建、旧版本更新、越权访问明确返回领域错误。
- [x] 运行服务/API测试。

## Task 9：有限责任交接与管理恢复

**Files:** Create/Modify `team-management.ts` 和相关测试。

- [x] 先测试唯一项目负责人被停用后，团队管理员可完成交接且不获得正文权限。
- [x] 管理入口仅返回待移交的项目/需求/任务/活动交付标识、责任类型与目标成员资格；统一事务移交负责人、需求责任、执行人/确认人及交付验收负责人，保留作者与已完成验收历史。
- [x] 支持系统管理员恢复唯一团队管理员；紧急冻结不被最后负责人约束阻塞。
- [x] 并发交接使用版本条件和锁；不允许向停用、只读或非成员账号移交业务责任。
- [x] 验证失败原子回滚及权限审计。

## Task 10：团队管理界面

**Files:** Create `apps/web/src/features/team/`；Modify 现有布局/路由/API类型；Test `tests/e2e/team-management.spec.ts`。

- [x] 编写管理员进入团队页、创建人员、角色分配、停启/重置、权限解释、审计和交接的浏览器用例。
- [x] 按现有界面组件与样式实现团队信息、人员列表、内置角色/权限说明、待交接责任和审计；普通账号按能力控制入口。
- [x] 关键写入显示确认与结果，冲突保留当前输入并允许重新加载；失败可重试。
- [x] 验证桌面与窄屏、空态/加载/失败态；全部写操作经现有认证API。

## Task 11：一次性 SQLite 导入

**Files:** Create `apps/server/src/db/import-sqlite.ts`、CLI；Test `mysql-import.test.ts`；Modify build entries/scripts。

- [x] 先用临时SQLite构造含私有/项目关系、中文emoji、审计、版本和文件路径的样本，验证导入缺失时报错。
- [x] 源库只读，要求受支持的最新SQLite版本；目标空库检查，事务导入显式列，保留ID并更新编号序列；失败回滚且不标记成功。
- [x] 逐表记录行数、关键值与规范化内容摘要；核对外键和源文件摘要，输出不含凭据的报告。
- [x] 非空目标拒绝，错误/中断可明确恢复，源SQLite及workspace原地不修改。
- [x] 运行导入前后API闭环与重复执行拒绝测试。

## Task 12：服务器备份恢复与本地专属能力边界

**Files:** Modify `services/backups.ts`、`backup-cli.ts`；Create `services/server-backups.ts`、`server-backup-cli.ts` 与测试；Modify 设置能力返回及web设置入口。

- [x] 先验证服务器模式禁用本地数据根搬迁/Windows自更新/系统打开入口，健康检查能识别MySQL。
- [x] 提供停写后MySQL逻辑备份+文件逐项摘要+配置清单；所有写入入口含MCP遵守维护锁。
- [x] 恢复只面向显式指定的空目标目录和测试数据库，验证清单及摘要后恢复；不覆盖个人原型目录。
- [x] 独立环境完成恢复和业务核验，验证缺文件/内容变更检测。

## Task 13：Compose 与部署说明

**Files:** Create `Dockerfile`、`.dockerignore`、`compose.yaml`、`deploy/Caddyfile`、`docs/deploy-server.md`；Modify `.env.example`、README、构建清单。

- [x] 多阶段构建打包应用产物、MySQL迁移及旧库导入兼容依赖，不包含workspace/个人原型/测试数据；运行时非root。
- [x] MySQL仅容器内部可达，入口默认绑定宿主127.0.0.1；密码通过环境传入，持久卷与健康检查明确配置。
- [x] 记录开发原生MySQL、本机服务器模拟、后续Linux服务器三个启动方式，配置项、迁移/升级/维护和故障恢复命令一致。
- [x] 检查配置与构建产物；具备Docker时运行Compose烟测，否则明确记录未执行容器验收，原生隔离实例验证同一构建产物。

## Task 14：集成验证与真实试用准备

**Files:** Create `docs/reviews/2026-11-21-mysql-team-server-validation.md`、`docs/testing/team-project-pilot.md`；Modify 本计划进度。

- [x] 运行 `npm run typecheck`、`npm test`、`npm run build`、相关及完整Playwright回归；保留失败与修复证据。
- [x] 多账号覆盖权限变更、责任交接、任务退回、验收重提、范围修订、项目工时、冲突和会话撤销。
- [x] 记录导入、并发、备份恢复及部署检查，区分真实MySQL/浏览器检查和未实施的Docker/真实项目试用。
- [x] 交付真实试用模板：需求目标/验收、参与人、交接证据、卡点、重复输入、绕行、反馈级别、下一轮改进。
- [x] 独立审查需求覆盖和代码质量，处理实质问题后更新计划状态；保留未完成事项的原因与下一步，不伪称全部完成。

## 执行记录

初始代码：6bdba29897b47450ad094509333b39333d73469f。14 项实现与自动化/交付准备任务已完成，位于隔离分支 codex/mysql-team-server，未切换正式数据，未操作个人原型，未提交、推送、合并或发布。

最终验证：全仓类型检查与构建通过；默认无数据库测试 370 项通过；完整 Playwright 144/144 通过；真实 MySQL 全量运行 103 个文件，755 项通过、2 处旧退出夹具失败；修复后项目协作与扩充导入样本 22/22 定向复验通过。新增部署配置测试也已独立及在默认套件中通过。原生构建产物在空 schema 上启动和优雅关闭通过；受限账号完整迁移前置验证通过。

独立审查发现的问题与导入覆盖缺口已处理。两套临时 MySQL 均已精确关闭，正式 MySQL80 服务保持原状。临时数据目录和本轮验证输出的清理被自动审批拒绝，目录与原始报告保留；执行证据、实现取舍和清理边界见 [验证记录](../../reviews/2026-11-21-mysql-team-server-validation.md)。

### 后续环境与人工验收（不计入上述开发完成声明）

- [ ] 具备 Docker/Caddy 后执行容器构建、启动、代理与恢复演练；远端 Linux CI 仍需实际运行。
- [ ] 单独授权正式数据的备份副本导入、文件核验及入口切换。
- [ ] 有真实需求后完成真人团队项目闭环，按卡点安排下一轮优化。
- [ ] 单独设计并验证服务器发布、升级兼容与回退；首页和个人 PM MCP/Skill 按方案后置。
