<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import type { SopTemplate } from "@superpm/shared";
import {
  sopApi,
  type SopDefinitionVersion,
  type SopDefinitionVersionSummary,
} from "../../api/sop";
import { ApiError, errorMessage } from "../../api/client";
import { diffSopDefinitions, formatSopDate } from "./model";

const props = defineProps<{
  workflowId?: string;
  template: SopTemplate;
  configurationDirty: boolean;
}>();
const emit = defineEmits<{
  restored: [template: SopTemplate];
}>();
const versions = ref<SopDefinitionVersionSummary[]>([]);
const selectedVersion = ref<number | null>(null);
const detail = ref<SopDefinitionVersion | null>(null);
const loading = ref(false);
const busy = ref(false);
const error = ref("");
const conflict = ref(false);
const workflowId = computed(
  () => props.workflowId ?? props.template.workflowId,
);
let listRequest = 0;
let detailRequest = 0;
let disposed = false;
const currentDefinition = computed(
  () => props.template.published?.definition ?? props.template.draft,
);
const currentVersion = computed(
  () => props.template.published?.version ?? null,
);
const diffs = computed(() =>
  detail.value
    ? diffSopDefinitions(detail.value.definition, currentDefinition.value)
    : [],
);
const canRestore = computed(
  () =>
    selectedVersion.value !== null && !props.configurationDirty && !busy.value,
);

async function loadVersions() {
  const request = ++listRequest;
  const id = workflowId.value;
  loading.value = true;
  error.value = "";
  conflict.value = false;
  try {
    const result = id
      ? await sopApi.listWorkflowVersions(id)
      : await sopApi.definitionVersions();
    if (disposed || request !== listRequest || id !== workflowId.value) return;
    versions.value = [...result.versions].sort((a, b) => b.version - a.version);
    if (
      selectedVersion.value === null ||
      !versions.value.some((item) => item.version === selectedVersion.value)
    ) {
      selectedVersion.value = versions.value[0]?.version ?? null;
    }
    if (selectedVersion.value !== null)
      await loadVersion(selectedVersion.value);
    else detail.value = null;
  } catch (cause) {
    if (!disposed && request === listRequest && id === workflowId.value)
      error.value = errorMessage(cause);
  } finally {
    if (!disposed && request === listRequest) loading.value = false;
  }
}

async function loadVersion(version: number) {
  const request = ++detailRequest;
  const id = workflowId.value;
  selectedVersion.value = version;
  detail.value = null;
  error.value = "";
  try {
    const value = id
      ? await sopApi.getWorkflowVersion(id, version)
      : await sopApi.definitionVersion(version);
    if (!disposed && request === detailRequest && id === workflowId.value)
      detail.value = value;
  } catch (cause) {
    if (!disposed && request === detailRequest && id === workflowId.value)
      error.value = errorMessage(cause);
  }
}

async function selectVersion(version: number) {
  if (selectedVersion.value === version && detail.value?.version === version)
    return;
  await loadVersion(version);
}

function displayValue(value: string | string[] | boolean) {
  if (Array.isArray(value)) return value.join("、");
  if (typeof value === "boolean") return value ? "是" : "否";
  return value || "（空）";
}

