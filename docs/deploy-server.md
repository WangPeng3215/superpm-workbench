# 内部团队服务器版部署

本版本使用 MySQL 与单一内部团队空间，由一个 Fastify 进程提供前端和 API。团队管理员负责人员和账号安全；业务正文继续按个人归属和项目角色授权。人员统一由管理员创建，首次登录后修改初始密码。

本文覆盖原生开发、本机服务器模拟和后续 Linux 部署。个人原型不参与构建、升级、数据库导入和服务器卷初始化。已有个人版的数据切换需单独安排导入和文件核验，不直接修改当前个人数据。

旧 Linux 一键脚本 `scripts/linux/install-superpm.sh` 已在系统变更前拒绝执行，历史说明位于 `docs/deploy-linux.md`。从 1.4.0 起，Windows 发布管线按产品分别生成 MySQL Full 与 SQLite Lite 包；Full 使用 `workbench-v*` 标签，Lite 使用 `lite-v*`。Full 的 `Update.cmd` 和 SQLite 文件式回滚仍禁用，更新使用下文的离线备份、停机替换与成套恢复流程。不要用 Full 包覆盖旧 SQLite 安装或其数据根。

## Windows 完整版安装包

下载 `superpm-workbench-<版本>-win-x64.zip`，解压到独立程序目录。包内自带 Node.js，仍需另行准备 MySQL 8.0 空 schema 与专用账号。首次配置时，在 `%LOCALAPPDATA%/superPM-workbench` 创建数据根，将包内 `Full.env.example` 复制为该数据根中的 `.env`，填好数据库连接和 `SUPERPM_ADMIN_PASSWORD`；不要覆盖已有配置。若使用自定义数据根，先设置绝对路径的 `SUPERPM_HOME`，并把 `.env` 放在那里。

双击 `SuperPM.cmd`，默认访问 `http://127.0.0.1:3001`；账号为 `admin`，密码为部署者设置的首次管理员密码。`Stop.cmd` 停止对应产品服务。更新前先停止 HTTP 和 MCP，并使用包内 `runtime/node.exe app/apps/server/dist/server-backup-cli.js create --workspace <数据根>/workspace --output <新备份目录> --offline` 创建备份；在同一已配置 `SUPERPM_HOME` 与 MySQL 环境的终端执行。维护 CLI 读取数据根 `.env`。备份完成后，保留数据根与数据库，换用新版本程序目录并核验健康接口。包内 `docs/dual-edition.md` 说明两版隔离方式。

## 配置与构建产物

需要 Node.js `>=22.12.0 <25`。Compose 固定 MySQL `8.0.46`，与本轮原生独立实例的版本一致；更改数据库镜像版本时，先在独立副本中验证迁移、导入和恢复。镜像使用 Node.js 22，以 `node` 用户启动应用。

| 配置                                             | 用途                                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------ |
| `SUPERPM_MODE=server`                            | 启用服务器边界，要求首次管理员口令，禁用本地目录迁移、Windows 自更新和系统打开 |
| `SUPERPM_HOME`                                   | 应用文件、日志与备份的数据根；原生运行使用独立绝对路径                         |
| `SUPERPM_MYSQL_HOST/PORT/DATABASE/USER/PASSWORD` | MySQL 分项连接信息                                                             |
| `SUPERPM_DATABASE_URL`                           | 可选连接 URL，优先于分项配置；口令中的保留字符需 URL 编码                      |
| `SUPERPM_ADMIN_PASSWORD`                         | 首次创建 `admin` 时使用；已有账号不据此重置                                    |
| `SUPERPM_COOKIE_SECURE`                          | 本机 HTTP 为 `false`；HTTPS 设为 `true`                                        |
| `SUPERPM_HOST`、`PORT`                           | 原生默认 `127.0.0.1:3001`；容器内部为 `0.0.0.0:3001`                           |
| `SUPERPM_HTTP_PORT`                              | Compose 发布到宿主 `127.0.0.1` 的端口，默认 `3001`                             |
| `SUPERPM_MYSQL_ROOT_PASSWORD`                    | 仅供 Compose 初始化 MySQL；应用不使用 root 连接                                |

