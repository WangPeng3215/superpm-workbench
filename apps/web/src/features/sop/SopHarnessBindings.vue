<script setup lang="ts">
import {
  nextTick,
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { sopApi, type SopHarnessBindingSummary } from "../../api/sop";
import type { SopHarnessBindingPermissions } from "@superpm/shared";
import { errorMessage } from "../../api/client";
import {
  Plus,
  Refresh,
  Search,
  Key,
  ArrowLeft,
  CopyDocument,
  View,
  Hide,
  Check,
  Setting,
} from "@element-plus/icons-vue";
import "./sop-access.css";
import { authStore } from "../../stores/auth";

const bindings = ref<SopHarnessBindingSummary[]>([]);
const name = ref("Local Harness");
const expiresInDays = ref(90);
const oneTimeToken = ref("");
const busy = ref(false);
const error = ref("");
const newPermissions = ref<SopHarnessBindingPermissions>({
  execute: true,
  requirementRead: false,
  memorySync: false,
});

const envLine = computed(() =>
  oneTimeToken.value
    ? ["SUPERPM_SOP_HARNESS_TOKEN=", oneTimeToken.value].join("")
    : "",
);
const permissionOptions: {
  key: keyof SopHarnessBindingPermissions;
  label: string;
  description: string;
}[] = [
  {
    key: "execute",
    label: "SOP 执行",
    description: "启动、继续和提交 SOP 运行。",
  },
  {
    key: "workflowCreate",
    label: "SOP 创建",
    description: "新建工作流草稿，不含发布权限。",
  },
  {
    key: "workflowEdit",
    label: "SOP 修改",
    description: "可查看和编辑本账号全部草稿，不含发布。",
  },
  {
    key: "requirementRead",
    label: "需求读取",
    description:
      "读取绑定账号当前有权读取的全部个人和项目需求，不限于当前运行。",
  },
  {
    key: "memorySync",
    label: "需求记忆同步",
    description: "预览运行结论，经你确认后追加到需求记忆。",
  },
];

type Permissions = SopHarnessBindingPermissions;
type Binding = SopHarnessBindingSummary;
const presets: { label: string; keys: (keyof Permissions)[] }[] = [
  { label: "只执行", keys: ["execute"] },
  { label: "编排工作流", keys: ["workflowCreate", "workflowEdit"] },
  { label: "编排并执行", keys: ["workflowCreate", "workflowEdit", "execute"] },
];
const screen = ref<"list" | "form" | "secret">("list");
const target = ref<Binding>();
const history = ref(false);
const keyword = ref("");
const revealed = ref(false);
const copied = ref(false);
const loading = ref(false);
const scrollArea = ref<HTMLElement>();
const heading = ref<HTMLElement>();
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | undefined;
let loadRequest = 0;
let disposed = false;
const active = (item: Binding) =>
  !item.revokedAt && Date.parse(item.expiresAt) > now.value;
const validCount = computed(() => bindings.value.filter(active).length);
const visible = computed(() =>
  bindings.value.filter(
    (b) =>
      active(b) !== history.value &&
      b.name.toLowerCase().includes(keyword.value.trim().toLowerCase()),
  ),
);
function bindingPermissions(b: Binding): Permissions {
  return {
    execute: true,
    requirementRead: false,
    memorySync: false,
    ...b.permissions,
  };
}
function enabled(perms: Permissions) {
  return permissionOptions.filter((p) => perms[p.key]);
}
function equals(a: Permissions, b: Permissions) {
  return permissionOptions.every((p) => !!a[p.key] === !!b[p.key]);
}
const workflowKeys = ["execute", "workflowCreate", "workflowEdit"] as const;
const selectedPreset = computed(
  () =>
    presets.find((item) =>
      workflowKeys.every(
        (key) => !!newPermissions.value[key] === item.keys.includes(key),
      ),
    )?.label,
);
function usePreset(item: (typeof presets)[number]) {
  const { requirementRead, memorySync } = newPermissions.value;
  newPermissions.value = {
    execute: item.keys.includes("execute"),
    workflowCreate: item.keys.includes("workflowCreate"),
    workflowEdit: item.keys.includes("workflowEdit"),
    requirementRead,
    memorySync,
  };
}
const dirty = computed(() =>
  target.value
    ? !equals(newPermissions.value, bindingPermissions(target.value))
    : name.value !== "Local Harness" ||
      expiresInDays.value !== 90 ||
      !equals(newPermissions.value, {
        execute: true,
        requirementRead: false,
        memorySync: false,
      }),
);
const diff = computed(() => {
  const item = target.value;
  if (!item) return "";
  const old = bindingPermissions(item);
  return permissionOptions
    .filter((p) => !!old[p.key] !== !!newPermissions.value[p.key])
    .map((p) => (newPermissions.value[p.key] ? "开启" : "关闭") + p.label)
    .join("、");
});
function date(value: string) {
  return new Date(value).toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}
function status(b: Binding) {
  if (b.revokedAt) return "已撤销";
  const days = Math.ceil((Date.parse(b.expiresAt) - now.value) / 86400000);
  return days <= 0 ? "已过期" : days <= 7 ? days + " 天内到期" : "有效";
}
function move(next: typeof screen.value) {
  error.value = "";
  screen.value = next;
  if (scrollArea.value) scrollArea.value.scrollTop = 0;
  nextTick(() => heading.value?.focus({ preventScroll: true }));
}
let returnFocus: HTMLElement | undefined;
function openForm(item?: Binding) {
  if (busy.value || loading.value) return;
  if (
    typeof document !== "undefined" &&
    typeof HTMLElement !== "undefined" &&
    document.activeElement instanceof HTMLElement
  )
    returnFocus = document.activeElement;
  target.value = item;
  name.value = item?.name ?? "Local Harness";
  expiresInDays.value = 90;
  newPermissions.value = item
    ? bindingPermissions(item)
    : { execute: true, requirementRead: false, memorySync: false };
  move("form");
}
function dismissToken() {
  oneTimeToken.value = "";
  revealed.value = copied.value = false;
  target.value = undefined;
  move("list");
  const restore = returnFocus;
  returnFocus = undefined;
  nextTick(() => {
    if (restore?.isConnected) restore.focus();
  });
}
async function requestClose(done: () => void = () => {}) {
  if (busy.value) return;
  if (
    (screen.value === "secret" && !copied.value) ||
    (screen.value === "form" && dirty.value)
  ) {
    const secret = screen.value === "secret";
    try {
      await ElMessageBox.confirm(
        secret
          ? "关闭后无法再次查看这条配置。请先保存到本机安全配置。"
          : "当前更改尚未保存。",
        secret ? "已保存密钥？" : "放弃本次修改？",
        {
          type: "warning",
          confirmButtonText: secret ? "已保存，关闭" : "放弃修改",
          cancelButtonText: "返回",
        },
      );
    } catch {
      return;
    }
  }
  if (!disposed) {
    dismissToken();
    done();
  }
}
defineExpose({ requestClose });
async function load() {
  if (busy.value) return;
  const request = ++loadRequest;
  loading.value = true;
  error.value = "";
  try {
    const result = await sopApi.harnessBindings();
    if (!disposed && request === loadRequest) {
      bindings.value = result.bindings;
      now.value = Date.now();
    }
  } catch (cause) {
    if (!disposed && request === loadRequest) error.value = errorMessage(cause);
  } finally {
    if (request === loadRequest) loading.value = false;
  }
}
async function perform(action: (current: () => boolean) => Promise<void>) {
  if (busy.value) return;
  const request = ++loadRequest;
  const current = () => !disposed && request === loadRequest;
  busy.value = true;
  error.value = "";
  loading.value = false;
  try {
    await action(current);
  } catch (cause) {
    if (current()) error.value = errorMessage(cause);
  } finally {
    if (current()) busy.value = false;
  }
}
async function create() {
  if (!name.value.trim()) {
    error.value = "请填写授权名称。";
    return;
  }
  if (
    !Number.isInteger(expiresInDays.value) ||
    expiresInDays.value < 1 ||
    expiresInDays.value > 365
  ) {
    error.value = "有效期需为 1 到 365 天。";
    return;
  }
  if (!enabled(newPermissions.value).length) {
    error.value = "请至少选择一项权限。";
    return;
  }
  await perform(async (current) => {
    const { harnessToken, ...summary } = await sopApi.createHarnessBinding({
      name: name.value.trim(),
      expiresInDays: expiresInDays.value,
      permissions: { ...newPermissions.value },
    });
    if (!current()) return;
    bindings.value = [
      summary,
      ...bindings.value.filter((b) => b.id !== summary.id),
    ];
    history.value = false;
    keyword.value = "";
    oneTimeToken.value = harnessToken;
    move("secret");
  });
}
async function save() {
  const b = target.value;
  if (!b) return create();
  if (!dirty.value || !active(b)) return;
  await perform(async (current) => {
    const permissions = { ...newPermissions.value };
    const updated = await sopApi.updateHarnessBindingPermissions(
      b.id,
      permissions,
    );
    if (!current()) return;
    bindings.value = bindings.value.map((item) =>
      item.id === b.id
        ? {
            ...item,
            ...updated,
            permissions: updated.permissions ?? permissions,
          }
        : item,
    );
    ElMessage.success("权限已更新，原密钥继续有效");
    dismissToken();
  });
}
async function revoke() {
  const b = target.value;
  if (!b || !active(b) || busy.value) return;
  try {
    await ElMessageBox.confirm(
      "撤销后，使用此密钥的所有会话将失去访问权限。恢复访问需要重新签发。",
      "撤销「" + b.name + "」？",
      {
        type: "warning",
        confirmButtonText: "确认撤销",
        cancelButtonText: "取消",
        confirmButtonClass: "el-button--danger",
      },
    );
  } catch {
    return;
  }
  if (disposed || target.value?.id !== b.id) return;
  await perform(async (current) => {
    await sopApi.revokeHarnessBinding(b.id);
    if (!current()) return;
    bindings.value = bindings.value.map((item) =>
      item.id === b.id
        ? { ...item, revokedAt: new Date().toISOString() }
        : item,
    );
    dismissToken();
    ElMessage.success("授权已撤销");
  });
}
async function copyToken() {
  const value = envLine.value;
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    if (envLine.value === value) {
      copied.value = true;
      error.value = "";
    }
  } catch {
    if (envLine.value === value) {
      revealed.value = true;
      error.value = "复制失败，请手动复制上方配置行。";
    }
  }
}
watch(
  () => authStore.user?.id,
  () => {
    ++loadRequest;
    busy.value = loading.value = false;
    dismissToken();
    bindings.value = [];
    keyword.value = "";
    history.value = false;
    if (authStore.user) void load();
  },
  { flush: "sync" },
);
onMounted(() => {
  void load();
  timer = setInterval(() => (now.value = Date.now()), 60000);
});
onBeforeUnmount(() => {
  disposed = true;
  ++loadRequest;
  clearInterval(timer);
  oneTimeToken.value = "";
});
</script>

