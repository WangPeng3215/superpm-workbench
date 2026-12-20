<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import SopWorkflowCanvas from "./SopWorkflowCanvas.vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  sopStepStatusLabels,
  type SopNode,
  type SopRun,
  type SopRequirementSyncPreview,
} from "@superpm/shared";
import { sopApi, type SopHarnessBindingSummary } from "../../api/sop";
import { ApiError, errorMessage } from "../../api/client";
import { authStore } from "../../stores/auth";
import { renderTodoMarkdown } from "../personal-lists/renderTodoMarkdown";
import { executionPrompt, formatSopDate, runStatusLabels } from "./model";
import "./sop-capabilities.css";

const props = defineProps<{ run: SopRun; focused?: boolean }>();
const emit = defineEmits<{
  refresh: [];
  records: [];
  updated: [run: SopRun];
  "toggle-focus": [];
  "exit-focus": [];
}>();
const panel = ref<HTMLElement>();
const expanded = ref(true);
const reviewing = ref(false);
const initialNode = () =>
  props.run.currentNodeId ??
  [...props.run.steps].reverse().find((s) => s.status === "approved")?.nodeId ??
  props.run.definition.nodes.at(-1)!.id;
const router = useRouter();
const selectedNodeId = ref<SopNode["id"]>(initialNode());
const selectedRevision = ref(0);
const copying = ref(false);
const error = ref("");
const syncDialogOpen = ref(false);
const syncBindings = ref<SopHarnessBindingSummary[]>([]);
const syncBindingId = ref<number>();
const syncContent = ref("");
const syncPreview = ref<SopRequirementSyncPreview | null>(null);
const syncError = ref("");
const syncSuccess = ref("");
const syncBindingsLoading = ref(false);
const syncPreviewing = ref(false);
const syncConfirming = ref(false);
const currentTime = ref(Date.now());
const eligibleSyncBindings = computed(() =>
  syncBindings.value.filter(
    (binding) =>
      !binding.revokedAt &&
      new Date(binding.expiresAt).getTime() > currentTime.value &&
      binding.permissions?.memorySync === true,
  ),
);
const syncEligible = computed(() =>
  Boolean(
    props.run.requirement &&
    selectedRevision.value === 0 &&
    selectedStep.value?.status === "approved" &&
    selectedStep.value.acceptedRevision !== null &&
    selectedStep.value.revision === selectedStep.value.acceptedRevision &&
    submission.value?.status === "review" &&
    submission.value?.revision === selectedStep.value.acceptedRevision &&
    submission.value.content.trim(),
  ),
);
const previewExpired = computed(() =>
  Boolean(
    syncPreview.value &&
    new Date(syncPreview.value.expiresAt).getTime() <= currentTime.value,
  ),
);
let bindingRequest = 0;
let previewRequest = 0;
let syncContext = 0;
let disposed = false;
let expiryTimer: ReturnType<typeof setInterval> | undefined;
const currentNode = computed(() =>
  props.run.definition.nodes.find(
    (node) => node.id === props.run.currentNodeId,
  ),
);
const selectedNode = computed(() =>
  props.run.definition.nodes.find((node) => node.id === selectedNodeId.value)!,
);
const selectedStep = computed(() =>
  props.run.steps.find((step) => step.nodeId === selectedNodeId.value),
);
const submissions = computed(() =>
  [...(selectedStep.value?.submissions ?? [])].sort(
    (a, b) => b.revision - a.revision,
  ),
);
const submission = computed(() =>
  selectedRevision.value
    ? submissions.value.find((item) => item.revision === selectedRevision.value)
    : submissions.value[0],
);
const artifactHtml = computed(() =>
  renderTodoMarkdown(submission.value?.content ?? ""),
);
const pinnedSkills = computed(() =>
  props.run.skills.filter((skill) =>
    selectedNode.value.skillIds.includes(skill.id),
  ),
);
const pinnedMcps = computed(() =>
  (props.run.mcps ?? []).filter((mcp) =>
    (selectedNode.value.mcpIds ?? []).includes(mcp.id),
  ),
);
const selectedChecks = computed(() =>
  [...(props.run.capabilityChecks ?? [])]
    .filter((check) => check.nodeId === selectedNodeId.value)
    .reverse(),
);
const requiresCheck = computed(
  () =>
    pinnedMcps.value.length > 0 ||
    pinnedSkills.value.some((skill) => skill.origin === "local_directory"),
);
const isCurrent = computed(
  () => selectedNodeId.value === props.run.currentNodeId,
);
const canContinue = computed(
  () => props.run.status === "active" || props.run.status === "paused",
);
const modeGuidance = computed(() => {
  const mode = selectedNode.value.executionMode ?? "ai_review";
  if (mode === "human")
    return "人工执行：等待用户提供实际结果，Harness 保留结果来源；提交后等待用户明确确认，可在此确认最新产物。";
  if (mode === "ai_auto")
    return "AI 自动执行：Harness 按已发布配置完成自评后提交并确认，自动推进。";
  return "AI 执行后人工确认：提交后等待用户明确确认，Harness 记录确认原因，可在此确认最新产物。";
});
const progress = computed(
  () =>
    props.run.steps.filter(
      (step) => step.status === "approved" || step.status === "skipped",
    ).length,
);
const canApprove = computed(
  () =>
    props.run.status === "active" &&
    isCurrent.value &&
    selectedRevision.value === 0 &&
    selectedStep.value?.status === "review" &&
    submission.value?.revision === selectedStep.value.revision,
);
const canReturn = computed(
  () =>
    selectedRevision.value === 0 &&
    ((props.run.status === "active" &&
      isCurrent.value &&
      selectedStep.value?.status === "review") ||
      (["active", "completed"].includes(props.run.status) &&
        selectedStep.value?.status === "approved")),
);
async function review(action: "approve" | "return") {
  if (
    reviewing.value ||
    !(action === "approve" ? canApprove.value : canReturn.value)
  )
    return;
  const { id, version } = props.run;
  const node = selectedNode.value;
  const revision = selectedStep.value!.revision;
  reviewing.value = true;
  error.value = "";
  try {
    let reason = "";
    if (action === "approve") {
      await ElMessageBox.confirm(
        "确认「" +
          node.name +
          "」的产物 r" +
          revision +
          " 后，工作流将按连线继续或结束。",
        "确认节点产物",
        { confirmButtonText: "确认通过", cancelButtonText: "取消" },
      );
    } else {
      const result = await ElMessageBox.prompt(
        "将从「" +
          node.name +
          "」重新执行。该节点及其后所有步骤的确认状态会重置，历史产物会保留。",
        "退回修改",
        {
          confirmButtonText: "确认退回",
          cancelButtonText: "取消",
          inputType: "textarea",
          inputPlaceholder: "填写退回原因",
          inputValidator: (v: string) =>
            (!!v?.trim() && v.trim().length <= 5000) ||
            "请填写 1 至 5000 字的原因",
        },
      );
      reason = result.value.trim();
    }
    if (disposed) return;
    if (
      props.run.id !== id ||
      props.run.version !== version ||
      selectedNodeId.value !== node.id
    ) {
      ElMessage.warning("运行已更新，请核对节点后重新操作");
      return;
    }
    const result =
      action === "approve"
        ? await sopApi.approveRun(id, version, revision)
        : await sopApi.returnRun(id, version, node.id, reason);
    if (disposed) return;
    emit("updated", result);
    ElMessage.success(action === "approve" ? "产物已确认" : "已退回修改");
  } catch (cause) {
    if (!disposed && cause !== "cancel" && cause !== "close") {
      error.value = errorMessage(cause);
      panel.value?.scrollTo({ top: 0 });
    }
  } finally {
    reviewing.value = false;
  }
}
function navigateToRequirement() {
  const id = props.run.requirement?.id;
  if (id) void router.push(`/requirements/${id}`);
}
function clearSyncPreview() {
  syncContext++;
  syncPreview.value = null;
  syncError.value = "";
}
async function loadSyncBindings() {
  const request = ++bindingRequest;
  const runId = props.run.id;
  const requirementId = props.run.requirement?.id;
  const userId = authStore.user?.id;
  if (!requirementId || userId == null) {
    syncBindings.value = [];
    return;
  }
  syncBindingsLoading.value = true;
  try {
    const result = await sopApi.harnessBindings();
    if (
      disposed ||
      request !== bindingRequest ||
      runId !== props.run.id ||
      requirementId !== props.run.requirement?.id ||
      userId !== authStore.user?.id
    )
      return;
    currentTime.value = Date.now();
    syncBindings.value = result.bindings;
    syncError.value = "";
  } catch (cause) {
    if (
      !disposed &&
      request === bindingRequest &&
      runId === props.run.id &&
      requirementId === props.run.requirement?.id &&
      userId === authStore.user?.id
    )
      syncError.value = errorMessage(cause);
  } finally {
    if (request === bindingRequest) syncBindingsLoading.value = false;
  }
}
function openMemorySync() {
  if (!syncEligible.value || syncConfirming.value) return;
  syncSuccess.value = "";
  syncError.value = "";
  syncBindingId.value = undefined;
  syncContent.value = submission.value?.content ?? "";
  clearSyncPreview();
  syncDialogOpen.value = true;
  if (!syncBindings.value.length) void loadSyncBindings();
}
async function previewMemorySync() {
  const run = props.run;
  const nodeId = selectedNodeId.value;
  const revision = selectedStep.value?.acceptedRevision;
  const bindingId = syncBindingId.value;
  const requirementId = run.requirement?.id;
  const content = syncContent.value;
  if (
    syncPreviewing.value ||
    syncConfirming.value ||
    !syncEligible.value ||
    !bindingId ||
    !requirementId ||
    revision == null ||
    !content.trim() ||
    !eligibleSyncBindings.value.some((binding) => binding.id === bindingId)
  )
    return;
  clearSyncPreview();
  const request = ++previewRequest;
  const context = syncContext;
  syncPreviewing.value = true;
  syncError.value = "";
  try {
    const preview = await sopApi.previewRequirementSync(run.id, {
      bindingId,
      requirementId,
      nodeId,
      revision,
      content,
      idempotencyKey: crypto.randomUUID(),
    });
    if (
      disposed ||
      request !== previewRequest ||
      context !== syncContext ||
      run.id !== props.run.id ||
      requirementId !== props.run.requirement?.id ||
      bindingId !== syncBindingId.value ||
      content !== syncContent.value ||
      nodeId !== selectedNodeId.value ||
      revision !== selectedStep.value?.acceptedRevision
    )
      return;
    if (
      preview.runId !== run.id ||
      preview.requirementId !== requirementId ||
      preview.target.id !== requirementId ||
      preview.bindingId !== bindingId ||
      preview.nodeId !== nodeId ||
      preview.revision !== revision
    ) {
      syncError.value = "服务器预览与当前运行不一致，请重新预览。";
      return;
    }
    syncPreview.value = preview;
    currentTime.value = Date.now();
  } catch (cause) {
    if (!disposed && request === previewRequest && context === syncContext)
      syncError.value = errorMessage(cause);
  } finally {
    if (request === previewRequest) syncPreviewing.value = false;
  }
}
async function confirmMemorySync() {
  const preview = syncPreview.value;
  currentTime.value = Date.now();
  if (
    syncConfirming.value ||
    syncPreviewing.value ||
    !preview ||
    previewExpired.value
  ) {
    if (preview && previewExpired.value)
      syncError.value = "预览已过期；请重新读取并生成新的预览。";
    return;
  }
  const context = syncContext;
  syncConfirming.value = true;
  syncError.value = "";
  try {
    const result = await sopApi.confirmRequirementSync(props.run.id, {
      operationId: preview.operationId,
    });
    if (disposed || context !== syncContext || syncPreview.value !== preview)
      return;
    syncSuccess.value = result.created
      ? `需求记忆已初始化并追加，版本 ${result.version}。`
      : `结论已追加到需求记忆，版本 ${result.version}。`;
    syncDialogOpen.value = false;
    emit("refresh");
  } catch (cause) {
    if (disposed || context !== syncContext || syncPreview.value !== preview)
      return;
    if (
      !(cause instanceof ApiError) ||
      cause.status === 0 ||
      cause.status >= 500
    ) {
      syncError.value =
        "未收到确认结果。请用当前预览重试，系统会核对是否已经写入。";
      return;
    }
    clearSyncPreview();
    syncError.value =
      cause.status === 409
        ? `${errorMessage(cause)} 请重新预览并再次确认。`
        : errorMessage(cause);
  } finally {
    syncConfirming.value = false;
  }
}
const deciding = ref(false);
async function decideSession(approve: boolean) {
  const { id, version, takeover } = props.run;
  if (!takeover || deciding.value) return;
  deciding.value = true;
  error.value = "";
  try {
    if (approve)
      await ElMessageBox.confirm(
        "允许" +
          takeover.label +
          "接管运行 #" +
          id +
          "？确认后原会话将无法继续提交。",
        "确认接管",
        {
          type: "warning",
          confirmButtonText: "允许接管",
          cancelButtonText: "取消",
        },
      );
    if (disposed || props.run.id !== id) return;
    const updated = await sopApi.decideSession(
      id,
      version,
      takeover.requestId,
      approve,
    );
    if (!disposed && props.run.id === id) emit("updated", updated);
  } catch (cause) {
    if (
      !disposed &&
      props.run.id === id &&
      cause !== "close" &&
      cause !== "cancel"
    )
      error.value = errorMessage(cause);
  } finally {
    deciding.value = false;
  }
}
const eventLabel: Record<string, string> = {
  session_transfer: "会话接管",
  started: "开始运行",
  branch: "条件分支",
  input_added: "补充资料",
  input: "补充资料",
  submitted: "提交产物",
  approved: "确认通过",
  returned: "退回修改",
  skipped: "Harness 跳过节点",
  paused: "Harness 暂停运行",
  pause: "Harness 暂停运行",
  resumed: "Harness 恢复运行",
  resume: "Harness 恢复运行",
  cancelled: "Harness 取消运行",
  cancel: "Harness 取消运行",
  completed: "完成运行",
  executor_granted: "授权执行",
  executor_revoked: "撤销执行授权",
  capabilities_checked: "Harness 检查能力",
  capability_checked: "Harness 检查能力",
};

