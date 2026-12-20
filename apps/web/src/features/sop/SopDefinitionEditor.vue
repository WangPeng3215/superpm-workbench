<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  sopGraph,
  toSopNodeConfig,
  toSopWorkflowConfig,
  type SopConfigFile,
  type SopNodeConfigFile,
  type SopNode,
  type SopDefinitionInput,
  type SopSkillSummary,
  type SopMcp,
  type SopTemplate,
} from "@superpm/shared";
import SopWorkflowCanvas from "./SopWorkflowCanvas.vue";
import "./sop-editor.css";
import "./sop-validation.css";
import { sopApi } from "../../api/sop";
import { ApiError, errorMessage } from "../../api/client";
import { authStore } from "../../stores/auth";
import {
  cloneDefinition,
  definitionIssues,
  readDefinitionDraft,
  removeDefinitionDraft,
  saveDefinitionDraft,
} from "./model";

const props = defineProps<{
  workflowId?: string;
  template: SopTemplate;
  skills: SopSkillSummary[];
  mcps?: SopMcp[];
  lifecycleBusy?: boolean;
  focused?: boolean;
}>();
const emit = defineEmits<{
  saved: [value: SopTemplate];
  dirty: [value: boolean];
  "save-template": [value: SopConfigFile];
  "export-config": [value: SopConfigFile];
  "open-node-library": [];
  records: [];
  "toggle-focus": [];
  "exit-focus": [];
}>();
const editableDefinition = (value: SopDefinitionInput): SopDefinitionInput => ({
  ...cloneDefinition(value),
  nodes: value.nodes.map(({ enabled: _enabled, ...item }) =>
    JSON.parse(JSON.stringify(item)),
  ),
});
const draft = ref<SopDefinitionInput>(editableDefinition(props.template.draft));
const base = ref(JSON.stringify(draft.value));
const baseVersion = ref(props.template.version);
const selected = ref<string | undefined>(draft.value.nodes[0]?.id);
const inspectorOpen = ref(false);
const inspectorTab = ref<"node" | "workflow">(
  draft.value.nodes.length ? "node" : "workflow",
);
const busy = ref(false);
const editingBusy = computed(() => busy.value || props.lifecycleBusy);
const error = ref("");
const restored = ref(false);
const storageFailed = ref(false);
const showValidation = ref(false);
const validationOpen = ref(false);
const conflict = ref(false);
const summary = ref<HTMLElement>();
const canvas = ref<InstanceType<typeof SopWorkflowCanvas>>();
const workflowId = computed(
  () => props.workflowId ?? props.template.workflowId,
);
let editorEpoch = 0;
let disposed = false;
const currentRequest = (id: string | undefined, epoch: number) =>
  !disposed && id === workflowId.value && epoch === editorEpoch;
const selectedIndex = computed(() =>
  draft.value.nodes.findIndex((item) => item.id === selected.value),
);
const node = computed(() => draft.value.nodes[selectedIndex.value]);
const missingNodeSkills = computed(
  () =>
    node.value?.skillIds.filter(
      (id) => !props.skills.some((skill) => skill.id === id),
    ) ?? [],
);
const missingNodeMcps = computed(() =>
  (node.value?.mcpIds ?? []).filter(
    (id) => !(props.mcps ?? []).some((mcp) => mcp.id === id),
  ),
);
const dirty = computed(() => JSON.stringify(draft.value) !== base.value);
const validationMode = ref<"draft" | "publish">("publish");
const issues = computed(() =>
  showValidation.value
    ? definitionIssues(
        draft.value,
        props.skills,
        validationMode.value,
        props.mcps,
      )
    : [],
);
const fieldError = (field: string, nodeIndex?: number) =>
  issues.value.find(
    (item) => item.field === field && item.nodeIndex === nodeIndex,
  )?.message ?? "";

