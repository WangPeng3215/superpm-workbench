<script setup lang="ts">
import WorkflowIcon from "../components/icons/WorkflowIcon.vue";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  useRoute,
  useRouter,
} from "vue-router";
import {
  ArrowDown,
  Plus,
  FolderAdd,
  DocumentChecked,
  Promotion,
} from "@element-plus/icons-vue";
import { ElMessageBox } from "element-plus";
import {
  type SopOverview,
  type SopRun,
  type SopRunSummary,
  type SopTemplate,
  type SopWorkflowDetail,
  type SopWorkflowSummary,
  type SopWorkflowStatus,
  type SopConfigFile,
  type SopLibraryTemplate,
} from "@superpm/shared";
import { sopApi } from "../api/sop";
import { errorMessage } from "../api/client";
import SopDefinitionEditor from "../features/sop/SopDefinitionEditor.vue";
import SopHarnessBindings from "../features/sop/SopHarnessBindings.vue";
import SopRunDetail from "../features/sop/SopRunDetail.vue";
import "../features/sop/sop-review.css";
import SopVersionHistory from "../features/sop/SopVersionHistory.vue";
import SopFeedbackPanel from "../features/sop/SopFeedbackPanel.vue";
import SopWorkflowList from "../features/sop/SopWorkflowList.vue";
import SopTemplateLibrary from "../features/sop/SopTemplateLibrary.vue";
import SopCapabilityCenter from "../features/sop/SopCapabilityCenter.vue";
import { formatSopDate, runStatusLabels } from "../features/sop/model";
import "../features/sop/sop.css";
import "../features/sop/sop-studio.css";

const route = useRoute();
const router = useRouter();
const overview = ref<SopOverview | null>(null);
const loading = ref(true);
const error = ref("");
const runLoading = ref(false);
const runError = ref("");
const selectedRun = ref<SopRun | null>(null);
const definitionEditor = ref<InstanceType<typeof SopDefinitionEditor>>();
const reviewOpen = ref(false);
const reviewKind = ref<"history" | "feedback">("history");
const feedbackPanel = ref<InstanceType<typeof SopFeedbackPanel>>();
const historyPanel = ref<InstanceType<typeof SopVersionHistory>>();
function closeReview(done: () => void) {
  if (historyPanel.value?.busy) return;
  if (feedbackPanel.value) void feedbackPanel.value.requestClose(done);
  else done();
}
function showFeedbackRun(id: number) {
  reviewOpen.value = false;
  void openRun(id);
}
function finishRestore() {
  reviewOpen.value = false;
  if (runIdFromQuery.value) void returnToEditor();
}
const recordsOpen = ref(false);
const recordsLoading = ref(false);
const recordsError = ref("");
async function showRecords() {
  recordsOpen.value = true;
  keyword.value = "";
  await refreshRuns();
}
async function refreshRuns() {
  recordsError.value = "";
  if (recordsLoading.value) return;
  recordsLoading.value = true;
  try {
    const result = await sopApi.overview();
    if (!disposed && overview.value) overview.value.runs = result.runs;
  } catch (cause) {
    recordsError.value = errorMessage(cause);
  } finally {
    recordsLoading.value = false;
  }
}
function returnToEditor() {
  const query = { ...route.query };
  delete query.run;

  return router.replace({ path: "/sop", query });
}
function changeSection(key: string) {
  if (key === "configuration") void returnToEditor();
  else if (key === "bindings") globalBindingsOpen.value = true;
  else if (key === "history" || key === "feedback") {
    reviewKind.value = key;
    reviewOpen.value = true;
    if (key === "feedback") void refreshRuns();
  }
}
function acceptRun(value: SopRun) {
  if (disposed || (runIdFromQuery.value && value.id !== runIdFromQuery.value))
    return;
  if (
    selectedRun.value?.id === value.id &&
    selectedRun.value.version > value.version
  )
    return;
  selectedRun.value = value;
  const summary = overview.value?.runs.find((r) => r.id === value.id);
  if (summary)
    Object.assign(summary, {
      session: value.session,
      takeover: value.takeover,
      status: value.status,
      currentNodeId: value.currentNodeId,
      currentNodeName: value.definition.nodes.find(
        (n) => n.id === value.currentNodeId,
      )?.name,
      updatedAt: value.updatedAt,
    });
}
const focused = ref(false);
const studio = ref<HTMLElement>();
async function toggleFocus() {
  focused.value = !focused.value;
  await nextTick();
  if (focused.value) studio.value?.focus({ preventScroll: true });
  else focusMore();
}

