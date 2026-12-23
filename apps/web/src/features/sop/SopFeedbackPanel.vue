<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  Plus,
  Refresh,
  Filter,
  CopyDocument,
  ArrowLeft,
} from "@element-plus/icons-vue";
import { ElMessage, ElMessageBox } from "element-plus";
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
  defineProps<{
    workflowId?: string;
    runsError?: string;
    currentRunId?: number;
    workflowName?: string;
    runs?: SopRunSummary[];
  }>(),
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
const applied = ref<SopFeedbackList>(queryFilters());
const showFilters = ref(false);
const composing = ref(false);
const copying = ref(false);
const appliedCount = computed(
  () =>
    Object.entries(applied.value).filter(
      ([k, v]) => k !== "workflowId" && v != null && v !== "",
    ).length,
);
const pending = computed(() => {
  const query = queryFilters();
  return Object.keys({ ...query, ...applied.value }).some(
    (k) =>
      query[k as keyof SopFeedbackList] !==
      applied.value[k as keyof SopFeedbackList],
  );
});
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
function beginFeedback() {
  error.value = "";
  composing.value = true;
  const id = applied.value.runId ?? props.currentRunId;
  manual.value.runId =
    availableRuns.value.find((r) => r.id === id)?.id ??
    (availableRuns.value.length === 1 ? availableRuns.value[0].id : undefined);
}
async function requestClose(done: () => void) {
  if (saving.value || copying.value) return;
  if (
    composing.value &&
    (manual.value.reason.trim() || manual.value.context.trim())
  ) {
    try {
      await ElMessageBox.confirm(
        "尚未提交的原因和上下文将丢失。",
        "放弃这条反馈？",
        {
          confirmButtonText: "放弃反馈",
          cancelButtonText: "继续填写",
          type: "warning",
        },
      );
    } catch {
      return;
    }
  }
  if (!disposed) done();
}
function cancelFeedback() {
  void requestClose(() => {
    ++manualRequest;
    manual.value.runId = undefined;
    manual.value.nodeId = "";
    manual.value.reason = "";
    manual.value.context = "";
    manual.value.type = "prompt_change";
    error.value = "";
    composing.value = false;
  });
}
function resetFilters() {
  filters.value = {};
  void load();
}
function toggleFilters() {
  if (showFilters.value && pending.value) {
    const { workflowId, ...saved } = applied.value;
    filters.value = {
      ...saved,
      from: saved.from?.slice(0, 10),
      to: saved.to?.slice(0, 10),
    };
  }
  showFilters.value = !showFilters.value;
}
function inScope(run: Pick<SopRunSummary, "workflowId">) {
  return (
    !props.workflowId ||
    run.workflowId === props.workflowId ||
    (!run.workflowId && props.workflowId.startsWith("legacy-"))
  );
}
const availableRuns = computed(() => props.runs.filter(inScope));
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
    if (value.id !== id || !inScope(value))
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
async function load(reuse = false) {
  const request = ++feedbackRequest;
  loading.value = true;
  error.value = "";
  try {
    const query = reuse ? applied.value : queryFilters();
    if (query.from && query.to && query.from > query.to) {
      error.value = "开始日期不能晚于结束日期";
      return;
    }
    const value = await sopApi.feedback(query);
    if (!disposed && request === feedbackRequest) {
      data.value = value;
      applied.value = query;
      if (!reuse && window.matchMedia?.("(max-width: 540px)").matches)
        showFilters.value = false;
    }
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
      composing.value = false;
    }
    ElMessage.success(
      appliedCount.value
        ? "反馈已记录，当前列表仍按筛选条件显示"
        : "反馈已记录",
    );
    await load(true);
  } catch (cause) {
    if (currentRequest()) error.value = errorMessage(cause);
  } finally {
    if (currentRequest()) saving.value = false;
  }
}
async function exportEvidence() {
  if (copying.value || loading.value) return;
  copying.value = true;
  const id = props.workflowId;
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
    const value = await sopApi.exportFeedback(applied.value);
    if (disposed || id !== props.workflowId) return;
    await navigator.clipboard.writeText(value);
    ElMessage.success("反馈证据已复制");
  } catch (cause) {
    if (!disposed && id === props.workflowId) error.value = errorMessage(cause);
  } finally {
    copying.value = false;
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
        value.id === id &&
        inScope(value)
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
    applied.value = queryFilters();
    composing.value = showFilters.value = false;
    manual.value.reason = manual.value.context = "";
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
  requestClose,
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
  <section class="review-pane" aria-label="SOP 干预反馈">
    <div class="review-scroll" v-if="!composing">
      <div class="review-bar">
        <div class="review-name">
          <strong>{{ workflowName || "当前工作流" }}</strong><span
            >{{ data.items.length }} 条反馈 ·
            {{ affectedNodes.length }} 个节点</span
          >
        </div>
        <div class="review-actions">
          <el-button
            :icon="Refresh"
            aria-label="刷新反馈"
            title="刷新反馈"
            circle
            text
            :loading="loading"
            :disabled="copying"
            @click="load(true)"
          />
          <el-button
            type="primary"
            :icon="Plus"
            :disabled="!availableRuns.length || loading || copying"
            @click="beginFeedback"
            >新增反馈</el-button
          >
        </div>
      </div>
      <p v-if="runsError" role="alert" class="review-error">{{ runsError }}</p>
      <div class="review-bar review-toolbar">
        <div class="review-actions">
          <el-button
            :icon="Filter"
            :type="showFilters ? 'primary' : 'default'"
            plain
            :aria-expanded="showFilters"
            @click="toggleFilters"
            >筛选{{ appliedCount ? " · " + appliedCount : "" }}</el-button
          >
          <el-button
            v-if="appliedCount || showFilters"
            text
            :disabled="loading || copying"
            @click="resetFilters"
            >重置</el-button
          >
        </div>
        <el-button
          :icon="CopyDocument"
          text
          :loading="copying"
          :disabled="loading || !data.items.length"
          @click="exportEvidence"
          >复制证据</el-button
        >
      </div>
      <div v-if="showFilters" class="review-filter-box">
        <div class="review-fields">
          <label
            >运行<el-select
              v-model="filters.runId"
              aria-label="运行筛选"
              filterable
              clearable
              placeholder="全部运行"
              @change="filters.nodeId = undefined"
            >
              <el-option
                v-for="r in availableRuns"
                :key="r.id"
                :value="r.id"
                :label="'#' + r.id + ' ' + r.title"
              /> </el-select
          ></label>
          <label
            >节点<el-select
              v-model="filters.nodeId"
              filterable
              clearable
              placeholder="全部节点"
              aria-label="节点筛选"
              ><el-option
                v-for="n in filterNodes"
                :key="n.id"
                :value="n.id"
                :label="n.name" /></el-select
          ></label>
          <label
            >反馈类型<el-select
              v-model="filters.type"
              clearable
              placeholder="全部类型"
              aria-label="反馈类型筛选"
              ><el-option
                v-for="type in sopFeedbackTypes"
                :key="type"
                :value="type"
                :label="sopFeedbackTypeLabels[type]" /></el-select
          ></label>
          <label
            >发布版本<el-select
              v-model="filters.sopVersion"
              clearable
              placeholder="全部版本"
              aria-label="SOP 版本筛选"
              ><el-option
                v-for="v in versions"
                :key="v"
                :value="v"
                :label="'SOP v' + v" /></el-select
          ></label>
          <label
            >开始日期<el-date-picker
              v-model="filters.from"
              type="date"
              value-format="YYYY-MM-DD"
              placeholder="不限"
              aria-label="反馈开始日期"
          /></label>
          <label
            >结束日期<el-date-picker
              v-model="filters.to"
              type="date"
              value-format="YYYY-MM-DD"
              placeholder="不限"
              aria-label="反馈结束日期"
          /></label>
        </div>
        <div class="review-bar">
          <small>{{
            pending
              ? "条件尚未应用，复制仅包含当前列表"
              : "筛选仅在当前工作流内生效"
          }}</small>
          <el-button
            type="primary"
            :loading="loading"
            :disabled="copying"
            @click="load()"
            >应用筛选</el-button
          >
        </div>
      </div>
      <div v-if="error" class="review-error" role="alert">{{ error }}</div>
      <el-skeleton v-if="loading && !data.items.length" :rows="5" animated />
      <el-empty
        v-else-if="!data.items.length && !error"
        :description="
          !availableRuns.length
            ? '先运行一次工作流，再记录反馈'
            : appliedCount
              ? '没有符合条件的反馈'
              : '暂时没有干预反馈'
        "
        :image-size="64"
      />
      <template v-else-if="data.items.length">
        <details class="review-stats" aria-label="受影响节点统计">
          <summary>反馈分布 · {{ affectedNodes.length }} 个节点</summary>
          <div class="review-tags">
            <template v-for="type in sopFeedbackTypes" :key="type"
              ><span v-if="data.counts[type]"
                >{{ sopFeedbackTypeLabels[type] }}：{{
                  data.counts[type]
                }}</span
              ></template
            >
          </div>
          <div class="review-tags">
            <span v-for="node in affectedNodes" :key="node.id"
              >{{ node.name }}：{{ node.count }}</span
            >
          </div>
        </details>
        <ol class="review-list sop-feedback-list" :aria-busy="loading">
          <li v-for="item in data.items" :key="item.id">
            <div class="review-event">
              <span class="review-flag">{{
                sopFeedbackTypeLabels[item.type]
              }}</span><strong>{{ item.nodeName ?? item.nodeId }}</strong
              ><time>{{ formatSopDate(item.createdAt) }}</time>
            </div>
            <p class="review-reason">{{ item.reason }}</p>
            <details class="review-evidence">
              <summary>
                上下文{{ item.sourceEventType ? "与来源" : "" }}
              </summary>
              <pre>{{ item.context }}</pre>
              <small v-if="item.sourceEventType"
                >来源事件：{{ item.sourceEventType }} ·
                {{ item.sourceEventReason
                }}<template v-if="item.sourceEventCreatedAt">
                  · {{ formatSopDate(item.sourceEventCreatedAt) }}</template
                ></small
              >
            </details>
            <div class="review-event-footer">
              <span>SOP v{{ item.sopVersion }}</span
              ><button
                class="review-link"
                type="button"
                :aria-label="'查看运行 #' + item.runId"
                @click="emit('open-run', item.runId)"
              >
                查看运行 #{{ item.runId }}
              </button>
            </div>
          </li>
        </ol>
      </template>
    </div>
    <div v-else class="review-scroll" aria-label="手动记录反馈">
      <div class="review-actions">
        <el-button
          text
          circle
          :icon="ArrowLeft"
          aria-label="返回反馈列表"
          :disabled="saving"
          @click="cancelFeedback"
        />
        <h3>新增反馈</h3>
      </div>
      <p class="review-help">
        重复执行、提示词调整和 Skill
        调整由使用者手动记录。节点来自所选运行的发布版本。
      </p>
      <el-form
        label-position="top"
        :disabled="saving"
        @submit.prevent="submitManual"
      >
        <el-form-item label="关联运行" required
          ><el-select
            v-model="manual.runId"
            filterable
            placeholder="按名称或编号查找运行"
            aria-label="反馈关联运行"
            ><el-option
              v-for="r in availableRuns"
              :key="r.id"
              :value="r.id"
              :label="'#' + r.id + ' ' + r.title" /></el-select
        ></el-form-item>
        <el-form-item label="关联节点" required
          ><el-select
            v-model="manual.nodeId"
            :loading="nodeLoading"
            :disabled="!manualNodes.length"
            placeholder="请先选择运行"
            aria-label="反馈关联节点"
            filterable
            ><el-option
              v-for="n in manualNodes"
              :key="n.id"
              :value="n.id"
              :label="n.name" /></el-select
        ></el-form-item>
        <el-form-item label="反馈类型" required
          ><el-select v-model="manual.type" aria-label="手动反馈类型"
            ><el-option
              v-for="type in manualTypes"
              :key="type"
              :value="type"
              :label="sopFeedbackTypeLabels[type]" /></el-select
        ></el-form-item>
        <el-form-item label="原因" required
          ><el-input
            v-model="manual.reason"
            type="textarea"
            :rows="2"
            maxlength="5000"
            placeholder="为什么需要干预？"
            aria-label="反馈原因"
        /></el-form-item>
        <el-form-item label="上下文" required
          ><el-input
            v-model="manual.context"
            type="textarea"
            :rows="4"
            maxlength="20000"
            placeholder="具体场景、证据或希望如何调整"
            aria-label="反馈上下文"
        /></el-form-item>
      </el-form>
    </div>
    <footer v-if="composing" class="review-bar review-footer">
      <small role="alert" class="review-error" v-if="error">{{
        error
      }}</small><span v-else />
      <div class="review-actions">
        <el-button :disabled="saving" @click="cancelFeedback">取消</el-button
        ><el-button
          type="primary"
          :loading="saving"
          :disabled="
            nodeLoading ||
            !manual.runId ||
            !manual.nodeId ||
            !manual.reason.trim() ||
            !manual.context.trim()
          "
          @click="submitManual"
          >记录反馈</el-button
        >
      </div>
    </footer>
  </section>
</template>
