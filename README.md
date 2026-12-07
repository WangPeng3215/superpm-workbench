# superPM workbench

本地优先的需求与项目管理工作台，可在 Windows 本机运行。1.5.0 将便签与 Todo 整合到「待办事项」，通过统一弹窗编辑并以 Markdown 保存到数据库，支持类型与全文筛选、列表／卡片视图和 Todo 完成状态；首页增加本人未完成 Todo，并采用铺满主内容区的两行对齐布局。系统设置改为紧凑的 B 端风格，移除功能规划与功能模块分类展示，并替换项目管理导航图标。版本变化见 [1.5.0 发布说明](docs/releases/1.5.0.md)，安装与升级步骤见 [安装、更新与回滚](docs/install-update.md)。

## 运行

需要 Node.js 22 LTS（>=22.12）和 npm。推荐当前项目验证过的 Node 22；SQLite 驱动在安装时下载预编译包，需联网。

```powershell
npm install
npm run dev
```

浏览器打开 http://127.0.0.1:5173，API 监听 http://127.0.0.1:3001。开发时前端代理 `/api`。首次启动自动建立数据库与迁移，不写入示例需求。

生产模式在单个服务中提供前端和 API：

```powershell
npm run build
npm start
```

打开 http://127.0.0.1:3001。使用 Ctrl+C 停止服务。

## 登录、注册与多用户

- 打开任意页面会先进入登录页（`/login`，复用 ease-ui 浅色/深色主题，跟随系统与顶栏主题切换）。
- 默认超管账号：`admin`，默认密码：`admin123`（首次登录后请在右上角用户菜单中修改密码）。
- 登录页可切换到注册形态自助注册账号（账号 3-32 位字母/数字/下线线/中划线，密码至少 6 位），注册成功即登录；`admin` 为系统保留名。
- 私人需求及其问题、文档，以及个人每日安排、会议、便签、Todo、优化点、工具箱按账号隔离；已有私人需求升级后保持私有，须先预览并明确确认，才会把整棵主子需求树共享到项目。
- 项目数据按有效成员与项目角色共享。项目负责人管理成员、确认范围和结项；产品负责人维护需求并准备交付；执行成员处理授权任务；只读成员不能写入。个人会议和日程不会因关联项目需求自动公开，项目只汇总明确关联项目任务的工时。
- 超管可以读取全部账号与项目数据（顶栏显示「超管」标识），但待办事项统一入口与首页 Todo 仍只读取本人记录；项目写入仍须拥有相应项目角色，超管身份不自动获得项目编辑权限。
- 会话使用 HMAC 签名 Token 写入 httpOnly Cookie，7 天有效；退出登录或 401 会回到登录页。
- 密码使用 node crypto scrypt 派生密钥存储；签名密钥首次启动随机生成并保存在数据库 `app_meta` 表中，重启后登录态不失效。
- 公网部署时可用 `SUPERPM_ALLOW_REGISTRATION=off` 关闭自助注册（登录页会自动隐藏入口），账号改由超管在数据库层创建。
- 设计、迁移与越权测试清单见 [`docs/multi-user.md`](docs/multi-user.md)。

## 当前能力