const moreButton = ref<{ $el: HTMLButtonElement }>();
function focusMore() {
  moreButton.value?.$el.focus({ preventScroll: true });
}
const templateLibrary = ref<InstanceType<typeof SopTemplateLibrary>>();
const capabilityCenter = ref<InstanceType<typeof SopCapabilityCenter>>();
const lifecyclePending = ref(false);
const configurationDirty = ref(false);
const workflowPickerOpen = ref(false);
const globalBindingsOpen = ref(false);
const harnessPanel = ref<InstanceType<typeof SopHarnessBindings>>();
function closeBindings(done: () => void) {
  if (harnessPanel.value) void harnessPanel.value.requestClose(done);
  else done();
}
const keyword = ref("");
const selectedId = ref(
  typeof route.query.workflowId === "string" ? route.query.workflowId : null,
);
const selectedWorkflow = ref<SopWorkflowDetail | null>(null);
const workflowLoading = ref(false);
const workflowBusy = ref(false);
const workflowError = ref("");
let workflowRequest = 0;
let overviewRequest = 0;
let capabilityRequest = 0;
let runRequest = 0;
let disposed = false;
let workflowContext = 0;
async function refreshCapabilities() {
  const request = ++capabilityRequest;
  try {
    const value = await sopApi.overview();
    if (disposed || request !== capabilityRequest || !overview.value) return;
    overview.value.skills = value.skills;
    overview.value.mcps = value.mcps ?? [];
  } catch (cause) {
    if (!disposed && request === capabilityRequest)
      error.value = `能力目录刷新失败：${errorMessage(cause)}`;
  }
}
watch(
  selectedId,
  () => {
    ++workflowContext;
  },
  { flush: "sync" },
);
const sections = {
  configuration: "SOP 配置",

  history: "版本历史",
  feedback: "干预反馈",
  bindings: "Harness 授权",
};
const editing = computed(
  () =>
    !runIdFromQuery.value &&
    !!selectedWorkflow.value &&
    selectedWorkflow.value.id === selectedId.value,
);
const workflowLabel = computed(() => {
  const id = selectedId.value;
  if (!id) return "选择工作流";
  if (runIdFromQuery.value && selectedRun.value?.id === runIdFromQuery.value)
    return selectedRun.value.workflowName || selectedRun.value.definition.name;
  const detail = selectedWorkflow.value;
  if (detail?.id === id) {
    const name =
      definitionEditor.value?.draftName ??
      detail.template.draft.name ??
      detail.name;
    return name?.trim() || "未命名工作流";
  }
  return (
    overview.value?.workflows.find((item) => item.id === id)?.name?.trim() ||
    "未命名工作流"
  );
});
const editorBusy = () => definitionEditor.value?.isBusy?.() ?? false;
async function prepareLifecycle() {
  if (workflowBusy.value || lifecyclePending.value || editorBusy())
    return false;
  const context = workflowContext;
  const editor = definitionEditor.value;
  const fingerprint = editor?.getDraftFingerprint?.();
  lifecyclePending.value = true;
  try {
    if (!(await (editor?.confirmLeave() ?? true))) return false;
    return (
      !disposed &&
      context === workflowContext &&
      editor === definitionEditor.value &&
      fingerprint === editor?.getDraftFingerprint?.() &&
      !workflowBusy.value &&
      !editorBusy()
    );
  } finally {
    lifecyclePending.value = false;
  }
}
async function useLibraryTemplate(source: SopLibraryTemplate) {
  if (source.kind === "workflow") {
    if (!(await prepareLifecycle())) return;
    const context = workflowContext;
    workflowBusy.value = true;
    workflowError.value = "";
    try {
      const value = await sopApi.createWorkflowFromTemplate(source.id, {
        expectedVersion: source.version,
      });
      if (disposed || context !== workflowContext) return;
      templateLibrary.value?.close();
      await installWorkflow(value);
    } catch (cause) {
      if (!disposed && context === workflowContext) {
        workflowError.value = errorMessage(cause);
        templateLibrary.value?.reportError(workflowError.value);
      }
    } finally {
      workflowBusy.value = false;
    }
    return;
  }
  if (workflowBusy.value || lifecyclePending.value || editorBusy()) return;
  const editor = definitionEditor.value;
  if (!editor) return;
  const context = workflowContext;
  const epoch = editor.getContext?.();
  workflowBusy.value = true;
  workflowError.value = "";
  try {
    const value = await sopApi.applyLibraryTemplate(source.id, {
      expectedVersion: source.version,
    });
    if (
      disposed ||
      context !== workflowContext ||
      editor !== definitionEditor.value ||
      value.config.kind !== "node"
    )
      return;
    workflowBusy.value = false;
    await nextTick();
    if (
      disposed ||
      context !== workflowContext ||
      editor !== definitionEditor.value
    )
      return;
    if (editor.insertTemplateNode(value.config, epoch))
      templateLibrary.value?.close();
  } catch (cause) {
    if (!disposed && context === workflowContext) {
      workflowError.value = errorMessage(cause);
      templateLibrary.value?.reportError(workflowError.value);
    }
  } finally {
    workflowBusy.value = false;
  }
}
async function importWorkflowConfig(config: SopConfigFile) {
  if (config.kind !== "workflow" || !(await prepareLifecycle())) return;
  const context = workflowContext;
  workflowBusy.value = true;
  workflowError.value = "";
  try {
    const value = await sopApi.importConfig(config);
    if (disposed || context !== workflowContext) return;
    templateLibrary.value?.close();
    await installWorkflow(value);
  } catch (cause) {
    if (!disposed && context === workflowContext) {
      workflowError.value = errorMessage(cause);
      templateLibrary.value?.reportError(workflowError.value);
    }
  } finally {
    workflowBusy.value = false;
  }
}
const runIdFromQuery = computed(() => {
  const value = Number(route.query.run);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
});
const workflowRuns = computed(() =>
  (overview.value?.runs ?? []).filter(
    (run) =>
      !selectedId.value ||
      (!run.workflowId && selectedId.value.startsWith("legacy-")) ||
      run.workflowId === selectedId.value,
  ),
);
const runs = computed(() =>
  workflowRuns.value.filter(
    (run) =>
      !keyword.value.trim() ||
      run.title.toLowerCase().includes(keyword.value.trim().toLowerCase()),
  ),
);
const currentName = (run: SopRunSummary) => {
  return (
    run.currentNodeName ??
    (selectedRun.value?.id === run.id
      ? selectedRun.value.definition.nodes.find(
          (node) => node.id === run.currentNodeId,
        )?.name
      : undefined) ??
    (run.currentNodeId ? "节点进行中" : "流程已结束")
  );
};

