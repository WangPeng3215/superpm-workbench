<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { sopApi, type SopHarnessBindingSummary } from "../../api/sop";
import { errorMessage } from "../../api/client";

const bindings = ref<SopHarnessBindingSummary[]>([]);
const name = ref("Local Harness");
const expiresInDays = ref(90);
const oneTimeToken = ref("");
const busy = ref(false);
const error = ref("");
const tokenOpen = computed(() => oneTimeToken.value.length > 0);
const envLine = computed(() =>
  oneTimeToken.value
    ? ["SUPERPM_SOP_HARNESS_TOKEN=", oneTimeToken.value].join("")
    : "",
);

async function load() {
  error.value = "";
  try {
    const result = await sopApi.harnessBindings();
    bindings.value = result.bindings;
  } catch (cause) {
    error.value = errorMessage(cause);
  }
}

async function create() {
  if (busy.value || !name.value.trim()) return;
  if (
    !Number.isInteger(expiresInDays.value) ||
    expiresInDays.value < 1 ||
    expiresInDays.value > 365
  ) {
    error.value = "有效期需为 1 到 365 天。";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    const created = await sopApi.createHarnessBinding({
      name: name.value.trim(),
      expiresInDays: expiresInDays.value,
    });
    const { harnessToken, ...summary } = created;
    bindings.value = [
      summary,
      ...bindings.value.filter((item) => item.id !== summary.id),
    ];
    oneTimeToken.value = harnessToken;
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    busy.value = false;
  }
}

async function copyToken() {
  if (!oneTimeToken.value) return;
  if (!navigator.clipboard?.writeText) {
    error.value = "浏览器无法使用剪贴板，请检查本机权限后重试。";
    return;
  }
  try {
    await navigator.clipboard.writeText(envLine.value);
    ElMessage.success("本机 Harness 配置行已复制");
  } catch {
    error.value = "配置行未能复制，请手动保存到本机 Harness 配置。";
  }
}

function dismissToken() {
  oneTimeToken.value = "";
}

async function revoke(binding: SopHarnessBindingSummary) {
  if (busy.value || binding.revokedAt) return;
  busy.value = true;
  error.value = "";
  try {
    await sopApi.revokeHarnessBinding(binding.id);
    bindings.value = bindings.value.map((item) =>
      item.id === binding.id
        ? { ...item, revokedAt: new Date().toISOString() }
        : item,
    );
    ElMessage.success("Harness 授权已撤销");
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    busy.value = false;
  }
}

function bindingStatus(binding: SopHarnessBindingSummary) {
  if (binding.revokedAt) return "已撤销";
  return new Date(binding.expiresAt).getTime() <= Date.now()
    ? "已过期"
    : "有效";
}
function formatBindingDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("zh-CN", { hour12: false });
}

onMounted(() => void load());
</script>

<template>
  <section class="sop-panel sop-harness-bindings" aria-label="Harness 授权管理">
    <div class="sop-section-heading">
      <div>
        <h2>Agent Harness 授权</h2>
        <p class="sop-muted">
          在 superPM 中签发或撤销授权；密钥只显示一次，应保存到本机 Harness
          安全配置。
        </p>
      </div>
      <el-button :disabled="busy" @click="load">刷新授权</el-button>
    </div>

    <div v-if="error" class="sop-error" role="alert">{{ error }}</div>

    <el-form label-position="top" @submit.prevent="create">
      <div class="sop-toolbar">
        <el-form-item label="Harness 名称">
          <el-input
            v-model="name"
            maxlength="80"
            placeholder="例如：本机 Codex"
          />
        </el-form-item>
        <el-form-item label="有效期（天）">
          <el-input-number
            v-model="expiresInDays"
            :min="1"
            :max="365"
            :disabled="busy"
          />
        </el-form-item>
        <el-button
          type="primary"
          :disabled="busy || !name.trim()"
          :loading="busy"
          @click="create"
        >
          签发 Harness 授权
        </el-button>
      </div>
    </el-form>

    <el-empty
      v-if="!bindings.length"
      description="尚无 Harness 授权"
      :image-size="56"
    />
    <ol v-else class="sop-harness-binding-list">
      <li v-for="binding in bindings" :key="binding.id">
        <div>
          <strong>{{ binding.name }}</strong>
          <span class="sop-muted"
            >{{ bindingStatus(binding) }} · 到期
            {{ formatBindingDate(binding.expiresAt) }}</span
          >
          <small v-if="binding.lastUsedAt" class="sop-muted"
            >最近使用 {{ formatBindingDate(binding.lastUsedAt) }}</small
          >
          <small v-else class="sop-muted">尚未使用</small>
        </div>
        <el-button
          v-if="!binding.revokedAt && bindingStatus(binding) === '有效'"
          type="danger"
          plain
          :disabled="busy"
          @click="revoke(binding)"
        >
          撤销
        </el-button>
      </li>
    </ol>

    <el-dialog
      v-model="tokenOpen"
      title="保存 Harness 授权"
      width="min(620px, calc(100vw - 32px))"
      :close-on-click-modal="false"
      :close-on-press-escape="false"
      :show-close="false"
    >
      <el-alert
        title="此密钥只展示这一次。请复制到本机 Agent Harness 的安全环境配置；不要放入对话、SOP 产物或公开文件。"
        type="warning"
        :closable="false"
        show-icon
      />
      <pre class="sop-harness-token">{{ envLine }}</pre>
      <template #footer>
        <el-button @click="copyToken">复制本机配置行</el-button>
        <el-button type="primary" @click="dismissToken">已保存，关闭</el-button>
      </template>
    </el-dialog>
  </section>
</template>