function restoreLocal() {
  const account = authStore.user?.id;
  if (account == null) return;
  try {
    const local = workflowId.value
      ? readDefinitionDraft(
          localStorage,
          account,
          workflowId.value,
          baseVersion.value,
        )
      : readDefinitionDraft(localStorage, account, baseVersion.value);
    if (local && JSON.stringify(local) !== base.value) {
      draft.value = local;
      restored.value = true;
      selected.value = local.nodes[0]?.id;
    }
  } catch {
    storageFailed.value = true;
  }
}
restoreLocal();
watch(
  draft,
  () => {
    if (authStore.user?.id == null) return;
    if (!dirty.value) {
      clearStored(baseVersion.value);
      return;
    }
    try {
      storageFailed.value = !(workflowId.value
        ? saveDefinitionDraft(
            localStorage,
            authStore.user.id,
            workflowId.value,
            baseVersion.value,
            draft.value,
          )
        : saveDefinitionDraft(
            localStorage,
            authStore.user.id,
            baseVersion.value,
            draft.value,
          ));
    } catch {
      storageFailed.value = true;
    }
  },
  { deep: true },
);
watch(dirty, (value) => emit("dirty", value), { immediate: true });
watch(
  () => [workflowId.value, props.template] as const,
  ([id, value], previous) => {
    if (id && value.workflowId && value.workflowId !== id) return;
    if (previous && previous[0] !== id) {
      ++editorEpoch;
      installTemplate(value);
      restoreLocal();
      busy.value = false;
      error.value = "";
      showValidation.value = false;
      validationOpen.value = false;
      return;
    }
    // Refreshes update remote metadata, but never replace a live editor draft.
    if (!dirty.value) installTemplate(value);
  },
);

