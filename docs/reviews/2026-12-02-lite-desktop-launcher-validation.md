# Lite Windows 桌面启动验收（2026-12-02）

## 交付范围

SQLite 个人版增加桌面快捷方式、隐藏后台启动、就绪后打开网页、重复启动复用与 Windows 托盘管理。托盘支持状态、打开、重启、日志、登录自启和退出；登录自启默认关闭。完整版不包含这些 Lite 桌面资源。

生命周期 CLI 和托盘脚本位于 `app/desktop/`，随增量更新及回滚一同替换；稳定根目录入口为 `Desktop.cmd`、`Create-Shortcut.cmd`。旧安装经过 app-only 更新后创建快捷方式的一次性 PowerShell 命令见 `docs/install-update.md`。

## 验证结果

| 检查                  | 结果                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Lite 构建             | `npm run build:lite` 通过                                                                                                |
| 全 workspace 类型检查 | `npm run typecheck` 通过                                                                                                 |
| 最终全仓 Vitest       | 619 项通过、0 失败；379 skipped、13 pending 均属本轮未配置 MySQL 测试连接的 Full 测试，未作为通过计数                    |
| 新增桌面测试          | 3 文件、48 项全部通过：生命周期 27、WinForms/快捷方式 18、打包 3                                                         |
| 更新、停止与产品回归  | 更新路径 21、停止包装器 14、产品更新器 2 及发布产品测试均在最终全仓运行中通过                                            |
| 最终安装包冒烟        | 解包后 health、runtime-state、MCP stdio、更新锁拒绝、SQLite 备份、Stop.cmd、桌面首次启动/复用/页面返回、正常停止全部通过 |
| 实际 Windows 快捷方式 | 已读回 PowerShell 绝对路径、隐藏/STA 参数、已安装脚本路径与工作目录；未创建 Startup 快捷方式                             |
| 独立审查              | 规格与代码质量审查完成，发现的问题已修复并复测，无剩余已确认 P0–P2                                                       |

最终全仓命令：

```powershell
npx vitest run --maxWorkers=2 --reporter=json --outputFile=outputs/desktop-launcher-tests.json
```

日志只读故障先通过测试复现：启动超时后日志写入抛出 EPERM，可能跳过子进程清理。现诊断日志为尽力写入，保留原始失败信息，保证清理本次拥有的未就绪进程；新增 Windows 回归已确认进程退出和生命周期锁释放。首次无法打开服务输出日志时仍在启动子进程前失败。

## 实际本机交付

- 安装目录：`C:/Users/Mayn/AppData/Local/Programs/superPM-workbench-lite`。
- 桌面图标：`C:/Users/Mayn/Desktop/superPM-workbench-lite.lnk`。
- 完整包：`outputs/desktop-launcher-release/superpm-workbench-lite-1.4.0-win-x64.zip`。
- 增量包：`outputs/desktop-launcher-release/superpm-workbench-lite-1.4.0-update-win-x64.zip`。
- 完整包 SHA256：`376780307b7f038132264aaf587c1f093a44fccfab15938cfe152915ab24923c`。

安装使用原先不存在的当前用户目录，没有覆盖现有安装。已创建桌面图标，但未启动新的常驻服务；交付结束时新 Lite 的数据根与配置目录仍未创建，登录自启保持关闭。用户以后双击桌面图标即可启动独立 Lite。

## 保护与限制

- 没有迁移、连接、复制或覆盖 `D:/project/superPMWorkbench` 的旧日常数据；原有 5173 源码实例保持原状。新 Lite 初次运行建立独立数据，旧数据接管需要单独安排。
- 测试只使用临时安装和临时数据根；未修改个人原型、用户 workspace 或公网服务。
- WinForms 托盘与单实例行为已通过 Windows 自动化测试；本轮原生 UI 工具无法直接访问系统托盘，没有声称完成人工逐项点击验收。
- 安装包为本地开发交付，版本仍为 1.4.0；初次验收时未提交或推送。后续用户已明确授权源码提交与推送，优化点状态与桌面启动分别提交；不上传测试产物或用户数据，不打标签或发布 GitHub Release。