<template>
  <section class="access" aria-label="Harness 授权管理">
    <div class="access-scroll" ref="scrollArea">
      <template v-if="screen === 'list'">
        <div class="access-bar">
          <h2 ref="heading" tabindex="-1" class="access-tabs">
            <button
              v-for="tab in [false, true]"
              :key="String(tab)"
              type="button"
              :aria-pressed="history === tab"
              @click="
                history = tab;
                keyword = '';
              "
            >
              {{ tab ? "已失效" : "有效" }}
              <span>{{ tab ? bindings.length - validCount : validCount }}</span>
            </button>
          </h2>
          <div class="access-actions">
            <el-button
              :icon="Refresh"
              aria-label="刷新授权"
              title="刷新授权"
              text
              circle
              :loading="loading"
              :disabled="busy"
              @click="load"
            />
            <el-button
              type="primary"
              :icon="Plus"
              :disabled="loading || busy"
              @click="openForm()"
              >新建授权</el-button
            >
          </div>
        </div>
        <el-input
          v-if="bindings.length > 5"
          v-model="keyword"
          clearable
          :prefix-icon="Search"
          placeholder="搜索授权名称"
          aria-label="搜索授权名称"
          class="access-search"
        />
        <el-alert v-if="error" type="error" :title="error" :closable="false" />
        <el-skeleton v-if="loading && !bindings.length" :rows="3" animated />
        <ul v-else-if="visible.length" class="access-items">
          <li v-for="b in visible" :key="b.id">
            <div class="access-row">
              <div class="access-icon" aria-hidden="true">
                <el-icon><Key /></el-icon>
              </div>
              <div class="access-main">
                <div class="access-title">
                  <strong>{{ b.name }}</strong><span
                    class="access-status"
                    :class="{
                      'is-inactive': !active(b),
                      'is-expiring': active(b) && status(b) !== '有效',
                    }"
                    >{{ status(b) }}</span
                  >
                </div>
                <div class="access-meta">
                  <span>#{{ b.id }}</span
                  ><span>{{
                    b.lastUsedAt ? "最近使用 " + date(b.lastUsedAt) : "尚未使用"
                  }}</span
                  ><span>{{
                    b.revokedAt
                      ? date(b.revokedAt) + " 撤销"
                      : date(b.expiresAt) + " 到期"
                  }}</span>
                </div>
              </div>
              <el-button
                v-if="active(b)"
                :icon="Setting"
                text
                :disabled="loading"
                :aria-label="'管理 ' + b.name + ' #' + b.id"
                @click="openForm(b)"
                >管理</el-button
              >
            </div>
            <div
              class="access-scopes"
              :aria-label="active(b) ? '已授权权限' : '原授权权限'"
            >
              <span
                v-for="item in enabled(bindingPermissions(b))"
                :key="item.key"
                >{{ item.label }}</span
              >
              <small v-if="!enabled(bindingPermissions(b)).length"
                >未开启权限</small
              >
            </div>
          </li>
        </ul>
        <div v-else-if="!error" class="access-empty">
          <el-icon :size="26"><Key /></el-icon>
          <strong>{{
            keyword
              ? "没有匹配的授权"
              : history
                ? "没有已失效的授权"
                : "还没有有效授权"
          }}</strong>
          <p v-if="!keyword && !history">
            为 Codex 等执行端新建授权，选择它可以使用的功能。
          </p>
          <el-button v-if="keyword" text type="primary" @click="keyword = ''"
            >清空搜索</el-button
          >
        </div>
        <details class="access-help">
          <summary>怎样接入 Codex？</summary>
          <p>
            新建授权后，复制一次性配置行，保存到本机 superPM MCP
            的环境变量并重新连接。需要写入时，另行配置
            <code>SUPERPM_MCP_WRITE=1</code>。
          </p>
          <p>
            同一执行端的多个会话可以共用授权。密钥遗失时请重新签发并撤销旧授权。
          </p>
        </details>
      </template>
      <template v-else-if="screen === 'form'">
        <div class="access-subhead">
          <el-button
            :icon="ArrowLeft"
            text
            circle
            aria-label="返回授权列表"
            :disabled="busy"
            @click="requestClose()"
          />
          <h2 tabindex="-1" ref="heading">
            {{ target ? target.name : "新建授权" }}
          </h2>
        </div>
        <p class="access-caption" v-if="target">
          #{{ target.id }} · {{ date(target.expiresAt) }} 到期 ·
          修改后无需更换密钥
        </p>
        <div v-else class="access-fields">
          <label
            >授权名称<el-input
              v-model="name"
              :disabled="busy"
              maxlength="80"
              clearable
              placeholder="例如本机 Codex"
              aria-label="授权名称"
          /></label>
          <label
            >有效期（天）<el-input-number
              v-model="expiresInDays"
              :disabled="busy"
              :min="1"
              :max="365"
              :precision="0"
              aria-label="有效期（天）"
          /></label>
        </div>
        <div class="access-group">
          <strong>工作流权限</strong><small>按用途快速选择</small>
        </div>
        <div class="access-presets" role="group" aria-label="工作流权限预设">
          <button
            v-for="preset in presets"
            :key="preset.label"
            type="button"
            :aria-pressed="selectedPreset === preset.label"
            :disabled="busy"
            @click="usePreset(preset)"
          >
            {{ preset.label }}
          </button>
        </div>
        <template
          v-for="(permission, i) in permissionOptions"
          :key="permission.key"
        >
          <div v-if="i === 3" class="access-group">
            <strong>需求数据</strong><small>单独授权，不随预设改变</small>
          </div>
          <div class="access-permission">
            <div>
              <strong>{{ permission.label }}</strong><small
                :id="'scope-' + permission.key"
                >{{ permission.description }}</small
              >
            </div>
            <el-switch
              v-model="newPermissions[permission.key]"
              :aria-label="
                (target ? target.name : '新授权') + ' · ' + permission.label
              "
              :aria-describedby="'scope-' + permission.key"
              :disabled="busy"
            />
          </div>
        </template>
      </template>
      <template v-else>
        <div class="access-success">
          <el-icon :size="22"><Check /></el-icon>
          <div>
            <h2 tabindex="-1" ref="heading">授权已创建</h2>
            <p>{{ name }} · 有效期 {{ expiresInDays }} 天</p>
          </div>
        </div>
        <h3>保存到本机 MCP 配置</h3>
        <p class="access-caption">
          复制整行到 superPM MCP
          的环境变量并重新连接。请勿发送到聊天或公开文件。
        </p>
        <div class="access-code">
          <code class="sop-harness-token">{{
            revealed ? envLine : "SUPERPM_SOP_HARNESS_TOKEN=••••••••"
          }}</code>
          <el-button
            :icon="revealed ? Hide : View"
            :aria-label="revealed ? '隐藏密钥' : '显示密钥'"
            text
            circle
            @click="revealed = !revealed"
          />
        </div>
        <p class="access-warning">密钥仅在此处显示一次，关闭后无法找回。</p>
        <el-button
          type="primary"
          :icon="copied ? Check : CopyDocument"
          @click="copyToken"
          >{{ copied ? "已复制配置行" : "复制配置行" }}</el-button
        >
      </template>
    </div>
    <footer v-if="screen !== 'list'" class="access-footer">
      <p v-if="error" class="access-error" role="alert">{{ error }}</p>
      <template v-if="screen === 'form'">
        <small v-if="diff" role="status">{{ diff }}</small>
        <div class="access-bar">
          <el-button
            v-if="target"
            text
            type="danger"
            :disabled="busy || !active(target)"
            @click="revoke"
            >撤销授权</el-button
          >
          <small v-else>已选 {{ enabled(newPermissions).length }} 项权限</small>
          <div class="access-actions">
            <el-button :disabled="busy" @click="dismissToken">取消</el-button>
            <el-button
              type="primary"
              :loading="busy"
              :disabled="
                target
                  ? !dirty || !active(target)
                  : !name.trim() || !enabled(newPermissions).length
              "
              @click="save"
              >{{ target ? "保存修改" : "签发授权" }}</el-button
            >
          </div>
        </div>
      </template>
      <el-button v-else @click="dismissToken">已保存，返回列表</el-button>
    </footer>
  </section>
</template>
