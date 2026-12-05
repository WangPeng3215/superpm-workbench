# 新版本站内通知实施计划

> 按任务顺序执行并逐项验证；仓库规则禁止在未获明确授权时提交、推送或发布。

**Goal:** 打包安装版在本机定时检查更新，并向各账号展示独立已读状态的新版本通知。

**Architecture:** SQLite 保存实例共享的版本通知和按用户独立的已读收据。服务器启动/每六小时复用更新清单服务并幂等写入通知；认证 API 提供列表和已读操作，前端铃铛轮询未读计数、通知页展示说明并链接版本设置。

**Tech Stack:** Fastify、better-sqlite3、SQLite migrations、Vue 3、TypeScript、Vitest。

---

### Task 1: 通知数据服务

**Files:**

- Create: apps/server/drizzle/0029_update_notifications.sql
- Create: apps/server/src/services/notifications.ts
- Test: apps/server/tests/notifications.test.ts

- [x] **Step 1: 写账号隔离和版本去重测试**

调用 recordUpdate({ channel: "stable", version: "0.3.0", releasedAt, notes }) 两次，断言列表只有一条；在 user 1 下标记已读后断言 user 1 未读数为 0、user 2 为 1。

- [x] **Step 2: 运行测试确认失败**

运行 npm test -- apps/server/tests/notifications.test.ts；预期因通知服务/表尚不存在而失败。

- [x] **Step 3: 添加最小迁移和服务**

迁移创建 update_notifications(id, channel, version, released_at, notes, created_at, UNIQUE(channel, version)) 与 update_notification_reads(notification_id, user_id, read_at, PRIMARY KEY(notification_id,user_id))，外键引用通知和用户。服务公开 recordUpdate、list(userId)、unreadCount(userId)、markRead(userId,id)、markAllRead(userId)，所有读取记录 SQL 显式限定 user_id = ?。

- [x] **Step 4: 运行服务测试确认通过**

再次运行 npm test -- apps/server/tests/notifications.test.ts；账号隔离、幂等写入和全部已读断言通过。

### Task 2: 通知 API 与更新检查调度

**Files:**

- Create: apps/server/src/services/update-notification-poller.ts
- Create: apps/server/src/routes/notifications.ts
- Modify: apps/server/src/app.ts
- Modify: apps/server/src/services/container.ts
- Test: apps/server/tests/notifications-api.test.ts
- Test: apps/server/tests/update-notification-poller.test.ts

- [x] **Step 1: 写鉴权、路由和调度测试**

覆盖匿名 401、账号专属未读数、已读 PATCH、read-all；轮询器启动立即调用一次、六小时后再次调用、stop() 清理定时器。

- [x] **Step 2: 运行测试确认失败**

运行 npm test -- apps/server/tests/notifications-api.test.ts apps/server/tests/update-notification-poller.test.ts；预期路由和轮询器导出尚不存在。

- [x] **Step 3: 接通认证 API 与打包版调度**

在更新检查成功后仅当 result.available 时调用 notifications.recordUpdate({channel:"stable", version:result.latestVersion, releasedAt:result.releasedAt, notes:result.notes})。启动期和手动检查共用包装函数；打包版启动时运行一次并以 6 * 60 * 60 * 1000 毫秒间隔调度，异常捕获到 Fastify logger。定时器 unref() 并在 app close 时停止。

- [x] **Step 4: 运行服务端通知测试**

运行 npm test -- apps/server/tests/notifications-api.test.ts apps/server/tests/update-notification-poller.test.ts；鉴权、隔离、错误后可重试和生命周期断言通过。

### Task 3: 铃铛与通知页

**Files:**

- Create: apps/web/src/api/notifications.ts
- Create: apps/web/src/pages/NotificationsPage.vue
- Modify: apps/web/src/components/layout/AppTopbar.vue
- Modify: apps/web/src/router/index.ts
- Modify: apps/web/src/pages/SettingsPage.vue
- Test: apps/web/tests/notifications-api.test.ts

- [x] **Step 1: 写通知 API 契约测试**

校验 API helper 调用 unread-count、通知列表、单条已读及 read-all 对应的 HTTP 方法和路径。

- [x] **Step 2: 运行测试确认失败**

运行 npm test -- apps/web/tests/notifications-api.test.ts；预期 helper 文件不存在。

- [x] **Step 3: 实现 UI 与 API helper**

顶栏在登录账号存在时读取未读数，账号切换后重取，60 秒及窗口聚焦时刷新，卸载时清理 timer/listener；未登录时隐藏 badge 并归零。通知页展示版本、发布时间和纯文本说明，提供单条/全部已读、读取重试和“查看更新”入口。设置页识别 ?section=updates 以定位更新面板。

- [x] **Step 4: 运行前端测试与类型检查**

运行 npm test -- apps/web/tests/notifications-api.test.ts 和仓库 npm run typecheck；契约和类型检查通过。

### Task 4: 全面验证

**Files:** 已完成上述文件。

- [x] **Step 1: 运行通知相关测试**

运行 npm test -- apps/server/tests/notifications.test.ts apps/server/tests/notifications-api.test.ts apps/server/tests/update-notification-poller.test.ts apps/web/tests/notifications-api.test.ts；全部通过。

- [x] **Step 2: 运行全量测试、构建与差异检查**

运行 npm test、npm run typecheck、npm run build 和 git diff --check。对于工作区已有的失败，记录具体文件与错误并与本次改动区分。

- [x] **Step 3: 检查最终范围**

运行 git status --short 与 git diff -- 通知功能文件，确认未改动其他未提交内容，且没有提交、推送或发布操作。
