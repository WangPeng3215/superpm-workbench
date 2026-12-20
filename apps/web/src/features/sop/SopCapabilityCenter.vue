<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import type {
  SopCapability,
  SopCapabilityCreate,
  SopCapabilityUpdate,
  SopSkillPreview,
} from "@superpm/shared";
import { sopApi } from "../../api/sop";
import { ApiError, errorMessage } from "../../api/client";
import "./sop-capabilities.css";
import SopLocalSkills from "./SopLocalSkills.vue";
import SopSkillDeploy from "./SopSkillDeploy.vue";
function refreshSkills() {
  emit("changed");
  void loadCapabilities();
}

const emit = defineEmits<{ closed: []; changed: [] }>();
const open = ref(false);
const capabilities = ref<SopCapability[]>([]);
const filter = ref<"all" | "builtin" | "skill" | "mcp">("all");
const keyword = ref("");
const detail = ref<SopCapability | null>(null);
const creating = ref(false);
const loading = ref(false);
const working = ref(false);
const error = ref("");
const preview = ref<SopSkillPreview | null>(null);
const previewRequired = ref(false);
const form = reactive({
  id: "",
  kind: "skill" as "skill" | "mcp",
  name: "",
  description: "",
  version: "1",
  directory: "",
  serverKey: "",
  toolNames: "",
});
let context = 0;
let listRequest = 0;
const acceptedWrites = new Map<string, SopCapability>();
let disposed = false;
const current = (epoch: number) => !disposed && open.value && epoch === context;
const readonly = computed(() => Boolean(detail.value?.builtin));
const editing = computed(() => creating.value || detail.value !== null);
const filtered = computed(() =>
  capabilities.value.filter((item) => {
    const matches =
      filter.value === "all" ||
      (filter.value === "builtin"
        ? item.builtin
        : !item.builtin && item.kind === filter.value);
    const query = keyword.value.trim().toLocaleLowerCase();
    return (
      matches &&
      (!query ||
        `${item.id} ${item.name} ${item.description}`
          .toLocaleLowerCase()
          .includes(query))
    );
  }),
);
const previewCurrent = computed(
  () => preview.value?.directory === form.directory.trim(),
);
const skillNeedsPreview = computed(
  () =>
    form.kind === "skill" &&
    (creating.value ||
      previewRequired.value ||
      form.directory.trim() !==
        (detail.value?.skill?.originalDirectory ??
          detail.value?.skill?.sourceDirectory) ||
      preview.value !== null),
);
watch(
  () => form.directory,
  () => {
    preview.value = null;
  },
  { flush: "sync" },
);
watch(
  open,
  (value) => {
    if (!value) {
      ++context;
      ++listRequest;
      loading.value = false;
      working.value = false;
    }
  },
  { flush: "sync" },
);
onBeforeUnmount(() => {
  disposed = true;
  ++context;
  ++listRequest;
});

