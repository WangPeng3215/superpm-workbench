<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { appProduct, productCapabilities } from "../../product";
import {
  BellOutlined,
  CloseOutlined,
  CloudServerOutlined,
  DownOutlined,
  LeftOutlined,
  MoreOutlined,
  RightOutlined,
  PushpinFilled,
  PushpinOutlined,
} from "@ant-design/icons-vue";
import { authStore } from "../../stores/auth";
import ThemeSwitch from "../ThemeSwitch.vue";
import { closeEditingSessions } from "../../features/editing/close-editing-sessions";
import {
  closeTab,
  closeOtherTabsWithPolicy,
  clearTabs,
  siblingTabPath,
  syncRoute,
  tabsStore,
  togglePinned,
  reorderTab,
  type WorkTab,
} from "../../stores/tabs";

defineProps<{ connected: boolean }>();
const emit = defineEmits<{
  "change-password": [];
  logout: [];
}>();

const route = useRoute();
const router = useRouter();
const tabsViewport = ref<HTMLElement>();
const overflowTabs = ref(false);
const canScrollLeft = ref(false);
const canScrollRight = ref(false);
let resizeObserver: ResizeObserver | undefined;
const avatarChar = computed(
  () => (authStore.user?.displayName ?? "未").trim().charAt(0) || "未",
);

function pushTab(tab: WorkTab) {
  if (route.path !== tab.path) void router.push(tab.path);
}

function pinLabel(tab: WorkTab) {
  return (tab.pinned ? "取消固定 " : "固定 ") + tab.label;
}

function updateScrollState() {
  const el = tabsViewport.value;
  if (!el) return;
  const strip = el.parentElement;
  const gap = strip
    ? Number.parseFloat(getComputedStyle(strip).columnGap) || 0
    : 0;
  // 判断是否需要滚动按钮时，计回按钮自身占用，避免单页签也被按钮挤成溢出。
  const controlsWidth = Array.from(
    strip?.querySelectorAll<HTMLElement>(".tab-scroll-button") ?? [],
  ).reduce(
    (width, button) => width + button.getBoundingClientRect().width + gap,
    0,
  );
  overflowTabs.value = el.scrollWidth > el.clientWidth + controlsWidth + 1;
  canScrollLeft.value = el.scrollLeft > 1;
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
}

function scrollTabs(direction: -1 | 1) {
  const el = tabsViewport.value;
  el?.scrollBy({ left: direction * el.clientWidth * 0.8, behavior: "instant" });
}

async function closeOtherTabs(keepPinned: boolean) {
  const keep = tabsStore.activePath || route.path;
  const paths = tabsStore.tabs
    .filter((tab) => tab.key !== keep && !(keepPinned && tab.pinned))
    .map((tab) => tab.path);
  if (
    !(await closeEditingSessions(paths, () => {
      closeOtherTabsWithPolicy(keep, keepPinned);
    }))
  )
    return;
  await nextTick();
  updateScrollState();
}

let draggedKey = "";
function onDragStart(event: DragEvent, tab: WorkTab) {
  draggedKey = tab.key;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", tab.key);
  }
}
function onDrop(event: DragEvent, tab: WorkTab) {
  event.preventDefault();
  const sourceKey = event.dataTransfer?.getData("text/plain") || draggedKey;
  if (sourceKey) reorderTab(sourceKey, tab.key);
  draggedKey = "";
}

async function closeAllTabs() {
  const target = "/requirements";
  const paths = tabsStore.tabs.map((tab) => tab.path);
  if (
    !(await closeEditingSessions(paths, async () => {
      if (route.path !== target && (await router.push(target))) return false;
      clearTabs();
      syncRoute(target);
      return true;
    }))
  )
    return;
  await nextTick();
  updateScrollState();
}

function handleTabCommand(command: string | number | object) {
  if (command === "close-other-all") void closeOtherTabs(false);
  else if (command === "close-other-pinned") void closeOtherTabs(true);
  else if (command === "close-all") void closeAllTabs();
}

// 先完成导航再移除激活页签：未保存确认被取消时，页签必须保留在原页面
async function onCloseTab(tab: WorkTab) {
  const active = tabsStore.activePath === tab.key || route.path === tab.key;
  await closeEditingSessions([tab.path], async () => {
    if (active) {
      const target = siblingTabPath(tab.key) ?? "/requirements";
      if (route.path !== target && (await router.push(target))) return false;
    }
    const fallback = closeTab(tab.key);
    if (fallback && route.path === fallback) syncRoute(fallback);
    return true;
  });
}

function handleUserCommand(command: string | number | object) {
  if (command === "change-password") emit("change-password");
  else if (command === "permissions" && productCapabilities.collaboration)
    void router.push("/permissions");
  else if (command === "team" && productCapabilities.collaboration)
    void router.push("/team");
  else if (command === "logout") emit("logout");
}

