<script setup lang="ts">
import { onActivated, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { SopRunSummary } from "@superpm/shared";
import { sopApi } from "../../api/sop";
import { errorMessage } from "../../api/client";
import { authStore } from "../../stores/auth";
import { formatSopDate, runStatusLabels } from "./model";

const props = defineProps<{ requirementId: number }>();
const router = useRouter();
const runs = ref<SopRunSummary[]>([]);
const loading = ref(false);
const error = ref("");
let requestId = 0;
let disposed = false;
let firstActivation = true;

async function load() {
  const request = ++requestId;
  const requirementId = props.requirementId;
  const userId = authStore.user?.id;
  runs.value = [];
  error.value = "";
  if (!Number.isSafeInteger(requirementId) || requirementId <= 0) {
    error.value = "需求 ID 无效，无法读取关联 SOP 运行。";
    return;
  }
  if (userId == null) {
    error.value = "请先登录后查看关联 SOP 运行。";
    return;
  }
  loading.value = true;
  try {
    const result = await sopApi.listRunsForRequirement(requirementId);
    if (
      disposed ||
      request !== requestId ||
      requirementId !== props.requirementId ||
      userId !== authStore.user?.id
    )
      return;
    runs.value = result.runs;
  } catch (cause) {
    if (
      !disposed &&
      request === requestId &&
      requirementId === props.requirementId &&
      userId === authStore.user?.id
    )
      error.value = errorMessage(cause);
  } finally {
    if (request === requestId) loading.value = false;
  }
}

function openRun(id: number) {
  void router.push(`/sop?run=${id}`);
}

watch(
  [() => props.requirementId, () => authStore.user?.id],
  () => {
    ++requestId;
    runs.value = [];
    error.value = "";
    loading.value = false;
    if (authStore.user) void load();
  },
  { flush: "sync" },
);

onMounted(() => void load());
onActivated(() => {
  if (firstActivation) {
    firstActivation = false;
    return;
  }
  void load();
});
onBeforeUnmount(() => {
  disposed = true;
  ++requestId;
});
</script>

<template>
  <section
    class="related-block sop-requirement-runs"
    aria-label="关联 SOP 运行"
  >
    <div class="sop-requirement-runs-heading">
      <h2>关联 SOP 运行</h2>
      <el-button
        text
        :disabled="loading"
        :loading="loading"
        aria-label="刷新关联 SOP 运行"
        @click="load"
        >刷新</el-button
      >
    </div>
    <p class="sop-requirement-runs-note">
      仅显示当前账号自己创建并关联到此需求的运行；项目成员不会因此获得运行或产物访问权。
    </p>
    <div v-if="error" class="sop-requirement-runs-error" role="alert">
      <p>{{ error }}</p>
      <el-button :disabled="loading" @click="load">重试加载</el-button>
    </div>
    <ul v-else-if="runs.length" class="related-list sop-requirement-runs-list">
      <li v-for="run in runs" :key="run.id" class="related-row">
        <el-tag size="small" effect="plain">运行 #{{ run.id }}</el-tag>
        <a
          class="link-button"
          :href="`/sop?run=${run.id}`"
          @click.prevent="openRun(run.id)"
        >
          {{ run.title }}
        </a>
        <span class="sop-requirement-run-meta">
          {{ runStatusLabels[run.status] }} · {{ formatSopDate(run.updatedAt) }}
        </span>
      </li>
    </ul>
    <p v-else class="sop-requirement-runs-empty">暂无关联的个人 SOP 运行。</p>
  </section>
</template>

<style scoped>
.sop-requirement-runs {
  min-width: 0;
}
.sop-requirement-runs-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sop-requirement-runs-note,
.sop-requirement-run-meta,
.sop-requirement-runs-empty {
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.sop-requirement-runs-note,
.sop-requirement-runs-empty,
.sop-requirement-runs-error p {
  margin: 0;
}
.sop-requirement-runs-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.sop-requirement-runs-list .related-row {
  flex-wrap: wrap;
}
.sop-requirement-runs-list .link-button {
  min-width: 0;
  overflow-wrap: anywhere;
}
.sop-requirement-run-meta {
  flex: 1 0 100%;
  padding-left: 2px;
}
.sop-requirement-runs-error {
  display: grid;
  gap: 8px;
}
</style>
