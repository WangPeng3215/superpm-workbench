<script setup lang="ts">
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
const templateLibrary = ref<InstanceType<typeof SopTemplateLibrary>>();
const capabilityCenter = ref<InstanceType<typeof SopCapabilityCenter>>();
const lifecyclePending = ref(false);
const configurationDirty = ref(false);
const activeTab = ref(route.query.run ? "runs" : "configuration");
const workflowPickerOpen = ref(false);
const globalBindingsOpen = ref(false);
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
const runs = computed(() =>
  (overview.value?.runs ?? []).filter(
    (run) =>
      (!selectedId.value ||
        (!run.workflowId && selectedId.value.startsWith("legacy-")) ||
        run.workflowId === selectedId.value) &&
      (!keyword.value.trim() ||
        run.title.toLowerCase().includes(keyword.value.trim().toLowerCase())),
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
  activeTab.value = "configuration";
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
      selectedRun.value = value;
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
  activeTab.value = "runs";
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
watch(runIdFromQuery, (id) => {
  if (id) {
    activeTab.value = "runs";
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
    :class="{ 'is-configuring': activeTab === 'configuration' }"
  >
    <header class="sop-studio-heading">
      <div class="sop-studio-identity">
        <span class="sop-studio-mark" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
          >
            <rect x="3" y="3" width="6" height="6" rx="1.5" />
            <rect x="15" y="15" width="6" height="6" rx="1.5" />
            <path d="M6 9v6a3 3 0 0 0 3 3h6M9 6h6a3 3 0 0 1 3 3v6" />
          </svg>
        </span>
        <h1>SOP 工作流</h1>
        <span class="sop-studio-divider" aria-hidden="true"></span>
        <button
          class="sop-workflow-picker"
          aria-label="工作流管理"
          :aria-expanded="workflowPickerOpen"
          aria-controls="sop-workflow-picker-panel"
          :title="selectedWorkflow?.name || '选择工作流'"
          :disabled="!overview"
          @click="workflowPickerOpen = true"
        >
          <span>{{ selectedWorkflow?.name || "选择工作流" }}</span>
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
      </div>
      <div class="sop-studio-heading-actions">
        <el-button
          :disabled="!overview || workflowBusy"
          @click="createWorkflow"
        >
          <svg
            class="sop-studio-button-icon"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            aria-hidden="true"
          >
            <path d="M8 3v10M3 8h10" />
          </svg>
          新建空白工作流
        </el-button>
        <el-dropdown
          trigger="click"
          :disabled="!overview || workflowBusy || lifecyclePending"
        >
          <el-button
            class="sop-studio-new-options"
            aria-label="更多新建选项"
            :disabled="!overview || workflowBusy || lifecyclePending"
            >⌄</el-button
          >
          <template #dropdown
            ><el-dropdown-menu>
              <el-dropdown-item
                @click="templateLibrary?.openLibrary('workflow')"
                >从模板新建</el-dropdown-item
              >
              <el-dropdown-item @click="templateLibrary?.openImport()"
                >导入配置</el-dropdown-item
              >
            </el-dropdown-menu></template
          >
        </el-dropdown>
        <el-button
          :disabled="!overview || workflowBusy || lifecyclePending"
          @click="templateLibrary?.openLibrary('workflow')"
          >模板库</el-button
        >
        <el-button :disabled="!overview" @click="capabilityCenter?.openCenter()"
          >能力中心</el-button
        >
        <el-button
          class="sop-studio-refresh"
          :loading="loading"
          :disabled="loading"
          aria-label="刷新"
          title="刷新"
          @click="refresh"
        >
          <svg
            v-if="!loading"
            viewBox="0 0 18 18"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            aria-hidden="true"
          >
            <path d="M14.7 6a6 6 0 1 0 .3 5M14.7 2.7V6h-3.3" />
          </svg>
        </el-button>
      </div>
    </header>
    <SopCapabilityCenter
      ref="capabilityCenter"
      @changed="refreshCapabilities"
    />
    <SopTemplateLibrary
      v-if="overview"
      ref="templateLibrary"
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
      size="min(760px, 100vw)"
      class="sop-workflow-drawer"
    >
      <SopHarnessBindings v-if="globalBindingsOpen" />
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
    <el-tabs
      v-if="overview && selectedWorkflow && selectedWorkflow.id === selectedId"
      v-model="activeTab"
      class="sop-tabs sop-studio-tabs"
    >
      <el-tab-pane
        name="configuration"
        :label="configurationDirty ? 'SOP 配置 · 未保存' : 'SOP 配置'"
        ><SopDefinitionEditor
          ref="definitionEditor"
          :key="selectedWorkflow.id"
          :workflow-id="selectedWorkflow.id"
          :template="selectedWorkflow.template"
          :skills="overview.skills"
          :mcps="overview.mcps"
          :lifecycle-busy="workflowBusy"
          @saved="acceptTemplate"
          @dirty="configurationDirty = $event"
          @save-template="templateLibrary?.openSnapshot($event)"
          @export-config="templateLibrary?.exportCurrent($event)"
          @open-node-library="templateLibrary?.openLibrary('node')"
        />
      </el-tab-pane>
      <el-tab-pane name="history" label="版本历史">
        <SopVersionHistory
          :key="selectedWorkflow.id"
          :workflow-id="selectedWorkflow.id"
          :template="selectedWorkflow.template"
          :configuration-dirty="configurationDirty"
          @restored="acceptTemplate"
        />
      </el-tab-pane>
      <el-tab-pane name="bindings" label="Harness 授权">
        <SopHarnessBindings />
      </el-tab-pane>
      <el-tab-pane name="feedback" label="干预反馈">
        <SopFeedbackPanel
          :key="selectedWorkflow.id"
          :workflow-id="selectedWorkflow.id"
          :runs="runs"
          @open-run="openRun"
        />
      </el-tab-pane>
      <el-tab-pane name="runs" label="试跑工作区">
        <div class="sop-toolbar sop-trial-toolbar">
          <div>
            <strong>试跑记录</strong>
            <p class="sop-muted">
              Harness 创建并执行试跑；这里查看固定版本、产物和操作记录。
            </p>
          </div>
        </div>
        <el-alert
          v-if="!selectedWorkflow.template.published"
          title="还没有已发布版本，请先在“SOP 配置”中保存并发布。"
          type="info"
          :closable="false"
          show-icon
        />
        <div class="sop-trial-grid">
          <aside class="sop-panel sop-runs" aria-label="试跑记录列表">
            <div class="sop-runs-search">
              <el-input
                v-model="keyword"
                aria-label="搜索试跑"
                placeholder="搜索试跑名称"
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
                  <strong>{{ run.title }}</strong
                  ><span
                    >{{ run.workflowName }} ·
                    {{ runStatusLabels[run.status] }} · SOP v{{
                      run.sopVersion
                    }}</span
                  ><small>{{ currentName(run) }}</small
                  ><small>{{ formatSopDate(run.updatedAt) }}</small>
                </button>
              </li>
            </ol>
            <el-empty
              v-else
              :description="keyword.trim() ? '没有匹配的试跑' : '尚无试跑记录'"
              :image-size="64"
            />
          </aside>
          <div class="sop-trial-content" :aria-busy="runLoading">
            <div v-if="runError" class="sop-error" role="alert">
              <p>{{ runError }}</p>
              <el-button @click="runIdFromQuery && loadRun(runIdFromQuery)"
                >重试加载</el-button
              >
            </div>
            <el-skeleton
              v-if="
                runLoading &&
                (!selectedRun || selectedRun.id !== runIdFromQuery)
              "
              :rows="8"
              animated
              class="sop-panel sop-loading"
            /><SopRunDetail
              v-if="selectedRun && selectedRun.id === runIdFromQuery"
              :key="selectedRun.id"
              :run="selectedRun"
              @refresh="runIdFromQuery && loadRun(runIdFromQuery)"
            />
            <section
              v-else-if="!runLoading && !runError"
              class="sop-panel sop-trial-empty"
            >
              <el-empty
                description="选择一条记录；新试跑请在 Agent Harness 中启动"
                :image-size="88"
              />
              <p class="sop-muted">
                superPM 管理 SOP 编辑、发布版本、Harness 授权和运行记录；Harness
                负责完整执行流程。
              </p>
            </section>
          </div>
        </div>
      </el-tab-pane>
    </el-tabs>
    <section
      v-else-if="overview && runIdFromQuery"
      class="sop-panel sop-loading"
    >
      <div v-if="runError" class="sop-error" role="alert">{{ runError }}</div>
      <SopRunDetail
        v-if="selectedRun && selectedRun.id === runIdFromQuery"
        :key="selectedRun.id"
        :run="selectedRun"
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
