# superPM 双版本使用与维护

## 版本选择

| 项目                       | superPM-workbench                  | superPM-workbench-lite                  |
| -------------------------- | ---------------------------------- | --------------------------------------- |
| 用途                       | 固定团队协作，云端或私有部署       | 完全本地，单人日常工作                  |
| 数据库                     | MySQL 8.0                          | SQLite 文件，无需 MySQL                 |
| 后端源码                   | `apps/server`                      | `apps/server-lite`                      |
| 构建                       | `npm run build:full`               | `npm run build:lite`                    |
| 开发                       | `npm run dev:full`                 | `npm run dev:lite`                      |
| 构建后运行                 | `npm run start:full`               | `npm run start:lite`                    |
| 开发前端 / API             | 5175 / 13317                       | 5174 / 3002                             |
| 安装版默认 API             | 3001                               | 3002                                    |
| 团队、成员与角色           | 支持                               | 服务端禁用，前端无入口                  |
| 个人项目、需求、任务与资料 | 支持                               | 支持                                    |
| 项目任务与交付验收         | 支持多人协作                       | 本人执行和确认                          |
| 系统打开本机文件           | 服务器模式禁用                     | 本机支持                                |
| 更新                       | 检查独立 Full 渠道，备份后手动部署 | 独立 Lite 渠道，安装版支持自动备份/回滚 |

两种版本共享前端源码，首版保留独立 SQLite 与 MySQL 后端。修复数据库业务问题时，需要明确适用版本并检查另一套实现；不把数据库差异藏进 SQL 字符串替换器。

## SQLite 个人版

源码运行需要 Node.js 22.12 以上且低于 25，推荐 Node 22。

```powershell
npm ci
npm run dev:lite
```

浏览器访问 `http://127.0.0.1:5174`。本机账号初始为 `admin`，密码为 `admin123`，登录后在设置中修改密码。只有这个本机拥有者可以登录，关闭新用户注册和账号管理。Lite 仅允许回环地址，不用于局域网、团队或公网服务。

需要单进程运行时：

```powershell
npm run build:lite
npm run start:lite
```

浏览器访问 `http://127.0.0.1:3002`。源码默认数据位于 `.local/lite`，包含 SQLite 数据库和个人 workspace；不读取仓库根用于 Full 的 `.env`。需要自定义数据位置时，显式设置 `SUPERPM_HOME`，且不要指向 Full 或正在运行的旧安装数据根。

Windows 安装包自带 Node 和 SQLite 原生依赖。解压至独立目录后，首次双击 `Create-Shortcut.cmd` 创建桌面图标；以后双击图标或 `Desktop.cmd`，服务后台启动并在健康后自动打开网页，重复启动复用同一服务。关闭网页后服务继续运行，从托盘退出可正常停服；托盘还提供重启、查看日志与默认关闭的登录自启。前台启动 `SuperPM.cmd` 和停止 `Stop.cmd` 保留兼容。详细步骤与增量升级入口见 [桌面启动说明](install-update.md#当前-lite桌面与托盘启动)。不要覆盖完整版本或 v1.3.0 旧个人版的程序目录。

## MySQL 完整版

数据库连接、初始化管理员、备份恢复和容器配置见 [服务器部署说明](deploy-server.md)。`SUPERPM_MODE=server` 下首次启动必须配置 `SUPERPM_ADMIN_PASSWORD`，不存在通用默认密码；现有账号不会因修改环境变量而重置。`SUPERPM_HOME` 中存放附件、运行状态和备份文件，业务数据存放在 MySQL，二者都需要备份。

Windows 完整版也需要独立 MySQL 数据库。云端与私有部署运行同一套 Full 后端，不另拆第三套代码。Compose 默认只将应用端口绑定宿主机回环，是否经反向代理对外提供服务由部署方明确配置。

Full 不使用 Lite 的 SQLite 文件更新器自动安装新版本。部署更新前先停止 HTTP 和 MCP，再用 `server:backup` 的 `--offline` 模式创建 MySQL 和文件备份，验证备份后替换程序，保留部署配置、数据库和数据根，再启动并检查健康接口。完整维护步骤见服务器文档。

## 数据、身份与更新隔离

Windows 安装版默认数据根分别为 `%LOCALAPPDATA%/superPM-workbench` 与 `%LOCALAPPDATA%/superPM-workbench-lite`，配置指针分别位于 `%APPDATA%` 下同名目录。旧版 `%LOCALAPPDATA%/superPM` 与 `%APPDATA%/superPM` 不会自动被两种新产品使用。两个源码版本的默认数据根为 `.local/full` 与 `.local/lite`。

Lite 使用独立会话 Cookie，避免同一浏览器中 Full 和 Lite 互相覆盖登录态。健康接口 `/api/health` 明确返回 `edition` 和 `databaseEngine`；不要只用相同的版本号判断数据库类型。

发布 tag 分别使用 `workbench-v<version>` 和 `lite-v<version>`，安装元数据、更新清单、压缩包和应用内检查均标识对应产品。新版本不修改 v1.3.0 旧产品的默认 latest 更新入口，避免现有 SQLite 安装被替换成 MySQL。更新器拒绝产品名称、edition 或数据库类型不匹配的包。

首次安装 Lite 不会导入、迁移或接管用户正在使用的旧 SQLite 数据。需要迁移旧数据时，应另行备份 SQLite 与 workspace，并在明确授权后安排停机复制和校验；本次开发与发布不执行这一步。MySQL 的 SQLite 导入同样需要独立空库和明确授权。

## MCP

安装版中的 MCP 入口仍为 `<安装目录>/app/apps/server/dist/mcp/stdio.js`，但包内后端与产品相匹配。两个产品分别配置客户端名称和 `SUPERPM_HOME`，不要将 Lite 客户端指向 Full 的目录。

源码的 Lite MCP 使用 `node apps/server-lite/dist/mcp/stdio.js`，与 HTTP 使用同一本机拥有者上下文；默认只读，写入仍需显式开启并按工具要求确认。Full MCP 保留现有可信身份限制，不把 MCP 客户端名视为团队账号。不要把 `npm run` 的日志输出作为 stdio 协议的一部分，客户端直接调用 Node 入口。

## 发布与验证

```powershell
npm run typecheck
npm test
npm run build
node scripts/release/build-release.mjs --edition lite --version 1.4.0
node scripts/release/build-release.mjs --edition full --version 1.4.0
```

Lite 的真实浏览器工作流用 `npm run test:e2e:lite` 验证，无需 MySQL。Full 发布构建默认会启动解包产物做真实冒烟，必须另设 `SUPERPM_DATABASE_URL` 指向独立空白测试 schema；不要使用生产连接。无 MySQL 的打包机可显式加 `--no-smoke`，但必须由其他环境补做真实 Full 验收，不能将仅生成 ZIP 视为运行通过。

MySQL 集成测试需要为测试实例设置 `SUPERPM_TEST_MYSQL_URL`；测试为每个夹具创建和销毁独立的 `superpm_test_*` schema，不应配置生产实例。Windows 发布包验证不代表 Docker、Linux 或真人项目闭环已通过；本次实际验证范围以 [验收记录](reviews/2026-12-02-dual-edition-validation.md) 为准。