async function loadCapabilities() {
  const request = ++listRequest;
  loading.value = true;
  try {
    const value = await sopApi.listCapabilities();
    if (disposed || !open.value || request !== listRequest) return;
    const merged = new Map(value.capabilities.map((item) => [item.id, item]));
    for (const [id, accepted] of acceptedWrites) {
      const listed = merged.get(id);
      if (!listed || listed.revision < accepted.revision)
        merged.set(id, accepted);
      else acceptedWrites.delete(id);
    }
    capabilities.value = [...merged.values()];
  } catch (cause) {
    if (!disposed && open.value && request === listRequest)
      error.value = errorMessage(cause);
  } finally {
    if (!disposed && request === listRequest) loading.value = false;
  }
}
async function openCenter() {
  open.value = true;
  error.value = "";
  await loadCapabilities();
}
function close() {
  open.value = false;
  ++context;
  working.value = false;
}
function resetForm() {
  previewRequired.value = false;
  preview.value = null;
  Object.assign(form, {
    id: "",
    kind: "skill",
    name: "",
    description: "",
    version: "1",
    directory: "",
    serverKey: "",
    toolNames: "",
  });
}
function beginCreate(kind: "skill" | "mcp") {
  ++context;
  working.value = false;
  error.value = "";
  detail.value = null;
  creating.value = true;
  resetForm();
  form.kind = kind;
}
function installDetail(value: SopCapability) {
  previewRequired.value = false;
  detail.value = value;
  creating.value = false;
  preview.value = null;
  Object.assign(form, {
    id: value.id,
    kind: value.kind,
    name: value.name,
    description: value.description,
    version: value.version,
    directory:
      value.skill?.originalDirectory ?? value.skill?.sourceDirectory ?? "",
    serverKey: value.mcp?.serverKey ?? "",
    toolNames: value.mcp?.toolNames.join("\n") ?? "",
  });
}
async function selectCapability(value: SopCapability) {
  if (working.value) return;
  const epoch = ++context;
  error.value = "";
  creating.value = false;
  detail.value = null;
  preview.value = null;
  working.value = true;
  try {
    const next = await sopApi.getCapability(value.id);
    if (current(epoch)) installDetail(next);
  } catch (cause) {
    if (current(epoch)) error.value = errorMessage(cause);
  } finally {
    if (current(epoch)) working.value = false;
  }
}
async function previewLocalSkill() {
  if (working.value || readonly.value || form.kind !== "skill") return;
  const directory = form.directory.trim();
  previewRequired.value = true;
  if (!/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(directory)) {
    error.value = "请输入本机 Skill 的绝对目录。";
    return;
  }
  const epoch = context;
  working.value = true;
  error.value = "";
  preview.value = null;
  try {
    const value = await sopApi.previewSkill({
      directory,
      capturePackage: true,
    });
    if (
      current(epoch) &&
      form.kind === "skill" &&
      form.directory.trim() === directory
    ) {
      form.directory = value.directory;
      preview.value = value;
    }
  } catch (cause) {
    if (current(epoch)) error.value = errorMessage(cause);
  } finally {
    if (current(epoch)) working.value = false;
  }
}
function updateList(value: SopCapability) {
  const accepted = acceptedWrites.get(value.id);
  if (accepted && accepted.revision > value.revision) return;
  acceptedWrites.set(value.id, value);
  const index = capabilities.value.findIndex((item) => item.id === value.id);
  if (index < 0) capabilities.value.push(value);
  else if (capabilities.value[index]!.revision <= value.revision)
    capabilities.value[index] = value;
  emit("changed");
}
async function saveCapability() {
  if (working.value || readonly.value || !editing.value) return;
  error.value = "";
  if (!form.id.trim() || !form.name.trim() || !form.version.trim()) {
    error.value = "请填写 ID、名称和声明版本。";
    return;
  }
  if (skillNeedsPreview.value && !previewCurrent.value) {
    error.value = "请先预览当前目录的 SKILL.md，再核对并保存。";
    return;
  }
  const toolNames = form.toolNames
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (form.kind === "mcp" && (!form.serverKey.trim() || !toolNames.length)) {
    error.value = "请填写 Harness 连接标识及至少一个精确工具名。";
    return;
  }
  const metadata = {
    name: form.name.trim(),
    description: form.description.trim(),
    version: form.version.trim(),
  };
  const requirements =
    form.kind === "skill"
      ? skillNeedsPreview.value
        ? {
            directory: preview.value!.directory,
            expectedDigest: preview.value!.digest,
            capturePackage: true,
          }
        : {}
      : {
          serverKey: form.serverKey.trim(),
          toolNames: [...new Set(toolNames)],
        };
  const selected = detail.value;
  const payload = creating.value
    ? ({
        id: form.id.trim(),
        kind: form.kind,
        ...metadata,
        ...requirements,
      } as SopCapabilityCreate)
    : ({
        expectedRevision: selected!.revision,
        ...metadata,
        ...requirements,
      } as SopCapabilityUpdate);
  const epoch = context;
  working.value = true;
  try {
    const value = selected
      ? await sopApi.updateCapability(
          selected.id,
          payload as SopCapabilityUpdate,
        )
      : await sopApi.createCapability(payload as SopCapabilityCreate);
    if (disposed) return;
    updateList(value);
    if (!current(epoch)) return;
    installDetail(value);
    ElMessage.success("能力登记已保存");
  } catch (cause) {
    if (!current(epoch)) return;
    error.value = errorMessage(cause);
    if (
      cause instanceof ApiError &&
      cause.status === 409 &&
      form.kind === "skill"
    )
      preview.value = null;
  } finally {
    if (current(epoch)) working.value = false;
  }
}
async function setEnabled(enabled: boolean) {
  const selected = detail.value;
  if (!selected || selected.builtin || working.value) return;
  const epoch = context;
  if (!enabled) {
    try {
      await ElMessageBox.confirm(
        "停用后不能用于新的发布。已有发布和运行继续使用固定快照。",
        "停用能力",
        {
          confirmButtonText: "停用",
          cancelButtonText: "取消",
          type: "warning",
        },
      );
    } catch {
      return;
    }
    if (!current(epoch) || detail.value !== selected || working.value) return;
  }
  working.value = true;
  error.value = "";
  try {
    const value = await sopApi.updateCapability(selected.id, {
      expectedRevision: selected.revision,
      enabled,
    });
    if (disposed) return;
    updateList(value);
    if (current(epoch)) installDetail(value);
  } catch (cause) {
    if (current(epoch)) error.value = errorMessage(cause);
  } finally {
    if (current(epoch)) working.value = false;
  }
}
defineExpose({ openCenter });
</script>

