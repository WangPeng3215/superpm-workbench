<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import {
  ArrowRightOutlined,
  CalendarOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  FireOutlined,
  PlusOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons-vue";
import { homeDueSoonDays, type HomeOverview } from "@superpm/shared";
import { homeApi } from "../api/home";
import { errorMessage } from "../api/client";
import HomeWorkList from "../features/home/HomeWorkList.vue";
import HomeDueSoon from "../features/home/HomeDueSoon.vue";
import HomeRequirementList from "../features/home/HomeRequirementList.vue";
import TaskFormDialog from "../features/daily-tasks/TaskFormDialog.vue";
import { dateParts, formatEstimate } from "../features/daily-tasks/format";

const overview = ref<HomeOverview | null>(null);
const loading = ref(false);
const error = ref("");
const creatingTask = ref(false);
let revision = 0;
const currentDate = computed(() =>
  overview.value ? dateParts(overview.value.date) : null,
);
const dateLabel = computed(() =>
  currentDate.value
    ? `${currentDate.value.year}年${currentDate.value.monthDayLabel} · ${currentDate.value.weekdayLabel}`
    : "安排今天，推进手头的工作",
);
const completionPercent = computed(() => {
  const today = overview.value?.today;
  return today?.total
    ? Math.min(
        100,
        Math.max(0, Math.round((today.completedCount / today.total) * 100)),
      )
    : 0;
});
const taskLink = "/tasks";
async function load() {
  const token = ++revision;
  loading.value = true;
  error.value = "";
  try {
    const data = await homeApi.overview();
    if (token === revision) overview.value = data;
  } catch (e) {
    if (token === revision) error.value = errorMessage(e);
  } finally {
    if (token === revision) loading.value = false;
  }
}
function refreshOnFocus() {
  if (!document.hidden && !loading.value && !creatingTask.value) void load();
}
onMounted(() => {
  void load();
  document.addEventListener("visibilitychange", refreshOnFocus);
});
onUnmounted(() => {
  revision += 1;
  document.removeEventListener("visibilitychange", refreshOnFocus);
});
</script>

<template>
  <div class="home-page" :aria-busy="loading">
    <header class="home-header">
      <div class="home-heading">
        <div v-if="currentDate" class="day-stamp" aria-hidden="true">
          <strong>{{ String(currentDate.day).padStart(2, "0") }}</strong>
          <span
            >{{ currentDate.month }}月 · {{ currentDate.weekdayLabel }}</span
          >
        </div>
        <div class="heading-copy">
          <p class="home-date">{{ dateLabel }}</p>
          <h1>个人工作台</h1>
          <p class="home-description">把今天安排好，让每一步都有进展。</p>
        </div>
      </div>
      <div class="home-actions">
        <el-button
          type="primary"
          class="home-primary"
          :disabled="!overview || loading"
          @click="creatingTask = true"
          ><PlusOutlined aria-hidden="true" />新建任务</el-button
        >
        <RouterLink to="/requirements?create=1" class="el-button home-secondary"
          ><PlusOutlined aria-hidden="true" />新建需求</RouterLink
        >
        <RouterLink to="/notes?create=1" class="el-button home-secondary"
          ><PlusOutlined aria-hidden="true" />新建便签</RouterLink
        >
        <el-button
          class="home-refresh"
          :loading="loading"
          aria-label="刷新首页"
          title="刷新首页"
          @click="load"
          ><ReloadOutlined v-if="!loading" aria-hidden="true"
        /></el-button>
      </div>
    </header>

    <div v-if="error" class="home-error" role="alert">
      <div>
        <strong>首页加载失败</strong>
        <p>{{ error }}</p>
        <p v-if="overview">当前显示上次加载的内容。</p>
      </div>
      <el-button :loading="loading" @click="load">重新加载</el-button>
    </div>
    <div
      v-if="!overview && loading"
      class="home-loading home-grid"
      role="status"
      aria-label="正在加载个人工作台"
    >
      <span class="sr-only">正在加载个人工作台…</span>
      <div class="home-panel loading-panel" aria-hidden="true">
        <el-skeleton :rows="5" animated />
      </div>
      <div class="home-panel loading-panel" aria-hidden="true">
        <el-skeleton :rows="5" animated />
      </div>
      <div
        class="home-panel loading-panel home-requirements"
        aria-hidden="true"
      >
        <el-skeleton :rows="4" animated />
      </div>
    </div>

    <div v-if="overview" class="home-grid">
      <section class="home-panel home-today" aria-labelledby="home-today-title">
        <div class="panel-heading">
          <div class="panel-title">
            <span class="panel-icon icon-blue"
              ><CalendarOutlined aria-hidden="true"
            /></span>
            <h2 id="home-today-title">每日任务</h2>
            <span class="section-count">{{ overview.today.total }} 项</span>
          </div>
          <RouterLink :to="taskLink" class="section-link"
            >全部任务<ArrowRightOutlined aria-hidden="true"
          /></RouterLink>
        </div>
        <div class="today-summary">
          <div class="summary-copy">
            <p class="summary-eyebrow">今日完成</p>
            <div class="completion-summary">
              <span class="completion-number"
                >{{ overview.today.completedCount
                }}<span>/ {{ overview.today.total }}</span></span
              >
              <span class="summary-label">项任务</span>
            </div>
            <div class="time-summary">
              <ClockCircleOutlined aria-hidden="true" />
              <span
                >预计安排
                <strong>{{
                  formatEstimate(overview.today.estimatedMinutes)
                }}</strong></span
              >
            </div>
          </div>
          <div
            class="completion-ring"
            role="progressbar"
            aria-label="今日任务完成进度"
            :aria-valuenow="completionPercent"
            :aria-valuemin="0"
            :aria-valuemax="100"
            :aria-valuetext="`已完成 ${overview.today.completedCount} 项，共 ${overview.today.total} 项`"
          >
            <svg viewBox="0 0 88 88" aria-hidden="true">
              <circle class="ring-track" cx="44" cy="44" r="36" />
              <circle
                class="ring-value"
                cx="44"
                cy="44"
                r="36"
                pathLength="100"
                stroke-dasharray="100"
                :stroke-dashoffset="100 - completionPercent"
              />
            </svg>
            <span aria-hidden="true"
              ><strong>{{ completionPercent }}<small>%</small></strong
              ><span>完成进度</span></span
            >
          </div>
        </div>
        <HomeWorkList
          v-if="overview.today.items.length"
          :items="overview.today.items"
        />
        <div v-else class="home-empty daily-empty">
          <span class="empty-symbol"
            ><CalendarOutlined aria-hidden="true"
          /></span>
          <div>
            <strong>今天还没有安排</strong>
            <p>新建一个任务，给今天一个清晰的开始。</p>
          </div>
        </div>
        <p
          v-if="overview.today.total > overview.today.items.length"
          class="list-limit"
        >
          显示前 {{ overview.today.items.length }} 项，<RouterLink
            :to="taskLink"
            >查看全部 {{ overview.today.total }} 项</RouterLink
          >
        </p>
      </section>

      <section class="home-panel home-due" aria-labelledby="home-due-title">
        <div class="panel-heading">
          <div class="panel-title">
            <span class="panel-icon icon-orange"
              ><FireOutlined aria-hidden="true"
            /></span>
            <h2 id="home-due-title">即将到期的需求</h2>
            <span class="section-count">{{ overview.dueSoon.total }}</span>
          </div>
        </div>
        <p class="panel-description">
          未来 {{ homeDueSoonDays }} 天，含已逾期需求
        </p>
        <HomeDueSoon
          v-if="overview.dueSoon.items.length"
          :items="overview.dueSoon.items"
          :today="overview.date"
        />
        <div v-else class="home-empty due-empty">
          <span class="empty-symbol"><CheckOutlined aria-hidden="true" /></span>
          <div>
            <strong>近期没有到期需求</strong>
            <p>为需求设置截止日期后，在这里及时掌握。</p>
          </div>
        </div>
        <p
          v-if="overview.dueSoon.total > overview.dueSoon.items.length"
          class="list-limit"
        >
          显示最早到期的 {{ overview.dueSoon.items.length }} 项，共
          {{ overview.dueSoon.total }} 项。<RouterLink to="/requirements"
            >查看全部需求</RouterLink
          >
        </p>
      </section>

      <section
        class="home-panel home-requirements"
        aria-labelledby="home-requirements-title"
      >
        <div class="panel-heading">
          <div class="panel-title">
            <span class="panel-icon icon-violet"
              ><ThunderboltOutlined aria-hidden="true"
            /></span>
            <h2 id="home-requirements-title">进行中的需求</h2>
            <span class="section-count">{{ overview.inProgress.total }}</span>
          </div>
          <RouterLink to="/requirements" class="section-link"
            >全部需求<ArrowRightOutlined aria-hidden="true"
          /></RouterLink>
        </div>
        <p class="panel-description requirements-description">
          继续推进手头的需求，按最近更新排序。
        </p>
        <HomeRequirementList
          v-if="overview.inProgress.items.length"
          :items="overview.inProgress.items"
          :today="overview.date"
        />
        <div v-else class="home-empty requirements-empty">
          <div>
            <strong>暂无进行中的需求</strong>
            <p>将需求状态设为“进行中”，在这里继续推进。</p>
          </div>
        </div>
        <p
          v-if="overview.inProgress.total > overview.inProgress.items.length"
          class="list-limit"
        >
          显示最近更新的 {{ overview.inProgress.items.length }} 项，<RouterLink
            to="/requirements"
            >前往需求列表查看其余需求</RouterLink
          >
        </p>
      </section>
    </div>
    <TaskFormDialog
      v-if="overview"
      v-model="creatingTask"
      :date="overview.date"
      :task="null"
      @saved="load"
    />
  </div>
</template>

<style src="../features/home/home-theme.css"></style>
<style scoped src="../features/home/home-page.css"></style>