async function loadOverview() {
  const request = ++overviewRequest;
  const directoryRequest = ++capabilityRequest;
  error.value = "";
  try {
    const value = await sopApi.overview();
    if (disposed || request !== overviewRequest) return;
    if (directoryRequest !== capabilityRequest && overview.value) {
      value.skills = overview.value.skills;
      value.mcps = overview.value.mcps;
    }
    const currentWorkflows = new Map(
      (overview.value?.workflows ?? []).map((workflow) => [
        workflow.id,
        workflow,
      ]),
    );
    value.workflows = (value.workflows ?? []).map((workflow) => {
      const existing = currentWorkflows.get(workflow.id);
      return existing && existing.draftVersion > workflow.draftVersion
        ? existing
        : workflow;
    });
    if (
      overview.value &&
      overview.value.template.version > value.template.version
    )
      value.template = overview.value.template;
    const currentRuns = new Map(
      (overview.value?.runs ?? []).map((run) => [run.id, run]),
    );
    value.runs = value.runs.map((run) => {
      const existing = currentRuns.get(run.id);
      currentRuns.delete(run.id);
      return existing && existing.updatedAt > run.updatedAt ? existing : run;
    });
    value.runs = [...currentRuns.values(), ...value.runs];
    overview.value = value;
    if (selectedId.value) await loadWorkflow(selectedId.value);
    else if (!runIdFromQuery.value && value.workflows[0]) {
      selectedId.value = value.workflows[0].id;
      await router.replace({
        path: "/sop",
        query: { ...route.query, workflowId: selectedId.value },
      });
      if (disposed) return;
      await loadWorkflow(selectedId.value);
    }
  } catch (cause) {
    if (request === overviewRequest) error.value = errorMessage(cause);
  }
}
async function loadWorkflow(id: string) {
  if (disposed) return;
  const request = ++workflowRequest;
  workflowLoading.value = true;
  workflowError.value = "";
  try {
    const value = await sopApi.getWorkflow(id);
    if (disposed || request !== workflowRequest || id !== selectedId.value)
      return;
    if (value.id !== id) throw new Error("返回的工作流标识不匹配，请重试。");
    if (
      !selectedWorkflow.value ||
      selectedWorkflow.value.id !== id ||
      selectedWorkflow.value.draftVersion <= value.draftVersion
    ) {
      selectedWorkflow.value = value;
      upsertWorkflow(value);
    }
  } catch (cause) {
    if (request === workflowRequest && id === selectedId.value) {
      workflowError.value = errorMessage(cause);
      if (selectedWorkflow.value?.id !== id) selectedWorkflow.value = null;
    }
  } finally {
    if (request === workflowRequest) workflowLoading.value = false;
  }
}
function upsertWorkflow(value: SopWorkflowSummary) {
  if (!overview.value) return;
  const index = overview.value.workflows.findIndex(
    (item) => item.id === value.id,
  );
  if (index < 0) overview.value.workflows.push(value);
  else if (overview.value.workflows[index]!.draftVersion <= value.draftVersion)
    overview.value.workflows[index] = value;
}
function clearRunSelection() {
  ++runRequest;
  selectedRun.value = null;
  runLoading.value = false;
  runError.value = "";
}
async function selectWorkflow(id: string) {
  if (workflowBusy.value || lifecyclePending.value || editorBusy()) return;
  if (id === selectedId.value) {
    workflowPickerOpen.value = false;
    return;
  }
  if (!(await prepareLifecycle())) return;
  if (disposed) return;
  workflowPickerOpen.value = false;
  selectedId.value = id;
  configurationDirty.value = false;
  const query: typeof route.query = { ...route.query, workflowId: id };
  if (selectedRun.value?.workflowId !== id) {
    clearRunSelection();
    delete query.run;
  }
  await router.replace({
    path: "/sop",
    query,
  });
  await loadWorkflow(id);
}
async function installWorkflow(value: SopWorkflowDetail) {
  if (disposed) return;
  // A successful lifecycle mutation supersedes lists requested before it.
  ++overviewRequest;
  ++workflowRequest;
  upsertWorkflow(value);
  workflowPickerOpen.value = false;
  selectedId.value = value.id;
  selectedWorkflow.value = value;
  configurationDirty.value = false;
  workflowError.value = "";
  clearRunSelection();
  const query: typeof route.query = { ...route.query, workflowId: value.id };
  delete query.run;
  await router.replace({
    path: "/sop",
    query,
  });
}
async function createWorkflow() {
  if (!(await prepareLifecycle())) return;
  if (disposed) return;
  workflowBusy.value = true;
  workflowError.value = "";
  try {
    await installWorkflow(await sopApi.createWorkflow());
  } catch (cause) {
    workflowError.value = errorMessage(cause);
  } finally {
    workflowBusy.value = false;
  }
}
async function copyWorkflow(id: string) {
  if (!(await prepareLifecycle())) return;
  if (disposed) return;
  workflowBusy.value = true;
  workflowError.value = "";
  try {
    await installWorkflow(await sopApi.copyWorkflow(id));
  } catch (cause) {
    workflowError.value = errorMessage(cause);
  } finally {
    workflowBusy.value = false;
  }
}
async function setWorkflowStatus(id: string, status: SopWorkflowStatus) {
  const current = overview.value?.workflows.find((item) => item.id === id);
  if (!current || workflowBusy.value) return;
  workflowBusy.value = true;
  workflowError.value = "";
  try {
    const value = await sopApi.setWorkflowStatus(id, {
      expectedVersion: current.draftVersion,
      status,
    });
    if (disposed) return;
    ++overviewRequest;
    upsertWorkflow(value);
    if (
      selectedId.value === id &&
      (!selectedWorkflow.value ||
        selectedWorkflow.value.draftVersion <= value.draftVersion)
    )
      selectedWorkflow.value = value;
  } catch (cause) {
    workflowError.value = errorMessage(cause);
  } finally {
    workflowBusy.value = false;
  }
}
async function deleteWorkflow(id: string) {
  const current = overview.value?.workflows.find((item) => item.id === id);
  if (!current || workflowBusy.value) return;
  if (
    selectedId.value === id &&
    !(await (definitionEditor.value?.confirmLeave() ?? true))
  )
    return;
  try {
    await ElMessageBox.confirm(
      `删除工作流「${current.name || "未命名工作流"}」及其草稿？`,
      "删除工作流",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  if (disposed) return;
  workflowBusy.value = true;
  workflowError.value = "";
  try {
    await sopApi.deleteWorkflow(id, { expectedVersion: current.draftVersion });
    if (disposed) return;
    ++overviewRequest;
    if (overview.value)
      overview.value.workflows = overview.value.workflows.filter(
        (item) => item.id !== id,
      );
    if (selectedId.value === id) {
      ++workflowRequest;
      selectedWorkflow.value = null;
      selectedId.value = overview.value?.workflows[0]?.id ?? null;
      configurationDirty.value = false;
      const query = { ...route.query };
      if (selectedId.value) query.workflowId = selectedId.value;
      else delete query.workflowId;
      await router.replace({ path: "/sop", query });
      if (selectedId.value) await loadWorkflow(selectedId.value);
    }
  } catch (cause) {
    workflowError.value = errorMessage(cause);
  } finally {
    workflowBusy.value = false;
  }
}
async function loadRun(id: number) {
  const request = ++runRequest;
  runLoading.value = true;
  runError.value = "";
  try {
    const value = await sopApi.getRun(id);
    if (disposed || request !== runRequest) return;
    if (
      request === runRequest &&
      (selectedRun.value?.id !== value.id ||
        selectedRun.value.version <= value.version)
    )
      acceptRun(value);
    if (
      runIdFromQuery.value === id &&
      value.workflowId &&
      selectedId.value !== value.workflowId
    ) {
      if (
        !(await (definitionEditor.value?.confirmLeave() ?? true)) ||
        disposed ||
        request !== runRequest
      )
        return;
      selectedId.value = value.workflowId;
      configurationDirty.value = false;
      await router.replace({
        path: "/sop",
        query: { ...route.query, workflowId: value.workflowId },
      });
      if (!disposed && request === runRequest)
        await loadWorkflow(value.workflowId);
    }
  } catch (cause) {
    if (request === runRequest) runError.value = errorMessage(cause);
  } finally {
    if (request === runRequest) runLoading.value = false;
  }
}
async function refresh() {
  if (loading.value) return;
  loading.value = true;
  const tasks: Promise<unknown>[] = [loadOverview()];
  if (runIdFromQuery.value) tasks.push(loadRun(runIdFromQuery.value));
  await Promise.allSettled(tasks);
  loading.value = false;
}
async function openRun(id: number) {
  recordsOpen.value = false;

  if (runIdFromQuery.value === id) return loadRun(id);
  await router.replace({
    path: "/sop",
    query: { ...route.query, run: String(id) },
  });
}
onBeforeUnmount(() => {
  disposed = true;
  ++overviewRequest;
  ++workflowRequest;
  ++runRequest;
});
function acceptTemplate(value: SopTemplate) {
  if (
    selectedWorkflow.value &&
    value.workflowId === selectedWorkflow.value.id &&
    value.version >= selectedWorkflow.value.draftVersion
  ) {
    selectedWorkflow.value = {
      ...selectedWorkflow.value,
      name: value.draft.name,
      description: value.draft.description,
      nodeCount: value.draft.nodes.length,
      draftVersion: value.version,
      publishedVersion: value.published?.version ?? null,
      template: { ...value, workflowId: selectedWorkflow.value.id },
    };
    upsertWorkflow(selectedWorkflow.value);
    return;
  }
  if (overview.value && overview.value.template.version <= value.version)
    overview.value.template = value;
}
watch(
  runIdFromQuery,
  (id, _, cleanup) => {
    if (!id) return;
    const timer = setInterval(() => {
      const current = selectedRun.value;
      if (
        !document.hidden &&
        !runLoading.value &&
        !runError.value &&
        current?.id === id &&
        (current.status === "active" || current.status === "paused")
      )
        void loadRun(id);
    }, 15000);
    cleanup(() => clearInterval(timer));
  },
  { immediate: true },
);
watch(runIdFromQuery, (id) => {
  if (id) {
    void loadRun(id);
  } else {
    clearRunSelection();
  }
});
watch(
  () => route.query.workflowId,
  (value) => {
    const id = typeof value === "string" ? value : null;
    if (id === selectedId.value) return;
    selectedId.value = id;
    configurationDirty.value = false;
    if (id) void loadWorkflow(id);
    else {
      ++workflowRequest;
      selectedWorkflow.value = null;
      workflowError.value = "";
      workflowLoading.value = false;
    }
  },
);
onBeforeRouteLeave(() => definitionEditor.value?.confirmLeave() ?? true);
onBeforeRouteUpdate((to) =>
  to.query.workflowId === selectedId.value
    ? true
    : (definitionEditor.value?.confirmLeave() ?? true),
);
onMounted(async () => {
  const tasks: Promise<unknown>[] = [loadOverview()];
  if (runIdFromQuery.value) tasks.push(loadRun(runIdFromQuery.value));
  await Promise.allSettled(tasks);
  loading.value = false;
});
</script>

<template>
  <div
    class="sop-page sop-studio"
    aria-label="SOP 工作流"
    ref="studio"
    tabindex="-1"
    @keydown.esc.self="focused && toggleFocus()"
    :class="{
      'is-configuring': true,
      'is-focused': focused,
    }"
  >
    <el-drawer
      v-model="recordsOpen"
      title="运行记录"
      append-to-body
      size="min(380px, 100vw)"
      class="sop-record-drawer"
      destroy-on-close
    >
      <div v-if="recordsError" class="sop-error" role="alert">
        {{ recordsError }}<el-button @click="showRecords">重试</el-button>
      </div>
      <p class="sop-muted">
        {{ workflowLabel }} · {{ workflowRuns.length }} 次运行
      </p>
      <el-skeleton v-if="recordsLoading" :rows="4" animated />
      <aside v-else class="sop-panel sop-runs" aria-label="运行记录列表">
        <div class="sop-runs-search">
          <el-input
            v-model="keyword"
            aria-label="搜索运行"
            placeholder="搜索运行名称"
            clearable
          />
        </div>
        <ol v-if="runs.length">
          <li v-for="run in runs" :key="run.id">
            <button
              class="sop-run-button"
              :class="{ selected: runIdFromQuery === run.id }"
              :aria-current="runIdFromQuery === run.id ? 'true' : undefined"
              @click="openRun(run.id)"
            >
              <strong>#{{ run.id }} · {{ run.title }}</strong
              ><span
                >{{ run.workflowName }} · {{ runStatusLabels[run.status] }} ·
                SOP v{{ run.sopVersion }}</span
              ><small>{{ currentName(run) }}</small
              ><small v-if="run.session"
                >{{ run.session.label }} · 最近活跃
                {{ formatSopDate(run.session.lastActiveAt) }}</small
              >
              <small v-else>{{ formatSopDate(run.updatedAt) }}</small>
              <el-tag v-if="run.takeover" type="warning" size="small"
                >{{ run.takeover.label }} 申请接管</el-tag
              >
            </button>
            <RouterLink
              v-if="run.requirement"
              class="sop-run-requirement"
              :to="`/requirements/${run.requirement.id}`"
            >
              {{ run.requirement.requirementNo }} ·
              {{ run.requirement.name }}
            </RouterLink>
          </li>
        </ol>
        <el-empty
          v-else
          :description="keyword.trim() ? '没有匹配的运行' : '尚无运行记录'"
          :image-size="64"
        />
      </aside>
      <p v-if="!workflowRuns.length && !recordsLoading" class="sop-muted">
        发布后，在已授权的 Harness 中启动工作流。运行记录会显示在这里。
      </p>
    </el-drawer>
    <header class="sop-studio-heading">
      <div class="sop-studio-identity">
        <span class="sop-studio-mark" aria-hidden="true">
          <WorkflowIcon />
        </span>
        <button
          class="sop-workflow-picker"
          aria-label="工作流管理"
          :aria-expanded="workflowPickerOpen"
          aria-controls="sop-workflow-picker-panel"
          :title="workflowLabel"
          :disabled="!overview"
          @click="workflowPickerOpen = true"
        >
          <span>{{ workflowLabel }}</span>
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            aria-hidden="true"
          >
            <path d="m4 6 4 4 4-4" />
          </svg>
        </button>
        <el-button
          v-if="!runIdFromQuery"
          class="sop-create-flow"
          text
          :icon="FolderAdd"
          aria-label="新建空白工作流"
          title="新建空白工作流"
          :disabled="
            !overview || workflowBusy || lifecyclePending || editorBusy()
          "
          @click="createWorkflow"
        />
        <span
          v-if="editing"
          class="sop-editor-save-state"
          :class="{ dirty: configurationDirty }"
          aria-live="polite"
        >
          {{ configurationDirty ? "有未保存修改" : "配置已保存"
          }}{{ definitionEditor?.restored ? " · 已恢复本机草稿" : "" }}
        </span>
        <span v-if="editing && selectedWorkflow" class="sop-version-meta">
          <span>草稿 v{{ selectedWorkflow.template.version }}</span>
          <span v-if="selectedWorkflow.template.published"
            >已发布 v{{ selectedWorkflow.template.published.version }}</span
          >
        </span>
        <span v-else-if="selectedWorkflow" class="sop-current-section">{{
          runIdFromQuery
            ? "运行 #" +
              runIdFromQuery +
              (selectedRun?.id === runIdFromQuery
                ? " · v" + selectedRun.sopVersion
                : "")
            : sections.configuration
        }}</span>
      </div>
      <div class="sop-studio-heading-actions">
        <template v-if="editing">
          <el-dropdown
            split-button
            trigger="click"
            :disabled="editorBusy()"
            @click="definitionEditor?.addNode()"
            class="sop-add-split"
            :button-props="{ 'aria-label': '添加节点', title: '添加节点' }"
          >
            <el-icon><Plus /></el-icon
            ><span class="sop-action-label">添加节点</span>
            <template #dropdown
              ><el-dropdown-menu>
                <el-dropdown-item @click="definitionEditor?.addNode()"
                  >新建空白节点</el-dropdown-item
                >
                <el-dropdown-item @click="templateLibrary?.openLibrary('node')"
                  >从节点模板插入</el-dropdown-item
                >
              </el-dropdown-menu></template
            ></el-dropdown
          >
          <el-button-group class="sop-save-group">
            <el-button
              aria-label="保存草稿"
              title="保存草稿"
              :icon="DocumentChecked"
              :disabled="!configurationDirty || editorBusy()"
              :loading="definitionEditor?.busy"
              @click="definitionEditor?.save()"
              ><span class="sop-action-label">保存</span></el-button
            >
            <el-dropdown
              trigger="click"
              placement="bottom-end"
              :disabled="editorBusy()"
            >
              <el-button
                class="sop-save-options"
                :icon="ArrowDown"
                aria-label="更多保存选项"
                title="更多保存选项"
                :disabled="editorBusy()"
              />
              <template #dropdown
                ><el-dropdown-menu>
                  <el-dropdown-item
                    @click="definitionEditor?.requestSnapshot('workflow')"
                    >保存为工作流模板</el-dropdown-item
                  >
                </el-dropdown-menu></template
              >
            </el-dropdown>
          </el-button-group>
          <el-button
            type="primary"
            :icon="Promotion"
            aria-label="发布版本"
            :disabled="configurationDirty || editorBusy()"
            :title="configurationDirty ? '保存草稿后可发布' : '发布版本'"
            @click="definitionEditor?.publish()"
            ><span class="sop-action-label">发布</span></el-button
          >
        </template>
        <el-button v-else-if="selectedWorkflow" @click="returnToEditor">{{
          runIdFromQuery ? "返回编辑" : "返回画布"
        }}</el-button>

        <el-dropdown
          trigger="click"
          :max-height="420"
          placement="bottom-end"
          popper-class="sop-more-menu"
        >
          <el-button
            ref="moreButton"
            text
            aria-label="更多操作"
            title="更多操作"
            ><svg
              width="20"
              height="20"
              viewBox="0 0 20 20"
              fill="currentColor"
              aria-hidden="true"
            >
              <circle
                v-for="x in [4, 10, 16]"
                :key="x"
                :cx="x"
                cy="10"
                r="1.6"
              /></svg
          ></el-button>
          <template #dropdown
            ><el-dropdown-menu>
              <template v-if="selectedWorkflow">
                <el-dropdown-item
                  v-for="(label, key) in sections"
                  :key="key"
                  :disabled="key === 'configuration' && !runIdFromQuery"
                  @click="changeSection(key)"
                  >{{ label }}</el-dropdown-item
                >
              </template>
              <template v-if="editing">
                <el-dropdown-item
                  divided
                  @click="definitionEditor?.showInspector('workflow')"
                  >工作流设置</el-dropdown-item
                >

                <el-dropdown-item
                  :disabled="editorBusy()"
                  @click="
                    definitionEditor?.requestSnapshot(
                      'workflow',
                      'export-config',
                    )
                  "
                  >导出当前配置</el-dropdown-item
                >
              </template>

              <el-dropdown-item
                :disabled="!overview || workflowBusy || lifecyclePending"
                @click="templateLibrary?.openLibrary('workflow')"
                >模板库</el-dropdown-item
              >
              <el-dropdown-item
                :disabled="!overview || workflowBusy || lifecyclePending"
                @click="templateLibrary?.openImport()"
                >导入配置</el-dropdown-item
              >
              <el-dropdown-item
                :disabled="!overview"
                @click="capabilityCenter?.openCenter()"
                >能力中心</el-dropdown-item
              >
              <el-dropdown-item divided :disabled="loading" @click="refresh"
                >刷新</el-dropdown-item
              >
            </el-dropdown-menu></template
          ></el-dropdown
        >
      </div>
    </header>
    <SopCapabilityCenter
      ref="capabilityCenter"
      @closed="focusMore"
      @changed="refreshCapabilities"
    />
    <SopTemplateLibrary
      v-if="overview"
      ref="templateLibrary"
      @closed="focusMore"
      :skills="overview.skills"
      :mcps="overview.mcps"
      :busy="workflowBusy || lifecyclePending"
      @use="useLibraryTemplate"
      @import="importWorkflowConfig"
    />
    <el-drawer
      v-model="workflowPickerOpen"
      title="我的工作流"
      direction="ltr"
      size="min(480px, calc(100vw - 24px))"
      class="sop-workflow-drawer"
      :destroy-on-close="false"
    >
      <div id="sop-workflow-picker-panel">
        <div
          v-if="workflowError && workflowPickerOpen"
          class="sop-error"
          role="alert"
        >
          {{ workflowError }}
        </div>
        <SopWorkflowList
          v-if="overview"
          :workflows="overview.workflows"
          :selected-id="selectedId"
          :busy="workflowBusy"
          compact
          hide-create
          @select="selectWorkflow"
          @copy="copyWorkflow"
          @status="setWorkflowStatus"
          @delete="deleteWorkflow"
        />
      </div>
    </el-drawer>
    <el-drawer
      v-model="globalBindingsOpen"
      title="Harness 授权"
      size="min(620px, 100vw)"
      :before-close="closeBindings"
      class="sop-access-drawer"
    >
      <SopHarnessBindings ref="harnessPanel" v-if="globalBindingsOpen" />
    </el-drawer>
    <div v-if="error" class="sop-error" role="alert">
      <p>{{ error }}</p>
      <el-button :disabled="loading" @click="refresh">重试连接</el-button>
    </div>
    <el-skeleton
      v-if="loading && !overview"
      :rows="8"
      animated
      class="sop-panel sop-loading"
    />
    <div
      v-if="workflowError && !workflowPickerOpen"
      class="sop-error"
      role="alert"
    >
      <p>{{ workflowError }}</p>
      <el-button
        v-if="selectedId"
        :disabled="workflowLoading"
        @click="loadWorkflow(selectedId)"
        >重试加载工作流</el-button
      >
    </div>
    <el-skeleton
      v-if="workflowLoading && selectedWorkflow?.id !== selectedId"
      :rows="6"
      animated
      class="sop-panel sop-loading"
    />
    <div
      v-if="overview && selectedWorkflow && selectedWorkflow.id === selectedId"
      class="sop-studio-tabs"
    >
      <section id="pane-configuration" class="sop-studio-pane">
        <div v-show="!runIdFromQuery" class="sop-draft-layer">
          <SopDefinitionEditor
            @records="showRecords"
            ref="definitionEditor"
            :key="selectedWorkflow.id"
            :workflow-id="selectedWorkflow.id"
            :template="selectedWorkflow.template"
            :skills="overview.skills"
            :mcps="overview.mcps"
            :lifecycle-busy="workflowBusy"
            @saved="acceptTemplate"
            @dirty="configurationDirty = $event"
            :focused="focused"
            @toggle-focus="toggleFocus"
            @exit-focus="focused && toggleFocus()"
            @save-template="templateLibrary?.openSnapshot($event)"
            @export-config="templateLibrary?.exportCurrent($event)"
            @open-node-library="templateLibrary?.openLibrary('node')"
          />
        </div>
        <template v-if="runIdFromQuery">
          <SopRunDetail
            v-if="selectedRun?.id === runIdFromQuery"
            :key="selectedRun.id"
            :run="selectedRun"
            :focused="focused"
            @records="showRecords"
            @toggle-focus="toggleFocus"
            @exit-focus="focused && toggleFocus()"
            @updated="acceptRun"
            @refresh="loadRun(runIdFromQuery)"
          />
          <el-skeleton v-else-if="runLoading" :rows="5" animated />
          <div v-if="runError" class="sop-error sop-run-error" role="alert">
            {{ runError }}
            <el-button @click="loadRun(runIdFromQuery)">重试加载</el-button>
          </div>
        </template>
      </section>
      <el-drawer
        v-model="reviewOpen"
        :title="sections[reviewKind]"
        size="min(700px, 100vw)"
        append-to-body
        class="sop-review-drawer"
        :before-close="closeReview"
        destroy-on-close
      >
        <SopVersionHistory
          v-if="reviewKind === 'history'"
          :key="selectedWorkflow.id"
          ref="historyPanel"
          :workflow-id="selectedWorkflow.id"
          :template="selectedWorkflow.template"
          :configuration-dirty="configurationDirty"
          @restored="acceptTemplate"
          @finished="finishRestore"
        />
        <SopFeedbackPanel
          v-else
          ref="feedbackPanel"
          :key="'feedback-' + selectedWorkflow.id"
          :workflow-id="selectedWorkflow.id"
          :runs="workflowRuns"
          :workflow-name="selectedWorkflow.name"
          :runs-error="recordsError"
          :current-run-id="runIdFromQuery ?? undefined"
          @open-run="showFeedbackRun"
        />
      </el-drawer>
    </div>
    <section
      v-else-if="overview && runIdFromQuery"
      class="sop-panel sop-loading"
    >
      <div v-if="runError" class="sop-error" role="alert">{{ runError }}</div>
      <SopRunDetail
        v-if="selectedRun && selectedRun.id === runIdFromQuery"
        :key="selectedRun.id"
        :run="selectedRun"
        @updated="acceptRun"
        @records="showRecords"
        @refresh="loadRun(runIdFromQuery)"
      />
      <el-skeleton v-else-if="runLoading" :rows="6" animated />
    </section>
    <section
      v-else-if="
        overview && !selectedWorkflow && !workflowLoading && !selectedId
      "
      class="sop-studio-empty"
    >
      <div class="sop-studio-empty-symbol" aria-hidden="true">
        <svg
          viewBox="0 0 40 40"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        >
          <rect x="4" y="15" width="10" height="10" rx="3" />
          <rect x="26" y="4" width="10" height="10" rx="3" />
          <rect x="26" y="26" width="10" height="10" rx="3" />
          <path
            d="M14 20h5a3 3 0 0 0 3-3v-5a3 3 0 0 1 3-3h1M19 20a3 3 0 0 1 3 3v5a3 3 0 0 0 3 3h1"
          />
        </svg>
      </div>
      <h2>从一张空白画布开始</h2>
      <p>新建工作流，添加节点，编排适合自己的 SOP。</p>
      <el-button :disabled="workflowBusy" @click="workflowPickerOpen = true"
        >管理已有工作流</el-button
      >
      <el-button @click="globalBindingsOpen = true">Harness 授权管理</el-button>
    </section>
  </div>
</template>
