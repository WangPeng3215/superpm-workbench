<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  SOP_CONFIG_MAX_BYTES,
  getSopMissingSkills,
  getSopMissingMcps,
  sopConfigFileSchema,
  type SopConfigFile,
  type SopConfigPreview,
  type SopLibraryTemplate,
  type SopLibraryTemplateSummary,
  type SopSkillSummary,
  type SopMcp,
} from "@superpm/shared";
import { sopApi } from "../../api/sop";
import { errorMessage } from "../../api/client";
import "./sop-library.css";

import recommendedConfig from "./recommended-workflow.json";
const recommended: SopLibraryTemplate = {
  id: "builtin-standard-design",
  kind: "workflow",
  name: recommendedConfig.content.name,
  description: recommendedConfig.content.description,
  version: 1,
  createdAt: "2026-12-21T00:00:00Z",
  updatedAt: "2026-12-21T00:00:00Z",
  config: sopConfigFileSchema.parse(recommendedConfig),
};

const props = defineProps<{
  skills: SopSkillSummary[];
  mcps?: SopMcp[];
  busy?: boolean;
}>();
const emit = defineEmits<{
  closed: [];
  use: [value: SopLibraryTemplate];
  import: [value: SopConfigFile];
}>();
const libraryOpen = ref(false);
const snapshotOpen = ref(false);
const importOpen = ref(false);
const kind = ref<SopConfigFile["kind"]>("workflow");
const keyword = ref("");
const templates = ref<SopLibraryTemplateSummary[]>([]);
const detail = ref<SopLibraryTemplate | null>(null);
const selectedId = ref<string | null>(null);
const loading = ref(false);
const working = ref(false);
const error = ref("");
const metadataName = ref("");
const metadataDescription = ref("");
const snapshot = ref<SopConfigFile | null>(null);
const snapshotMode = ref<"create" | "update">("create");
const snapshotName = ref("");
const snapshotDescription = ref("");
const updateId = ref("");
const importFileInput = ref<HTMLInputElement>();
const importText = ref("");
const importPreview = ref<SopConfigPreview | null>(null);
const fileReading = ref(false);
let epoch = 0;
let listRequest = 0;
let detailRequest = 0;
let fileRequest = 0;
let disposed = false;
const blocked = computed(() => props.busy || working.value);
const filtered = computed(() =>
  [recommended, ...templates.value].filter(
    (item) =>
      item.kind === kind.value &&
      `${item.name} ${item.description}`
        .toLowerCase()
        .includes(keyword.value.trim().toLowerCase()),
  ),
);
const updateCandidates = computed(() =>
  templates.value.filter((item) => item.kind === snapshot.value?.kind),
);
const detailMissing = computed(() =>
  detail.value
    ? getSopMissingSkills(
        detail.value.config,
        props.skills.map((skill) => skill.id),
      )
    : [],
);
const detailMissingMcps = computed(() =>
  detail.value
    ? getSopMissingMcps(
        detail.value.config,
        (props.mcps ?? []).map((mcp) => mcp.id),
      )
    : [],
);
const current = (value: number) => !disposed && value === epoch;
const contentNodes = (config: SopConfigFile) =>
  (config.kind === "node" ? [config.content] : config.content.nodes).map(
    (node) => ({
      ...node,
      mcpIds:
        "mcpIds" in node ? ((node.mcpIds as string[] | undefined) ?? []) : [],
    }),
  );

