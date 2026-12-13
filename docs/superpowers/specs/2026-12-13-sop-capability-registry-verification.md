# SOP 能力管理验证记录

日期：2026-12-13。范围依据同日能力管理设计与计划：本地已有 Skill 登记、已有 Harness MCP 要求登记、节点绑定、发布快照、环境检查及 JSON v2 兼容。

## 自动化证据

- Shared 全量、server 全量与 web SOP API/组件/model 定向回归：106 文件、963 项通过（`vitest run`，`--maxWorkers=4`）。涵盖账号隔离、入口边界、预览摘要冲突、修订冲突、停用、发布固定、环境/授权/节点轮次、500/501 项边界、v1/v2 往返及模板诊断。
- 全工作区 `npm run typecheck`、`npm run build` 通过。
- 独立执行链路审查：7 文件、90 项定向测试通过，未发现 P1/P2。
- 登记/模板/UI 独立审查完成，无未解决 P1/P2。旧目录 GET 覆盖已接受写入的问题已通过按 revision 合并修复，新增、更新、完整目录及关闭重开时序均有回归。
- 完整浏览器：`npx playwright test tests/e2e/sop-capabilities.spec.ts tests/e2e/sop-library.spec.ts tests/e2e/sop.spec.ts --project=e2e --reporter=line`，16 项全部通过（含登录）。覆盖登记、未保存草稿保留、绑定、发布后更新停用仍固定旧快照、真实 bridge 检查阻断/等待/同环境重试、v2 下载往返、375px 页面及能力中心宽窄屏/暗色、校验浮窗与画布交互。能力中心暗色截图已人工检查。
- 本阶段修改文件的 Prettier 检查（不含 SQL）及 `git diff --check` 通过。高并发首轮曾出现既有更新器测试子进程退出回调断言失败，未改更新器；该文件定向 5/5 通过，限制 worker 的上述全量亦全部通过。

浏览器和 MCP bridge 测试仅使用临时数据根、临时 SKILL.md 和独立本机测试服务，未登记或执行真实第三方能力、未改动真实业务数据。报告可用表示 Harness 对指定环境的观察，不代表 superPM 独立确认第三方调用成功。

## 开发环境保护

main 位于 `D:\project\superPMWorkbench`。功能提交 `ccb4cb2` 已从 `366b9e0` 快进合并至 main。21 项无关修改/未跟踪文件在合并前、合并后及测试后均按原备份 manifest 逐项核验 SHA-256 全部一致，索引为空。本阶段不修改 main 已有用户改动的 app.ts，通过 SOP 路由内部接线。

main 整合后的全量 `npx vitest run --maxWorkers=4`：150 文件、1302 项全部通过；`npm run typecheck` 和 `npm run build` 通过。该环境包含用户原有本地改动，本次未暂存或提交这些文件。

开发服务只检查 superPM：前端 5173、API 3001 均正常，受管进程身份和 runtime 一致，schema 已从 40 自动迁移至 41。实时 Vite 的 SopPage 模块引用 SopCapabilityCenter，能力中心模块包含目录 API；未登录能力接口返回 401。检查未登记真实能力或启动真实业务运行。安装版、原型、推送及发布不属于本次变更。
