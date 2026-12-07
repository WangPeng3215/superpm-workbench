<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from "vue";
import { ReloadOutlined } from "@ant-design/icons-vue";
import { useRoute } from "vue-router";
import type { SystemInfo } from "@superpm/shared";
import { errorMessage, request } from "../api/client";
import StoragePanel from "../features/settings/StoragePanel.vue";
import UpdatePanel from "../features/settings/UpdatePanel.vue";
import { dataRootRevision } from "../stores/data-root";

const route = useRoute();
const pageElement = ref<HTMLElement | null>(null);
const updatePanel = ref<InstanceType<typeof UpdatePanel> | null>(null);
const info = ref<SystemInfo>();
const loading = ref(false);
const refreshing = ref(false);
const error = ref("");

async function load() {
  loading.value = true;
  error.value = "";
  try {
    info.value = await request<SystemInfo>("/system");
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    loading.value = false;
  }
}

async function refreshInformation() {
  refreshing.value = true;
  try {
    await Promise.all([load(), updatePanel.value?.refresh()]);
  } finally {
    refreshing.value = false;
  }
}

onMounted(load);
watch(dataRootRevision, () => void load());
watch(
  () => route.query.section,
  async (section) => {
    if (section !== "updates") return;
    await nextTick();
    pageElement.value
      ?.querySelector<HTMLElement>("#settings-updates")
      ?.scrollIntoView({ block: "start" });
  },
  { immediate: true },
);
</script>

<template>
  <div ref="pageElement" class="settings-page">
    <el-alert
      v-if="error"
      :title="error"
      type="error"
      :closable="false"
      show-icon
      class="settings-error"
    />

    <div class="settings-content">
      <UpdatePanel ref="updatePanel">
        <template #actions>
          <el-button
            class="settings-refresh"
            :loading="loading || refreshing"
            @click="refreshInformation"
          >
            <el-icon v-if="!loading && !refreshing" aria-hidden="true">
              <ReloadOutlined />
            </el-icon>
            <span>刷新信息</span>
          </el-button>
        </template>
        <template #between>
          <StoragePanel
            v-if="info"
            id="settings-storage"
            :info="info"
            @refresh="load"
          />
          <section
            v-else-if="loading && !error"
            class="surface settings-loading"
            role="status"
            aria-label="正在加载本地存储信息"
          >
            <el-skeleton :rows="4" />
          </section>
        </template>
      </UpdatePanel>
    </div>
  </div>
</template>

<style scoped>
.settings-page {
  --settings-card-bg: var(--bg-surface);
  --settings-card-border: color-mix(
    in srgb,
    var(--brand) 12%,
    var(--border-base)
  );
  --settings-card-shadow: 0 3px 16px
    color-mix(in srgb, var(--brand) 5%, transparent);
  --settings-accent-soft: color-mix(
    in srgb,
    var(--brand) 6%,
    var(--bg-surface)
  );
  --el-color-primary: var(--brand-strong);
  --el-color-success: var(--success-text);
  --el-color-info: var(--text-secondary);
  --el-color-warning: var(--warning-text);
  --el-color-danger: var(--danger-text);
  --el-color-error: var(--danger-text);
  min-width: 0;
  max-width: 1440px;
  margin-inline: auto;
  padding: 20px;
  border-radius: 20px;
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--brand) 7%, var(--bg-page)),
    color-mix(in srgb, var(--brand) 2%, var(--bg-page)) 65%,
    var(--bg-page)
  );
}
.settings-page
  :deep(.el-button--primary:not(.is-link):not(.is-text):not(.is-plain)) {
  --el-button-text-color: var(--bg-surface);
  --el-button-bg-color: var(--brand-strong);
  --el-button-border-color: var(--brand-strong);
  --el-button-hover-text-color: var(--bg-surface);
  --el-button-hover-bg-color: var(--brand-strong);
  --el-button-hover-border-color: var(--brand-strong);
  --el-button-active-text-color: var(--bg-surface);
  --el-button-active-bg-color: var(--brand-strong);
  --el-button-active-border-color: var(--brand-strong);
}
.settings-refresh {
  flex: none;
  min-height: 36px;
  margin: 0;
  padding-inline: 12px;
  border-color: var(--settings-card-border);
  border-radius: 10px;
  background: var(--settings-card-bg);
  color: var(--text-title);
}
.settings-refresh:hover {
  border-color: var(--brand);
  color: var(--brand-strong);
}
.settings-refresh .el-icon {
  margin-right: 6px;
  font-size: 16px;
}
.settings-content {
  display: grid;
  gap: 14px;
  min-width: 0;
}
.settings-error {
  margin-bottom: 14px;
}
.settings-loading {
  min-width: 0;
  min-height: 180px;
  padding: 20px;
  border-color: var(--settings-card-border);
  border-radius: 16px;
  background: var(--settings-card-bg);
}
@media (max-width: 700px) {
  .settings-page {
    padding: 12px;
    border-radius: 16px;
  }
  .settings-refresh {
    padding-inline: 10px;
  }
  .settings-content {
    gap: 12px;
  }
}
</style>
