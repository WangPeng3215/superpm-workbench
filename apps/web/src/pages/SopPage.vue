<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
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
} from "@superpm/shared";
import { sopApi } from "../api/sop";
import { errorMessage } from "../api/client";
import SopDefinitionEditor from "../features/sop/SopDefinitionEditor.vue";
import SopHarnessBindings from "../features/sop/SopHarnessBindings.vue";
import SopRunDetail from "../features/sop/SopRunDetail.vue";
import SopVersionHistory from "../features/sop/SopVersionHistory.vue";
import SopFeedbackPanel from "../features/sop/SopFeedbackPanel.vue";
import SopWorkflowList from "../features/sop/SopWorkflowList.vue";
import { formatSopDate, runStatusLabels } from "../features/sop/model";
import "../features/sop/sop.css";

const route = useRoute();
const router = useRouter();
const overview = ref<SopOverview | null>(null);
const loading = ref(true);
const error = ref("");
const runLoading = ref(false);
const runError = ref("");
const selectedRun = ref<SopRun | null>(null);
const definitionEditor = ref<InstanceType<typeof SopDefinitionEditor>>();
const configurationDirty = ref(false);
const activeTab = ref(route.query.run ? "runs" : "configuration");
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
let runRequest = 0;
let disposed = false;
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
  error.value = "";
  try {
    const value = await sopApi.overview();
    if (disposed || request !== overviewRequest) return;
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
  if (id === selectedId.value || workflowBusy.value) return;
  if (!(await (definitionEditor.value?.confirmLeave() ?? true))) return;
  if (disposed) return;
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
  if (
    workflowBusy.value ||
    !(await (definitionEditor.value?.confirmLeave() ?? true))
  )
    return;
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
  if (
    workflowBusy.value ||
    !(await (definitionEditor.value?.confirmLeave() ?? true))
  )
    return;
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
  <div class="sop-page">
    <header class="sop-page-heading">
      <div>
        <span class="sop-eyebrow">产品工作流 · 独立试验</span>
        <h1>SOP 试验室</h1>
        <p>编辑并发布 SOP，管理 Harness 授权，查看 Harness 执行记录。</p>
      </div>
      <el-button :loading="loading" :disabled="loading" @click="refresh"
        >刷新</el-button
      >
    </header>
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
    <SopWorkflowList
      v-if="overview"
      :workflows="overview.workflows"
      :selected-id="selectedId"
      :busy="workflowBusy"
      @create="createWorkflow"
      @select="selectWorkflow"
      @copy="copyWorkflow"
      @status="setWorkflowStatus"
      @delete="deleteWorkflow"
    />
    <div v-if="workflowError" class="sop-error" role="alert">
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
      class="sop-tabs"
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
          @saved="acceptTemplate"
          @dirty="configurationDirty = $event" /><SopVersionHistory
          :key="selectedWorkflow.id"
          :workflow-id="selectedWorkflow.id"
          :template="selectedWorkflow.template"
          :configuration-dirty="configurationDirty"
          @restored="acceptTemplate" /><SopHarnessBindings
      /></el-tab-pane>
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
    <SopHarnessBindings
      v-else-if="overview && !selectedWorkflow && !workflowLoading"
    />
  </div>
</template>