使用新文件保留现有 `.env`；若 `.env.server` 已存在，直接编辑：

```powershell
if (!(Test-Path -LiteralPath .env.server)) {
  Copy-Item -LiteralPath .env.example -Destination .env.server
}
```

填写应用数据库口令、MySQL root 口令和首次管理员口令，口令各自独立。文件已被 `.gitignore` 排除。配置校验使用 `docker compose config --quiet`，不打印含口令的完整解析结果。

执行 `npm ci` 和 `npm run build` 后，服务器包含下列产物：

```text
apps/server/dist/index.js
apps/server/dist/db/mysql-migrate-cli.js
apps/server/dist/db/import-sqlite-cli.js
apps/server/dist/server-backup-cli.js
apps/server/dist/drizzle-mysql/
apps/server/drizzle-mysql/
apps/server/drizzle/
apps/web/dist/
```

迁移器默认从 `apps/server/drizzle-mysql` 读取 SQL；`dist/drizzle-mysql` 同时保留构建基线副本。SQLite 迁移目录和 `better-sqlite3` 为旧库读取与导入保留，HTTP 业务数据库使用 MySQL。

Docker 构建上下文采用允许列表，只包含锁文件、构建配置、应用和共享源码。最终镜像仅保留运行产物、迁移与旧库导入所需的原生依赖，不包含仓库 `workspace/`、`data/`、`.env*`、测试或个人原型。

## 原生开发与本机模拟服务器

使用已有独立验证实例，或由数据库管理员准备新的空 schema 和专用账号。不要对现有 MySQL80 服务改配置或清库。账号需要目标 schema 的建表、索引、触发器和业务读写权限，以便执行基线迁移。

MySQL 8.0 启用 binary logging 时，只有 schema 权限的账号创建触发器还要求服务器启用 `log_bin_trust_function_creators=ON`，否则首次迁移会报错 1419。Compose 在 MySQL 启动参数中明确启用该设置，保留 binary logging，应用账号不获得 `SUPER`。原生或已有数据库应由 DBA 评估并配置此前置；如保持该设置为 OFF，应由另行授权的受控迁移账号完成迁移，并保留触发器定义者所需的账号与权限，再以普通应用账号启动服务。应用不自行修改 global 配置，也不通过授予应用账号全局管理权限绕过此前置。

在 `.env.server` 中设置独立数据根和 MySQL schema，例如开发库 `superpm_team_dev`，数据根放在仓库与个人原型之外。连接远程 MySQL 时，继续由数据库侧控制网络与账号来源。

```powershell
npm ci
npm run build
node --env-file=.env.server apps/server/dist/db/mysql-migrate-cli.js
node --env-file=.env.server apps/server/dist/index.js
```

打开 `http://127.0.0.1:3001`。开发前端需要热更新时，在另一个终端运行 `npm run dev -w @superpm/web`；后端仍使用上面的显式服务器配置。停止原生服务使用当前终端的 `Ctrl+C`，等待连接池关闭。上述步骤不启动个人原型服务。

健康检查：

```powershell
Invoke-RestMethod -Uri http://127.0.0.1:3001/api/health
```

应用会等待 MySQL 迁移和账号初始化后再监听。数据库不可用、迁移校验摘要不一致或存在失败的 DDL 版本时，先处理诊断。MySQL DDL 可能已经部分执行，需在独立 schema 中修复或重建验证目标，不通过删除迁移记录强行跳过。

## Docker Compose 本机演练

安装 Docker Engine / Docker Desktop 与 Compose 插件后，在仓库根运行：

```powershell
docker compose --env-file .env.server config --quiet
docker compose --env-file .env.server build app
docker compose --env-file .env.server up -d
docker compose --env-file .env.server ps
```