- 个人首页：每日任务与完成进度、未来 7 天及已逾期的需求、进行中的需求与本人未完成 Todo；Todo 按最近更新最多显示 6 条，同时展示真实总数并可进入对应详情。桌面端四个区块统一两行对齐并铺满主内容区，手机端顺序展示；可新建任务、需求与便签，直接打开对应详情。首页不展示项目名称或项目汇总；明暗主题具有分区配色，支持减少动态效果。
- 项目管理：名称建项、自动编号、成员与角色、全局需求的项目筛选；概览展示目标、范围、执行与验收进度、逾期／阻塞、待办、工时及最近动态。
- 项目任务：跨日指派、需求关联、完成说明与确认／退回，可安排到自己的每日任务；个人安排完成不自动完成项目任务，任务完成也不自动替代需求上线或交付验收。
- 交付验收：默认交付与多批次、按叶子需求确认和修订范围、验收轮次与证据、延期／豁免、阻断问题及风险接受、结项检查与重新开启，保留操作者和历史快照。
- 项目资料：独立纪要、决策、资料与安全外链，按权限聚合需求产出物；私人会议须明确确认后复制为项目纪要，不随需求关联自动共享。
- 需求新增、查看、编辑和软删除；业务编号不可修改、不会复用。
- 两级主子需求；主需求存在有效子需求时禁止删除。
- 编号/名称搜索，类型、优先级、状态与阶段筛选，基础排序、主需求分页。
- 详情抽屉与阶段工作区骨架。浏览阶段不修改业务数据，“设为当前阶段”才保存并记录历史。
- 状态与阶段独立；关键变更和阶段历史通过数据库事务保存。
- 未保存关闭和页面离开保护，API 失败提示，真实存储路径查看。
- 需求文档知识库：多层级文件夹、Markdown 文件、外部链接，磁盘为唯一事实来源，支持本地文件上传（选择/拖拽）、最终版标记与外部修改刷新；Markdown 在应用内编辑，图片在页内预览，其他文件可用系统默认程序打开，目录可在资源管理器中打开。
- 需求问题跟踪：问题、活动记录与文件关联。
- 每日任务：按日计划与拖拽排序、关联需求、计划时段、状态筛选与月度日历；支持单活动计时、18:00/8 小时自动结束、工时校正与审计，以及可复制的每日工作总结。规则与接口见 `docs/daily-tasks.md`。
- 工具箱：维护常用工具的名称、地址、图标、分类、描述、启停与收藏；全局悬浮按钮可拖动并把位置保存在本机，快捷弹窗按收藏排序搜索并新窗口打开，并保留「新建便签」快捷入口。
- 待办事项：便签与 Todo 共用一个入口，支持类型筛选、标题／正文全文搜索和列表／卡片切换；共用需求富文本编辑器弹窗查看、编辑与保存，Markdown 正文存于数据库，不生成外部 Markdown 文件。Todo 可在进行中／已完成之间切换，便签没有完成状态；删除为确认后的物理删除。卡片占位提供「立即新建」，切换应用页签后返回会保留弹窗、未保存草稿及编辑位置；旧便签继续使用原记录。
- 会议记录：记录周例会、组例会、需求沟通会议与功能上线培训，支持按标题/类型检索、关联多个需求；正文复用 Tiptap 富文本，支持文本颜色、高亮与可跳转的需求引用；编辑已有会议时改动自动保存（标题、类型、时间、关联需求与正文），离开页面或点「完成」前会先落盘。
- 优化点管理：轻量记录主动发现的产品优化机会（名称、所属模块、优化点内容、备注），内容用与需求详情同款的富文本编辑器记录，问题与优化思路写在同一份正文里；支持名称搜索与状态筛选；待评估/不采纳/处理中/已完成/暂缓五种状态只维护当前值、不记历史，关联正式需求后仍可人工调整。可在详情页头或列表操作列「转为正式需求」，复用建需流程生成需求编号、需求文件夹与标准目录，正文整段作为需求详情，转换后设为处理中，并在需求详情反查来源优化点。
- 系统通知：打包安装版启动时及每六小时检查稳定版更新；顶栏铃铛显示未读数，通知页展示版本与发布说明，可逐条或全部标为已读。通知内容由安装实例共享，已读状态按账号保存；安装由用户主动确认。
- 系统设置：紧凑的 B 端布局，集中呈现版本与更新、本地存储信息，移除功能规划与功能模块分类展示。
- 富文本表格：需求描述、需求文档与会议正文的编辑器都支持插入表格（始终带表头）与行列增删、删除表格；表格按 GFM Markdown 保存，不提供合并/拆分单元格。
- 需求物理目录自动初始化：可读目录名（`REQ-xxxx 名称`）、默认目录与系统级资源、失败可重试。
- 前后端共享契约、真实 SQLite 集成测试、浏览器验收和 GitHub Actions CI 流水线。

