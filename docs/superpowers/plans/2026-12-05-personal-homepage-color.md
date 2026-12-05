# 个人首页彩色与动效改版实施计划

> **For agentic workers:** 使用 subagent-driven-development 分工实施，先验证进度语义红灯，再完成视觉实现与独立审查。用户已授权直接开发，不额外等待确认。

**Goal:** 将黑白首页改为有色彩层次、合理轻动画的个人工作台，保持三块内容和现有业务行为。

**Architecture:** 页面局部 token 管理明暗配色，HomePage 管理现有数据与进度展示，三个子组件维持原有职责。后端与共享合同不变。

**Tech Stack:** Vue 3、Element Plus、现有 Ant Design Vue 图标、原生 CSS/SVG、Playwright、Vitest。

设计依据：`../specs/2026-12-05-personal-homepage-color-design.md`。

## 任务 1：进度与动效测试先行

文件：`tests/e2e/home.spec.ts`。

- [x] 保留原有五条首页业务测试；新增 0/0 与 2/5 的进度可访问性验证。
- [x] 使用当前构建运行新进度测试，确认缺少 progressbar 的预期失败。
- [x] 增加 reduced-motion 验证，保留明暗 CTA 对比度与响应式检查。

关键断言：

```ts
const progress = page.getByRole("progressbar", { name: "今日任务完成进度" });
await expect(progress).toHaveAttribute("aria-valuenow", "40");
await expect(progress).toHaveAttribute(
  "aria-valuetext",
  "已完成 2 项，共 5 项",
);
```

## 任务 2：局部主题、顶部和每日任务摘要

文件：`apps/web/src/pages/HomePage.vue`、新建 `apps/web/src/features/home/home-theme.css` 与 `home-page.css`（分别管理局部主题与 scoped 页面样式）。

- [x] 定义 `.home-page` 和 `html.dark .home-page` 的局部蓝、青、杏、紫和危险色 token。
- [x] 改为彩色顶部、日历签、彩色区域图标、任务摘要与 SVG 进度环。
- [x] 保留加载/空态/失败恢复、创建与刷新；加入容器入场和 reduced-motion 覆盖。

比例计算：

```ts
const completionPercent = computed(() => {
  const today = overview.value?.today;
  return today?.total
    ? Math.min(
        100,
        Math.max(0, Math.round((today.completedCount / today.total) * 100)),
      )
    : 0;
});
```

## 任务 3：三个列表的视觉实现

文件：`HomeWorkList.vue`、`HomeDueSoon.vue`、`HomeRequirementList.vue`（均位于 `apps/web/src/features/home/`）。

- [x] 每日任务增加可读状态标签与时间轴，继续使用 RouterLink 进入任务。
- [x] 到期提醒增加暖色日期签与明确的逾期/今天文字，保持日期判定。
- [x] 进行中需求保留原生表格、移动标签和全部字段，加入需求图标及阶段标签。

## 任务 4：验证与审查

- [x] `npm test -- apps/web/tests`：前端测试通过。
- [x] `npm run typecheck` 与 `npm run build`：退出码为 0。
- [x] `npx playwright test tests/e2e/home.spec.ts --project=e2e --reporter=line`：首页业务、进度和动效检查通过。
- [x] 实查桌面浅深色、375px、平板与横屏截图，修复溢出、低对比或无效动效。
- [x] 独立规格/代码审查通过；记录确切结果，`git diff --check` 与本轮格式检查通过。

## 验证记录

- 新进度用例先在旧构建执行：0/0 因缺少命名为“今日任务完成进度”的 progressbar 按预期失败，认证准备通过，另一参数用例因 max-failures 未执行，耗时 8.8 秒。
- `npm test -- apps/web/tests`：33 个文件、197 项测试通过。
- `npm run typecheck`：所有 workspace 通过；`npm run build`：前端与服务端构建通过，退出码均为 0。
- 最终前端构建 `npm run build -w @superpm/web` 通过，退出码为 0。
- 最终固定构建的首页 Playwright：9 项通过、0 失败、0 跳过，耗时 17.8 秒；包含认证准备、原有五条业务用例、两条进度用例和减少动态效果用例。
- 桌面、768px、812×375 横屏与 375px 均无横向溢出；已实际查看桌面与手机、浅色与深色的最终完整截图。
- 主按钮对比度为浅色 5.73:1、深色 8.24:1；逾期、今天到期、常规到期、阶段及任务状态文字均高于 4.5:1。
- 顶部渐层与装饰叠加曾使手机副标题对比度降至 3.76:1，像素检测按预期失败；局部增加顶部专用文字色后，最终实际合成背景检测最低浅色 5.61:1、深色 5.12:1。
- 独立规格、代码和最终视觉审查均无阻断问题；本轮文件的 Prettier 检查与 `git diff --check` 通过。
- 最终截图与详细报告：`runtime/qa/homepage-color-2026-12-05/` 根层。未提交、发布或更新安装版，未修改用户业务数据及个人原型。

## 后续修复：到期卡片对齐

- 用户反馈到期卡片未对齐。实际浏览器复现：左右卡片底边差 54.70px；长标题条目的日期签因垂直居中下沉 20.52px。
- 仅调整 `home-page.css` 与 `HomeDueSoon.vue`：同一行卡片拉伸等高；日期签与标题块顶部对齐；编号和截止状态使用两列 Grid。保留长标题完整换行及单列卡片的自然高度。
- 修复后实际几何：左右卡片顶边、底边差均为 0px；所有日期签与标题块顶部偏差均为 0px；编号左边缘和状态右边缘分别对齐。
- 前端重新构建通过；现有首页浏览器验证 9 项全部通过，耗时 16.8 秒。已实际查看桌面和 375px 手机截图；本轮格式检查和 `git diff --check` 通过。
- 修复前后几何、截图与完整浏览器报告：`runtime/qa/homepage-alignment-2026-12-05/`。
