import { createRouter, createWebHistory } from "vue-router";
import { ensureAuth } from "../stores/auth";
import { appEdition, canAccessProductRoute } from "../product";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", redirect: "/requirements" },
    {
      path: "/projects",
      component: () => import("../pages/ProjectsPage.vue"),
      meta: { title: "项目管理" },
    },
    {
      path: "/projects/:id",
      component: () => import("../pages/ProjectDetailPage.vue"),
      meta: { title: "项目详情", keepAlive: true },
    },
    {
      path: "/login",
      component: () => import("../pages/LoginPage.vue"),
      meta: { title: "登录", public: true },
    },
    {
      path: "/requirements",
      component: () => import("../pages/RequirementsPage.vue"),
      meta: { title: "需求工作台" },
    },
    {
      path: "/requirements/:id",
      component: () => import("../pages/RequirementDetailPage.vue"),
      meta: { title: "需求详情", keepAlive: true },
    },
    {
      path: "/optimization-points",
      component: () => import("../pages/OptimizationPointsPage.vue"),
      meta: { title: "优化点管理" },
    },
    {
      // 需排在 /:id 之前：否则 "new" 会被当成优化点 ID
      path: "/optimization-points/new",
      component: () => import("../pages/OptimizationPointCreatePage.vue"),
      meta: { title: "新建优化点" },
    },
    {
      path: "/optimization-points/:id",
      component: () => import("../pages/OptimizationPointDetailPage.vue"),
      meta: { title: "优化点详情" },
    },
    {
      path: "/meetings",
      component: () => import("../pages/MeetingsPage.vue"),
      meta: { title: "会议记录" },
    },
    {
      path: "/meetings/new",
      component: () => import("../pages/MeetingCreatePage.vue"),
      meta: { title: "新建会议" },
    },
    {
      path: "/meetings/:id",
      component: () => import("../pages/MeetingDetailPage.vue"),
      meta: { title: "会议详情" },
    },
    {
      path: "/tasks",
      component: () => import("../pages/DailyTasksPage.vue"),
      meta: { title: "每日任务", module: "tasks" },
    },
    {
      path: "/notes",
      component: () => import("../pages/NotesPage.vue"),
      meta: { title: "便签" },
    },
    {
      path: "/online-tools",
      component: () => import("../pages/OnlineToolsPage.vue"),
      meta: { title: "工具箱" },
    },
    {
      path: "/notifications",
      component: () => import("../pages/PlannedPage.vue"),
      meta: { title: "系统通知", module: "notifications" },
    },
    ...(appEdition === "full"
      ? [
          {
            path: "/team",
            component: () => import("../features/team/TeamManagementPage.vue"),
            meta: { title: "团队管理", teamManagement: true },
          },
          {
            path: "/permissions",
            component: () => import("../features/team/MyPermissionsPage.vue"),
            meta: { title: "我的权限" },
          },
        ]
      : []),
    {
      path: "/settings",
      component: () => import("../pages/SettingsPage.vue"),
      meta: { title: "系统设置" },
    },
    { path: "/:pathMatch(.*)*", redirect: "/requirements" },
  ],
});

// 全局守卫：登录页外的所有路由都需要有效会话，未登录跳登录页并记住原路径
router.beforeEach(async (to) => {
  if (!canAccessProductRoute(to.path)) return { path: "/requirements" };
  const user = await ensureAuth();
  if (to.meta.public) {
    if (user) return { path: "/requirements" };
    return true;
  }
  if (!user) return { path: "/login", query: { redirect: to.fullPath } };
  if (to.meta.teamManagement && !user.isAdmin && user.teamRole !== "team_admin")
    return { path: "/permissions" };
  return true;
});
