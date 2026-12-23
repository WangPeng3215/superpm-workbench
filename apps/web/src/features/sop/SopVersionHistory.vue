<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Refresh } from "@element-plus/icons-vue";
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
  finished: [];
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
const compareDraft = ref(false);
const showAll = ref(false);
const detailLoading = ref(false);
const currentDefinition = computed(() =>
  compareDraft.value
    ? props.template.draft
    : (props.template.published?.definition ?? props.template.draft),
);
const targetLabel = computed(() =>
  compareDraft.value || !props.template.published
    ? "已保存草稿"
    : "当前发布 v" + props.template.published.version,
);
const currentVersion = computed(
  () => props.template.published?.version ?? null,
);
const diffs = computed(() =>
  detail.value
    ? diffSopDefinitions(detail.value.definition, currentDefinition.value)
    : [],
);
const changed = computed(() =>
  diffs.value.filter(
    (n) => n.kind !== "existing" || n.moved || n.changes.length,
  ),
);
const visibleDiffs = computed(() =>
  showAll.value ? diffs.value : changed.value,
);
const metadata = computed(() =>
  detail.value
    ? (["name", "description"] as const).filter(
        (k) => detail.value!.definition[k] !== currentDefinition.value[k],
      )
    : [],
);
const canRestore = computed(
  () =>
    !!detail.value &&
    detail.value.version === selectedVersion.value &&
    !props.configurationDirty &&
    !loading.value &&
    !busy.value &&
    !conflict.value,
);

async function loadVersions() {
  const request = ++listRequest;
  const id = workflowId.value;
  loading.value = true;
  error.value = "";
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
      selectedVersion.value =
        versions.value.find((v) => v.version !== currentVersion.value)
          ?.version ??
        versions.value[0]?.version ??
        null;
      compareDraft.value =
        currentVersion.value === null ||
        selectedVersion.value === currentVersion.value;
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
  detailLoading.value = true;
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
  } finally {
    if (!disposed && request === detailRequest) detailLoading.value = false;
  }
}

async function selectVersion(version: number) {
  if (selectedVersion.value === version && detail.value?.version === version)
    return;
  if (version === currentVersion.value) compareDraft.value = true;
  await loadVersion(version);
}