未实现：独立测试用例与执行管理、自定义字段、表格视图持久化、FTS5、备份恢复界面。MCP 提供私人需求、问题、产出物、会议、便签与安装实例偏好的只读查询，以及默认关闭的写入（独立需求创建、偏好更新、问题更新/评论/关联、会议维护、便签维护与转任务，以及需求记忆与白名单文本文件写入），详见 `docs/mcp.md`。1.5.0 未新增 Todo MCP 工具，现有便签 MCP 继续复用原便签数据。当前 stdio 入口没有可信项目账号身份，项目共享需求及其资源不对 MCP 开放，也没有项目管理工具；MCP 新建独立需求归系统账号，由管理员查看。需求等支持软删除的数据目前保留在数据库中，回收站界面随后建设；个人事项的删除为物理删除。

需求描述字段使用 Tiptap 兼容 JSON；需求文档以 Markdown 落盘，图片写入需求根目录 `images/` 并以相对路径引用。便签与 Todo 的 Markdown 正文保存在 SQLite 中。

## 工程结构

```text
apps/web/src/
  api/                       HTTP 客户端
  components/ease-ui/         Ease UI 实际复制组件与 MIT 许可
  features/requirements/     需求业务逻辑与详情工作区
  pages/                     工作台、每日任务、设置
  router/                    页面导航
apps/server/src/
  config/                    根目录配置与 .env
  db/                        Drizzle 模型与迁移入口
  repositories/              SQLite 读写
  services/                  事务、编号、父子关系等业务规则
  mcp/                       stdio MCP Server 与工具注册
  storage/                   Workspace 相对路径校验边界
apps/server/drizzle/         版本化 SQL 迁移
packages/shared/src/         枚举、Zod Schema、类型
tests/e2e/                  浏览器操作验收
docs/superpowers/            本轮设计与执行计划
```

REST 与 MCP 都通过 Core Service 访问事实数据，不直接拼接 SQL 或任意读写本地路径。现阶段以需求模块为可执行参考，其他模块逐次增加 schema、repository、service、API 和页面。