<template>
  <el-drawer
    @closed="emit('closed')"
    v-model="open"
    title="能力中心"
    size="min(960px, 100vw)"
    class="sop-capability-drawer"
    :destroy-on-close="false"
  >
    <div class="sop-capability-intro">
      <p>登记本机已有 Skill 和 Harness 已配置的 MCP，供工作流节点引用。</p>
      <p class="sop-muted">保存登记后仍需 Harness 在实际执行环境检查可用性。</p>
    </div>
    <SopLocalSkills v-if="open" @changed="refreshSkills" />
    <div class="sop-capability-toolbar">
      <el-input
        v-model="keyword"
        aria-label="搜索能力"
        placeholder="搜索名称、ID 或说明"
        clearable
      />
      <el-button :disabled="working" @click="beginCreate('skill')"
        >登记 Skill</el-button
      ><el-button :disabled="working" @click="beginCreate('mcp')"
        >登记 MCP</el-button
      >
    </div>
    <div class="sop-capability-filters" role="group" aria-label="能力分类">
      <button
        v-for="tab in [
          { value: 'all', label: '全部' },
          { value: 'builtin', label: '内置' },
          { value: 'skill', label: '我的 Skill' },
          { value: 'mcp', label: '我的 MCP' },
        ]"
        :key="tab.value"
        :aria-pressed="filter === tab.value"
        @click="filter = tab.value as typeof filter"
      >
        {{ tab.label }}
      </button>
    </div>
    <div v-if="error" class="sop-error" role="alert">{{ error }}</div>
    <div class="sop-capability-layout" :aria-busy="loading || working">
      <aside aria-label="能力目录">
        <el-skeleton v-if="loading" :rows="4" animated />
        <ul v-else class="sop-capability-list">
          <li v-for="item in filtered" :key="item.id">
            <button
              :class="{ selected: detail?.id === item.id }"
              :disabled="working"
              @click="selectCapability(item)"
            >
              <strong>{{ item.name }}</strong><span
                >{{ item.kind === "skill" ? "Skill" : "MCP" }} ·
                {{ item.builtin ? "内置" : "我的" }} ·
                {{ item.enabled ? "已启用" : "已停用" }}</span
              ><small
                >{{ item.id }} · v{{ item.version }} · r{{
                  item.revision
                }}</small
              >
            </button>
          </li>
        </ul>
        <el-empty
          v-if="!loading && !filtered.length"
          description="没有匹配的能力"
          :image-size="56"
        />
      </aside>
      <section class="sop-capability-detail" aria-label="能力详情">
        <template v-if="editing"
          ><div class="sop-section-heading">
            <h3>
              {{
                creating
                  ? form.kind === "skill"
                    ? "登记本机 Skill"
                    : "登记 MCP"
                  : detail?.name
              }}
            </h3>
            <el-tag v-if="readonly" type="info" effect="plain">内置只读</el-tag>
          </div>
          <el-form
            label-position="top"
            :disabled="working || readonly"
            @submit.prevent="saveCapability"
          >
            <div class="sop-capability-fields">
              <el-form-item label="稳定 ID"
                ><el-input
                  v-model="form.id"
                  aria-label="能力 ID"
                  :disabled="!creating"
                  placeholder="例如 my-review" /></el-form-item
              ><el-form-item label="声明版本"
                ><el-input v-model="form.version" aria-label="能力声明版本"
              /></el-form-item>
            </div>
            <el-form-item label="名称"
              ><el-input
                v-model="form.name"
                aria-label="能力名称" /></el-form-item
            ><el-form-item label="说明"
              ><el-input
                v-model="form.description"
                aria-label="能力说明"
                type="textarea"
                :rows="2"
            /></el-form-item>
            <template v-if="form.kind === 'skill'"
              ><el-form-item v-if="!readonly" label="本机 Skill 绝对目录"
                ><el-input
                  v-model="form.directory"
                  aria-label="Skill 绝对目录"
                  placeholder="例如 C:\Users\you\.agents\skills\review"
                />
                <p class="sop-hint">
                  保存完整目录快照，含脚本和资源。请先移除敏感文件。不会执行脚本。
                </p>
                <el-button :loading="working" @click="previewLocalSkill">{{
                  detail ? "重新读取并预览" : "预览完整包"
                }}</el-button></el-form-item
              >
              <div
                v-if="preview || detail?.skill"
                class="sop-capability-preview"
              >
                <strong>{{
                  preview ? "待保存的正文预览" : "已登记的正文快照"
                }}</strong>
                <p class="sop-muted">
                  来源：{{
                    preview?.directory ??
                    detail?.skill?.originalDirectory ??
                    detail?.skill?.sourceDirectory ??
                    detail?.skill?.source
                  }}
                </p>
                <p class="sop-capability-digest">
                  SHA-256：{{ preview?.digest ?? detail?.digest }}
                </p>
                <p v-if="preview?.fileCount">
                  {{ preview.fileCount }} 个文件 · {{ preview.totalBytes }} 字节
                </p>
                <SopSkillDeploy
                  v-if="open && detail?.skill?.packageDigest && !preview"
                  :key="detail.id + detail.revision"
                  :id="detail.id"
                  :current-digest="detail.digest"
                />
                <pre>{{
                  preview?.instructions ?? detail?.skill?.instructions
                }}</pre>
              </div></template
            >
            <template v-else
              ><el-form-item label="Harness 连接标识 serverKey"
                ><el-input
                  v-model="form.serverKey"
                  aria-label="MCP 连接标识"
                  placeholder="与 Harness 已配置的连接标识一致" /></el-form-item
              ><el-form-item label="所需工具名称"
                ><el-input
                  v-model="form.toolNames"
                  aria-label="MCP 工具名称"
                  type="textarea"
                  :rows="4"
                  placeholder="每行一个精确工具名"
                />
                <p class="sop-hint">
                  只登记工具要求，不填写凭据、连接 URL、环境变量或启动命令。
                </p></el-form-item
              >
              <p v-if="detail" class="sop-capability-digest">
                SHA-256：{{ detail.digest }}
              </p></template
            >
            <div v-if="!readonly" class="sop-capability-actions">
              <el-button
                type="primary"
                :loading="working"
                @click="saveCapability"
                >保存登记</el-button
              ><el-button
                v-if="detail"
                :disabled="working"
                @click="setEnabled(!detail.enabled)"
                >{{ detail.enabled ? "停用能力" : "启用能力" }}</el-button
              >
            </div>
          </el-form> </template
        ><el-empty
          v-else
          :description="
            working ? '正在读取能力详情' : '选择能力查看详情，或登记已有能力'
          "
          :image-size="72"
        />
      </section>
    </div>
  </el-drawer>
</template>