function displayValue(value: string | string[] | boolean) {
  if (Array.isArray(value)) return value.join("、") || "（无）";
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
        " 的配置覆盖当前已保存草稿 v" +
        expectedVersion +
        "。此操作不会自动发布，已有运行仍使用原版本。",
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
    emit("finished");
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
  <section class="review-pane" aria-label="SOP 版本历史">
    <div class="review-scroll">
      <div class="review-bar">
        <div class="review-name">
          <strong>{{ template.draft.name || "未命名工作流" }}</strong><span
            >{{ versions.length }} 个发布版本</span
          >
        </div>
        <el-button
          text
          circle
          :icon="Refresh"
          aria-label="刷新版本"
          title="刷新版本"
          :loading="loading"
          :disabled="busy"
          @click="loadVersions"
        />
      </div>
      <div v-if="error" class="review-error" role="alert">
        {{ error }}
        <el-button
          v-if="conflict"
          :disabled="busy || configurationDirty"
          @click="reloadServer"
          >重新加载服务器配置</el-button
        >
      </div>
      <el-alert
        v-if="configurationDirty"
        title="画布有未保存修改。请先保存或放弃修改，再恢复历史版本。"
        type="warning"
        :closable="false"
        show-icon
      />
      <el-skeleton v-if="loading && !versions.length" :rows="5" animated />
      <el-empty
        v-else-if="!versions.length && !error"
        description="尚无已发布版本"
        :image-size="72"
      />
      <template v-if="versions.length">
        <div class="review-fields">
          <label
            >历史版本
            <el-select
              aria-label="历史版本"
              :model-value="selectedVersion"
              :disabled="busy || loading"
              @change="selectVersion"
            >
              <el-option
                v-for="v in versions"
                :key="v.version"
                :value="v.version"
                :label="
                  'v' +
                  v.version +
                  ' · ' +
                  formatSopDate(v.publishedAt) +
                  (v.version === currentVersion ? '（当前）' : '')
                "
              /> </el-select
          ></label>
          <label
            >对比目标
            <el-select
              aria-label="对比目标"
              v-model="compareDraft"
              :disabled="busy || !currentVersion"
            >
              <el-option
                v-if="currentVersion"
                :value="false"
                :label="'当前发布 v' + currentVersion"
              />
              <el-option
                :value="true"
                :label="'已保存草稿 v' + template.version"
              /> </el-select
          ></label>
        </div>
        <el-skeleton v-if="detailLoading" :rows="5" animated />
        <template v-else-if="detail">
          <div class="review-bar review-overview">
            <div>
              <h3>v{{ detail.version }} → {{ targetLabel }}</h3>
              <span>{{ detail.definition.nodes.length }} 个节点</span> ·
              <span>{{ changed.length }} 个节点有变化</span>
            </div>
            <el-checkbox v-model="showAll">显示未变化节点</el-checkbox>
          </div>
          <div :key="detail.version + '-' + targetLabel">
            <div v-if="metadata.length" class="review-metadata">
              <div v-for="field in metadata" :key="field" class="review-field">
                <strong>{{
                  field === "name" ? "工作流名称" : "工作流说明"
                }}</strong>
                <div class="review-pair">
                  <p>
                    <span>旧：</span
                    >{{ displayValue(detail.definition[field]) }}
                  </p>
                  <p>
                    <span>新：</span
                    >{{ displayValue(currentDefinition[field]) }}
                  </p>
                </div>
              </div>
            </div>
            <ol class="sop-version-diff-list review-list">
              <li v-for="node in visibleDiffs" :key="node.nodeId">
                <details>
                  <summary>
                    <strong>{{
                      node.kind === "added"
                        ? node.newName
                        : node.kind === "removed" ||
                            node.oldName === node.newName
                          ? node.oldName
                          : node.oldName + " → " + node.newName
                    }}</strong>
                    <span class="review-flag" :class="node.kind">{{
                      node.kind === "added"
                        ? "新增节点"
                        : node.kind === "removed"
                          ? "移除节点"
                          : node.changes.length
                            ? node.changes.length + " 项变化"
                            : node.moved
                              ? "调整顺序"
                              : "无差异"
                    }}</span>
                  </summary>
                  <div class="review-body">
                    <p v-if="node.moved">
                      位置 {{ node.oldIndex! + 1 }} → {{ node.newIndex! + 1 }}
                    </p>
                    <template v-if="node.kind !== 'existing'">
                      <p>
                        {{
                          node.kind === "added"
                            ? currentDefinition.nodes[node.newIndex!]?.goal
                            : detail.definition.nodes[node.oldIndex!]?.goal
                        }}
                      </p>
                    </template>
                    <p v-else-if="!node.moved && !node.changes.length">
                      节点配置未变化
                    </p>
                    <div
                      class="review-field"
                      v-for="change in node.changes"
                      :key="change.field"
                    >
                      <strong>{{ change.label }}</strong>
                      <div class="review-pair">
                        <p>
                          <span>旧：</span>{{ displayValue(change.oldValue) }}
                        </p>
                        <p>
                          <span>新：</span>{{ displayValue(change.newValue) }}
                        </p>
                      </div>
                    </div>
                  </div>
                </details>
              </li>
            </ol>
            <p
              v-if="!metadata.length && !changed.length && !showAll"
              class="review-empty"
            >
              两个版本的配置相同
            </p>
          </div>
        </template>
      </template>
    </div>
    <footer v-if="detail" class="review-bar review-footer">
      <small>仅覆盖已保存草稿，发布后才对新运行生效。</small>
      <el-button
        type="primary"
        :disabled="!canRestore"
        :loading="busy"
        @click="restoreSelected"
        >恢复为当前草稿</el-button
      >
    </footer>
  </section>
</template>
