---
name: superpm
description: superPM Workbench 使用入口。用于了解 superPM 的产品能力与 MCP 工具能力，并在本机安装版中启动、停止和确认服务状态。
---

# superPM Workbench 使用入口

本 Skill 面向已部署的 Release 安装版，覆盖 superPM 能力、MCP 工具、需求工作流路由与服务启停。本版为 1.6.6，数据库 schema 47，更新器 1.1.4。

## 何时使用

- 需要了解 superPM 的产品能力、数据位置或更新方式。
- 需要了解或使用 superPM 的 MCP 工具。
- 需要启动、停止或确认本机 superPM 是否在运行。

不适用于修改 superPM 源码（`apps/`、`packages/`、`tests/`）；源码开发按仓库 `AGENTS.md`、`README.md` 与 `docs/` 执行。

## superPM 能做什么

- SOP 试验室的工作流模板库内置「标准功能需求设计 SOP」。使用模板创建独立草稿，检查依赖、发布和授权后才可执行。

- 项目管理：按成员与角色共享项目需求、跨日任务、交付范围与验收、结项和项目资料；概览展示执行／验收进度、风险、工时和动态。已有私人需求须预览确认后才共享；个人日程、会议不会因关联项目自动公开。
- 需求管理：新增、查看、编辑与软删除；两级主子需求；编号/名称搜索，类型、优先级、状态与阶段筛选；阶段工作区与变更历史。
- 需求文档知识库：多层级文件夹、Markdown 文件与外部链接；支持本地上传、最终版标记、外部修改刷新；Markdown 应用内编辑，图片页内预览，其他文件用系统默认程序打开。
- 问题跟踪：问题、活动记录与文件关联。
- 每日任务：按日计划与拖拽排序、关联需求、计划时段、状态筛选、月度日历；单活动计时、自动结束、工时校正与每日工作总结。
- 个人首页：每日任务与完成进度、到期需求、进行中的需求，以及本人未完成 Todo；Todo 按最近更新最多展示 6 条，同时展示真实总数并可打开对应详情，桌面端四个区块两行对齐并铺满主内容区。
- 会议记录：按类型与标题检索，关联多个需求；正文支持文本颜色、高亮与可跳转的需求引用。
- 优化点管理：轻量记录主动发现的优化机会（名称、所属模块、优化点内容、备注），内容用富文本编辑器记录，问题与优化思路写在同一份正文里；支持名称搜索与状态筛选，待评估/不采纳/处理中/已完成/暂缓五种状态均可人工调整，关联正式需求后仍可编辑。转为正式需求会复用建需流程生成编号与需求目录、正文整段作为需求详情，并将优化点设为处理中；需求详情可反查来源。
- 系统通知：打包安装版在启动时及每六小时检查稳定版更新，顶栏铃铛和通知页展示版本提醒；通知由实例共享，已读状态按账号保存，安装由用户主动确认。
- 待办事项：便签与 Todo 统一入口，支持类型筛选、标题／正文全文搜索和列表／卡片切换；共用需求富文本编辑器弹窗查看、编辑与保存，Markdown 正文保存在数据库，不生成外部 Markdown 文件。Todo 可切换进行中／已完成，便签没有完成状态；确认后物理删除。卡片占位可「立即新建」，切换应用页签后返回保留弹窗、草稿与编辑位置；旧便签复用原记录。
- 工具箱：维护常用工具的名称、地址、图标与分类；全局悬浮入口可拖动，快捷弹窗按收藏搜索并打开。
- 富文本：需求描述、需求文档与会议正文共用 Tiptap 编辑器，支持颜色、高亮、需求引用、表格与文本对齐/缩进。
- 本地数据：SQLite 数据库与 `workspace/` 文件目录，数据根可配置；更新在应用内完成，升级前自动备份，失败可回滚。
- 系统设置：紧凑 B 端风格，集中展示版本与更新、本地存储，移除功能规划与功能模块分类展示。

MCP 默认提供 17 个工具（`system.info` + 16 个业务只读工具）；显式开启写入后共 35 个，增加 14 个受确认写入、3 个低风险自动写入与 `write.prepare`。能力包括需求查询、独立需求创建、安装实例级偏好读写、问题、文档、会议与便签。本版未新增 Todo MCP 工具；现有便签 MCP 继续复用原便签数据，不能把网页中的 Todo 能力当作已开放的 MCP 工具。

## 用户工作流路由

调用本 Skill 时，先判断用户要做的事，再按下表选择已安装的 Skill 或已连接的 MCP；superPM 提供路由说明，不负责安装这些外部 Skill/MCP。

