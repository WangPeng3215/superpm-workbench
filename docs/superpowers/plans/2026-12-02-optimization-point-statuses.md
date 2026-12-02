# 优化点五状态调整计划

**目标：**SQLite Lite 与 MySQL 完整版使用相同的状态：待评估、不采纳、处理中、已完成、暂缓，按此顺序展示。

**设计：**契约键依次为 `pending`、`rejected`、`in_progress`、`completed`、`postponed`。需求关联与处理状态独立；转换产生关联并进入处理中，关联有效时禁止重复转换，但允许继续调整状态。旧 `evaluating`、`converted` 都迁为 `in_progress`，不能将已转需求误判为工作已完成。保留既有正文、归属、关联、时间戳和索引。

**技术：**TypeScript、Zod、Vue 3、Vitest、Playwright、SQLite、MySQL。沿用现有工作树与 UI，不操作日常数据库或原型，不在本次状态改动中执行发布。

## 契约与测试

- [x] 在 `packages/shared/tests/optimization-points.test.ts` 添加精确顺序、文案、五状态更新/筛选与非法状态测试，先运行确认失败。
- [x] 修改 `packages/shared/src/optimization-points.ts`，共享状态定义与可编辑状态完全一致。
- [x] 运行 `npx vitest run packages/shared/tests/optimization-points.test.ts`，确认全部通过。

## 后端与已有数据

- [x] 扩展两个后端的优化点 API 测试，覆盖全部状态、转换后调整、禁止重复转换、删除需求后重转。
- [x] 两后端服务使用新状态，删除原已转换状态锁定规则；删除需求不改变优化点当前状态。
- [x] 通过新增 SQLite 0028 / MySQL 0003 迁移转换旧值并保留数据，更新 schema 元数据；旧迁移不修改。
- [x] 验证 schema27/28 只读导入兼容、既有记录迁移、新库初始化和重复运行。仅使用临时库。

## 前端与回归

- [x] 列表筛选、详情编辑与状态配色同步，五状态可编辑；有效关联独立控制转换入口。
- [x] 更新 Full 原有优化点浏览器回归，新增 Lite 浏览器回归覆盖状态保存、刷新、筛选与转换后的手工完成。
- [x] 修复浏览器验收发现的列表自动转换弹窗未预填名称问题；覆盖首次打开、异步加载、重新打开和切换记录，并保留同记录刷新时的用户草稿。
- [x] 运行定向测试、全工作区类型检查、两版构建与可用的浏览器验收；独立审查差异，记录实际结果。

## 验证记录

2026-12-02 实测结果：

- 契约测试先有 5 项预期失败，调整后 11/11 通过；前端状态回归先有 11 项预期失败，调整后 16/16 通过。
- 后端 API、SQLite/MySQL 迁移及 Lite 身份等六文件：58/58 通过。只读 SQLite 导入四项通过，覆盖 schema27 与 schema28；均使用 127.0.0.1:13316 隔离 MySQL 的独立测试 schema。
- `npx vitest run packages/shared/tests apps/web/tests` 最终 46 文件、313/313 通过，包含自动转换弹窗新增三项先失败再通过的回归。报告：`.local/validation/optimization-contract-web-final.json`。
- 健康接口、MySQL 离线备份与用户隔离回归：三文件、16/16 通过。报告：`.local/validation/optimization-backend-regression.json`。
- `npm run typecheck` 全工作区通过；`npm run build` 两版构建通过，弹窗修复后再分别重建 Full 与 Lite 均通过。
- Lite 全部浏览器用例 4/4 通过；Full 优化点与保存竞争回归 6/6 通过（含登录准备 1 项）。验证实际状态保存、刷新、筛选、关联后改状态、重复转换拒绝及删除后重新转换。日志：`.local/validation/optimization-lite-browser-final.log`、`.local/validation/optimization-full-browser-final.log`。
- `node apps/server-lite/tests/bundle-smoke.mjs` 十项检查通过，含 schema28、新数据库启动、重启持久化及 MCP。日志：`.local/validation/optimization-lite-bundle-smoke.log`。
- 独立规格及代码审查通过，无待修 P0–P2。原有迁移未改写，未提交、推送或发布。
- 已核验进程身份并正常停止隔离 MySQL；测试端口 13316、3012、3013 均未监听。日常 API3001 与前端5173 仍返回 HTTP200，未升级或迁移日常数据。
