<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import type { SystemInfo } from "@superpm/shared";
import { errorMessage, request } from "../api/client";
import StoragePanel from "../features/settings/StoragePanel.vue";
import UpdatePanel from "../features/settings/UpdatePanel.vue";
import { dataRootRevision } from "../stores/data-root";
import { authStore } from "../stores/auth";
import { appProduct, productCapabilities } from "../product";
const info = ref<SystemInfo>();
const loading = ref(false);
const error = ref("");
const activeSection = ref<"storage" | "updates" | "modules" | "maintenance">(
  "storage",
);
const sections = computed(() =>
  info.value?.serverMode
    ? ([
        { key: "maintenance", label: "服务器维护" },
        { key: "modules", label: "功能模块" },
      ] as const)
    : ([
        { key: "storage", label: "本地存储" },
        { key: "updates", label: "版本与更新" },
        { key: "modules", label: "功能模块" },
      ] as const),
);
async function load() {
  loading.value = true;
  error.value = "";
  try {
    info.value = await request<SystemInfo>("/system");
    if (
      info.value.serverMode &&
      ["storage", "updates"].includes(activeSection.value)
    )
      activeSection.value = "maintenance";
    else if (!info.value.serverMode && activeSection.value === "maintenance")
      activeSection.value = "storage";
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    loading.value = false;
  }
}
onMounted(load);
watch(dataRootRevision, () => void load());
</script>
<template>
  <section
    v-if="productCapabilities.collaboration"
    class="surface settings-account"
    aria-label="团队与账号"
  >
    <div>
      <h2>团队与账号</h2>
      <p>团队角色管理人员和账号安全，项目权限由项目单独分配。</p>
    </div>
    <div class="settings-account-links">
      <RouterLink
        v-if="
          authStore.user?.isAdmin || authStore.user?.teamRole === 'team_admin'
        "
        to="/team"
        >打开团队管理</RouterLink
      >
      <RouterLink to="/permissions">查看我的权限</RouterLink>
    </div>
  </section>
  <section class="surface settings-account" aria-label="产品版本">
    <div>
      <h2>{{ appProduct.name }}</h2>
      <p>
        {{ appProduct.label }} ·
        {{
          appProduct.databaseEngine === "sqlite"
            ? "SQLite，本机单人使用"
            : "MySQL，支持团队协作与云端、私有部署"
        }}
      </p>
    </div>
  </section>
  <div class="settings-actions">
    <el-button text size="small" :loading="loading" @click="load">
      刷新信息
    </el-button>
  </div>
  <el-alert
    v-if="error"
    :title="error"
    type="error"
    :closable="false"
    show-icon
    class="error-alert"
  />
  <div class="settings-layout">
    <nav class="settings-nav" aria-label="设置分类">
      <button
        v-for="section in sections"
        :key="section.key"
        type="button"
        :class="{ active: activeSection === section.key }"
        :aria-pressed="activeSection === section.key"
        @click="activeSection = section.key"
      >
        {{ section.label }}
      </button>
    </nav>
    <div class="settings-content">
      <StoragePanel
        v-if="info && !info.serverMode"
        v-show="activeSection === 'storage'"
        :info="info"
        @refresh="load"
      />
      <div v-if="info && !info.serverMode" v-show="activeSection === 'updates'">
        <UpdatePanel />
      </div>
      <section
        v-if="info?.serverMode"
        v-show="activeSection === 'maintenance'"
        class="surface settings-section server-maintenance"
      >
        <div>
          <h2>服务器维护</h2>
          <el-tag type="info" effect="plain">MySQL</el-tag>
        </div>
        <p>
          团队业务文件由服务器统一保存。数据库备份与恢复通过离线命令执行，请联系维护人员安排。
        </p>
        <p>
          更换保存位置和更新应用版本需要维护窗口。操作前完成数据库与文件的成套备份，验证后再切换服务。
        </p>
      </section>
      <section
        v-if="info"
        v-show="activeSection === 'modules'"
        class="surface settings-section"
      >
        <h2>功能模块</h2>
        <div
          v-for="module in info.modules"
          :key="module.key"
          class="module-row"
        >
          <span>{{ module.name }}</span
          ><el-tag
            :type="module.status === 'available' ? 'success' : 'info'"
            effect="plain"
            >{{ module.status === "available" ? "已接入" : "规划中" }}</el-tag
          >
        </div>
      </section>
    </div>
  </div>
</template>
<style scoped>
.server-maintenance > div {
  display: flex;
  align-items: center;
  gap: 12px;
}
.server-maintenance h2 {
  margin: 0;
  font-size: 18px;
}
.server-maintenance p {
  color: var(--text-secondary);
  line-height: 1.8;
  max-width: 680px;
}
.settings-account {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  padding: 20px 22px;
  margin-bottom: 16px;
}
.settings-account h2 {
  margin: 0;
  font-size: 16px;
}
.settings-account p {
  margin: 8px 0 0;
  line-height: 1.7;
  color: var(--text-secondary);
  font-size: 13px;
}
.settings-account-links {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  flex-shrink: 0;
}
.settings-account-links a {
  color: var(--brand);
  text-decoration: none;
  font-size: 14px;
  line-height: 1.7;
  padding: 8px 0;
}
.settings-account-links a:hover {
  text-decoration: underline;
}
.settings-account-links a:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 2px;
}
.settings-actions {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 8px;
}
.settings-layout {
  display: grid;
  grid-template-columns: 176px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.settings-nav {
  display: grid;
  gap: 4px;
  padding: 6px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}
.settings-nav button {
  min-height: 36px;
  padding: 8px 12px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.settings-nav button:hover {
  background: var(--bg-hover);
  color: var(--text-heading);
}
.settings-nav button.active {
  background: var(--bg-brand-soft);
  color: var(--brand);
  font-weight: 600;
}
.settings-nav button:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 1px;
}
.settings-content {
  min-width: 0;
}
.settings-content .settings-section {
  margin: 0;
  padding: 20px 22px;
}
@media (max-width: 700px) {
  .settings-account {
    flex-direction: column;
    align-items: flex-start;
  }
  .settings-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .settings-nav {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .settings-nav button {
    padding: 8px 6px;
    text-align: center;
  }
}
</style>