UI 基于 Vue 3 + Element Plus，并按用户指定集成 [Ease UI](https://github.com/Momingyun/ease-ui) 的按钮、抽屉、空状态单文件组件。上游来源、固定提交与 MIT 许可见 `apps/web/src/components/ease-ui/`。

## 数据位置

默认 `data/superpm.sqlite` 和 `workspace/`，均不进入 Git。复制 `.env.example` 为 `.env` 后可设置：

```dotenv
PORT=3001
SUPERPM_DATA_DIR=./data
SUPERPM_WORKSPACE_DIR=./workspace
```

路径相对于项目根目录；变更后重启服务。开发端口代理固定为 3001，若修改 API 端口需同步 `apps/web/vite.config.ts`。

需求分析正文来自工作区文件，不是数据库正文记录。`requirement_files` 表只保存所属需求、分类、文件名、确认状态等元数据；默认分析记录位于需求根目录的 `analysis/分析记录/analysis-record.md`，上传文件按分类保存并使用独立的实际文件名。

需求根目录使用「需求编号 + 空格 + 需求名称」的可读命名（如 `workspace/requirements/REQ-0001 名称/`），映射关系保存在 `requirement_directories` 表，关联依据始终是需求 ID。根目录下自动初始化 `需求记忆.md`、`images/`、`需求分析/`、`PRD/`、`原型图/`、`资料/`。存量数字目录（`requirements/<需求 ID>/`）在首次解析时被整体收养改名，`requirement_files` 中的相对路径随之改写。

`需求记忆.md` 与 `images/` 是系统级资源：后端统一校验，任何入口都不能删除、重命名或移动；被文档引用的图片同样阻止删除。普通默认目录可自由改名、移动、删除。普通刷新不会重建用户主动删除的目录，只有显式「修复默认结构」才补建。

在「需求进展 → 需求分析」右侧点击 Markdown 文件名，即可在左侧回显并编辑该文件。修改自动保存回当前文件；切换前等待保存完成，保存失败保留草稿并支持重试。图片、PDF 等文件仍使用「预览」。编辑器保持所见即所得：磁盘上保存的是原生 Markdown，读取时转成编辑器 HTML，保存时再序列化回 Markdown；标题、列表、任务列表、表格、代码块、引用、删除线与图片相对路径都能原样还原，仅打开文件不会改写原文。早期以 HTML 保存的正文在首次编辑后即改写为 Markdown。

Markdown 中插入的图片真实写入当前需求根目录的 `images/`，正文保存相对当前文档所在目录的路径（根目录文档为 `images/x.png`，子目录文档为 `../images/x.png`）。同名图片自动追加安全后缀，不会覆盖已有图片。

数据库启用外键、WAL，启动自动执行 `apps/server/drizzle/*.sql` 中未应用迁移。也可运行 `npm run db:migrate`。新迁移应新增版本文件，避免修改已经应用的迁移。

## MCP（stdio）

M3 提供独立 stdio MCP Server，M4 完成安全攻击用例与敏感端点收敛，M5 使用 Qoder Desktop 作为真实 MCP Client 完成三个只读场景与两条经授权的受控写入，M6 补齐逐工具参数/返回说明、安装配置、权限与安全、自动化测试与版本兼容性文档；0.9.0 补齐会议记录与便签工具（含便签转每日任务），0.13.0 补齐需求记忆与白名单文本文件写入；与 HTTP 服务共用服务容器，不监听端口：

```powershell
npm run build -w @superpm/server
npm run mcp -w @superpm/server
```

默认注册 17 个工具（`system.info` + 16 个业务只读工具）；显式设置 `SUPERPM_MCP_WRITE=1` 后，注册 35 个工具（系统工具、16 个只读业务工具、17 个写入业务工具与 `write.prepare`）。17 个写入业务工具包括 14 个受确认写入和 3 个低风险自动写入；受确认写入包含独立需求创建与安装实例偏好更新，创建的需求归系统账号且只能是独立需求。受确认写入必须先取得 5 分钟有效、一次性、绑定参数与幂等键的确认令牌；自动写入不需要令牌，但仍受写开关、幂等键、路径/格式白名单与审计约束。调用来源记为 `mcp:<客户端名>` 并写入 `mcp_audit`。便签转每日任务复用现有任务服务，重复转换返回原任务；归档只切换标记，删除与会议删除标注为破坏性操作。问题创建/删除、需求更新、通用每日任务写入、文件删除/移动/重命名、SQL 与任意路径能力仍不开放。M4 安全用例覆盖非法参数、SQL/提示注入、路径穿越、符号链接、敏感信息泄露、数据库/文件系统异常与未授权写入。运行环境、Harness 配置、逐工具入参与返回、错误码、自动化测试与版本兼容性见 `docs/mcp.md`。

1.4.0 新增 `requirement.create`、`userPreferences.get` 与 `userPreferences.update`。MCP 客户端名只作审计标签，不能充当登录账号；无可信账号的 stdio 调用不能读取或写入项目共享需求，也不能借用同进程 HTTP 请求身份获得项目权限。

[superPM Skill](.agents/skills/superpm/SKILL.md) 提供需求分析、原型设计、PRD、思维导图与流程图的工作流路由；当前 Harness 检查已安装的 Skill 和已连接的 MCP，外部能力由用户选择。通过 `userPreferences.get` / `userPreferences.update` 读写同一安装实例共享的工具与 PRD 模板偏好；更新偏好需走 `write.prepare` 授权，PRD 模板默认留空。

0.15.0 起，每个 Release 还附带 `superpm-skill-<version>.zip`，可解压到 Qoder、Claude Code 等客户端的用户级 skills 目录，让 AI 了解 superPM 能力与 MCP，并按安装版模式启停服务。Skill 包不参与自动更新，下载、替换与多设备同步步骤见 [`docs/install-update.md`](docs/install-update.md)。

## 检查

```powershell
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

集成与浏览器测试各使用临时 SQLite 和 Workspace，与默认业务数据隔离。浏览器验收需先构建前端；`npm run test:e2e` 会自动构建并启动隔离服务。

CI 流水线位于 `.github/workflows/ci.yml`（与模板 `docs/ci/ci.yml` 一致），在 Windows runner 上执行安装、类型检查、单元测试、构建与 Playwright 浏览器验收。推送 `v*` 标签时，`.github/workflows/release.yml` 会重新测试、构建完整包、增量包与 AI Skill 包、执行安装冒烟测试并创建 GitHub Release。推送含 workflows 目录改动的提交需要 GitHub 凭证具备 `workflow` scope，缺失时整个提交会被远端拒收；可用 `gh auth refresh --hostname github.com -s workflow` 补齐。

## 版本管理

版本号格式为 `MAJOR.MINOR.PATCH`。定级依据是**一次正式发布相对上一正式版本的整体最高变更级别**，不按单个提交计算；每次发布只升一位，低位归零。

| 级别    | 适用变更                                             | 示例    |
| ------- | ---------------------------------------------------- | ------- |
| `0.0.x` | 小幅修改：页面、文案、样式、现有功能内的小修         | `0.1.1` |
| `0.x.0` | 功能迭代：新功能、重构、数据库结构调整               | `0.2.0` |
| `x.0.0` | 重大版本：重要模块、大批量更新、重大架构调整或里程碑 | `1.0.0` |

- 主版本谨慎升级，普通功能迭代不触发。
- 数据库结构调整不自动触发主版本，但必须提供迁移方案，升级前备份、迁移失败可恢复。
- 同一版本号只对应一个正式产物，已发布版本不可覆盖；需要修复时用新版本号重新发布。
- 正式发布需打 Git 标签（如 `v0.2.0`），Git 标签、应用内版本号、发布包版本号三者一致，并记录版本号、日期、变更内容与升级说明。
- 日常开发提交不修改版本号；只在准备正式发布时确定最终版本号。

版本号以根 `package.json` 的 `version` 字段为准，发布时同步 `apps/server`、`apps/web`、`packages/shared` 与部署包。本规范自下一个正式版本起执行。

## 部署与更新

**1.4.1／1.4.0 安装（更新器 1.1.4）可在「系统设置 → 版本与更新」直接增量升级至 1.5.0。** 首次启动会执行 `0030`—`0033` 迁移，将数据库从 schema 29 升至 33；更新器保持 1.1.4。升级前保存编辑、断开 MCP、备份旧程序与实际数据根，迁移后不要用旧程序打开 schema 33 数据库。更新包不携带或覆盖用户数据库、`workspace/` 和个人原型。

**1.3.x 安装须先取得更新器 1.1.4。** 当前清单要求 `minUpdaterVersion: "1.1.4"`，普通增量包只替换 `app/`，不会替换 `bin/updater.mjs`。推荐保存编辑、断开 MCP 并停止 HTTP 后，按 [1.5.0 发布说明](docs/releases/1.5.0.md) 使用完整包更新程序；也可先替换修复包内的更新器，再通过 `Update.cmd` 命令行升级。保留原数据根、`SUPERPM_HOME`、配置指针和 `.env`，备份旧程序与实际数据根；不得覆盖、删除或迁移数据库、`workspace/` 与个人原型。1.3.x 首次启动会依次执行尚未应用的 schema 27 → 29 → 33 迁移。手工替换更新器不会刷新 `install.json` 的更新器版本，应用内可能继续提示版本不足。完整步骤见 [安装、更新与回滚](docs/install-update.md)。

发布包自带 Node 22 运行时，解压后双击 `SuperPM.cmd` 即可使用，双击 `Stop.cmd` 停止服务（更新后静默启动的服务没有前台窗口，也用它停止；无响应时用 `Stop.cmd -Force`）。更新可在应用内「系统设置 → 版本与更新」完成检查、查看说明、下载校验并交给独立更新器安装；`Update.cmd` 保留为命令行与离线更新入口。安装布局、数据根、停止与更新命令、手动回滚与发布流程见 [`docs/install-update.md`](docs/install-update.md)，设计基线见 [`docs/deployment-update-strategy.md`](docs/deployment-update-strategy.md)。

自有服务器部署（Ubuntu / Debian）：Release 只提供 `win32-x64` 安装包，Linux 侧从源码构建，由 systemd 守护并由 Nginx / Caddy 反代。执行 `sudo bash scripts/linux/install-superpm.sh` 即可完成建账号、拉源码、构建、装服务与首启口令生成；端口、数据根、监听地址、种子口令等变量与排错见 [`docs/deploy-linux.md`](docs/deploy-linux.md)。Linux 上没有内置更新器，升级重跑同一脚本。

```powershell
# 启动发布版（安装目录内）
SuperPM.cmd

# 停止发布版；更新或迁移后服务静默启动时同样使用
Stop.cmd

# 从 GitHub Release 更新（命令行入口）
Update.cmd --manifest https://github.com/WangPeng3215/superpm-workbench/releases/latest/download/update-manifest.json
```

应用内更新由服务端读取并缓存版本清单、校验 SHA-256 后启动独立更新器；服务重启期间页面自动重连。开发环境仅支持检查更新，安装请使用 `Update.cmd` 或完整安装包。

### 用户数据与备份

开发环境不设置 `SUPERPM_HOME`，数据沿用仓库内 `data/`、`workspace/` 与 `.env`。发布版默认数据根为 `%LOCALAPPDATA%\superPM`，设置 `SUPERPM_HOME` 可覆盖；`data/`、`workspace/`、`.env`、`logs/`、`backups/`、`updates/` 均位于数据根，替换 `app/` 不影响用户数据。

发布版可在「系统设置 → 本地存储 → 修改保存位置」更换数据根：选择父目录后，应用自动在其下使用或创建 `superPM` 子目录；确认后服务停止、复制数据库、工作区、`.env` 与备份并校验，再切换配置指针并重启。旧数据不会被自动删除，迁移完成后会提示「保留旧数据」或「删除旧数据」，删除需要二次确认。迁移期间不要关闭窗口或断开目标磁盘。

数据根选择记录在 `%APPDATA%\superPM\config.json`（可用 `SUPERPM_CONFIG_DIR` 仅用于测试或演练时覆盖）。该文件损坏或需要回到默认目录时，先停止应用，把 `config.json` 改名（同目录的 `config.json.bak` 是上一次配置）；启动器会改用默认数据根，不会在空挂载目录中静默新建空库。设置 `SUPERPM_HOME` 时以环境变量优先，应用内不允许再修改保存位置。

首次使用数据根且安装目录存在旧数据时，会自动执行一次性迁移：SQLite 在线备份、工作区复制，校验完整性、表行数与文件清单后原子落位。旧数据保留不删除，结果写入 `migration-state.json`；迁移失败时服务拒绝启动。数据根 `logs/` 保存 `server-*.log`、`mcp.log`、`migration.log`、`backup.log`、`move-home-*.log` 与 `update.log`。

备份与恢复（恢复前必须停止 HTTP 服务与所有 MCP 客户端）：

```powershell
npm run backup -- create --reason 手动备份
npm run backup -- list
npm run backup -- verify --all
npm run backup -- restore <备份ID>
```

备份包含 SQLite、工作区与数据根 `.env`，元数据记录 SHA-256、表行数与工作区文件统计。恢复会自动创建 `pre-restore` 备份，原工作区改名保留；服务运行期间备份工具会拒绝恢复。

发布构建、安装包冒烟测试、真实版本升级演练与数据根迁移演练：

```powershell
node scripts/release/build-release.mjs --version 1.5.0 --out release/1.5.0 --notes-file docs/releases/1.5.0.md
node scripts/release/rehearse-update.mjs --from release/1.4.1/superpm-workbench-1.4.1-win-x64.zip --manifest release/1.5.0/update-manifest.json
node scripts/release/rehearse-move-home.mjs
```

## API

| 接口                                              | 用途                                               |
| ------------------------------------------------- | -------------------------------------------------- |
| GET `/api/health`                                 | 服务状态、应用版本与 schema 版本                   |
| GET `/api/auth/config`                            | 登录页配置：是否开放自助注册                       |
| POST `/api/auth/register`                         | 注册账号并直接登录（关闭注册时返回 403）           |
| POST `/api/auth/login`                            | 登录，写入 httpOnly 会话 Cookie                    |
| GET `/api/auth/me`                                | 当前账号与超管标记                                 |
| POST `/api/auth/change-password`                  | 修改自己的密码                                     |
| POST `/api/auth/logout`                           | 退出登录                                           |
| GET `/api/system`                                 | 运行路径与模块状态（需登录）                       |
| GET `/api/system/home/move`                       | 当前迁移任务状态                                   |
| POST `/api/system/home/validate`                  | 校验目标父目录、空间与数据量                       |
| POST `/api/system/home/move`                      | 启动数据根迁移（停服、复制、切换并重启）           |
| POST `/api/system/home/cleanup`                   | 处理旧数据：保留或删除                             |
| POST `/api/system/home/pick`                      | Windows 原生目录选择                               |
| POST `/api/system/home/open`                      | 在资源管理器中打开当前数据根                       |
| GET `/api/update/status`                          | 当前版本、更新锁、MCP 进程与更新进度               |
| POST `/api/update/check`                          | 读取并缓存发布源版本清单                           |
| POST `/api/update/install`                        | 下载校验更新包并启动独立更新器                     |
| GET `/api/requirements`                           | 搜索/筛选/排序/分页，返回主需求及子需求            |
| POST `/api/requirements`                          | 创建需求                                           |
| GET `/api/requirements/:id`                       | 查看需求                                           |
| PATCH `/api/requirements/:id`                     | 部分更新需求，允许跳过/退回阶段                    |
| DELETE `/api/requirements/:id`                    | 软删除需求                                         |
| GET `/api/requirements/:id/history`               | 阶段变更历史                                       |
| GET `/api/requirements/:id/artifacts`             | 需求文档目录列表（按父目录或全需求搜索）           |
| POST `/api/requirements/:id/artifacts/folders`    | 新建文件夹                                         |
| POST `/api/requirements/:id/artifacts/files`      | 新建文件                                           |
| POST `/api/requirements/:id/artifacts/upload`     | 上传本地文件到指定目录（≤50 MB，重名自动加序号）   |
| POST `/api/requirements/:id/artifacts/links`      | 新建外部链接                                       |
| POST `/api/requirements/:id/artifacts/refresh`    | 扫描磁盘并同步索引                                 |
| PUT `/api/artifacts/nodes/:nodeId/content`        | 保存文档内容                                       |
| PATCH `/api/artifacts/nodes/:nodeId/final`        | 标记或取消文件的最终确认版本                       |
| PATCH `/api/artifacts/links/:linkId/final`        | 标记或取消链接的最终确认版本                       |
| POST `/api/artifacts/nodes/:nodeId/open`          | 打开目录或在文件夹中定位；文件默认程序打开默认开启 |
| POST `/api/requirements/:id/directory/open`       | 打开需求内物理目录（留空为需求根目录）             |
| POST `/api/requirements/:id/artifacts/images`     | 上传图片到需求 `images/`，返回相对路径             |
| GET `/api/requirements/:id/artifacts/image`       | 按文档相对路径读取图片                             |
| GET `/api/requirements/:id/memory`                | 读取需求记忆（懒初始化）                           |
| GET `/api/requirements/:id/directory`             | 需求物理目录与初始化状态                           |
| POST `/api/requirements/:id/directory/initialize` | 幂等初始化默认目录与系统级资源                     |
| POST `/api/requirements/:id/directory/repair`     | 显式补建缺失的默认结构                             |
| GET `/api/daily-tasks`                            | 指定业务日的任务、统计、活动计时与总结             |
| GET `/api/daily-tasks/calendar`                   | 月度每日任务数、完成数、工时与活动标记             |
| GET `/api/daily-tasks/active`                     | 当前活动计时                                       |
| GET `/api/daily-tasks/summary-text`               | 指定业务日的工作总结文本                           |
| POST `/api/daily-tasks`                           | 创建每日任务                                       |
| PATCH `/api/daily-tasks/:id`                      | 部分更新每日任务                                   |
| PATCH `/api/daily-tasks/order`                    | 重写某日任务顺序                                   |
| DELETE `/api/daily-tasks/:id`                     | 删除任务；有工时记录时归档                         |
| GET `/api/daily-tasks/:id/time-entries`           | 任务的历史工时记录                                 |
| POST `/api/daily-tasks/:id/start`                 | 开始计时                                           |
| POST `/api/daily-tasks/:id/stop`                  | 结束计时                                           |
| PATCH `/api/daily-time-entries/:id`               | 校正已完成工时并写入审计                           |
| GET `/api/notes`                                  | 便签列表，按归档视图与置顶/创建时间排序            |
| POST `/api/notes`                                 | 创建便签                                           |
| PATCH `/api/notes/:id`                            | 更新便签内容、类型、颜色与状态                     |
| DELETE `/api/notes/:id`                           | 删除便签                                           |
| POST `/api/notes/:id/convert`                     | 转为每日任务；已转换且任务存在时幂等返回           |
| GET `/api/personal-items`                         | 本人便签与 Todo 摘要，支持标题／正文全文搜索       |
| POST `/api/personal-items`                        | 创建便签或 Todo，Markdown 正文保存到数据库         |
| GET `/api/personal-items/:kind/:id`               | 按类型和 ID 读取完整个人事项                       |
| PATCH `/api/personal-items/:kind/:id`             | 按版本更新正文或 Todo 状态                         |
| DELETE `/api/personal-items/:kind/:id`            | 物理删除本人便签或 Todo                            |
| GET `/api/optimization-points`                    | 优化点列表，支持名称搜索与状态筛选                 |
| POST `/api/optimization-points`                   | 记录优化点                                         |
| GET `/api/optimization-points/:id`                | 优化点详情                                         |
| PATCH `/api/optimization-points/:id`              | 编辑优化点与五种处理状态，关联正式需求后仍可修改   |
| DELETE `/api/optimization-points/:id`             | 删除优化点，不级联删除生成的正式需求               |
| POST `/api/optimization-points/:id/convert`       | 转为正式需求：复用建需流程并建立双向关联           |
| GET `/api/requirements/:id/optimization-points`   | 反查该需求来源的优化点                             |
| GET `/api/notifications`                          | 当前账号的版本通知与已读状态                       |
| GET `/api/notifications/unread-count`             | 当前账号的未读通知数量                             |
| PATCH `/api/notifications/:id/read`               | 将单条通知标为已读                                 |
| POST `/api/notifications/read-all`                | 将当前通知全部标为已读                             |

输入字段与枚举见 `packages/shared/src/index.ts`。分页总数按主需求计算；子需求匹配筛选时携带父需求作为上下文。统一错误响应 `{ error: { code, message, details? } }`。

## 后续实施顺序

需求视图与富文本 → 文件实体/版本/关联 → 问题、决策、跟进 → 测试用例/执行/复测 → 每日任务（已完成）→ FTS5 与 Context API → 备份恢复 → MCP 只读业务工具（M2，已完成）→ MCP 受控写入（M3，已完成）→ MCP 安全测试（M4，已完成）→ MCP 真实 Harness 试运行（M5，已完成）→ MCP 文档收尾（M6，已完成）→ MCP 会议/便签工具补全（已完成）。

需求参考保留在根目录开发文档；当前明确的两级需求、Drizzle 选型与交付边界见 `docs/superpowers/specs/2026-10-13-foundation-design.md`。
