<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { FormInstance, FormRules } from "element-plus";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  BulbOutlined,
  CalendarOutlined,
  FileTextOutlined,
  ProjectOutlined,
  TeamOutlined,
  ToolOutlined,
} from "@ant-design/icons-vue";
import type { SystemInfo } from "@superpm/shared";
import type { PendingOldData } from "@superpm/shared/data-root-contract";
import { errorMessage, request } from "./api/client";
import { changePassword, logout } from "./api/auth";
import { authStore, clearAuthUser } from "./stores/auth";
import { clearTabs, restoreTabs, syncRoute, tabsStore } from "./stores/tabs";
import AppSidebar from "./components/layout/AppSidebar.vue";
import AppTopbar from "./components/layout/AppTopbar.vue";
import GlobalToolbox from "./features/online-tools/GlobalToolbox.vue";
import PendingCleanupActions from "./features/settings/PendingCleanupActions.vue";
import {
  clearEditingSessions,
  flushEditingSessions,
} from "./stores/editing-sessions";

const route = useRoute();
const router = useRouter();
const connected = ref(false);
const bareLayout = computed(() => Boolean(route.meta.public));
const cacheTabs = computed(() =>
  tabsStore.tabs.filter((tab) =>
    /^\/(requirements|projects)\/\d+$/.test(tab.path),
  ),
);

// ===== 迁移后旧数据提示（每次进入应用最多提示一次）=====
const pendingCleanup = ref<PendingOldData | null>(null);
const cleanupNewHome = ref("");
const cleanupDialogVisible = ref(false);
let cleanupChecked = false;

async function checkPendingCleanup() {
  if (cleanupChecked || bareLayout.value) return;
  try {
    const info = await request<SystemInfo>("/system");
    cleanupChecked = true;
    if (!info.serverMode && info.pendingOldData) {
      pendingCleanup.value = info.pendingOldData;
      cleanupNewHome.value = info.homePath;
      cleanupDialogVisible.value = true;
    }
  } catch {
    // 登录态尚未就绪时保持可重试，下次路由切换再检查
  }
}

function onCleanupResolved() {
  cleanupDialogVisible.value = false;
  pendingCleanup.value = null;
}

restoreTabs();

watch(
  () => route.path,
  (path) => {
    if (route.meta.public) clearTabs(true);
    else {
      restoreTabs();
      syncRoute(path);
      void checkPendingCleanup();
    }
  },
  { immediate: true },
);

const navigation = [
  { path: "/projects", label: "项目管理", icon: ProjectOutlined },
  { path: "/requirements", label: "需求列表", icon: ProjectOutlined },
  { path: "/optimization-points", label: "优化点", icon: BulbOutlined },
  { path: "/tasks", label: "每日任务", icon: CalendarOutlined },
  { path: "/meetings", label: "会议记录", icon: TeamOutlined },
  { path: "/notes", label: "便签", icon: FileTextOutlined },
  { path: "/online-tools", label: "工具箱", icon: ToolOutlined },
];
onMounted(async () => {
  try {
    await request("/health");
    connected.value = true;
  } catch {
    connected.value = false;
  }
});

async function confirmLogout() {
  try {
    await ElMessageBox.confirm("确定要退出当前账号吗？", "退出登录", {
      type: "warning",
      confirmButtonText: "退出",
      cancelButtonText: "取消",
    });
  } catch {
    return; // 用户取消
  }
  if (!(await flushEditingSessions())) {
    ElMessage.warning("仍有未保存内容，请处理保存错误或版本冲突后再退出。");
    return;
  }
  try {
    await logout();
  } catch {
    // 会话已失效等情况也继续清理本地状态
  }
  clearEditingSessions();
  clearAuthUser();
  pwdDialogVisible.value = false;
  await router.push("/login");
}

// ===== 修改密码弹窗 =====
const pwdDialogVisible = ref(false);
const pwdSubmitting = ref(false);
const pwdError = ref("");
const mustChangePassword = computed(() =>
  Boolean(authStore.user?.mustChangePassword),
);
const pwdFormRef = ref<FormInstance>();
const pwdForm = ref({ oldPassword: "", newPassword: "", confirmPassword: "" });
const pwdRules: FormRules = {
  oldPassword: [{ required: true, message: "请输入原密码", trigger: "blur" }],
  newPassword: [
    { required: true, message: "请输入新密码", trigger: "blur" },
    {
      min: 6,
      max: 100,
      message: "新密码长度需在 6 到 100 位之间",
      trigger: "blur",
    },
  ],
  confirmPassword: [
    { required: true, message: "请再次输入新密码", trigger: "blur" },
    {
      validator: (_rule, value, callback) => {
        if (value !== pwdForm.value.newPassword)
          callback(new Error("两次输入的密码不一致"));
        else callback();
      },
      trigger: "blur",
    },
  ],
};