function reset() {
  ++epoch;
  ++fileRequest;
  ++detailRequest;
  error.value = "";
  detail.value = null;
  selectedId.value = null;
  importPreview.value = null;
  loading.value = false;
  working.value = false;
  fileReading.value = false;
  if (importFileInput.value) importFileInput.value.value = "";
}
function close() {
  reset();
  libraryOpen.value = false;
  snapshotOpen.value = false;
  importOpen.value = false;
}
async function loadList(context = epoch) {
  const request = ++listRequest;
  loading.value = true;
  try {
    const value = await sopApi.listLibraryTemplates();
    if (current(context) && request === listRequest)
      templates.value = value.templates;
  } catch (cause) {
    if (current(context) && request === listRequest)
      error.value = errorMessage(cause);
  } finally {
    if (current(context) && request === listRequest) loading.value = false;
  }
}
async function openLibrary(value: SopConfigFile["kind"] = "workflow") {
  if (blocked.value) return;
  reset();
  kind.value = value;
  keyword.value = "";
  libraryOpen.value = true;
  await loadList();
}
async function openSnapshot(value: SopConfigFile) {
  if (blocked.value) return;
  reset();
  snapshot.value = JSON.parse(JSON.stringify(value));
  snapshotMode.value = "create";
  updateId.value = "";
  snapshotName.value = (
    value.content.name || (value.kind === "node" ? "节点模板" : "工作流模板")
  ).slice(0, 100);
  snapshotDescription.value =
    value.kind === "workflow" ? value.content.description : "";
  snapshotOpen.value = true;
  await loadList();
}
function openImport() {
  if (blocked.value) return;
  reset();
  importText.value = "";
  importOpen.value = true;
}
async function selectTemplate(value: SopLibraryTemplateSummary) {
  if (blocked.value) return;
  const context = epoch;
  const request = ++detailRequest;
  selectedId.value = value.id;
  detail.value = null;
  loading.value = true;
  error.value = "";
  try {
    const item =
      value.id === recommended.id
        ? recommended
        : await sopApi.getLibraryTemplate(value.id);
    if (
      !current(context) ||
      request !== detailRequest ||
      selectedId.value !== value.id
    )
      return;
    if (item.id !== value.id) throw new Error("模板标识不匹配，请重试。");
    detail.value = item;
    metadataName.value = item.name;
    metadataDescription.value = item.description;
  } catch (cause) {
    if (current(context) && request === detailRequest)
      error.value = errorMessage(cause);
  } finally {
    if (current(context) && request === detailRequest) loading.value = false;
  }
}
function upsert(value: SopLibraryTemplate) {
  const index = templates.value.findIndex((item) => item.id === value.id);
  if (index < 0) templates.value.push(value);
  else templates.value[index] = value;
}
async function saveSnapshot() {
  if (blocked.value || loading.value || !snapshot.value) return;
  const context = epoch;
  const config = JSON.parse(JSON.stringify(snapshot.value)) as SopConfigFile;
  const target = updateCandidates.value.find(
    (item) => item.id === updateId.value,
  );
  if (snapshotMode.value === "update" && !target) {
    error.value = "请选择要更新的同类模板。";
    return;
  }
  if (snapshotMode.value === "create" && !snapshotName.value.trim()) {
    error.value = "请输入模板名称。";
    return;
  }
  working.value = true;
  error.value = "";
  try {
    const value =
      snapshotMode.value === "update" && target
        ? await sopApi.updateLibraryTemplate(target.id, {
            expectedVersion: target.version,
            config,
          })
        : await sopApi.createLibraryTemplate({
            name: snapshotName.value.trim(),
            description: snapshotDescription.value,
            config,
          });
    if (!current(context)) return;
    upsert(value);
    snapshotOpen.value = false;
    ElMessage.success("模板已保存，工作流草稿保持原状");
  } catch (cause) {
    if (current(context)) error.value = errorMessage(cause);
  } finally {
    if (current(context)) working.value = false;
  }
}
async function saveMetadata() {
  if (blocked.value || !detail.value || !metadataName.value.trim()) return;
  const context = epoch;
  const source = detail.value;
  working.value = true;
  error.value = "";
  try {
    const value = await sopApi.updateLibraryTemplate(source.id, {
      expectedVersion: source.version,
      name: metadataName.value.trim(),
      description: metadataDescription.value,
    });
    if (!current(context) || selectedId.value !== source.id) return;
    detail.value = value;
    upsert(value);
    ElMessage.success("模板信息已保存");
  } catch (cause) {
    if (current(context)) error.value = errorMessage(cause);
  } finally {
    if (current(context)) working.value = false;
  }
}
async function deleteTemplate() {
  if (blocked.value || !detail.value) return;
  const context = epoch;
  const source = detail.value;
  working.value = true;
  try {
    await ElMessageBox.confirm(
      `删除模板「${source.name}」？已创建的工作流和节点会继续保留。`,
      "删除模板",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
    if (
      !current(context) ||
      props.busy ||
      selectedId.value !== source.id ||
      detail.value?.version !== source.version
    )
      return;
    await sopApi.deleteLibraryTemplate(source.id, {
      expectedVersion: source.version,
    });
    if (!current(context)) return;
    ++listRequest;
    ++detailRequest;
    templates.value = templates.value.filter((item) => item.id !== source.id);
    detail.value = null;
    selectedId.value = null;
  } catch (cause) {
    if (current(context) && cause !== "cancel" && cause !== "close")
      error.value = errorMessage(cause);
  } finally {
    if (current(context)) working.value = false;
  }
}
function useTemplate() {
  if (blocked.value || !detail.value) return;
  if (detail.value.id === recommended.id)
    emit("import", structuredClone(recommended.config));
  else emit("use", JSON.parse(JSON.stringify(detail.value)));
}
function download(config: SopConfigFile, name: string) {
  const blob = new Blob([JSON.stringify(config)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name.replace(/[<>:"/\\|?*]/g, "_").slice(0, 80) || "sop"}.sop.json`;
  link.click();
  URL.revokeObjectURL(url);
}
async function exportCurrent(config: SopConfigFile) {
  if (blocked.value) return;
  const context = epoch;
  working.value = true;
  error.value = "";
  try {
    const value = await sopApi.exportConfig(config);
    if (current(context)) download(value, config.content.name);
  } catch (cause) {
    if (current(context)) {
      error.value = errorMessage(cause);
      ElMessage.warning(error.value);
    }
  } finally {
    if (current(context)) working.value = false;
  }
}
async function exportTemplate() {
  if (blocked.value || !detail.value) return;
  const context = epoch;
  const source = detail.value;
  working.value = true;
  error.value = "";
  try {
    const value =
      source.id === recommended.id
        ? recommended.config
        : await sopApi.exportLibraryTemplate(source.id);
    if (current(context) && selectedId.value === source.id)
      download(value, source.name);
  } catch (cause) {
    if (current(context)) error.value = errorMessage(cause);
  } finally {
    if (current(context)) working.value = false;
  }
}
async function readFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file || blocked.value) return;
  const context = epoch;
  const request = ++fileRequest;
  importPreview.value = null;
  importText.value = "";
  error.value = "";
  fileReading.value = false;
  if (file.size > SOP_CONFIG_MAX_BYTES) {
    error.value = "SOP 配置文件不能超过 2 MiB";
    return;
  }
  fileReading.value = true;
  try {
    const value = await file.text();
    if (current(context) && request === fileRequest) importText.value = value;
  } catch (cause) {
    if (current(context) && request === fileRequest)
      error.value = errorMessage(cause);
  } finally {
    if (current(context) && request === fileRequest) fileReading.value = false;
  }
}
async function previewImport() {
  if (blocked.value || fileReading.value) return;
  const context = epoch;
  const request = ++fileRequest;
  importPreview.value = null;
  error.value = "";
  working.value = true;
  try {
    if (
      new TextEncoder().encode(importText.value).length > SOP_CONFIG_MAX_BYTES
    )
      throw new Error("SOP 配置文件不能超过 2 MiB");
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText.value);
    } catch {
      throw new Error("配置文件不是有效的 JSON，请检查文件后重试。");
    }
    const result = sopConfigFileSchema.safeParse(parsed);
    if (!result.success)
      throw new Error(
        "配置格式或版本不受支持，请使用 superpm.sop-config v1 文件。",
      );
    const value = await sopApi.previewConfig(result.data);
    if (current(context) && request === fileRequest)
      importPreview.value = value;
  } catch (cause) {
    if (current(context) && request === fileRequest)
      error.value = errorMessage(cause);
  } finally {
    if (current(context) && request === fileRequest) working.value = false;
  }
}
async function confirmImport() {
  if (blocked.value || !importPreview.value) return;
  const config = JSON.parse(
    JSON.stringify(importPreview.value.config),
  ) as SopConfigFile;
  if (config.kind === "workflow") {
    emit("import", config);
    return;
  }
  const context = epoch;
  working.value = true;
  error.value = "";
  try {
    const value = await sopApi.createLibraryTemplate({
      name: (config.content.name || "导入节点").slice(0, 100),
      description: "",
      config,
    });
    if (current(context)) {
      upsert(value);
      close();
      ElMessage.success("节点模板已导入");
    }
  } catch (cause) {
    if (current(context)) error.value = errorMessage(cause);
  } finally {
    if (current(context)) working.value = false;
  }
}
function switchKind(value: SopConfigFile["kind"]) {
  kind.value = value;
  ++detailRequest;
  detail.value = null;
  selectedId.value = null;
}
function reportError(value: string) {
  error.value = value;
}
onBeforeUnmount(() => {
  disposed = true;
  reset();
});
defineExpose({
  openLibrary,
  openSnapshot,
  openImport,
  exportCurrent,
  close,
  reportError,
});
</script>

<template>
  <el-drawer
    @closed="emit('closed')"
    v-model="libraryOpen"
    title="模板库"
    aria-label="模板库"
    size="min(820px, 100vw)"
    class="sop-library-drawer"
    :close-on-click-modal="!blocked"
    :close-on-press-escape="!blocked"
    :before-close="
      (done: () => void) => {
        if (!blocked) {
          close();
          done();
        }
      }
    "
  >
    <div class="sop-library-tabs" role="group" aria-label="模板类型">
      <button
        :aria-pressed="kind === 'node'"
        :disabled="blocked"
        @click="switchKind('node')"
      >
        节点模板</button
      ><button
        :aria-pressed="kind === 'workflow'"
        :disabled="blocked"
        @click="switchKind('workflow')"
      >
        工作流模板
      </button>
    </div>
    <p class="sop-muted">使用模板会创建独立副本，个人模板仅当前账号可见</p>
    <p v-if="error" class="sop-error" role="alert">{{ error }}</p>
    <div class="sop-library-layout">
      <section aria-label="模板列表">
        <el-input
          v-model="keyword"
          aria-label="搜索模板"
          placeholder="搜索模板"
          clearable
          :disabled="blocked"
        /><el-skeleton v-if="loading && !templates.length" :rows="3" animated />
        <p v-else-if="!filtered.length" class="sop-muted">没有匹配的模板</p>
        <ul class="sop-library-list">
          <li v-for="item in filtered" :key="item.id">
            <button
              :class="{ selected: selectedId === item.id }"
              :aria-label="`预览模板 ${item.name} ${item.id}`"
              :disabled="blocked"
              @click="selectTemplate(item)"
            >
              <strong
                ><el-tag v-if="item.id === recommended.id" size="small"
                  >内置推荐</el-tag
                >
                {{ item.name }}</strong
              ><span>{{ item.description || "暂无说明" }}</span
              ><small>v{{ item.version }}</small>
            </button>
          </li>
        </ul>
      </section>
      <section class="sop-library-detail" aria-label="模板预览">
        <el-skeleton
          v-if="loading && selectedId && !detail"
          :rows="5"
          animated
        /><template v-else-if="detail">
          <h3 v-if="detail.id === recommended.id">{{ detail.name }}</h3>
          <el-form
            v-else
            label-position="top"
            :disabled="blocked"
            @submit.prevent="saveMetadata"
            ><el-form-item label="模板名称"
              ><el-input
                v-model="metadataName"
                aria-label="模板名称"
                maxlength="100" /></el-form-item
            ><el-form-item label="模板说明"
              ><el-input
                v-model="metadataDescription"
                aria-label="模板说明"
                type="textarea"
                :rows="2"
                maxlength="5000" /></el-form-item
            ><el-button
              :disabled="blocked || !metadataName.trim()"
              @click="saveMetadata"
              >保存模板信息</el-button
            ></el-form
          >
          <p v-if="detail.id !== recommended.id" class="sop-muted">
            模板名称仅用于库管理，内容名称：{{
              detail.config.content.name || "未命名"
            }}
          </p>
          <p v-if="detail.config.kind === 'workflow'">
            {{ detail.config.content.description }}
          </p>
          <ol class="sop-library-preview">
            <li
              v-for="(item, index) in contentNodes(detail.config)"
              :key="index"
            >
              <strong>{{ item.name || "未命名节点" }}</strong>
              <p>{{ item.goal || "暂无目标" }}</p>
              <details>
                <summary>查看节点配置</summary>
                <dl>
                  <dt>提示词</dt>
                  <dd>{{ item.prompt || "未填写" }}</dd>
                  <dt>输入 / 输出</dt>
                  <dd>{{ item.input }} / {{ item.output }}</dd>
                  <dt>交付格式 / 执行方式</dt>
                  <dd>{{ item.deliveryFormat }} / {{ item.executionMode }}</dd>
                  <dt>完成条件 / 追问</dt>
                  <dd>{{ item.completion }} / {{ item.questions }}</dd>
                  <dt>Skill</dt>
                  <dd>{{ item.skillIds.join("、") || "无" }}</dd>
                  <dt>MCP</dt>
                  <dd>{{ (item.mcpIds ?? []).join("、") || "无" }}</dd>
                </dl>
              </details>
            </li>
          </ol>
          <div
            v-if="detailMissing.length"
            class="sop-missing-skills"
            role="status"
          >
            <p>缺失 Skill 会保留在草稿中，发布前请移除或替换。</p>
            <p v-for="item in detailMissing" :key="item.nodeIndex">
              第 {{ item.nodeIndex + 1 }} 个节点：{{
                item.missingSkillIds.join("、")
              }}
            </p>
          </div>
          <div
            v-if="detailMissingMcps.length"
            class="sop-missing-skills"
            role="status"
          >
            <p>缺失或已停用 MCP 会保留在草稿中，发布前请移除或替换。</p>
            <p v-for="item in detailMissingMcps" :key="item.nodeIndex">
              第 {{ item.nodeIndex + 1 }} 个节点：{{
                item.missingMcpIds.join("、")
              }}
            </p>
          </div>
          <div class="sop-library-actions">
            <el-button type="primary" :disabled="blocked" @click="useTemplate"
              >使用模板</el-button
            ><el-button :disabled="blocked" @click="exportTemplate"
              >导出模板</el-button
            ><el-button
              v-if="detail.id !== recommended.id"
              type="danger"
              text
              :disabled="blocked"
              @click="deleteTemplate"
              >删除模板</el-button
            >
          </div>
        </template>
        <p v-else class="sop-muted">选择一个模板查看内容与依赖。</p>
      </section>
    </div>
  </el-drawer>
  <el-dialog
    v-model="snapshotOpen"
    title="保存模板"
    width="min(520px, calc(100vw - 24px))"
    :close-on-click-modal="!blocked"
    :close-on-press-escape="!blocked"
    :before-close="
      (done: () => void) => {
        if (!blocked) {
          close();
          done();
        }
      }
    "
  >
    <p>使用当前编辑快照，包含未保存修改。保存模板不会保存或发布当前工作流。</p>
    <p v-if="error" class="sop-error" role="alert">{{ error }}</p>
    <el-radio-group v-model="snapshotMode" :disabled="blocked"
      ><el-radio value="create">另存为新模板</el-radio
      ><el-radio value="update">更新现有模板</el-radio></el-radio-group
    >
    <el-form
      v-if="snapshotMode === 'create'"
      label-position="top"
      :disabled="blocked"
      ><el-form-item label="模板名称"
        ><el-input
          v-model="snapshotName"
          aria-label="模板名称"
          maxlength="100" /></el-form-item
      ><el-form-item label="模板说明"
        ><el-input
          v-model="snapshotDescription"
          aria-label="模板说明"
          type="textarea"
          maxlength="5000" /></el-form-item
    ></el-form>
    <div v-else>
      <p>明确选择同类模板，以当前快照更新其内容；名称和说明保持原样。</p>
      <el-select
        v-model="updateId"
        aria-label="要更新的模板"
        placeholder="选择同类模板"
        :disabled="blocked || loading"
        ><el-option
          v-for="item in updateCandidates"
          :key="item.id"
          :value="item.id"
          :label="`${item.name} · v${item.version} · ${item.id}`"
      /></el-select>
    </div>
    <template #footer
      ><el-button :disabled="blocked" @click="close">取消</el-button
      ><el-button
        type="primary"
        :loading="working"
        :disabled="blocked || loading"
        @click="saveSnapshot"
        >保存模板</el-button
      ></template
    >
  </el-dialog>
  <el-dialog
    v-model="importOpen"
    title="导入配置"
    width="min(650px, calc(100vw - 24px))"
    :close-on-click-modal="!blocked"
    :close-on-press-escape="!blocked"
    :before-close="
      (done: () => void) => {
        if (!blocked) {
          close();
          done();
        }
      }
    "
  >
    <p>
      选择不超过 2 MiB 的 SOP JSON
      文件。工作流配置创建新草稿，节点配置保存到节点模板库。
    </p>
    <input
      ref="importFileInput"
      type="file"
      accept=".json,application/json"
      aria-label="选择配置文件"
      :disabled="blocked"
      @change="readFile"
    />
    <el-button
      :loading="working || fileReading"
      :disabled="blocked || fileReading || !importText"
      @click="previewImport"
      >预览配置</el-button
    >
    <p v-if="error" class="sop-error" role="alert">{{ error }}</p>
    <section
      v-if="importPreview"
      aria-label="导入预览"
      class="sop-library-import-preview"
    >
      <h3>{{ importPreview.config.content.name || "未命名" }}</h3>
      <p v-if="importPreview.config.kind === 'workflow'">
        {{ importPreview.config.content.description }}
      </p>
      <ol>
        <li
          v-for="(item, index) in contentNodes(importPreview.config)"
          :key="index"
        >
          {{ item.name || "未命名节点" }} · {{ item.goal }}
        </li>
      </ol>
      <div
        v-if="importPreview.missingSkills.length"
        class="sop-missing-skills"
        role="status"
      >
        <p>缺失 Skill 将保留，发布前请在节点配置中移除或替换。</p>
        <p v-for="item in importPreview.missingSkills" :key="item.nodeIndex">
          第 {{ item.nodeIndex + 1 }} 个节点：{{
            item.missingSkillIds.join("、")
          }}
        </p>
      </div>
      <div
        v-if="importPreview.missingMcps?.length"
        class="sop-missing-skills"
        role="status"
      >
        <p>缺失或已停用 MCP 将保留，发布前请在节点配置中移除或替换。</p>
        <p v-for="item in importPreview.missingMcps" :key="item.nodeIndex">
          第 {{ item.nodeIndex + 1 }} 个节点：{{
            item.missingMcpIds.join("、")
          }}
        </p>
      </div>
    </section>
    <template #footer
      ><el-button :disabled="blocked" @click="close">取消</el-button
      ><el-button
        v-if="importPreview"
        type="primary"
        :disabled="blocked"
        :loading="working"
        @click="confirmImport"
        >{{
          importPreview.config.kind === "workflow"
            ? "创建新工作流草稿"
            : "导入节点模板"
        }}</el-button
      ></template
    >
  </el-dialog>
</template>