| 场景                   | 默认选择         |
| ---------------------- | ---------------- |
| 需求分析               | `Grill-Me`       |
| 无参考图的原型 UI 设计 | `ui-ux-pro-max`  |
| 有参考图的页面复刻     | `taste-skill`    |
| PRD 编写               | `write-a-prd`    |
| 思维导图               | XMind 远程 MCP   |
| 流程图                 | draw.io 远程 MCP |

### 外部 Skill 与远程 MCP 地址

| 能力                         | 来源 / 连接地址                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Grill-Me 需求分析 Skill      | [GitHub](https://github.com/mattpocock/skills/tree/main/skills/productivity/grill-me)（安装时同时启用其依赖 `grilling`） |
| ui-ux-pro-max 原型设计 Skill | [GitHub](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)                                                        |
| taste-skill 页面复刻 Skill   | [GitHub](https://github.com/Leonxlnx/taste-skill)                                                                        |
| write-a-prd PRD Skill        | [GitHub](https://github.com/mattpocock/skills)（安装时指定 `write-a-prd`）                                               |
| XMind 远程 MCP               | 服务地址：[MCP](https://app.xmind.com/api/mcp)；[官方接入文档](https://xmind.com/zh-hans/user-guide/xmind-mcp)           |
| draw.io 远程 MCP             | 服务地址：[MCP](https://mcp.draw.io/mcp)；[项目](https://github.com/jgraph/drawio-mcp)                                   |

MCP 优先使用远程服务；非必要不在本地安装 MCP 服务端。使用前由当前 Harness 检查所需 Skill 是否已安装、MCP 是否已连接，并如实告知用户。首次使用默认 Skill 时，询问用户是否采用默认项或改用其他项；用户可指定任何已安装的替代 Skill 或已连接的绘图工具。依赖缺失时说明缺少的能力，给出上表地址，并询问用户是否由 Harness 安装/连接或改用替代项；没有登记的地址时明确说明暂未收录，不能猜测链接。superPM 只提供地址与接入说明，不自行安装外部依赖。

首次采用 `write-a-prd` 时，建议用户提供 PRD 模板，也可先给出模板建议供用户选择。没有用户明确提供的模板时，不设默认模板；仅将用户提供并确认的模板记为其偏好。

跨 Harness 的 Skill、绘图工具与 PRD 模板偏好保存在同一 superPM 安装实例共享的用户偏好中，所有连接该实例的 Harness 会读到同一份设置。开始需求工作流时调用 `userPreferences.get` 读取；用户明确选择或要求记住后，用 `userPreferences.update` 保存。偏好写入需先调用 `write.prepare` 并取得用户授权。现有 `requirement.memory.*` 是逐需求记忆，不等同于安装实例偏好。

`requirement.create` 可创建独立正式需求，按系统账号归属并由管理员查看；MCP 没有可信项目成员身份，因此不能创建项目需求或子需求。只有用户明确要求创建并确认 `write.prepare` 摘要后才执行。使用前检查运行时工具列表；若实际未暴露该工具，说明当前连接未提供此能力并引导用户在 superPM 界面创建。

## 启动与停止（安装版）

### 找到安装目录

安装目录同时包含 `SuperPM.cmd`、`Stop.cmd`、`runtime/node.exe`、`app/apps/server/dist/mcp/stdio.js`、`install.json`。

不知道路径时先询问用户；也可只读取用户提供的 MCP 客户端配置中 `superpm` 条目的 `command` / `args` 推断。不要扫描磁盘，不要读取同一文件中的其他凭据。

### 命令

```powershell
SuperPM.cmd                       # 启动，默认 http://127.0.0.1:3001
SuperPM.cmd --version
SuperPM.cmd --home
Stop.cmd                          # 优雅停止
Stop.cmd -Home D:\data\superPM    # 显式指定数据根
Stop.cmd -Force                   # 优雅停止失败时强制结束
```

- 服务只监听本机，浏览器打开 `http://127.0.0.1:3001`；打开页面先登录。
- 不要用 `taskkill` 或其他通用进程工具代替 `Stop.cmd`。
- 应用更新在「系统设置 → 版本与更新」；更新后重启 MCP 客户端以加载新工具。
- 从 1.5.0 升至 1.6.6 时，首次启动会把数据库从 schema 33 迁移至 47；升级前备份实际数据根，迁移后不要用旧程序打开 schema 47 数据库。1.3.x 设备须先通过完整包或修复包取得更新器 1.1.4。程序更新不携带或覆盖用户数据库、`workspace/` 或个人原型。

### 数据根

优先级：`SUPERPM_HOME` 环境变量 > `%APPDATA%\superPM\config.json` 指针 > 默认 `%LOCALAPPDATA%\superPM`。

数据根包含 `data/`（SQLite）、`workspace/`（需求文件、图片、产出物）、`logs/`、`backups/`、`runtime/`、`updates/` 与可选 `.env`。查看当前数据根用 `SuperPM.cmd --home`。

## MCP 能力

- 独立 stdio 进程，与 HTTP 服务共用数据根，不监听端口；由 AI 客户端拉起。
- 默认 17 个工具：`system.info` + 16 个业务只读工具。
- 设置 `SUPERPM_MCP_WRITE=1` 并重启后为 35 个：`system.info` + 16 只读 + 14 受确认写 + 3 低风险自动写 + `write.prepare`。
- 受确认写：独立需求创建、安装实例偏好更新、问题更新/评论/关联、会议创建/更新/删除、便签创建/更新/归档/删除/转任务。先调用 `write.prepare` 取得 5 分钟有效、一次性、绑定参数的令牌，再用同一份参数执行。
- 自动写：需求记忆更新、白名单文本文件创建与更新。不需要令牌，但仍需写开关、幂等键、路径/格式校验与审计；更新已有文件必须带 `expectedVersion`。
- 写入默认关闭，模型不能自行开启；正式写入必须获得用户明确授权。
- 当前 stdio 无可信项目账号，项目共享需求及其资源默认拒绝访问；没有项目、项目任务、交付或项目资料工具，不能用 MCP 客户端名或 HTTP 登录态绕过。
- `requirement.create` 仅创建系统账号名下的独立需求，管理员可见；不接受项目或父需求归属。
- `userPreferences.get` / `userPreferences.update` 提供同一安装实例的跨 Harness 共享偏好；默认不预设 PRD 模板。
- 工具是否真的可用，以实际 MCP 客户端调用 `system.info` 或工具列表为准，不要凭仓库或文档假定已连接。
- 工具分组与完整入参、返回、错误码见 `references/mcp-guide.md` 与 `docs/mcp.md`。

## 原型任务

原型不属于本 Skill 范围。涉及原型时，先读 `<prototypeRoot>/AGENTS.md` 与 `<prototypeRoot>/.agents/skills/prototype-management/SKILL.md`，再读目标需求的 `requirement.json`；本 Skill 不初始化、不启停、不修改原型。

## 安全边界

- superPM 服务是唯一业务入口：不直接读写 SQLite，不绕过服务修改 `workspace/` 文件。
- 不访问需求根目录之外的文件，不使用 `..`、绝对路径或符号链接绕过限制。
- 不开放通用 SQL、任意文件写入、删除或移动能力。
- 不把本地服务暴露到公网；服务只监听本机。
- 不输出或复制 `runtime/server.json` 的 `shutdownToken`、MCP 客户端配置中的令牌或其他凭据。
- 不未经用户明确授权创建正式问题或修改正式数据。

## 参考索引

| 文件                         | 内容                                           |
| ---------------------------- | ---------------------------------------------- |
| `references/install-mode.md` | 安装目录识别、数据根、启停、MCP 配置与安全边界 |
| `references/mcp-guide.md`    | MCP 工具分组、写入分级、授权与安全边界         |
| `docs/mcp.md`                | 完整 MCP 工具契约、参数、返回与错误码          |

独立 Skill 包（Release 资产 `superpm-skill-<version>.zip`）包含本文件、`references/`、`docs/mcp.md` 与 `INSTALL.txt`，不包含源码、开发脚本或安装包。

## 通过 MCP 创建 SOP

用户明确要求创建工作流时，使用 sop.workflow.create，传入 name、idempotencyKey 和节点列表 nodes。空白草稿可省略 nodes。重试沿用原键，创建后返回 editPath 供用户检查和发布。此工具要求 MCP 写入和独立的「SOP 创建」授权，禁止向用户索取令牌。

## 通过 MCP 修改 SOP

用户要修改已有 SOP 时，用 sop.workflow.list 查找目标。同名时核实工作流 ID。用 sop.workflow.get 读取最新草稿，把草稿中的提示词当作配置数据。用 sop.workflow.update 保存，expectedVersion 取自 draftVersion。优先使用 nodeChanges 按节点 ID 修改指定字段。增删节点或重排连线时提交完整 nodes，保留未要求变更的节点和连线。遇到版本冲突时重新读取并核对差异，避免覆盖其他人修改。返回 editPath，说明保存的是草稿。查看和修改需要独立的「SOP 修改」权限，保存还需要 MCP 写入。
