<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import XlyEmpty from "../components/ease-ui/xly-empty/index.vue";
import {
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type SystemNotification,
} from "../api/notifications";
import { errorMessage } from "../api/client";

const router = useRouter();
const notifications = ref<SystemNotification[]>([]);
const unreadCount = ref(0);
const loading = ref(true);
const markingAllRead = ref(false);
const markingReadIds = ref<number[]>([]);
const error = ref("");

async function loadNotifications() {
  loading.value = true;
  error.value = "";
  try {
    const result = await fetchNotifications();
    notifications.value = result.items;
    unreadCount.value = result.unreadCount;
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    loading.value = false;
  }
}

async function markRead(item: SystemNotification) {
  if (item.readAt || markingReadIds.value.includes(item.id)) return;
  markingReadIds.value = [...markingReadIds.value, item.id];
  try {
    const result = await markNotificationRead(item.id);
    item.readAt = new Date().toISOString();
    unreadCount.value = result.unreadCount;
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    markingReadIds.value = markingReadIds.value.filter((id) => id !== item.id);
  }
}

async function markAllRead() {
  if (unreadCount.value === 0 || markingAllRead.value) return;
  markingAllRead.value = true;
  error.value = "";
  try {
    const result = await markAllNotificationsRead();
    const readAt = new Date().toISOString();
    notifications.value.forEach((item) => {
      item.readAt ??= readAt;
    });
    unreadCount.value = result.unreadCount;
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    markingAllRead.value = false;
  }
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString();
}

function openUpdateSettings() {
  void router.push({ path: "/settings", query: { section: "updates" } });
}

onMounted(() => void loadNotifications());
</script>

<template>
  <section class="surface notifications-page">
    <header class="notifications-header">
      <div>
        <h1>系统通知</h1>
        <p class="muted">新版本发布后会在这里提醒你，安装仍由你确认。</p>
      </div>
      <div class="notifications-actions">
        <span class="muted" aria-live="polite">{{ unreadCount }} 条未读</span>
        <el-button
          text
          :loading="loading"
          aria-label="刷新通知"
          @click="loadNotifications"
        >
          刷新
        </el-button>
        <el-button
          type="primary"
          plain
          :disabled="unreadCount === 0"
          :loading="markingAllRead"
          @click="markAllRead"
        >
          全部标为已读
        </el-button>
      </div>
    </header>

    <el-alert
      v-if="error"
      :title="error"
      type="error"
      show-icon
      :closable="false"
      class="notifications-error"
    >
      <template #default>
        <el-button text type="primary" @click="loadNotifications"
          >重试</el-button
        >
      </template>
    </el-alert>

    <div
      v-if="loading && notifications.length === 0"
      class="notifications-loading"
      aria-live="polite"
    >
      正在读取通知…
    </div>
    <XlyEmpty
      v-else-if="!loading && !error && notifications.length === 0"
      type="list"
      description="暂时没有版本通知"
    />
    <div v-else-if="notifications.length > 0" class="notification-list">
      <article
        v-for="item in notifications"
        :key="item.id"
        class="notification-card"
        :class="{ unread: !item.readAt }"
      >
        <div class="notification-heading">
          <div class="notification-title">
            <el-tag v-if="!item.readAt" type="primary" effect="plain"
              >未读</el-tag
            >
            <strong>superPM v{{ item.version }} 已发布</strong>
          </div>
          <time :datetime="item.releasedAt"
            >发布于 {{ formatDate(item.releasedAt) }}</time
          >
        </div>
        <p class="notification-notes">
          {{ item.notes || "本次版本未提供更新说明。" }}
        </p>
        <footer class="notification-footer">
          <el-button type="primary" @click="openUpdateSettings"
            >查看更新</el-button
          >
          <el-button
            v-if="!item.readAt"
            text
            :loading="markingReadIds.includes(item.id)"
            @click="markRead(item)"
          >
            标为已读
          </el-button>
          <span v-else class="muted">已读</span>
        </footer>
      </article>
    </div>
  </section>
</template>

<style scoped>
.notifications-page {
  max-width: 980px;
  margin: 0 auto;
  padding: 22px 24px;
  border-radius: var(--radius-md);
}
.notifications-header,
.notifications-actions,
.notification-heading,
.notification-title,
.notification-footer {
  display: flex;
  align-items: center;
}
.notifications-header,
.notification-heading {
  justify-content: space-between;
  gap: 16px;
}
.notifications-header h1 {
  margin: 0;
  color: var(--text-heading);
  font-size: 20px;
}
.notifications-header p {
  margin: 6px 0 0;
  line-height: 1.6;
}
.notifications-actions {
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.notifications-error {
  margin-top: 16px;
}
.notifications-loading {
  padding: 36px 12px;
  color: var(--text-muted);
  text-align: center;
}
.notification-list {
  display: grid;
  gap: 12px;
  margin-top: 20px;
}
.notification-card {
  padding: 18px 20px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}
.notification-card.unread {
  border-color: var(--brand);
  background: var(--bg-brand-soft);
}
.notification-title {
  flex-wrap: wrap;
  gap: 9px;
  color: var(--text-heading);
}
.notification-heading time {
  flex: 0 0 auto;
  color: var(--text-muted);
  font-size: 13px;
}
.notification-notes {
  margin: 14px 0;
  color: var(--text-secondary);
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.notification-footer {
  gap: 8px;
}
@media (max-width: 640px) {
  .notifications-page {
    padding: 18px 14px;
  }
  .notifications-header,
  .notification-heading {
    align-items: flex-start;
    flex-direction: column;
  }
  .notifications-actions {
    justify-content: flex-start;
  }
}
</style>