function installTemplate(value: SopTemplate) {
  draft.value = editableDefinition(value.draft);
  base.value = JSON.stringify(draft.value);
  baseVersion.value = value.version;
  if (!draft.value.nodes.some((item) => item.id === selected.value))
    selected.value = draft.value.nodes[0]?.id;
  conflict.value = false;
  restored.value = false;
}
function acceptSavedTemplate(
  value: SopTemplate,
  expectedVersion: number,
  submittedDraft: string,
) {
  if (value.version < Math.max(baseVersion.value, props.template.version)) {
    conflict.value = true;
    error.value =
      "服务器配置已有更新。你的编辑已保留，请复制草稿留存，再载入服务器版本后重新核对。";
    return false;
  }
  const pendingDraft =
    JSON.stringify(draft.value) !== submittedDraft
      ? cloneDefinition(draft.value)
      : null;
  clearStored(expectedVersion);
  installTemplate(value);
  if (pendingDraft) draft.value = pendingDraft;
  emit("saved", value);
  return true;
}
function clearStored(version: number) {
  try {
    if (authStore.user?.id != null)
      removeDefinitionDraft(
        localStorage,
        authStore.user.id,
        workflowId.value ?? version,
        workflowId.value ? version : undefined,
      );
  } catch {
    /* Optional storage. */
  }
}
async function validate(mode: "draft" | "publish" = "publish") {
  validationMode.value = "publish";
  showValidation.value = true;
  const errors = definitionIssues(draft.value, props.skills, mode, props.mcps);
  if (mode === "publish" || errors.length) validationOpen.value = true;
  if (errors.length) {
    await revealIssue(errors[0]?.nodeIndex);
    await nextTick();
    summary.value?.focus();
    return false;
  }
  return true;
}
async function check() {
  if (editingBusy.value) return;
  await validate();
}
async function save() {
  const id = workflowId.value;
  const epoch = editorEpoch;
  if (
    editingBusy.value ||
    !(await validate("draft")) ||
    !currentRequest(id, epoch) ||
    editingBusy.value
  )
    return;
  const expectedVersion = baseVersion.value;
  const submittedDraft = cloneDefinition(draft.value);
  busy.value = true;
  error.value = "";
  try {
    const value = id
      ? (
          await sopApi.saveWorkflow(id, {
            expectedVersion,
            definition: submittedDraft,
          })
        ).template
      : await sopApi.saveDefinition(expectedVersion, submittedDraft);
    if (!currentRequest(id, epoch)) return;
    if (
      acceptSavedTemplate(
        value,
        expectedVersion,
        JSON.stringify(submittedDraft),
      )
    )
      ElMessage.success("SOP 草稿已保存");
  } catch (cause) {
    if (!currentRequest(id, epoch)) return;
    conflict.value = cause instanceof ApiError && cause.status === 409;
    error.value = conflict.value
      ? "服务器配置已有更新。你的编辑已保留，请复制草稿留存，再载入服务器版本后核对修改。"
      : errorMessage(cause);
  } finally {
    if (currentRequest(id, epoch)) busy.value = false;
  }
}
async function publish() {
  if (dirty.value || editingBusy.value) return;
  const expectedVersion = baseVersion.value;
  const id = workflowId.value;
  const epoch = editorEpoch;
  const reviewedDraft = JSON.stringify(draft.value);
  if (!(await validate())) return;
  const changed = () =>
    editingBusy.value ||
    !currentRequest(id, epoch) ||
    dirty.value ||
    baseVersion.value !== expectedVersion ||
    JSON.stringify(draft.value) !== reviewedDraft;
  if (changed()) {
    error.value = "配置已有更新，请重新核对并保存后发布。";
    return;
  }
  try {
    await ElMessageBox.confirm(
      "发布后，之后启动的工作流将使用这份配置及当前 Skill 和 MCP 要求。已有运行仍使用原版本。",
      "发布 SOP 版本",
      { confirmButtonText: "发布版本", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  if (changed()) {
    error.value = "配置已有更新，请重新核对并保存后发布。";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    const value = id
      ? (await sopApi.publishWorkflow(id, { expectedVersion })).template
      : await sopApi.publishDefinition(expectedVersion);
    if (!currentRequest(id, epoch)) return;
    if (acceptSavedTemplate(value, expectedVersion, reviewedDraft))
      ElMessage.success("SOP 版本已发布，可以开始运行");
  } catch (cause) {
    if (!currentRequest(id, epoch)) return;
    conflict.value = cause instanceof ApiError && cause.status === 409;
    error.value = errorMessage(cause);
  } finally {
    if (currentRequest(id, epoch)) busy.value = false;
  }
}
async function copyDraft() {
  try {
    await navigator.clipboard.writeText(JSON.stringify(draft.value, null, 2));
    ElMessage.success("配置草稿已复制");
  } catch {
    error.value = "无法写入剪贴板，请保留当前页面并检查浏览器剪贴板权限。";
  }
}
async function reloadServer() {
  if (editingBusy.value) return;
  try {
    await ElMessageBox.confirm(
      "当前编辑仍保留在原版本的本机草稿中。载入后，请对照已复制的草稿重新核对修改。",
      "载入服务器配置",
      { confirmButtonText: "载入", cancelButtonText: "继续编辑" },
    );
  } catch {
    return;
  }
  if (editingBusy.value || disposed) return;
  busy.value = true;
  const id = workflowId.value;
  const epoch = editorEpoch;
  try {
    const value = id ? await sopApi.getWorkflow(id) : await sopApi.overview();
    if (!currentRequest(id, epoch)) return;
    installTemplate(value.template);
    emit("saved", value.template);
    error.value = "";
    showValidation.value = validationOpen.value;
  } catch (cause) {
    if (!currentRequest(id, epoch)) return;
    error.value = errorMessage(cause);
  } finally {
    if (currentRequest(id, epoch)) busy.value = false;
  }
}
async function confirmLeave() {
  if (!dirty.value) return true;
  try {
    await ElMessageBox.confirm(
      storageFailed.value
        ? "当前配置尚未保存，本机草稿存储也不可用。离开会丢失编辑。"
        : "当前配置尚未保存到服务器，已保留为当前账号的本机草稿。确认离开？",
      "配置尚未保存",
      {
        type: "warning",
        confirmButtonText: "离开",
        cancelButtonText: "继续编辑",
      },
    );
    return true;
  } catch {
    return false;
  }
}
const onBeforeUnload = (event: BeforeUnloadEvent) => {
  if (dirty.value) {
    event.preventDefault();
    event.returnValue = "";
  }
};
onMounted(() => window.addEventListener("beforeunload", onBeforeUnload));
onBeforeUnmount(() => {
  disposed = true;
  ++editorEpoch;
  window.removeEventListener("beforeunload", onBeforeUnload);
});
defineExpose({
  addNode,
  save,
  publish,
  showInspector,
  requestSnapshot,
  busy,
  restored,
  draftName: computed(() => draft.value.name),
  confirmLeave,
  isDirty: () => dirty.value,
  isBusy: () => Boolean(editingBusy.value),
  getContext: () => editorEpoch,
  getDraftFingerprint: () => JSON.stringify(draft.value),
  insertTemplateNode,
});

function requestSnapshot(
  kind: "node" | "workflow",
  action: "save-template" | "export-config" = "save-template",
) {
  if (editingBusy.value || (kind === "node" && !node.value)) return;
  if (kind === "node" && node.value?.branch)
    ElMessage.info("单节点模板只保留节点配置，完整分支请保存为工作流模板");
  try {
    const config =
      kind === "node"
        ? toSopNodeConfig(node.value!)
        : toSopWorkflowConfig(draft.value);
    if (action === "save-template") emit("save-template", config);
    else emit("export-config", config);
  } catch {
    error.value = "当前配置结构不完整，请检查字段后重试。";
  }
}
function insertTemplateNode(config: SopNodeConfigFile, context = editorEpoch) {
  if (editingBusy.value || disposed || context !== editorEpoch) return false;
  const item = {
    ...JSON.parse(JSON.stringify(config.content)),
    id: crypto.randomUUID(),
  } as SopNode;
  materialize();
  item.nextIds = [];
  draft.value.nodes.push(item);
  selectNode(item.id);
  return true;
}
function removeMissingSkill(id: string) {
  if (editingBusy.value || !node.value) return;
  node.value.skillIds = node.value.skillIds.filter((value) => value !== id);
}
function removeMissingMcp(id: string) {
  if (editingBusy.value || !node.value) return;
  node.value.mcpIds = (node.value.mcpIds ?? []).filter((value) => value !== id);
}

function selectNode(id: string, openInspector = true) {
  if (!draft.value.nodes.some((item) => item.id === id)) return;
  selected.value = id;
  if (openInspector) {
    inspectorOpen.value = true;
    inspectorTab.value = "node";
  }
}
function showInspector(tab: "node" | "workflow") {
  inspectorTab.value = tab;
  inspectorOpen.value = true;
}
async function revealIssue(nodeIndex?: number) {
  if (nodeIndex !== undefined) {
    const id = draft.value.nodes[nodeIndex]?.id;
    if (id) {
      selectNode(id);
      await nextTick();
      const panel = summary.value;
      const obscuredHeight = panel?.parentElement
        ? panel.parentElement.clientHeight - panel.offsetTop
        : 0;
      canvas.value?.focusNode(id, obscuredHeight + 24);
    }
  } else showInspector("workflow");
}
function blankNode(): SopNode {
  return {
    id: crypto.randomUUID(),
    name: "",
    goal: "",
    prompt: "",
    input: "",
    output: "",
    deliveryFormat: "markdown",
    completion: "",
    questions: "",
    skillIds: [],
    executionMode: "ai_review",
    skippable: false,
  };
}
const graph = computed(() => sopGraph(draft.value.nodes));
function materialize() {
  if (graph.value.explicit) return;
  const { outgoing } = graph.value;
  for (const n of draft.value.nodes) {
    n.nextIds = [...outgoing.get(n.id)!];
    if (n.branch) delete n.branch.joinId;
  }
}
const targets = computed(() =>
  node.value ? (graph.value.outgoing.get(node.value.id) ?? []) : [],
);
function setTargets(id: string, ids: string[]) {
  if (editingBusy.value) return;
  const n = draft.value.nodes.find((item) => item.id === id);
  if (
    !n ||
    ids.some((to) => !graph.value.incoming.has(to)) ||
    new Set(ids).size !== ids.length
  )
    return;
  const seen = new Set<string>();
  const queue = [...ids];
  while (queue.length) {
    const target = queue.pop()!;
    if (target === id) {
      ElMessage.warning("不能连接到自身或形成循环");
      return;
    }
    if (!seen.has(target)) {
      seen.add(target);
      queue.push(...(graph.value.outgoing.get(target) ?? []));
    }
  }
  materialize();
  n.nextIds = ids;
  if (n.branch && !ids.includes(n.branch.otherwiseId))
    n.branch.otherwiseId = ids[1] ?? "";
}
function connect(id: string, to: string) {
  const ids = graph.value.outgoing.get(id) ?? [];
  if (ids.includes(to)) {
    ElMessage.warning("这两个节点已经连接");
    return;
  }
  setTargets(id, [...ids, to]);
}
function disconnect(id: string, to: string) {
  setTargets(
    id,
    (graph.value.outgoing.get(id) ?? []).filter((target) => target !== to),
  );
}
function toggleBranch() {
  const n = node.value;
  if (!n || editingBusy.value) return;
  materialize();
  if (n.branch) delete n.branch;
  else
    n.branch = {
      source: "output",
      operator: "equals",
      value: "",
      otherwiseId: n.nextIds?.[1] ?? "",
    };
}
function addNode(afterId?: string) {
  if (editingBusy.value) return;
  const item = blankNode();
  const index =
    afterId === undefined
      ? draft.value.nodes.length
      : draft.value.nodes.findIndex((n) => n.id === afterId) + 1;
  if (afterId !== undefined && index === 0) return;
  materialize();
  item.nextIds = [];
  draft.value.nodes.splice(index, 0, item);
  if (afterId) connect(afterId, item.id);
  selectNode(item.id);
}
function duplicateNode() {
  if (editingBusy.value || !node.value) return;
  const item: SopNode = {
    ...JSON.parse(JSON.stringify(node.value)),
    id: crypto.randomUUID(),
  };
  delete item.branch;
  materialize();
  item.nextIds = [];
  const source = node.value.id;
  draft.value.nodes.splice(selectedIndex.value + 1, 0, item);
  connect(source, item.id);
  selectNode(item.id);
}
function deleteNode() {
  if (editingBusy.value || !node.value) return;
  const index = selectedIndex.value;
  materialize();
  const id = node.value.id;
  for (const n of draft.value.nodes) {
    n.nextIds = n.nextIds!.filter((to) => to !== id);
    if (n.branch?.otherwiseId === id) n.branch.otherwiseId = "";
  }
  draft.value.nodes.splice(index, 1);
  selected.value =
    draft.value.nodes[Math.min(index, draft.value.nodes.length - 1)]?.id;
}
const modes = [
  {
    value: "ai_auto",
    label: "AI 自动执行",
    hint: "Harness 自检通过后，按已发布配置显式确认并推进。",
  },
  {
    value: "ai_review",
    label: "AI 执行后人工确认",
    hint: "提交后等待用户明确确认；可通过 Harness 或已授权管理操作确认。",
  },
  {
    value: "human",
    label: "人工执行",
    hint: "等待用户完成工作并提供实际结果；Harness 不代替用户执行。",
  },
] as const;

const fields: {
  key: "goal" | "prompt" | "input" | "output" | "completion" | "questions";
  label: string;
  rows: number;
  hint: string;
}[] = [
  {
    key: "prompt",
    label: "节点提示词",
    rows: 4,
    hint: "为 Harness 提供本节点执行要求",
  },
  {
    key: "goal",
    label: "节点目标",
    rows: 2,
    hint: "说明这一阶段需要解决什么问题",
  },
  {
    key: "input",
    label: "所需输入",
    rows: 3,
    hint: "说明需要哪些真实资料和前序结论",
  },
  {
    key: "output",
    label: "预期输出",
    rows: 3,
    hint: "说明本节点应提交哪些产物",
  },
  {
    key: "completion",
    label: "完成条件",
    rows: 3,
    hint: "写出用户可以据此确认通过的标准",
  },
  {
    key: "questions",
    label: "追问策略",
    rows: 3,
    hint: "资料不足时如何追问；每轮最多三个问题",
  },
];
</script>

<template>
  <div class="sop-definition sop-editor">
    <el-alert
      v-if="storageFailed"
      type="warning"
      :closable="false"
      title="本机草稿存储不可用，请及时保存配置。"
      show-icon
    />
    <div v-if="error" class="sop-error sop-editor-notice" role="alert">
      <p>{{ error }}</p>
      <div v-if="conflict" class="sop-actions">
        <el-button @click="copyDraft">复制我的草稿</el-button>
        <el-button :disabled="editingBusy" @click="reloadServer"
          >载入服务器版本</el-button
        >
      </div>
    </div>
    <div
      class="sop-editor-workspace"
      :class="{ 'inspector-closed': !inspectorOpen }"
    >
      <div class="sop-editor-canvas-area">
        <SopWorkflowCanvas
          ref="canvas"
          :focused="focused"
          @toggle-focus="emit('toggle-focus')"
          @records="emit('records')"
          @check="check"
          @insert-after="addNode"
          :inspecting="inspectorOpen && inspectorTab === 'node'"
          :nodes="draft.nodes"
          :selected-id="selected"
          :workflow-id="workflowId"
          :account-id="authStore.user?.id"
          :disabled="editingBusy"
          :invalid-node-ids="
            issues.flatMap((issue) =>
              issue.nodeIndex !== undefined && draft.nodes[issue.nodeIndex]
                ? [draft.nodes[issue.nodeIndex]!.id]
                : [],
            )
          "
          @select="selectNode"
          @exit-focus="emit('exit-focus')"
          @clear="
            inspectorOpen = false;
            selected = undefined;
          "
          @duplicate="
            (id) => {
              selectNode(id, false);
              duplicateNode();
            }
          "
          @remove="
            (id) => {
              selectNode(id, false);
              deleteNode();
            }
          "
          @add="addNode"
          @connect="connect"
          @disconnect="disconnect"
        />
        <section
          v-if="validationOpen"
          ref="summary"
          class="sop-validation-panel"
          :class="{ 'has-issues': issues.length }"
          role="region"
          aria-label="配置校验结果"
          tabindex="-1"
        >
          <div class="sop-validation-heading">
            <strong aria-live="polite">{{
              issues.length
                ? `请先修正 ${issues.length} 项配置`
                : "配置校验通过，可以保存并发布"
            }}</strong>
            <button
              type="button"
              class="sop-validation-close"
              aria-label="关闭校验结果"
              @click="validationOpen = false"
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
          <ol v-if="issues.length" class="sop-validation-list">
            <li v-for="(issue, index) in issues" :key="index">
              <button
                type="button"
                class="sop-validation-issue"
                @click="revealIssue(issue.nodeIndex)"
              >
                {{
                  issue.nodeIndex !== undefined
                    ? "节点 " + (issue.nodeIndex + 1) + "："
                    : "工作流："
                }}{{ issue.message }}
              </button>
            </li>
          </ol>
        </section>
      </div>
      <aside
        v-show="inspectorOpen"
        class="sop-editor-inspector"
        aria-label="工作流配置"
      >
        <div class="sop-editor-inspector-heading">
          <div
            class="sop-editor-inspector-tabs"
            role="group"
            aria-label="配置类别"
          >
            <button
              :class="{ active: inspectorTab === 'node' }"
              :aria-pressed="inspectorTab === 'node'"
              @click="showInspector('node')"
            >
              节点配置
            </button>
            <button
              :class="{ active: inspectorTab === 'workflow' }"
              :aria-pressed="inspectorTab === 'workflow'"
              @click="showInspector('workflow')"
            >
              工作流设置
            </button>
          </div>
          <button
            class="sop-editor-close"
            aria-label="关闭配置面板"
            @click="inspectorOpen = false"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <path d="m6 6 12 12M6 18 18 6" />
            </svg>
          </button>
        </div>
        <div class="sop-editor-inspector-scroll">
          <el-form
            label-position="top"
            :disabled="editingBusy"
            @submit.prevent="save"
          >
            <div
              v-show="inspectorTab === 'workflow'"
              class="sop-editor-workflow-settings"
            >
              <div class="sop-editor-section-title">
                <span class="sop-eyebrow">基本信息</span>
                <h2>工作流设置</h2>
                <p class="sop-muted">命名这条工作流，说明它要完成的工作。</p>
              </div>
              <el-form-item label="工作流名称" :error="fieldError('name')">
                <el-input
                  v-model="draft.name"
                  aria-label="工作流名称"
                  maxlength="100"
                  show-word-limit
                />
              </el-form-item>
              <el-form-item label="工作流说明">
                <el-input
                  v-model="draft.description"
                  aria-label="工作流说明"
                  type="textarea"
                  :rows="5"
                  maxlength="5000"
                  placeholder="描述适用场景与预期结果"
                />
              </el-form-item>
              <div class="sop-editor-info">
                <strong>发布与执行</strong>
                <p>发布后启动的工作流使用新版本，已有运行保留原始配置。</p>
                <p>
                  拖动输出端口连接节点。多条普通出线依次执行，汇合节点只执行一次。
                </p>
              </div>
            </div>
            <div v-show="inspectorTab === 'node'">
              <template v-if="node">
                <div class="sop-editor-section-title">
                  <span class="sop-eyebrow"
                    >节点 {{ selectedIndex + 1 }} /
                    {{ draft.nodes.length }}</span
                  >
                  <h2>{{ node.name || "未命名节点" }}</h2>
                  <div class="sop-editor-node-actions">
                    <el-button
                      class="sop-insert-mobile"
                      size="small"
                      title="在当前节点后添加"
                      aria-label="在当前节点后添加"
                      :disabled="editingBusy"
                      @click="addNode(node.id)"
                      ><svg
                        width="14"
                        height="14"
                        viewBox="0 0 16 16"
                        stroke="currentColor"
                        stroke-width="1.6"
                      >
                        <path d="M8 2v12M2 8h12" /></svg
                    ></el-button>
                    <el-button
                      size="small"
                      :disabled="editingBusy"
                      @click="requestSnapshot('node')"
                      >保存为节点模板</el-button
                    >
                    <el-button
                      size="small"
                      :disabled="editingBusy"
                      aria-label="复制节点"
                      @click="duplicateNode"
                      >复制</el-button
                    >
                    <el-button
                      size="small"
                      type="danger"
                      text
                      :disabled="editingBusy"
                      aria-label="删除节点"
                      @click="deleteNode"
                      >删除</el-button
                    >
                  </div>
                </div>
                <el-form-item
                  label="节点名称"
                  :error="fieldError('name', selectedIndex)"
                >
                  <el-input
                    v-model="node.name"
                    aria-label="节点名称"
                    maxlength="500"
                    placeholder="为节点命名"
                  />
                </el-form-item>
                <el-form-item label="执行模式">
                  <el-select v-model="node.executionMode" aria-label="执行模式">
                    <el-option
                      v-for="mode in modes"
                      :key="mode.value"
                      :value="mode.value"
                      :label="mode.label"
                    />
                  </el-select>
                  <p class="sop-hint">
                    {{
                      modes.find((mode) => mode.value === node.executionMode)
                        ?.hint
                    }}
                  </p>
                </el-form-item>
                <el-form-item
                  label="后续节点"
                  :error="fieldError('nextIds', selectedIndex)"
                >
                  <el-select
                    multiple
                    filterable
                    :model-value="targets"
                    aria-label="后续节点"
                    placeholder="拖动输出端口或选择目标"
                    @change="setTargets(node.id, $event)"
                  >
                    <el-option
                      v-for="(other, i) in draft.nodes"
                      :key="other.id"
                      :disabled="other.id === node.id"
                      :value="other.id"
                      :label="i + 1 + ' · ' + (other.name || '未命名节点')"
                    />
                  </el-select>
                </el-form-item>
                <section class="sop-branch">
                  <div class="sop-branch-head">
                    <strong>条件分支</strong>
                    <el-switch
                      size="small"
                      aria-label="启用条件分支"
                      :model-value="!!node.branch"
                      :disabled="editingBusy"
                      @change="toggleBranch"
                    />
                  </div>
                  <template v-if="node.branch">
                    <div class="sop-branch-rule">
                      <el-select
                        v-model="node.branch.source"
                        aria-label="判断依据"
                      >
                        <el-option
                          label="已确认产物"
                          value="output"
                        /><el-option label="任务描述" value="brief" />
                      </el-select>
                      <el-select
                        v-model="node.branch.operator"
                        aria-label="判断方式"
                      >
                        <el-option label="等于" value="equals" /><el-option
                          label="包含"
                          value="contains"
                        /><el-option label="不包含" value="excludes" />
                      </el-select>
                    </div>
                    <el-input
                      v-model="node.branch.value"
                      aria-label="判断值"
                      placeholder="填写判断值，如：通过"
                      maxlength="200"
                    />
                    <label>否则进入</label>
                    <el-select
                      v-model="node.branch.otherwiseId"
                      aria-label="否则进入"
                      placeholder="选择一条出线"
                    >
                      <el-option
                        v-for="other in draft.nodes.filter((n) =>
                          targets.includes(n.id),
                        )"
                        :key="other.id"
                        :value="other.id"
                        :label="other.name || '未命名节点'"
                      />
                    </el-select>
                    <p class="sop-hint">
                      请连接两个后续节点。条件成立时走另一条线，汇合时将两条路径连到同一个节点。
                    </p>
                    <p v-if="fieldError('branch', selectedIndex)" role="alert">
                      {{ fieldError("branch", selectedIndex) }}
                    </p>
                  </template>
                </section>
                <el-form-item
                  v-for="field in fields"
                  :key="field.key"
                  :label="field.label"
                  :error="fieldError(field.key, selectedIndex)"
                >
                  <el-input
                    v-model="node[field.key]"
                    :aria-label="field.label"
                    type="textarea"
                    :rows="field.rows"
                    :maxlength="
                      field.key === 'goal'
                        ? 500
                        : field.key === 'prompt'
                          ? 10000
                          : 5000
                    "
                    :placeholder="field.hint"
                    resize="vertical"
                  />
                </el-form-item>
                <el-form-item label="交付格式">
                  <el-select
                    v-model="node.deliveryFormat"
                    aria-label="交付格式"
                  >
                    <el-option
                      v-for="format in [
                        'text',
                        'markdown',
                        'html',
                        'docx',
                        'xlsx',
                      ]"
                      :key="format"
                      :value="format"
                      :label="format.toUpperCase()"
                    />
                  </el-select>
                  <p class="sop-hint">
                    格式作为提示约束；运行继续提交文本内容。
                  </p>
                </el-form-item>
                <el-form-item
                  label="调用 Skill"
                  :error="fieldError('skillIds', selectedIndex)"
                >
                  <el-select
                    v-model="node.skillIds"
                    aria-label="调用 Skill"
                    multiple
                    filterable
                    clearable
                    placeholder="可不选择 Skill"
                    style="width: 100%"
                  >
                    <el-option
                      v-for="skill in skills"
                      :key="skill.id"
                      :value="skill.id"
                      :label="skill.name + ' · v' + skill.version"
                    >
                      <span>{{ skill.name }}</span><span class="sop-option-meta"
                        >v{{ skill.version }} ·
                        {{
                          skill.origin === "local_directory"
                            ? "我的"
                            : skill.delivery === "managed"
                              ? "内置"
                              : "本机"
                        }}</span
                      >
                    </el-option>
                  </el-select>
                  <p class="sop-hint">
                    可不选择 Skill，也可引用多个能力；发布时固定版本。
                  </p>
                  <div
                    v-if="missingNodeSkills.length"
                    class="sop-missing-skills"
                    role="status"
                  >
                    <p>
                      存在缺失
                      Skill，保存草稿后仍会保留引用；发布前请移除或选择替代项。
                    </p>
                    <div v-for="id in missingNodeSkills" :key="id">
                      <span>缺失 Skill：{{ id }}</span
                      ><el-button
                        size="small"
                        :disabled="editingBusy"
                        :aria-label="`移除缺失 Skill ${id}`"
                        @click="removeMissingSkill(id)"
                        >移除</el-button
                      >
                    </div>
                  </div>
                </el-form-item>
                <el-form-item
                  label="调用 MCP"
                  :error="fieldError('mcpIds', selectedIndex)"
                >
                  <el-select
                    :model-value="node.mcpIds ?? []"
                    aria-label="调用 MCP"
                    multiple
                    filterable
                    clearable
                    placeholder="可不选择 MCP"
                    style="width: 100%"
                    @update:model-value="node.mcpIds = $event"
                  >
                    <el-option
                      v-for="mcp in mcps ?? []"
                      :key="mcp.id"
                      :value="mcp.id"
                      :label="mcp.name + ' · v' + mcp.version"
                      ><span>{{ mcp.name }}</span
                      ><span class="sop-option-meta"
                        >{{ mcp.serverKey }} ·
                        {{ mcp.toolNames.length }} 个工具</span
                      ></el-option
                    >
                  </el-select>
                  <p class="sop-hint">
                    发布时固定 MCP 要求；Harness
                    在执行环境检查连接及工具是否可用。
                  </p>
                  <div
                    v-if="missingNodeMcps.length"
                    class="sop-missing-skills"
                    role="status"
                  >
                    <p>
                      存在缺失或已停用
                      MCP，保存草稿后仍会保留引用；发布前请移除或选择替代项。
                    </p>
                    <div v-for="id in missingNodeMcps" :key="id">
                      <span>缺失 MCP：{{ id }}</span
                      ><el-button
                        size="small"
                        :disabled="editingBusy"
                        :aria-label="`移除缺失 MCP ${id}`"
                        @click="removeMissingMcp(id)"
                        >移除</el-button
                      >
                    </div>
                  </div>
                </el-form-item>
                <el-form-item label="跳过规则">
                  <el-switch
                    v-model="node.skippable"
                    aria-label="允许跳过节点"
                    active-text="允许跳过"
                  />
                  <p class="sop-hint">运行中仍须记录跳过原因。</p>
                </el-form-item>
                <details class="sop-editor-mode-help">
                  <summary>执行模式说明</summary>
                  <p v-for="mode in modes" :key="mode.value">
                    <strong>{{ mode.label }}：</strong>{{ mode.hint }}
                  </p>
                </details>
              </template>
              <div v-else class="sop-editor-empty-inspector">
                <strong>从一个节点开始</strong>
                <p>添加第一个节点，再配置提示词与执行要求。</p>
              </div>
            </div>
          </el-form>
        </div>
      </aside>
    </div>
  </div>
</template>
