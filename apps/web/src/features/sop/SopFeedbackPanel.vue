<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import {
  sopFeedbackTypeLabels,
  sopFeedbackTypes,
  type SopFeedbackCreate,
  type SopFeedbackList,
  type SopFeedbackType,
  type SopRunSummary,
  type SopRun,
} from "@superpm/shared";
import { sopApi, type SopFeedbackResponse } from "../../api/sop";
import { errorMessage } from "../../api/client";
import { formatSopDate } from "./model";

const props = withDefaults(
  defineProps<{ workflowId?: string; runs?: SopRunSummary[] }>(),
  {
    runs: () => [],
  },
);
const emit = defineEmits<{ "open-run": [runId: number] }>();
const manualTypes: SopFeedbackType[] = [
  "prompt_change",
  "skill_change",
  "repeat",
];
const data = ref<SopFeedbackResponse>({ items: [], counts: {} });
const loading = ref(false);
const saving = ref(false);
const error = ref("");
let feedbackRequest = 0;
let manualRequest = 0;
let filterRequest = 0;
let saveRequest = 0;
let disposed = false;
const snapshots = ref<Record<number, SopRun>>({});
const nodeLoading = ref(false);
const filters = ref<SopFeedbackList>({});
const manual = ref<{
  runId: number | undefined;
  nodeId: SopFeedbackCreate["nodeId"];
  type: SopFeedbackType;
  reason: string;
  context: string;
}>({
  runId: undefined,
  nodeId: "",
  type: "prompt_change",
  reason: "",
  context: "",
});
const availableRuns = computed(() =>
  props.runs.filter(
    (run) => !props.workflowId || run.workflowId === props.workflowId,
  ),
);
const versions = computed(() =>
  [...new Set(availableRuns.value.map((run) => run.sopVersion))].sort(
    (a, b) => b - a,
  ),
);
const affectedNodes = computed(() => {
  const counts = new Map<string, { id: string; name: string; count: number }>();
  for (const item of data.value.items) {
    const existing = counts.get(item.nodeId);
    if (existing) existing.count++;
    else
      counts.set(item.nodeId, {
        id: item.nodeId,
        name: item.nodeName ?? item.nodeId,
        count: 1,
      });
  }
  return [...counts.values()];
});
const selectedRun = computed(() =>
  props.runs.find((run) => run.id === manual.value.runId),
);
const manualNodes = computed(
  () =>
    (manual.value.runId
      ? snapshots.value[manual.value.runId]?.definition.nodes
      : []
    )?.map(({ id, name }) => ({ id, name })) ?? [],
);
const filterNodes = computed(() => {
  const snapshot = filters.value.runId
    ? snapshots.value[filters.value.runId]
    : undefined;
  return snapshot
    ? snapshot.definition.nodes.map(({ id, name }) => ({ id, name }))
    : affectedNodes.value;
});
async function loadManualNodes(id?: number) {
  const request = ++manualRequest;
  manual.value.nodeId = "";
  nodeLoading.value = Boolean(id);
  if (!id) return;
  try {
    const value = snapshots.value[id] ?? (await sopApi.getRun(id));
    if (disposed || request !== manualRequest || manual.value.runId !== id)
      return;
    if (
      value.id !== id ||
      (props.workflowId && value.workflowId !== props.workflowId)
    )
      throw new Error("运行不属于当前工作流");
    snapshots.value[id] = value;
    manual.value.nodeId = value.definition.nodes[0]?.id ?? "";
  } catch (cause) {
    if (!disposed && request === manualRequest)
      error.value = errorMessage(cause);
  } finally {
    if (!disposed && request === manualRequest) nodeLoading.value = false;
  }
}
function queryFilters(): SopFeedbackList {
  const result = Object.fromEntries(
    Object.entries(filters.value).filter(
      ([, value]) => value != null && value !== "",
    ),
  ) as SopFeedbackList;
  if (props.workflowId) result.workflowId = props.workflowId;
  if (result.from && /^\d{4}-\d{2}-\d{2}$/.test(result.from))
    result.from += "T00:00:00.000Z";
  if (result.to && /^\d{4}-\d{2}-\d{2}$/.test(result.to))
    result.to += "T23:59:59.999Z";
  return result;
}
async function load() {
  const request = ++feedbackRequest;
  loading.value = true;
  error.value = "";
  try {
    const value = await sopApi.feedback(queryFilters());
    if (!disposed && request === feedbackRequest) data.value = value;
  } catch (cause) {
    if (request === feedbackRequest) error.value = errorMessage(cause);
  } finally {
    if (request === feedbackRequest) loading.value = false;
  }
}
async function submitManual() {
  if (disposed || saving.value) return;
  error.value = "";
  if (!manual.value.runId) {
    error.value = "请选择关联的运行记录";
    return;
  }
  if (!manualNodes.value.some((node) => node.id === manual.value.nodeId)) {
    error.value = "请选择运行快照中的关联节点";
    return;
  }
  const reason = manual.value.reason.trim();
  const context = manual.value.context.trim();
  if (!reason || !context) {
    error.value = "原因和上下文均为必填项";
    return;
  }
  const payload: SopFeedbackCreate = {
    nodeId: manual.value.nodeId,
    type: manual.value.type,
    reason,
    context,
  };
  const request = ++saveRequest;
  const workflowId = props.workflowId;
  const submitted = JSON.stringify(manual.value);
  const currentRequest = () =>
    !disposed && request === saveRequest && workflowId === props.workflowId;
  saving.value = true;
  try {
    await sopApi.createFeedback(manual.value.runId, payload);
    if (!currentRequest()) return;
    if (JSON.stringify(manual.value) === submitted) {
      manual.value.reason = "";
      manual.value.context = "";
    }
    ElMessage.success("反馈已记录");
    await load();
  } catch (cause) {
    if (currentRequest()) error.value = errorMessage(cause);
  } finally {
    if (currentRequest()) saving.value = false;
  }
}
async function exportEvidence() {
  error.value = "";
  try {
    if (
      typeof navigator === "undefined" ||
      typeof navigator.clipboard?.writeText !== "function"
    ) {
      error.value =
        "当前环境无法访问剪贴板，请在支持剪贴板的浏览器中打开后重试。";
      return;
    }
    const value = await sopApi.exportFeedback(queryFilters());
    await navigator.clipboard.writeText(value);
    ElMessage.success("反馈证据已复制");
  } catch (cause) {
    error.value = errorMessage(cause);
  }
}
onMounted(() => void load());
watch(
  () => manual.value.runId,
  (id) => {
    void loadManualNodes(id);
  },
);
watch(
  () => filters.value.runId,
  async (id) => {
    const request = ++filterRequest;
    if (!id || snapshots.value[id]) return;
    try {
      const value = await sopApi.getRun(id);
      if (
        !disposed &&
        request === filterRequest &&
        (!props.workflowId || value.workflowId === props.workflowId)
      )
        snapshots.value[id] = value;
    } catch (cause) {
      if (!disposed && request === filterRequest)
        error.value = errorMessage(cause);
    }
  },
);
watch(
  () => props.workflowId,
  () => {
    ++feedbackRequest;
    ++manualRequest;
    ++filterRequest;
    ++saveRequest;
    saving.value = false;
    manual.value.runId = undefined;
    manual.value.nodeId = "";
    filters.value = {};
    snapshots.value = {};
    data.value = { items: [], counts: {} };
    void load();
  },
);
onBeforeUnmount(() => {
  disposed = true;
  ++feedbackRequest;
  ++manualRequest;
  ++filterRequest;
  ++saveRequest;
});
defineExpose({
  data,
  loading,
  saving,
  error,
  filters,
  manual,
  versions,
  affectedNodes,
  manualNodes,
  load,
  submitManual,
  exportEvidence,
});
</script>
<template>
  <section class="sop-panel sop-feedback-panel" aria-label="SOP 干预反馈">
    <div class="sop-section-heading">
      <div>
        <h2>干预反馈与复盘</h2>
        <p class="sop-muted">
          记录执行中需要重复、退回、补充上下文或调整提示词/Skill
          的情况，作为后续优化证据。
        </p>
      </div>
      <div class="sop-actions">
        <el-button :loading="loading" @click="load">刷新</el-button
        ><el-button :disabled="loading" @click="exportEvidence"
          >复制证据</el-button
        >
      </div>
    </div>
    <p class="sop-muted">
      以下筛选在当前工作流内生效；节点名称来自关联运行的发布快照。
    </p>
    <section class="sop-feedback-form" aria-label="手动记录反馈">
      <h3>补充复盘反馈</h3>
      <p class="sop-muted">
        重复执行、提示词调整和 Skill 调整由使用者手动记录。
      </p>
      <div class="sop-feedback-form-grid">
        <el-select
          v-model="manual.runId"
          placeholder="关联运行"
          aria-label="反馈关联运行"
          clearable
          ><el-option
            v-for="run in availableRuns"
            :key="run.id"
            :value="run.id"
            :label="`#${run.id} ${run.title}`"
        /></el-select>
        <el-select
          v-model="manual.type"
          placeholder="反馈类型"
          aria-label="手动反馈类型"
          ><el-option
            v-for="type in manualTypes"
            :key="type"
            :value="type"
            :label="sopFeedbackTypeLabels[type]"
        /></el-select>
        <el-select
          v-model="manual.nodeId"
          :loading="nodeLoading"
          :disabled="!manualNodes.length"
          placeholder="关联节点"
          aria-label="反馈关联节点"
          ><el-option
            v-for="node in manualNodes"
            :key="node.id"
            :value="node.id"
            :label="node.name"
        /></el-select>
      </div>
      <div class="sop-feedback-form-grid">
        <el-input
          v-model="manual.reason"
          aria-label="反馈原因"
          maxlength="5000"
          placeholder="必填：为什么发生了这次干预"
        /><el-input
          v-model="manual.context"
          aria-label="反馈上下文"
          type="textarea"
          :rows="2"
          maxlength="20000"
          placeholder="必填：发生场景、证据或期望调整"
        />
      </div>
      <el-button
        type="primary"
        :loading="saving"
        :disabled="saving"
        @click="submitManual"
        >记录反馈</el-button
      >
    </section>
    <div class="sop-feedback-filters">
      <el-select
        v-model="filters.type"
        clearable
        placeholder="反馈类型"
        aria-label="反馈类型筛选"
        ><el-option
          v-for="type in sopFeedbackTypes"
          :key="type"
          :value="type"
          :label="sopFeedbackTypeLabels[type]"
      /></el-select>
      <el-input
        v-model.number="filters.runId"
        aria-label="运行筛选"
        placeholder="运行 ID"
        clearable
      />
      <el-select
        v-model="filters.nodeId"
        clearable
        placeholder="节点"
        aria-label="节点筛选"
        ><el-option
          v-for="node in filterNodes"
          :key="node.id"
          :value="node.id"
          :label="node.name"
      /></el-select>
      <el-select
        v-model="filters.sopVersion"
        clearable
        placeholder="SOP 版本"
        aria-label="SOP 版本筛选"
        ><el-option
          v-for="version in versions"
          :key="version"
          :value="version"
          :label="`SOP v${version}`"
      /></el-select>
      <el-date-picker
        v-model="filters.from"
        type="date"
        value-format="YYYY-MM-DD"
        placeholder="开始日期"
        aria-label="反馈开始日期"
      />
      <el-date-picker
        v-model="filters.to"
        type="date"
        value-format="YYYY-MM-DD"
        placeholder="结束日期"
        aria-label="反馈结束日期"
      />
      <el-button :loading="loading" @click="load">应用筛选</el-button>
    </div>
    <div v-if="error" class="sop-error" role="alert">{{ error }}</div>
    <div class="sop-feedback-counts">
      <el-tag v-for="type in sopFeedbackTypes" :key="type" effect="plain"
        >{{ sopFeedbackTypeLabels[type] }}：{{ data.counts[type] ?? 0 }}</el-tag
      >
    </div>
    <div
      v-if="affectedNodes.length"
      class="sop-feedback-counts"
      aria-label="受影响节点统计"
    >
      <span class="sop-muted">受影响节点：</span
      ><el-tag v-for="node in affectedNodes" :key="node.id" effect="plain"
        >{{ node.name }}：{{ node.count }}</el-tag
      >
    </div>
    <el-empty
      v-if="!loading && !data.items.length"
      description="暂时没有干预反馈"
      :image-size="64"
    />
    <ol v-else class="sop-feedback-list">
      <li v-for="item in data.items" :key="item.id">
        <div>
          <strong>{{ sopFeedbackTypeLabels[item.type] }}</strong
          ><span class="sop-muted">
            ·
            <button
              type="button"
              class="sop-text-button"
              :aria-label="`查看运行 #${item.runId}`"
              @click="emit('open-run', item.runId)"
            >
              查看运行 #{{ item.runId }}
            </button>
            · SOP v{{ item.sopVersion }} · {{ item.nodeName ?? item.nodeId }} ·
            {{ formatSopDate(item.createdAt) }}</span
          >
        </div>
        <p>{{ item.reason }}</p>
        <pre>{{ item.context }}</pre>
        <small v-if="item.sourceEventType" class="sop-muted"
          >来源事件：{{ item.sourceEventType }} · {{ item.sourceEventReason
          }}<template v-if="item.sourceEventCreatedAt">
            · {{ formatSopDate(item.sourceEventCreatedAt) }}</template
          ></small
        >
      </li>
    </ol>
  </section>
</template>