function openPasswordDialog() {
  pwdForm.value = { oldPassword: "", newPassword: "", confirmPassword: "" };
  pwdError.value = "";
  pwdDialogVisible.value = true;
}
watch(
  () => authStore.user?.mustChangePassword,
  (required) => {
    if (required) openPasswordDialog();
  },
  { immediate: true },
);

async function submitChangePassword() {
  const valid = await pwdFormRef.value?.validate().catch(() => false);
  if (!valid || pwdSubmitting.value) return;
  pwdSubmitting.value = true;
  pwdError.value = "";
  try {
    await changePassword(pwdForm.value.oldPassword, pwdForm.value.newPassword);
    pwdDialogVisible.value = false;
    pwdForm.value = { oldPassword: "", newPassword: "", confirmPassword: "" };
    clearEditingSessions();
    clearAuthUser();
    await router.push("/login");
    ElMessage.success("密码已修改，请使用新密码重新登录");
  } catch (error) {
    pwdError.value = errorMessage(error);
  } finally {
    pwdSubmitting.value = false;
  }
}
</script>

<template>
  <!-- 登录页等公开路由：脱离主布局 -->
  <RouterView v-if="bareLayout" />
  <div v-else class="app-layout">
    <AppSidebar :items="navigation" />
    <div class="main-layout">
      <AppTopbar
        :connected="connected"
        @change-password="openPasswordDialog"
        @logout="confirmLogout"
      />
      <main class="page-content">
        <RouterView v-slot="{ Component, route: viewRoute }">
          <!-- 需求详情按路由路径缓存：切换其他功能再返回时保留页签与已打开文档 -->
          <KeepAlive v-for="tab in cacheTabs" :key="tab.key" :max="1">
            <component
              :is="Component"
              v-if="viewRoute.meta.keepAlive && viewRoute.path === tab.path"
              :key="viewRoute.fullPath"
            />
          </KeepAlive>
          <component :is="Component" v-if="!viewRoute.meta.keepAlive" />
        </RouterView>
      </main>
    </div>
    <GlobalToolbox />
  </div>
  <!-- 修改密码弹窗 -->
  <el-dialog
    v-model="pwdDialogVisible"
    title="修改密码"
    width="min(420px, 94vw)"
    :close-on-click-modal="false"
    :close-on-press-escape="!mustChangePassword && !pwdSubmitting"
    :show-close="!mustChangePassword && !pwdSubmitting"
  >
    <el-alert
      v-if="mustChangePassword"
      title="首次登录或密码已重置，请先设置个人密码后继续使用。"
      type="warning"
      :closable="false"
      show-icon
      class="password-dialog-alert"
    />
    <el-alert
      v-if="pwdError"
      :title="pwdError"
      type="error"
      :closable="false"
      show-icon
      class="password-dialog-alert"
    />
    <el-form
      ref="pwdFormRef"
      :model="pwdForm"
      :rules="pwdRules"
      label-width="96px"
      :disabled="pwdSubmitting"
      @submit.prevent="submitChangePassword"
    >
      <el-form-item label="原密码" prop="oldPassword">
        <el-input
          v-model="pwdForm.oldPassword"
          type="password"
          show-password
          placeholder="请输入原密码"
          autocomplete="current-password"
        />
      </el-form-item>
      <el-form-item label="新密码" prop="newPassword">
        <el-input
          v-model="pwdForm.newPassword"
          type="password"
          show-password
          placeholder="至少 6 位"
          autocomplete="new-password"
        />
      </el-form-item>
      <el-form-item label="确认新密码" prop="confirmPassword">
        <el-input
          v-model="pwdForm.confirmPassword"
          type="password"
          show-password
          placeholder="再次输入新密码"
          autocomplete="new-password"
        />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button
        v-if="mustChangePassword"
        :disabled="pwdSubmitting"
        @click="confirmLogout"
        >退出登录</el-button
      >
      <el-button
        v-else
        :disabled="pwdSubmitting"
        @click="pwdDialogVisible = false"
        >取消</el-button
      >
      <el-button
        type="primary"
        :loading="pwdSubmitting"
        @click="submitChangePassword"
        >确认修改</el-button
      >
    </template>
  </el-dialog>
  <!-- 迁移后旧数据清理提示 -->
  <el-dialog
    v-model="cleanupDialogVisible"
    title="旧数据目录处理"
    width="min(520px, 92vw)"
    :close-on-click-modal="false"
  >
    <div class="cleanup-dialog">
      <p>
        数据已迁移到新的保存位置。请确认新位置可以正常使用，再决定是否删除旧目录中的数据。
      </p>
      <PendingCleanupActions
        v-if="pendingCleanup"
        :pending="pendingCleanup"
        :new-home="cleanupNewHome"
        @resolved="onCleanupResolved"
      />
    </div>
    <template #footer>
      <el-button @click="cleanupDialogVisible = false">稍后处理</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.password-dialog-alert {
  margin-bottom: 16px;
}
.cleanup-dialog {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.cleanup-dialog p {
  margin: 0;
  line-height: 1.7;
}
</style>