async function restoreSelected() {
  if (busy.value) return;
  if (props.configurationDirty) {
    error.value =
      "当前配置有未保存修改。请先保存或放弃修改，再恢复历史版本；未保存草稿会保留。";
    return;
  }
  if (selectedVersion.value === null || !detail.value) return;
  const id = workflowId.value;
  const version = selectedVersion.value;
  const expectedVersion = props.template.version;
  try {
    await ElMessageBox.confirm(
      "将发布版本 v" +
        selectedVersion.value +
        " 的配置写入当前 SOP 草稿。此操作不会自动发布；已有运行仍使用原版本。",
      "恢复为 SOP 草稿",
      { confirmButtonText: "恢复到草稿", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  if (
    disposed ||
    id !== workflowId.value ||
    version !== selectedVersion.value ||
    expectedVersion !== props.template.version
  )
    return;
  if (props.configurationDirty) {
    error.value =
      "当前配置有未保存修改。请先保存或放弃修改，再恢复历史版本；未保存草稿会保留。";
    return;
  }
  busy.value = true;
  error.value = "";
  conflict.value = false;
  try {
    const result = id
      ? await sopApi.restoreWorkflowVersion(id, version, { expectedVersion })
      : await sopApi.restoreDefinitionVersion(version, expectedVersion);
    if (disposed || id !== workflowId.value) return;
    emit("restored", result.template);
    ElMessage.success("SOP v" + version + " 已恢复为草稿");
  } catch (cause) {
    if (disposed || id !== workflowId.value) return;
    conflict.value = cause instanceof ApiError && cause.status === 409;
    error.value = conflict.value
      ? "服务器草稿已更新，本次没有恢复。请重新加载服务器配置，再核对后重试。"
      : errorMessage(cause);
  } finally {
    busy.value = false;
  }
}

async function reloadServer() {
  if (busy.value) return;
  if (props.configurationDirty) {
    error.value = "当前配置有未保存修改，请先保存或放弃修改。";
    return;
  }
  const id = workflowId.value;
  busy.value = true;
  error.value = "";
  try {
    const latest = id ? await sopApi.getWorkflow(id) : await sopApi.overview();
    if (disposed || id !== workflowId.value || props.configurationDirty) return;
    emit("restored", latest.template);
    conflict.value = false;
    await loadVersions();
  } catch (cause) {
    if (!disposed && id === workflowId.value) error.value = errorMessage(cause);
  } finally {
    busy.value = false;
  }
}

onMounted(() => void loadVersions());
watch(workflowId, () => {
  ++detailRequest;
  selectedVersion.value = null;
  detail.value = null;
  void loadVersions();
});
onBeforeUnmount(() => {
  disposed = true;
  ++listRequest;
  ++detailRequest;
});
defineExpose({
  versions,
  selectedVersion,
  detail,
  loading,
  busy,
  error,
  conflict,
  diffs,
  canRestore,
  loadVersions,
  selectVersion,
  restoreSelected,
  reloadServer,
});
</script>

<template>
  <section class="sop-panel sop-version-history" aria-label="SOP 版本历史">
    <div class="sop-section-heading">
      <div>
        <h2>SOP 版本历史</h2>
        <p class="sop-muted">
          查看当前工作流已发布版本与当前发布配置的节点差异。恢复只更新草稿，不会自动发布。
        </p>
      </div>
      <el-button
        :loading="loading"
        :disabled="loading || busy"
        @click="loadVersions"
      >
        刷新版本
      </el-button>
    </div>

    <div v-if="error" class="sop-error" role="alert">
      <p>{{ error }}</p>
      <el-button v-if="conflict" :disabled="busy" @click="reloadServer">
        重新加载服务器配置
      </el-button>
    </div>
    <el-alert
      v-if="configurationDirty"
      title="当前配置有未保存修改。为保留本机草稿，请先保存或放弃修改后再恢复历史版本。"
      type="warning"
      :closable="false"
      show-icon
    />

    <div class="sop-version-grid">
      <aside class="sop-panel sop-version-list" aria-label="已发布版本">
        <ol v-if="versions.length">
          <li v-for="item in versions" :key="item.version">
            <button
              class="sop-run-button"
              :class="{ selected: selectedVersion === item.version }"
              :aria-pressed="selectedVersion === item.version"
              @click="selectVersion(item.version)"
            >
              <strong>SOP v{{ item.version }}</strong>
              <small>{{ formatSopDate(item.publishedAt) }}</small>
              <small v-if="item.version === currentVersion">当前发布版本</small>
            </button>
          </li>
        </ol>
        <el-empty v-else description="尚无已发布版本" :image-size="56" />
      </aside>

      <div class="sop-version-content" :aria-busy="loading || busy">
        <el-skeleton v-if="loading && !detail" :rows="5" animated />
        <section v-else-if="detail" class="sop-panel">
          <div class="sop-section-heading">
            <div>
              <span class="sop-eyebrow"
                >发布于 {{ formatSopDate(detail.publishedAt) }}</span
              >
              <h3>SOP v{{ detail.version }} 与当前发布配置比较</h3>
            </div>
            <el-tag effect="plain"
              >{{ detail.definition.nodes.length }} 个节点</el-tag
            >
          </div>
          <ol class="sop-version-diff-list">
            <li v-for="node in diffs" :key="node.nodeId">
              <details class="sop-disclosure">
                <summary>
                  {{ node.oldName }} → {{ node.newName }}
                  <span class="sop-muted">
                    {{
                      node.kind === "added"
                        ? "新增节点"
                        : node.kind === "removed"
                          ? "删除节点"
                          : node.moved
                            ? `位置 ${node.oldIndex! + 1} → ${node.newIndex! + 1}`
                            : ""
                    }}
                    <template v-if="node.kind === 'existing'">
                      {{
                        node.changes.length
                          ? node.changes.length + " 项变化"
                          : node.moved
                            ? "字段未变化"
                            : "无差异"
                      }}
                    </template>
                  </span>
                </summary>
                <ul v-if="node.changes.length">
                  <li v-for="change in node.changes" :key="change.field">
                    <strong>{{ change.label }}</strong>
                    <p><span>旧：</span>{{ displayValue(change.oldValue) }}</p>
                    <p><span>新：</span>{{ displayValue(change.newValue) }}</p>
                  </li>
                </ul>
                <p v-else class="sop-muted">
                  {{
                    node.kind === "added"
                      ? "当前发布配置新增了此节点。"
                      : node.kind === "removed"
                        ? "当前发布配置已删除此节点。"
                        : node.moved
                          ? "仅调整节点顺序，字段内容未变化。"
                          : "此节点没有变化。"
                  }}
                </p>
              </details>
            </li>
          </ol>
          <div class="sop-actions">
            <el-button
              type="primary"
              plain
              :disabled="!canRestore"
              :loading="busy"
              @click="restoreSelected"
            >
              恢复为当前草稿
            </el-button>
            <span class="sop-hint">
              将使用草稿 v{{ template.version }}
              作为并发校验；恢复后需另行发布才会用于新的运行。
            </span>
          </div>
        </section>
        <el-empty
          v-else
          description="选择一个已发布版本查看详情"
          :image-size="64"
        />
      </div>
    </div>
  </section>
</template>