Compose 先等 MySQL 使用应用账号成功执行 `SELECT 1`，再启动应用；MySQL 的 `--log-bin-trust-function-creators=ON` 使该账号可在保留 binary logging 的情况下执行含触发器的基线迁移。应用自带 `/api/health` 容器探活。默认只在宿主 `127.0.0.1:3001` 提供 HTTP；MySQL 不发布宿主端口，只连接内部数据库网络。

| 持久卷                    | 内容                                        |
| ------------------------- | ------------------------------------------- |
| `superpm-team_mysql_data` | MySQL 数据目录                              |
| `superpm-team_app_data`   | `/var/lib/superpm` 下的业务文件、日志与备份 |

卷名前缀由 Compose project name 决定；使用 `-p` 会创建另一套独立卷。数据库首次初始化后，修改环境口令不会自动修改数据库内的账号口令，应通过数据库管理流程同步。

常用操作：

```powershell
docker compose --env-file .env.server logs --tail 100 app mysql
docker compose --env-file .env.server exec app node apps/server/dist/db/mysql-migrate-cli.js
docker compose --env-file .env.server stop app
docker compose --env-file .env.server start app
docker compose --env-file .env.server down
```

`down` 保留数据卷。日常停止和升级不使用 `down -v`，删除卷会删除该套演练数据。

## 旧 SQLite 一次性导入

先停止旧应用写入，并准备源库与文件目录的独立备份。目标必须是完成 MySQL 基线的空业务库；导入前不要启动新应用以创建账号。导入命令以只读方式读取源 SQLite，核对内容与外键，并拒绝已有业务数据的目标库。

```powershell
node --env-file=.env.server apps/server/dist/db/import-sqlite-cli.js --source D:/legacy-copy/data/superpm.sqlite --workspace D:/legacy-copy/workspace --report D:/import-reports/team-import.json
```

`--workspace` 只生成文件清单与摘要，不复制文件，也不会迁移或覆盖原型。文件切换、复制或恢复需另行授权，在确认原型目录有独立备份后按恢复流程处理。`--report` 使用尚不存在的新文件路径，父目录需提前准备。导入成功后保留报告，再启动新应用验证人员、项目授权、需求和附件。

容器导入时先启动数据库，再运行一次性应用容器；不要先启动 `app`：

```powershell
docker compose --env-file .env.server up -d mysql
docker compose --env-file .env.server run --rm -v D:/legacy-copy:/legacy:ro -v D:/import-reports:/reports app node apps/server/dist/db/import-sqlite-cli.js --source /legacy/data/superpm.sqlite --workspace /legacy/workspace --report /reports/team-import.json
docker compose --env-file .env.server up -d app
```

报告目录需允许容器的 `node` 用户写入。源目录只读挂载；目标业务文件是否已准备好，应在启用新服务前单独核验。

## Linux 内网或 HTTPS 服务器

优先复用同一 Docker 镜像和 Compose 配置。应用保持回环发布，宿主 Caddy 转发 HTTP。`deploy/Caddyfile` 默认监听 `127.0.0.1:8080`，用于本机代理验证：

```bash
caddy validate --config deploy/Caddyfile --adapter caddyfile
caddy run --config deploy/Caddyfile --adapter caddyfile
```

后续经授权启用域名时，在 Caddy 服务自己的环境中配置 `SUPERPM_SITE_ADDRESS=pm.example.com`、`SUPERPM_PROXY_BIND=0.0.0.0` 和 `SUPERPM_PROXY_UPSTREAM=127.0.0.1:3001`，并将应用配置改为 `SUPERPM_COOKIE_SECURE=true` 后重建应用容器。Caddy 处理证书与 HTTPS，应用和 MySQL 不另行发布公网端口。

```bash
docker compose --env-file .env.server up -d --force-recreate app
```

Caddy 的环境与 Compose 应用环境独立，`.env.server` 不会自动传给宿主 Caddy 服务。TLS 证书和 Caddy 配置由部署方持久保存。若使用原生 Node，则以非 root 专用系统账号运行构建产物，明确指定独立 `SUPERPM_HOME` 和环境文件，再由 systemd 守护；不使用旧 Windows 安装器管理服务器。

## 备份、恢复与升级