watch(
  () => props.run.id,
  () => {
    error.value = "";
  },
);
watch(
  [
    () => props.run.id,
    () => props.run.requirement?.id,
    () => authStore.user?.id,
  ],
  () => {
    ++bindingRequest;
    syncBindings.value = [];
    syncBindingsLoading.value = false;
    if (props.run.requirement && authStore.user) void loadSyncBindings();
  },
  { immediate: true, flush: "sync" },
);
watch(
  [
    () => props.run.id,
    () => props.run.requirement?.id,
    () => authStore.user?.id,
    selectedNodeId,
    selectedRevision,
    () => selectedStep.value?.acceptedRevision,
    () => submission.value?.content,
    syncEligible,
  ],
  () => {
    syncDialogOpen.value = false;
    syncSuccess.value = "";
  },
  { flush: "sync" },
);
watch(
  syncDialogOpen,
  (open) => {
    if (open) return;
    ++previewRequest;
    syncPreviewing.value = false;
    syncBindingId.value = undefined;
    syncContent.value = "";
    clearSyncPreview();
  },
  { flush: "sync" },
);
watch([syncBindingId, syncContent], clearSyncPreview, { flush: "sync" });
watch(
  () => syncPreview.value?.expiresAt,
  (expiresAt) => {
    if (expiryTimer) clearInterval(expiryTimer);
    expiryTimer = undefined;
    if (expiresAt)
      expiryTimer = setInterval(() => (currentTime.value = Date.now()), 1000);
  },
  { flush: "sync" },
);
onMounted(() => {
  currentTime.value = Date.now();
});
onBeforeUnmount(() => {
  disposed = true;
  ++bindingRequest;
  ++previewRequest;
  if (expiryTimer) clearInterval(expiryTimer);
});
watch([() => props.run.id, () => props.run.currentNodeId], () => {
  panel.value?.scrollTo?.({ top: 0 });
  selectedNodeId.value = initialNode();
  selectedRevision.value = 0;
});
function selectStep(id: SopNode["id"], open = true) {
  if (!open) return;
  expanded.value = true;
  panel.value?.scrollTo?.({ top: 0 });
  selectedNodeId.value = id;
  selectedRevision.value = 0;
}
async function copyHarnessInstructions() {
  if (copying.value || !canContinue.value) return;
  if (!navigator.clipboard?.writeText) {
    error.value = "浏览器无法使用剪贴板，请检查本机权限后重试。";
    return;
  }
  copying.value = true;
  error.value = "";
  try {
    await navigator.clipboard.writeText(
      executionPrompt(props.run.id, currentNode.value?.name),
    );
    ElMessage.success("Harness 续接说明已复制");
  } catch {
    error.value = "续接说明未能复制，请检查本机剪贴板权限后重试。";
  } finally {
    copying.value = false;
  }
}
</script>
<template>
  <section class="sop-run-detail" aria-label="运行详情">
    <SopWorkflowCanvas
      :run="run"
      :nodes="run.definition.nodes"
      :selected-id="selectedNodeId"
      :disabled="true"
      :focused="focused"
      @select="selectStep"
      @records="emit('records')"
      @refresh="emit('refresh')"
      @toggle-focus="emit('toggle-focus')"
      @exit-focus="emit('exit-focus')"
      @clear="expanded = false"
    />
    <aside
      ref="panel"
      v-show="expanded"
      class="sop-run-inspector"
      aria-label="节点运行详情"
    >
      <div class="sop-panel sop-run-header">
        <button
          type="button"
          aria-label="收起运行详情"
          class="sop-run-close"
          @click="expanded = false"
        >
          ×
        </button>
        <div>
          <div class="sop-tags">
            <span class="sop-eyebrow">运行 #{{ run.id }}</span
            ><el-tag effect="plain">{{ runStatusLabels[run.status] }}</el-tag
            ><el-tag type="info" effect="plain"
              >SOP v{{ run.sopVersion }} · 数据 v{{ run.version }}</el-tag
            >
          </div>
          <h2>{{ run.title }}</h2>
          <p class="sop-muted">
            {{ run.workflowName ?? run.definition.name }} · SOP v{{
              run.sopVersion
            }}
          </p>
          <p class="sop-muted">
            {{ progress }} / {{ run.steps.length }} 步已处理 · 更新于
            {{ formatSopDate(run.updatedAt) }}
          </p>
          <p v-if="run.session" class="sop-muted">
            {{ run.session.label }} · 最近活跃
            {{ formatSopDate(run.session.lastActiveAt) }}
          </p>
          <div v-if="run.takeover">
            <p>
              {{ run.takeover.label }} 申请接管 ·
              {{ formatSopDate(run.takeover.expiresAt) }} 前有效
            </p>
            <el-button
              type="primary"
              size="small"
              :disabled="deciding"
              @click="decideSession(true)"
              >确认接管</el-button
            >
            <el-button
              size="small"
              :disabled="deciding"
              @click="decideSession(false)"
              >拒绝</el-button
            >
          </div>
          <p v-if="run.requirement" class="sop-linked-requirement">
            关联需求：
            <a
              :href="`/requirements/${run.requirement.id}`"
              @click.prevent="navigateToRequirement"
            >
              {{ run.requirement.requirementNo }} · {{ run.requirement.name }}
            </a>
          </p>
        </div>
      </div>
      <el-alert
        v-if="run.status === 'paused'"
        title="运行已暂停。请在 Agent Harness 中恢复后继续执行。"
        type="warning"
        :closable="false"
        show-icon
      />
      <div v-if="error" class="sop-error" role="alert">
        <p>{{ error }}</p>
        <el-button @click="emit('refresh')">刷新运行</el-button>
      </div>
      <div class="sop-workspace">
        <section class="sop-panel sop-step-detail">
          <div class="sop-section-heading">
            <div>
              <span class="sop-eyebrow">{{
                isCurrent ? "当前节点" : "节点记录"
              }}</span>
              <h3>{{ selectedNode.name }}</h3>
            </div>
            <el-tag effect="plain">{{
              selectedStep?.branchExcluded
                ? "未命中"
                : sopStepStatusLabels[selectedStep?.status ?? "pending"]
            }}</el-tag>
          </div>
          <p>{{ selectedNode.goal }}</p>
          <details class="sop-disclosure">
            <summary>执行要求</summary>
            <p class="sop-hint">{{ modeGuidance }}</p>
            <dl class="sop-criteria">
              <dt>执行提示词</dt>
              <dd>{{ selectedNode.prompt }}</dd>
              <dt>所需输入</dt>
              <dd>{{ selectedNode.input }}</dd>
              <dt>预期输出</dt>
              <dd>{{ selectedNode.output }}</dd>
              <dt>交付格式</dt>
              <dd>{{ selectedNode.deliveryFormat }}</dd>
              <dt>完成条件</dt>
              <dd>{{ selectedNode.completion }}</dd>
            </dl>
          </details>
          <details class="sop-disclosure">
            <summary>固定的 Skill 版本（{{ pinnedSkills.length }}）</summary>
            <ul class="sop-skill-list">
              <li v-for="skill in pinnedSkills" :key="skill.id">
                <strong>{{ skill.name }} · v{{ skill.version }}</strong
                ><span class="sop-muted"
                  >{{ skill.id }} ·
                  {{
                    skill.origin === "local_directory"
                      ? "本机登记"
                      : skill.delivery === "managed"
                        ? "内置"
                        : "本机"
                  }}
                  · {{ skill.digest.slice(0, 12) }}</span
                ><small class="sop-muted">来源：{{ skill.source }}</small>
              </li>
            </ul>
          </details>
          <details class="sop-disclosure" v-if="pinnedMcps.length" open>
            <summary>固定的 MCP 要求（{{ pinnedMcps.length }}）</summary>
            <ul class="sop-skill-list">
              <li v-for="mcp in pinnedMcps" :key="mcp.id">
                <strong>{{ mcp.name }} · v{{ mcp.version }}</strong
                ><span class="sop-muted"
                  >{{ mcp.id }} · {{ mcp.digest.slice(0, 12) }}</span
                ><small>连接标识：{{ mcp.serverKey }}</small
                ><small>所需工具：{{ mcp.toolNames.join("、") }}</small>
              </li>
            </ul>
          </details>
          <div
            v-if="requiresCheck || selectedChecks.length"
            class="sop-capability-checks"
            aria-label="执行环境能力检查"
          >
            <h4>执行环境能力检查</h4>
            <p class="sop-muted">
              以下为绑定的 Harness 环境回报，包含实际环境标识、检查时间与原因。
            </p>
            <p v-if="!selectedChecks.length" class="sop-hint">
              尚未收到当前节点的能力检查，请在 Harness 中检查后继续。
            </p>
            <article
              v-for="(check, index) in selectedChecks"
              :key="`${check.checkedAt}-${index}`"
              class="sop-capability-check"
            >
              <div class="sop-tags">
                <strong>{{
                  check.results.every((item) => item.status === "available")
                    ? "该环境上报可用"
                    : "等待外部条件"
                }}</strong><el-tag
                  effect="plain"
                  :type="
                    check.results.every((item) => item.status === 'available')
                      ? 'success'
                      : 'warning'
                  "
                  >轮次 {{ check.generation }}</el-tag
                >
              </div>
              <p>
                {{ check.environmentId }} ·
                {{ check.bindingId ? `绑定 #${check.bindingId}` : "执行授权" }}
              </p>
              <p class="sop-muted">
                {{ formatSopDate(check.checkedAt)
                }}<span v-if="check.authorizationId">
                  · 授权 {{ check.authorizationId }}</span
                >
              </p>
              <ul>
                <li
                  v-for="item in check.results"
                  :key="`${item.kind}:${item.id}`"
                >
                  <strong
                    >{{ item.kind === "skill" ? "Skill" : "MCP" }} ·
                    {{ item.id }} ·
                    {{
                      item.status === "available" ? "可用" : "不可用"
                    }}</strong
                  >
                  <p>{{ item.reason }}</p>
                  <small class="sop-muted"
                    >摘要：{{ item.digest.slice(0, 12) }}</small
                  >
                </li>
              </ul>
            </article>
          </div>
        </section>
        <section class="sop-panel sop-artifact">
          <div class="sop-section-heading">
            <h3>节点产物</h3>
            <el-select
              v-if="submissions.length"
              v-model="selectedRevision"
              aria-label="产物历史版本"
              class="sop-revision-select"
              ><el-option
                :value="0"
                :label="`最新版本 r${submissions[0]?.revision}`" /><el-option
                v-for="item in submissions.slice(1)"
                :key="item.revision"
                :value="item.revision"
                :label="`历史版本 r${item.revision}`"
            /></el-select>
          </div>
          <template v-if="submission"
            ><div class="sop-artifact-meta">
              <span
                >修订 r{{ submission.revision }} ·
                {{ formatSopDate(submission.createdAt) }}</span
              ><span
                >{{ sopStepStatusLabels[submission.status]
                }}{{
                  selectedStep?.acceptedRevision === submission.revision
                    ? " · 此版本已确认"
                    : ""
                }}</span
              >
            </div>
            <p v-if="submission.resultSource" class="sop-muted">
              实际结果来源：{{ submission.resultSource }}
            </p>
            <el-alert
              v-if="selectedRevision !== 0"
              title="正在查看历史产物。"
              type="info"
              :closable="false" />
            <div class="sop-markdown" v-html="artifactHtml"
          /></template>
          <el-empty
            v-else
            :description="
              isCurrent && canContinue
                ? '尚无产物。请在 Agent Harness 中使用 superpm-sop 启动或继续本次运行。'
                : '该节点尚无提交产物'
            "
            :image-size="64"
          />
          <div
            v-if="canApprove || canReturn"
            class="sop-actions sop-review-actions"
          >
            <el-button
              v-if="canApprove"
              type="primary"
              :disabled="reviewing"
              @click="review('approve')"
              >确认产物</el-button
            >
            <el-button
              v-if="canReturn"
              :disabled="reviewing"
              @click="review('return')"
              >退回修改</el-button
            >
          </div>
          <div v-if="syncSuccess" class="sop-success" role="status">
            {{ syncSuccess }}
          </div>
          <div
            v-if="syncError && !syncDialogOpen"
            class="sop-error"
            role="alert"
          >
            {{ syncError }}
          </div>
          <section
            v-if="syncEligible"
            class="sop-memory-sync-entry"
            aria-label="需求记忆同步"
          >
            <el-button
              v-if="eligibleSyncBindings.length"
              type="primary"
              plain
              :disabled="syncBindingsLoading || syncConfirming"
              :loading="syncBindingsLoading"
              @click="openMemorySync"
              >预览同步已确认结论</el-button
            >
            <p v-else class="sop-hint">
              请先在「Harness 授权」中开启需求记忆同步，再刷新授权。
              <el-button
                text
                :disabled="syncBindingsLoading"
                @click="loadSyncBindings"
                >刷新授权</el-button
              >
            </p>
          </section>
          <el-dialog
            v-model="syncDialogOpen"
            title="预览并确认同步需求记忆"
            width="min(720px, calc(100vw - 32px))"
            :close-on-click-modal="false"
            class="sop-memory-sync-dialog"
            :before-close="
              (done: () => void) => (syncConfirming ? undefined : done())
            "
          >
            <div class="sop-memory-sync-form">
              <p class="sop-muted">
                目标需求：
                <a
                  :href="`/requirements/${run.requirement?.id}`"
                  @click.prevent="navigateToRequirement"
                >
                  {{ run.requirement?.requirementNo }} ·
                  {{ run.requirement?.name }}
                </a>
              </p>
              <p class="sop-muted">
                来源：运行 #{{ run.id }} · {{ selectedNode.name }} · 已确认修订
                r{{ selectedStep?.acceptedRevision }}
                <template v-if="submission?.resultSource">
                  · 实际来源：{{ submission.resultSource }}</template
                >
              </p>
              <el-form-item label="当前账号的有效记忆同步授权">
                <el-select
                  v-model="syncBindingId"
                  aria-label="选择需求记忆同步授权"
                  placeholder="请选择 Harness 授权"
                  :disabled="syncConfirming"
                  class="sop-memory-sync-binding"
                >
                  <el-option
                    v-for="binding in eligibleSyncBindings"
                    :key="binding.id"
                    :value="binding.id"
                    :label="`${binding.name} · 到期 ${formatSopDate(binding.expiresAt)}`"
                  />
                </el-select>
              </el-form-item>
              <el-form-item label="将追加的结论（可编辑；修改后必须重新预览）">
                <el-input
                  v-model="syncContent"
                  type="textarea"
                  :rows="8"
                  maxlength="100000"
                  show-word-limit
                  aria-label="编辑将追加的结论"
                  :disabled="syncConfirming"
                />
              </el-form-item>
              <div
                v-if="syncPreview"
                class="sop-memory-sync-preview"
                aria-label="完整追加预览"
              >
                <h4>完整写入预览</h4>
                <p>
                  目标：{{ syncPreview.target.requirementNo }} ·
                  {{ syncPreview.target.name }}
                </p>
                <p>
                  来源：运行 #{{ syncPreview.runId }} · 节点
                  {{ syncPreview.nodeId }} · 已确认修订 r{{
                    syncPreview.revision
                  }}
                </p>
                <p v-if="syncPreview.memoryExists">
                  当前需求记忆版本：{{ syncPreview.expectedVersion }}
                </p>
                <p v-else>当前无需求记忆文件；确认后将初始化需求记忆并追加。</p>
                <p>
                  预览有效期至：<time :datetime="syncPreview.expiresAt">{{
                    formatSopDate(syncPreview.expiresAt)
                  }}</time>
                </p>
                <pre>{{ syncPreview.appendBlock }}</pre>
                <el-alert
                  v-if="previewExpired"
                  title="此预览已过期，请重新生成预览。"
                  type="warning"
                  :closable="false"
                  show-icon
                />
              </div>
              <div v-if="syncError" class="sop-error" role="alert">
                {{ syncError }}
              </div>
            </div>
            <template #footer>
              <el-button
                :disabled="syncConfirming"
                @click="syncDialogOpen = false"
                >取消</el-button
              >
              <el-button
                type="primary"
                :loading="syncPreviewing"
                :disabled="
                  syncPreviewing ||
                  syncConfirming ||
                  !syncBindingId ||
                  !syncContent.trim()
                "
                @click="previewMemorySync"
                >{{ syncPreview ? "重新预览" : "生成预览" }}</el-button
              >
              <el-button
                v-if="syncPreview"
                type="primary"
                :loading="syncConfirming"
                :disabled="syncPreviewing || syncConfirming || previewExpired"
                @click="confirmMemorySync"
                >我已核对，确认并追加需求记忆</el-button
              >
            </template>
          </el-dialog>
        </section>
        <section class="sop-panel sop-executor">
          <h3>在 Agent Harness 中继续</h3>
          <p>
            Harness
            负责执行节点、补充资料、暂停和恢复。在画布上可查看产物、确认最新版本或退回修改。
          </p>
          <div class="sop-actions">
            <el-button
              type="primary"
              plain
              :disabled="!canContinue || copying"
              :loading="copying"
              @click="copyHarnessInstructions"
              >复制 Harness 续接说明</el-button
            >
          </div>
          <p class="sop-hint">
            说明只包含运行编号和节点名称。Harness
            授权从其本机安全配置读取，不会复制到提示词或产物中。
          </p>
        </section>
        <section class="sop-panel sop-records">
          <details class="sop-disclosure">
            <summary>
              本节点输入（{{ selectedStep?.inputs.length ?? 0 }}）
            </summary>
            <div
              v-for="(input, index) in selectedStep?.inputs ?? []"
              :key="index"
              class="sop-input-record"
            >
              <span class="sop-muted">{{
                formatSopDate(input.createdAt)
              }}</span>
              <pre>{{ input.content }}</pre>
            </div>
            <p v-if="!selectedStep?.inputs.length" class="sop-muted">
              尚无补充输入
            </p>
          </details>
          <details class="sop-disclosure">
            <summary>原始需求简报</summary>
            <pre>{{ run.brief }}</pre>
          </details>
          <details class="sop-disclosure">
            <summary>操作记录（{{ run.events.length }}）</summary>
            <ol class="sop-event-list">
              <li
                v-for="(event, index) in [...run.events].reverse()"
                :key="index"
              >
                <strong>{{ eventLabel[event.type] ?? event.type }}</strong><span
                  class="sop-muted"
                  >{{ formatSopDate(event.createdAt)
                  }}{{
                    event.nodeId
                      ? ` · ${run.definition.nodes.find((node) => node.id === event.nodeId)?.name ?? event.nodeId}`
                      : ""
                  }}</span
                >
                <p v-if="event.reason">{{ event.reason }}</p>
              </li>
            </ol>
          </details>
        </section>
      </div>
    </aside>
  </section>
</template>