watch(
  () => [tabsStore.tabs.length, tabsStore.activePath, route.path],
  async () => {
    await nextTick();
    updateScrollState();
    const active =
      tabsViewport.value?.querySelector<HTMLElement>(".topbar-tab.active");
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
    updateScrollState();
  },
);
onMounted(() => {
  resizeObserver = new ResizeObserver(updateScrollState);
  if (tabsViewport.value) resizeObserver.observe(tabsViewport.value);
  window.addEventListener("resize", updateScrollState);
  updateScrollState();
});
onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  window.removeEventListener("resize", updateScrollState);
});
</script>

<template>
  <header class="topbar">
    <div class="topbar-tab-strip">
      <button
        v-if="overflowTabs"
        class="tab-scroll-button"
        type="button"
        aria-label="向左滚动页签"
        :disabled="!canScrollLeft"
        @click="scrollTabs(-1)"
      >
        <el-icon><LeftOutlined /></el-icon>
      </button>
      <nav
        v-if="tabsStore.tabs.length"
        ref="tabsViewport"
        class="topbar-tabs"
        aria-label="功能页签"
        @scroll="updateScrollState"
      >
        <button
          v-for="tab in tabsStore.tabs"
          :key="tab.key"
          type="button"
          class="topbar-tab"
          :class="{ active: tabsStore.activePath === tab.path }"
          :title="tab.label"
          :draggable="true"
          @click="pushTab(tab)"
          @dragstart="onDragStart($event, tab)"
          @dragover.prevent
          @drop="onDrop($event, tab)"
          @dragend="draggedKey = ''"
        >
          <span class="tab-label">{{ tab.label }}</span>
          <button
            class="tab-pin"
            type="button"
            :aria-label="pinLabel(tab)"
            :title="tab.pinned ? '取消固定' : '固定在最左侧'"
            @click.stop="togglePinned(tab.key)"
          >
            <el-icon aria-hidden="true">
              <PushpinFilled v-if="tab.pinned" />
              <PushpinOutlined v-else />
            </el-icon>
          </button>
          <span
            class="tab-close"
            role="button"
            tabindex="0"
            aria-label="关闭页签"
            title="关闭页签"
            @click.stop="onCloseTab(tab)"
            @keydown.enter.stop="onCloseTab(tab)"
            @keydown.space.prevent.stop="onCloseTab(tab)"
          >
            <el-icon aria-hidden="true"><CloseOutlined /></el-icon>
          </span>
        </button>
      </nav>
      <button
        v-if="overflowTabs"
        class="tab-scroll-button"
        type="button"
        aria-label="向右滚动页签"
        :disabled="!canScrollRight"
        @click="scrollTabs(1)"
      >
        <el-icon><RightOutlined /></el-icon>
      </button>
      <el-dropdown trigger="click" @command="handleTabCommand">
        <button
          class="tab-more-button"
          type="button"
          aria-label="页签操作"
          title="页签操作"
        >
          <el-icon><MoreOutlined /></el-icon>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item
              command="close-other-all"
              :disabled="tabsStore.tabs.length <= 1"
            >
              关闭其他（全部）
            </el-dropdown-item>
            <el-dropdown-item
              command="close-other-pinned"
              :disabled="tabsStore.tabs.length <= 1"
            >
              关闭其他（保留固定页签）
            </el-dropdown-item>
            <el-dropdown-item command="close-all"
              >关闭所有标签页</el-dropdown-item
            >
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>
    <div class="topbar-actions">
      <span class="service-status" :class="{ offline: !connected }">
        <el-icon aria-hidden="true"><CloudServerOutlined /></el-icon>
        {{ appProduct.label }} · {{ connected ? "服务已连接" : "服务未连接" }}
      </span>
      <RouterLink
        to="/notifications"
        class="topbar-icon-button"
        aria-label="系统通知"
        title="系统通知"
      >
        <el-icon aria-hidden="true"><BellOutlined /></el-icon>
      </RouterLink>
      <ThemeSwitch />
      <el-dropdown
        class="user-menu"
        trigger="click"
        @command="handleUserCommand"
      >
        <button class="user-trigger" type="button" aria-label="账户菜单">
          <span class="user-avatar">{{ avatarChar }}</span>
          <strong>{{ authStore.user?.displayName ?? "未登录" }}</strong>
          <span
            v-if="productCapabilities.collaboration && authStore.user?.isAdmin"
            class="user-badge"
            title="系统维护身份，业务内容按项目授权"
            >超管</span
          >
          <el-icon aria-hidden="true" class="user-caret"
            ><DownOutlined
          /></el-icon>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item v-if="authStore.user" disabled>
              当前账号：{{ authStore.user.username }}
            </el-dropdown-item>
            <el-dropdown-item command="change-password">
              修改密码
            </el-dropdown-item>
            <el-dropdown-item
              v-if="productCapabilities.collaboration"
              command="permissions"
              >我的权限</el-dropdown-item
            >
            <el-dropdown-item
              v-if="
                productCapabilities.collaboration &&
                (authStore.user?.isAdmin ||
                  authStore.user?.teamRole === 'team_admin')
              "
              command="team"
              >团队管理</el-dropdown-item
            >
            <el-dropdown-item divided command="logout">
              退出登录
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>
  </header>
</template>