服务器备份包含同一维护窗口中的 MySQL 逻辑数据、业务文件、摘要和非敏感配置清单；不导出口令或个人原型。先停止所有 superPM HTTP 服务和 MCP 客户端，再显式传入 `--offline`。工具取得数据库维护锁，拒绝仍有服务占用的数据库。旧 `backup` 命令只适用于 SQLite，服务器使用 `server:backup` 和 `server:restore`。

原生备份指定实际业务 `workspace` 和尚不存在的备份目录；备份的父目录（如数据根下的 `backups`）须事先建立。以下路径是示例，执行时替换为独立服务器的数据根：

```powershell
node --env-file=.env.server apps/server/dist/server-backup-cli.js create --workspace D:/superpm-server/workspace --output D:/superpm-server/backups/team-20261121 --offline
```

开发时也可在已设置 MySQL 环境变量的终端运行 `npm run server:backup -- --workspace <业务workspace> --output <新目录> --offline`。备份会校验文件复制摘要、表数据和外键，成功后写入 `manifest.json`。当前没有独立 `verify` 子命令；恢复在写入前校验清单、文件与表数据摘要，并在写入后重新校验外键和恢复内容。备份目录仍需按部署方的备份策略复制到独立存储。

Compose 备份复用文件卷，停止应用后运行一次性容器；数据库服务继续运行：

```powershell
docker compose --env-file .env.server stop app
docker compose --env-file .env.server run --rm app node apps/server/dist/server-backup-cli.js create --workspace /var/lib/superpm/workspace --output /var/lib/superpm/backups/team-20261121 --offline
docker compose --env-file .env.server start app
```

恢复仅允许明确指定的 `superpm_test_*` 或 `superpm_restore_*` 隔离 schema，以及事先建立的空业务文件目录。工具拒绝已有业务数据、迁移不一致、目标数据库名不一致或非空文件目录。恢复不替换现有服务器数据根或个人原型；实际恢复和入口切换需单独授权。取得授权并由管理员准备好隔离 schema、专用连接环境 `.env.restore` 和空目录后，可按以下形式演练：

```powershell
node --env-file=.env.restore apps/server/dist/db/mysql-migrate-cli.js
node --env-file=.env.restore apps/server/dist/server-backup-cli.js restore --backup D:/superpm-server/backups/team-20261121 --target-workspace D:/superpm-restore/workspace --target-database superpm_restore_20261121 --offline
```

`.env.restore` 必须指向同名隔离 schema。开发终端的对应命令为 `npm run server:restore -- --backup <目录> --target-workspace <已建空目录> --target-database <superpm_test_*或superpm_restore_*> --offline`。恢复成功后，在隔离目标检查人员、项目授权、需求、附件和业务文件，再安排入口切换。MySQL 数据卷和文件卷应成套处理，单独复制一个运行中的卷不构成应用备份。

升级流程为：停止业务写入并完成成套备份，构建或拉取经验证的应用镜像，使用新镜像执行 MySQL 迁移，重建应用容器，检查健康与多账号业务闭环。

```bash
docker compose --env-file .env.server stop app
docker compose --env-file .env.server build app
docker compose --env-file .env.server run --rm app node apps/server/dist/db/mysql-migrate-cli.js
docker compose --env-file .env.server up -d app
docker compose --env-file .env.server ps
```

基线有变化时，不把旧镜像直接连接到已升级数据库。回退使用已验证的成套恢复目标与匹配的旧镜像。服务器版本更新不包含个人原型模板升级，不执行原型 Pull 或 `npm run deploy`。

## 本轮验证边界

本机未安装 Docker，因此未执行镜像构建、Compose 启动、卷持久性与 Linux 容器验收。交付前可运行构建、配置语法与产物检查；原生独立 MySQL 8.0.46 的实际验证结果以 `docs/reviews/2026-11-21-mysql-team-server-validation.md` 为准。后续具备 Docker 的环境需补做：启动健康、重启数据保留、首次口令要求、多账号隔离、有限交接、成套备份恢复与停止关闭测试。
