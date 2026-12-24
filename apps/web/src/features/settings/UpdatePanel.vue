<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  CodeSandboxOutlined,
  ExportOutlined,
  FileTextOutlined,
  GithubOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  RightOutlined,
} from "@ant-design/icons-vue";
import type { UpdateCheckResult, UpdateStatus } from "@superpm/shared";
import { ApiError, errorMessage } from "../../api/client";
import {
  checkUpdate,
  selectUpdateZip,
  fetchUpdateStatus,
  installUpdate,
} from "../../api/update";

import UpdateNetworkDialog from "./UpdateNetworkDialog.vue";
const networkOpen = ref(false);
const picking = ref(false);
async function chooseLocal() {
  picking.value = true;
  checkError.value = "";
  finalResult.value = null;
  try {
    const { result } = await selectUpdateZip();
    if (!result) return;
    checkResult.value = result;
    if (result.installable) openInstallDialog();
    else if (!result.available) {
      checkResult.value = null;
      checkError.value = "请选择比当前版本更高的增量包。";
    }
  } catch (err) {
    checkResult.value = null;
    checkError.value = errorMessage(err);
  } finally {
    picking.value = false;
  }
}
const status = ref<UpdateStatus | null>(null);
const statusLoading = ref(false);
const statusError = ref("");
const checking = ref(false);
const checkError = ref("");
const checkResult = ref<UpdateCheckResult | null>(null);
const installDialogVisible = ref(false);
const forceMcp = ref(false);
const starting = ref(false);
const watching = ref(false);
const offline = ref(false);
const targetVersion = ref("");
const finalResult = ref<"success" | "failed" | "rollback-failed" | null>(null);
const finalMessage = ref("");
let pollTimer = 0;
let reloadTimer = 0;
let polling = false;
let watchStartedAt = 0;
let watchDeadline = 0;

const currentVersion = computed(() => status.value?.currentVersion ?? "—");
const install = computed(() => status.value?.install ?? null);
const progress = computed(() => status.value?.progress ?? null);
const updaterProgressing = computed(
  () =>
    progress.value?.status === "starting" ||
    progress.value?.status === "running",
);
const mcpProcesses = computed(() => status.value?.mcpProcesses ?? []);
const busy = computed(
  () =>
    picking.value ||
    checking.value ||
    starting.value ||
    watching.value ||
    Boolean(status.value?.updateLock),
);
const percent = computed(() => {
  // 服务端下载阶段占前 90%，更新器自身阶段占后 10%，避免交接时进度回退。
  const value =
    install.value && install.value.status !== "installing"
      ? install.value.percent * 0.9
      : updaterProgressing.value
        ? 90 + (progress.value?.percent ?? 0) * 0.1
        : (install.value?.percent ?? progress.value?.percent ?? 0);
  return Math.min(100, Math.max(0, Math.round(value)));
});
const progressMessage = computed(() => {
  if (offline.value) return "本地服务正在重启，等待新版本就绪";
  if (
    install.value &&
    ["downloading", "verifying", "launching"].includes(install.value.status)
  )
    return install.value.message;
  if (updaterProgressing.value && progress.value?.message)
    return progress.value.message;
  if (install.value) return install.value.message;
  if (progress.value) return progress.value.message;
  return "正在等待更新状态";
});
const progressDetail = computed(() => {
  if (
    install.value &&
    install.value.status === "downloading" &&
    install.value.total > 0
  ) {
    const { route, bytesPerSecond: speed, total, received } = install.value;
    return [
      route,
      formatSize(received) + " / " + formatSize(total),
      speed
        ? formatSize(speed) +
          "/s · 约 " +
          Math.ceil((total - received) / speed) +
          " 秒"
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return "";
});
const sourceHost = computed(() => {
  try {
    return new URL(status.value?.manifestUrl ?? "").hostname;
  } catch {
    return status.value?.manifestUrl ?? "";
  }
});
const lastUpdate = computed(() => status.value?.lastUpdate ?? null);
const lastUpdateText = computed(() => {
  const result = lastUpdate.value;
  if (!result) return "";
  switch (result.status) {
    case "updated":
      return "更新成功";
    case "up-to-date":
      return "已是最新版本";
    case "failed":
      return "更新失败，旧版本保持运行";
    case "rolled-back":
      return "更新失败，已恢复旧版本与数据";
    case "rollback-failed":
      return "回滚失败，需要手动处理";
    default:
      return result.status;
  }
});
const lastUpdateTone = computed(() => {
  const code = lastUpdate.value?.status;
  if (code === "updated" || code === "up-to-date") return "success";
  if (code === "rollback-failed") return "danger";
  return "warning";
});
const versionHint = computed(() => {
  if (watching.value) return "更新进行中，完成后页面将自动刷新";
  if (status.value?.updateLock) return "更新正在进行，完成后请刷新页面";
  if (statusLoading.value && !status.value) return "正在读取本地版本信息…";
  if (checking.value) return "正在检查正式版本…";
  if (checkResult.value)
    return `最近检查于 ${formatDate(checkResult.value.checkedAt)}`;
  if (checkError.value) return "检查未完成，可重新检查";
  if (statusError.value) return "暂时无法读取本地版本信息";
  return "尚未检查更新";
});

async function loadStatus() {
  statusLoading.value = true;
  statusError.value = "";
  try {
    applyStatus(await fetchUpdateStatus());
  } catch (error) {
    statusError.value = errorMessage(error);
  } finally {
    statusLoading.value = false;
  }
}

function applyStatus(next: UpdateStatus) {
  status.value = next;
  if (watching.value) {
    evaluateFinal(next);
    return;
  }
  if (
    next.install &&
    ["downloading", "verifying", "launching", "installing"].includes(
      next.install.status,
    )
  ) {
    startWatching(next.install.version, false);
    return;
  }
  if (next.install?.status === "failed") {
    finalResult.value = "failed";
    finalMessage.value = next.install.error ?? next.install.message;
    return;
  }
  if (
    next.updateLock &&
    next.progress &&
    (next.progress.status === "running" || next.progress.status === "starting")
  )
    startWatching(next.progress.to ?? "", false);
}

async function onCheck() {
  checking.value = true;
  checkError.value = "";
  checkResult.value = null;
  finalResult.value = null;
  try {
    checkResult.value = await checkUpdate();
  } catch (error) {
    checkError.value = errorMessage(error);
  } finally {
    checking.value = false;
  }
}

function openInstallDialog() {
  forceMcp.value = false;
  installDialogVisible.value = true;
  void loadStatus();
}

async function confirmInstall() {
  const result = checkResult.value;
  if (!result?.installable) return;
  if (forceMcp.value) {
    try {
      await ElMessageBox.confirm(
        "强制更新会结束仍在运行的 MCP 进程，正在执行的调用会失败，客户端可能需要重新连接。确定继续？",
        "强制更新确认",
        {
          type: "warning",
          confirmButtonText: "强制更新",
          cancelButtonText: "取消",
        },
      );
    } catch {
      return;
    }
  }
  starting.value = true;
  try {
    await installUpdate(result.latestVersion, forceMcp.value, result.localId);
    installDialogVisible.value = false;
    startWatching(result.latestVersion, true);
  } catch (error) {
    if (error instanceof ApiError && error.code === "UPDATE_MCP_RUNNING")
      await loadStatus();
    ElMessage.error(errorMessage(error));
  } finally {
    starting.value = false;
  }
}

function startWatching(version: string, initiated: boolean) {
  if (watching.value) return;
  if (version) targetVersion.value = version;
  watching.value = true;
  offline.value = false;
  finalResult.value = null;
  finalMessage.value = "";
  watchStartedAt = Date.now();
  watchDeadline = watchStartedAt + 10 * 60 * 1000;
  if (initiated) checkResult.value = null;
  void poll();
  pollTimer = window.setInterval(() => void poll(), 1000);
}

function stopPolling() {
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = 0;
  }
  watching.value = false;
  offline.value = false;
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const next = await fetchUpdateStatus();
    applyStatus(next);
  } catch (error) {
    const retryable =
      error instanceof ApiError && (error.status === 0 || error.status >= 500);
    if (retryable) {
      offline.value = true;
      if (Date.now() > watchDeadline)
        finishFailure(
          "等待服务重启超时。请查看数据根 logs/update.log 与 updates/last-update.json。",
          "failed",
        );
      return;
    }
    finishFailure(errorMessage(error), "failed");
  } finally {
    polling = false;
  }
}

function evaluateFinal(next: UpdateStatus) {
  const finish = finalState(next);
  if (finish) {
    if (finish.kind === "success") {
      stopPolling();
      finalResult.value = "success";
      finalMessage.value = `已更新到 v${next.currentVersion}，页面即将重新加载。`;
      reloadTimer = window.setTimeout(() => window.location.reload(), 2000);
    } else {
      finishFailure(finish.message, finish.kind);
    }
    return;
  }
  if (
    next.progress?.status === "running" &&
    !next.updateLock &&
    Date.now() - watchStartedAt > 20000
  ) {
    finishFailure(
      "更新器未完成且更新锁已释放。请查看数据根 logs/update.log 与 updates/last-update.json。",
      "failed",
    );
    return;
  }
  if (Date.now() > watchDeadline)
    finishFailure(
      "等待更新完成超时。请查看数据根 logs/update.log 与 updates/last-update.json。",
      "failed",
    );
}

function finalState(next: UpdateStatus): {
  kind: "success" | "failed" | "rollback-failed";
  message: string;
} | null {
  const recent = (value: string | undefined) => {
    const time = Date.parse(value ?? "");
    return Number.isFinite(time) && time >= watchStartedAt - 5000;
  };
  if (next.install?.status === "failed")
    return {
      kind: "failed",
      message: next.install.error ?? next.install.message,
    };
  if (
    next.install &&
    ["downloading", "verifying", "launching"].includes(next.install.status)
  )
    return null;
  const value = next.progress;
  if (
    value &&
    recent(value.updatedAt) &&
    [
      "updated",
      "up-to-date",
      "failed",
      "rolled-back",
      "rollback-failed",
    ].includes(value.status)
  ) {
    if (value.status === "updated" || value.status === "up-to-date")
      return { kind: "success", message: value.message };
    return {
      kind: value.status === "rollback-failed" ? "rollback-failed" : "failed",
      message: value.error ?? value.message,
    };
  }
  const last = next.lastUpdate;
  if (
    last &&
    recent(last.finishedAt) &&
    (last.to === targetVersion.value || last.version === targetVersion.value)
  ) {
    if (last.ok) return { kind: "success", message: lastUpdateText.value };
    return {
      kind: last.status === "rollback-failed" ? "rollback-failed" : "failed",
      message: last.error ?? lastUpdateText.value,
    };
  }
  if (
    targetVersion.value &&
    next.currentVersion === targetVersion.value &&
    !next.updateLock
  )
    return { kind: "success", message: "更新完成" };
  return null;
}

function finishFailure(message: string, kind: "failed" | "rollback-failed") {
  stopPolling();
  finalResult.value = kind;
  finalMessage.value = message || "更新失败";
}

function resetResult() {
  finalResult.value = null;
  finalMessage.value = "";
  checkError.value = "";
  void loadStatus();
}

function formatSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(value: string | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

onMounted(loadStatus);
onBeforeUnmount(() => {
  stopPolling();
  if (reloadTimer) window.clearTimeout(reloadTimer);
});

defineExpose({ refresh: loadStatus });
</script>

<template>
  <section
    id="settings-updates"
    class="surface settings-section update-panel"
    aria-labelledby="settings-version-title"
    v-loading="statusLoading"
  >
    <div class="version-hero">
      <div class="version-art" aria-hidden="true"><CodeSandboxOutlined /></div>
      <div class="version-summary">
        <h2 id="settings-version-title">版本与更新</h2>
        <p class="current-version">
          <span class="version-label">当前版本 </span
          ><strong>{{ currentVersion }}</strong>
        </p>
        <p class="version-hint">{{ versionHint }}</p>
        <div class="project-links">
          <a
            href="https://github.com/WangPeng3215/superpm-workbench"
            target="_blank"
            rel="noopener noreferrer"
            ><GithubOutlined aria-hidden="true" /><span>项目地址</span
            ><ExportOutlined aria-hidden="true" class="external-icon"
          /></a>
          <span class="link-divider" aria-hidden="true"></span>
          <a
            href="https://github.com/WangPeng3215/superpm-workbench/issues"
            target="_blank"
            rel="noopener noreferrer"
            ><QuestionCircleOutlined aria-hidden="true" /><span>问题反馈</span
            ><ExportOutlined aria-hidden="true" class="external-icon"
          /></a>
        </div>
      </div>
      <div class="version-actions">
        <slot name="actions" />
        <el-button
          class="check-update-button"
          type="primary"
          :loading="checking"
          :disabled="busy || !status"
          @click="onCheck"
          ><ReloadOutlined
            v-if="!checking"
            aria-hidden="true"
          />检查更新</el-button
        >
      </div>
    </div>
    <div v-if="status?.canManageUpdates" class="update-tools">
      <span>{{
        picking
          ? "请在本机窗口选择增量 ZIP 包…"
          : checkResult?.route
            ? "本次检查 · " + checkResult.route
            : "在线更新遇到问题？"
      }}</span>
      <el-tooltip
        v-if="status.installSupported"
        placement="top"
        :show-after="250"
        content="选择原名为 *-update-win-x64.zip 的增量包。完全离线时，请将同版本的 update-manifest.offline.json 放在 ZIP 旁。"
      >
        <el-button
          link
          type="primary"
          :disabled="busy"
          :loading="picking"
          @click="chooseLocal"
          >本地更新</el-button
        ></el-tooltip
      >
      <el-button
        link
        type="primary"
        :disabled="busy"
        @click="networkOpen = true"
        >网络诊断</el-button
      >
      <UpdateNetworkDialog
        v-model="networkOpen"
        :version="currentVersion"
        :updater="status.updaterVersion"
      />
    </div>
    <div
      v-if="
        statusError ||
        (status && !status.installSupported) ||
        (status?.updateLock && !watching) ||
        checkError ||
        finalResult ||
        checkResult ||
        watching ||
        install
      "
      class="update-state-area"
    >
      <template v-if="statusError">
        <el-alert
          :title="statusError"
          type="error"
          :closable="false"
          show-icon
        />
        <div class="update-row">
          <el-button :loading="statusLoading" @click="loadStatus"
            >重新加载版本信息</el-button
          >
        </div>
      </template>
      <el-alert
        v-if="status && !status.installSupported"
        :title="status.unsupportedReason ?? '当前环境不支持应用内更新'"
        type="info"
        :closable="false"
        show-icon
      />
      <el-alert
        v-if="status?.updateLock && !watching"
        title="更新正在进行"
        :description="
          '更新进程 PID ' +
          status.updateLock.pid +
          '，开始于 ' +
          formatDate(status.updateLock.createdAt) +
          '。完成后请刷新页面。'
        "
        type="warning"
        :closable="false"
        show-icon
      />
      <el-alert
        v-if="checkError"
        :title="checkError"
        type="error"
        :closable="false"
        show-icon
      />
      <el-alert
        v-if="finalResult === 'success'"
        :title="finalMessage"
        type="success"
        :closable="false"
        show-icon
      />
      <el-alert
        v-if="finalResult === 'failed' || finalResult === 'rollback-failed'"
        :title="finalResult === 'rollback-failed' ? '回滚失败' : '更新失败'"
        :description="finalMessage"
        type="error"
        :closable="false"
        show-icon
      />
      <div v-if="finalResult" class="update-row">
        <el-button size="small" @click="resetResult">刷新状态</el-button>
        <el-button
          v-if="finalResult === 'failed' && install?.status === 'failed'"
          size="small"
          type="primary"
          :disabled="busy"
          @click="onCheck"
          >重新检查更新</el-button
        >
      </div>
      <div v-if="checkResult" class="update-result">
        <template v-if="!checkResult.available">
          <el-alert
            :title="'当前已是最新版本 v' + checkResult.currentVersion"
            type="success"
            :closable="false"
            show-icon
          />
          <span class="muted"
            >检查时间 {{ formatDate(checkResult.checkedAt) }}</span
          >
        </template>
        <template v-else>
          <div class="update-version">
            <strong>发现新版本 v{{ checkResult.latestVersion }}</strong
            ><el-tag size="small" effect="plain"
              >当前 v{{ checkResult.currentVersion }}</el-tag
            >
          </div>
          <div class="update-meta">
            <span>发布 {{ formatDate(checkResult.releasedAt) }}</span
            ><span>更新包 {{ formatSize(checkResult.updateSize) }}</span
            ><span>数据库 schema {{ checkResult.schemaVersion }}</span
            ><span v-if="checkResult.minUpdaterVersion"
              >最低更新器 {{ checkResult.minUpdaterVersion }}</span
            >
          </div>
          <el-alert
            v-if="checkResult.blockedReason"
            :title="checkResult.blockedReason"
            type="warning"
            :closable="false"
            show-icon
          />
          <div class="update-actions">
            <el-button
              type="primary"
              :disabled="!checkResult.installable || busy"
              @click="openInstallDialog"
              >{{ checkResult.localId ? "安装本地包" : "下载并安装" }} v{{
                checkResult.latestVersion
              }}</el-button
            ><span v-if="mcpProcesses.length" class="muted"
              >{{ mcpProcesses.length }} 个 MCP 进程正在运行</span
            >
          </div>
        </template>
      </div>
      <div v-if="watching || install" class="update-progress">
        <el-progress
          :percentage="percent"
          :status="finalResult === 'failed' ? 'exception' : undefined"
          :stroke-width="8"
        />
        <div class="update-progress-text">
          <span>{{ progressMessage }}</span><span
            v-if="progressDetail"
            class="muted"
            >{{ progressDetail }}</span
          >
        </div>
        <p v-if="offline" class="muted">
          页面与本地服务暂时断开，更新器可能正在替换程序或迁移数据；服务恢复后页面会自动刷新。
        </p>
      </div>
    </div>
    <div class="update-card-footer">
      <dl class="update-source">
        <div>
          <dt>更新源</dt>
          <dd>{{ sourceHost || "—" }}</dd>
        </div>
        <div v-if="status?.updaterVersion">
          <dt>更新器</dt>
          <dd>v{{ status.updaterVersion }}</dd>
        </div>
      </dl>
      <p>更新前自动备份数据库与工作区；安装期间本地服务会短暂停止。</p>
    </div>
  </section>

  <slot name="between" />

  <section
    class="surface settings-section update-log-panel"
    aria-labelledby="settings-update-log-title"
  >
    <header class="log-heading">
      <h2 id="settings-update-log-title">
        <span class="log-icon" aria-hidden="true"><FileTextOutlined /></span
        >更新日志
      </h2>
      <a
        href="https://github.com/WangPeng3215/superpm-workbench/releases"
        target="_blank"
        rel="noopener noreferrer"
        >查看全部版本<RightOutlined aria-hidden="true"
      /></a>
    </header>
    <div
      v-if="statusLoading && !status"
      class="log-loading"
      role="status"
      aria-label="正在加载更新记录"
    >
      <el-skeleton :rows="2" />
    </div>
    <div v-else-if="statusError && !status" class="log-empty">
      <span class="empty-log-icon" aria-hidden="true"
        ><FileTextOutlined
      /></span>
      <div>
        <h3>暂时无法读取更新记录</h3>
        <p>重新加载版本信息后可查看本地更新记录。</p>
      </div>
    </div>
    <div
      v-else-if="checkResult || (lastUpdate && !watching)"
      class="release-timeline"
    >
      <article v-if="checkResult" class="release-entry">
        <div class="update-version">
          <h3>v{{ checkResult.latestVersion }}</h3>
          <el-tag size="small" effect="plain">本次检查</el-tag>
        </div>
        <p class="release-date">
          <time v-if="checkResult.releasedAt" :datetime="checkResult.releasedAt"
            >发布于 {{ formatDate(checkResult.releasedAt) }}</time
          ><span v-else>未提供发布日期</span>
        </p>
        <pre v-if="checkResult.notes" class="update-notes">{{
          checkResult.notes
        }}</pre>
        <p v-else class="muted release-description">此版本未提供发行说明。</p>
      </article>
      <article v-if="lastUpdate && !watching" class="release-entry last-update">
        <div class="update-version">
          <h3>上次更新</h3>
          <el-tag :type="lastUpdateTone" size="small" effect="plain">{{
            lastUpdateText
          }}</el-tag>
        </div>
        <div class="update-meta">
          <span v-if="lastUpdate.from || lastUpdate.to"
            >v{{ lastUpdate.from ?? "?" }} → v{{ lastUpdate.to ?? "?" }}</span
          ><span v-else-if="lastUpdate.version">v{{ lastUpdate.version }}</span
          ><time v-if="lastUpdate.finishedAt" :datetime="lastUpdate.finishedAt"
            >完成于 {{ formatDate(lastUpdate.finishedAt) }}</time
          ><span v-if="lastUpdate.backupId"
            >备份 {{ lastUpdate.backupId }}</span
          >
        </div>
        <p v-if="lastUpdate.error" class="update-error">
          {{ lastUpdate.error }}
        </p>
        <p v-if="lastUpdate.rollbackError" class="update-error">
          回滚错误：{{ lastUpdate.rollbackError }}
        </p>
      </article>
    </div>
    <div v-else class="log-empty">
      <span class="empty-log-icon" aria-hidden="true"
        ><FileTextOutlined
      /></span>
      <div>
        <h3>{{ watching ? "正在更新应用" : "暂无更新记录" }}</h3>
        <p>
          {{
            watching
              ? "更新完成后可在这里查看结果。"
              : "检查更新后可查看发行说明，安装结果会保存在这里。"
          }}
        </p>
      </div>
    </div>
  </section>

  <el-dialog
    v-model="installDialogVisible"
    title="确认安装更新"
    width="min(620px, 92vw)"
    class="update-install-dialog"
    :close-on-click-modal="false"
  >
    <div v-if="checkResult" class="install-confirm">
      <el-alert
        v-if="checkResult.localId"
        type="warning"
        :closable="false"
        title="本地包已通过 SHA-256 校验。请确认更新包和清单均来自官方 Release。"
      />
      <p>
        将安装 <strong>v{{ checkResult.latestVersion }}</strong
        >。本地服务会短暂停止，程序文件被替换并执行数据库迁移。
      </p>
      <p class="muted">
        更新器会先创建更新前备份；失败时自动恢复旧程序与数据。
      </p>
      <el-alert
        v-if="mcpProcesses.length"
        type="warning"
        :closable="false"
        show-icon
        title="检测到 MCP 进程正在运行"
      >
        <div class="mcp-list">
          <el-tag
            v-for="process in mcpProcesses"
            :key="process.pid"
            size="small"
            effect="plain"
            >PID {{ process.pid }} · v{{ process.version }}</el-tag
          >
        </div>
        <p>
          请先关闭 MCP 客户端。更新器会等待 15
          秒让进程优雅退出；超时后只能强制结束。
        </p>
      </el-alert>
      <el-checkbox
        v-if="mcpProcesses.length"
        v-model="forceMcp"
        class="force-mcp-choice"
      >
        若 15 秒内未退出，强制结束 MCP 进程
      </el-checkbox>
      <p v-if="forceMcp" class="update-error">
        强制更新会使正在执行的 MCP 调用失败，客户端可能需要重新连接或重启。
      </p>
    </div>
    <template #footer>
      <div class="install-dialog-actions">
        <el-button @click="installDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="starting" @click="confirmInstall">
          开始更新
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.update-tools {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 20px;
  border-top: 1px solid var(--border-base);
  font-size: 13px;
  color: var(--text-secondary);
}
.update-tools span {
  margin-right: auto;
}
.update-tools .el-button {
  margin: 0;
  min-height: 30px;
}

.update-panel,
.update-log-panel {
  min-width: 0;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--settings-card-border, var(--border-base));
  border-radius: 16px;
  background: var(--settings-card-bg, var(--bg-surface));
  box-shadow: var(--settings-card-shadow, none);
}
.version-hero {
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template-columns: 80px minmax(0, 1fr) auto;
  align-items: start;
  gap: 20px;
  padding: 20px;
  overflow: hidden;
  background: linear-gradient(
    120deg,
    transparent 45%,
    color-mix(
      in srgb,
      var(--settings-accent-soft, var(--bg-brand-soft)) 42%,
      transparent
    )
  );
}
.version-hero::before,
.version-hero::after {
  position: absolute;
  z-index: -1;
  pointer-events: none;
  content: "";
  width: 620px;
  height: 420px;
  right: -210px;
  top: 80px;
  border-radius: 50%;
  transform: rotate(-24deg);
}
.version-hero::before {
  background: linear-gradient(
    160deg,
    color-mix(in srgb, var(--brand) 9%, transparent),
    transparent 64%
  );
}
.version-hero::after {
  top: 108px;
  right: -275px;
  border: 42px solid
    color-mix(
      in srgb,
      var(--settings-accent-soft, var(--bg-brand-soft)) 58%,
      transparent
    );
}
.version-art {
  display: grid;
  place-items: center;
  width: 80px;
  height: 80px;
  margin-top: 2px;
  border: 1px solid color-mix(in srgb, var(--brand) 6%, transparent);
  border-radius: 16px;
  background: linear-gradient(
    145deg,
    var(--settings-accent-soft, var(--bg-brand-soft)),
    color-mix(
      in srgb,
      var(--settings-accent-soft, var(--bg-brand-soft)) 48%,
      transparent
    )
  );
  color: var(--brand);
  font-size: 50px;
}
.version-summary {
  min-width: 0;
  padding-left: 20px;
  border-left: 1px solid var(--settings-card-border, var(--border-base));
}
.version-summary h2 {
  margin: 0 0 6px;
  color: var(--text-heading);
  font-size: 18px;
  font-weight: 600;
  line-height: 1.5;
}
.current-version {
  margin: 0;
  color: var(--text-heading);
  line-height: 1.25;
}
.version-label {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.current-version strong {
  font-size: 28px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.version-hint {
  margin: 5px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.version-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.check-update-button {
  height: 36px;
  gap: 8px;
  margin: 0;
  padding: 0 16px;
  border-radius: 10px;
  font-size: 14px;
}
.check-update-button :deep(.anticon) {
  margin-right: 8px;
}
.project-links {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 16px;
  margin-top: 10px;
  font-size: 13px;
}
.project-links a,
.log-heading a {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--brand-strong);
  text-decoration: none;
}
.project-links a:hover,
.log-heading a:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.project-links a:focus-visible,
.log-heading a:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 3px;
  border-radius: 4px;
}
.external-icon {
  font-size: 11px;
}
.link-divider {
  width: 1px;
  height: 13px;
  background: var(--settings-card-border, var(--border-base));
}
.update-state-area {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 0 20px 16px;
}
.update-card-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 24px;
  padding: 10px 20px;
  border-top: 1px solid var(--settings-card-border, var(--border-base));
  background: color-mix(
    in srgb,
    var(--settings-accent-soft, var(--bg-brand-soft)) 18%,
    transparent
  );
  color: var(--text-secondary);
}
.update-card-footer p {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
}
.update-source {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 22px;
  min-width: 0;
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
}
.update-source > div {
  display: flex;
  gap: 8px;
  min-width: 0;
}
.update-source dt {
  flex: none;
}
.update-source dd {
  min-width: 0;
  margin: 0;
  color: var(--text-regular);
  overflow-wrap: anywhere;
}
.muted {
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.7;
}
.update-row,
.update-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 12px;
}
.update-actions :deep(.el-button) {
  max-width: 100%;
  height: auto;
  min-height: 36px;
  padding-block: 8px;
  white-space: normal;
  line-height: 1.5;
}
.update-actions :deep(.el-button > span) {
  display: block;
  min-width: 0;
  overflow-wrap: anywhere;
}
.update-result {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--settings-card-border, var(--border-base));
  border-radius: 10px;
  background: var(--bg-subtle);
}
.update-version {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-width: 0;
  color: var(--text-heading);
  font-size: 14px;
  overflow-wrap: anywhere;
}
.update-version h3 {
  margin: 0;
  color: var(--text-heading);
  font-size: 16px;
  font-weight: 600;
}
.update-version :deep(.el-tag) {
  height: auto;
  min-height: 24px;
  max-width: 100%;
  border-radius: 12px;
  white-space: normal;
}
.update-version :deep(.el-tag--success) {
  color: var(--success-text);
  border-color: var(--tone-green-bd);
  background: var(--tone-green-bg);
}
.update-version :deep(.el-tag--warning) {
  color: var(--warning-text);
  border-color: var(--tone-amber-bd);
  background: var(--tone-amber-bg);
}
.update-version :deep(.el-tag--danger) {
  color: var(--danger-text);
  border-color: var(--tone-red-bd);
  background: var(--tone-red-bg);
}
.update-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.update-notes {
  max-height: 240px;
  overflow: auto;
  margin: 8px 0 0;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.update-progress {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 16px;
  border: 1px solid var(--settings-card-border, var(--border-base));
  border-radius: 10px;
}
.update-progress-text {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px 16px;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.update-progress p {
  margin: 0;
}
.update-log-panel {
  padding: 18px 20px;
}
.log-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}
.log-heading h2 {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 0;
  color: var(--text-heading);
  font-size: 18px;
  font-weight: 600;
  line-height: 1.5;
}
.log-icon {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 9px;
  color: var(--brand);
  background: var(--settings-accent-soft, var(--bg-brand-soft));
  font-size: 19px;
}
.log-heading a {
  flex: none;
  font-size: 13px;
}
.release-timeline {
  display: grid;
  margin: 16px 0 0 14px;
}
.release-entry {
  position: relative;
  min-width: 0;
  padding: 0 0 18px 24px;
  border-left: 1px solid var(--settings-card-border, var(--border-base));
}
.release-entry:last-child {
  padding-bottom: 0;
}
.release-entry::before {
  position: absolute;
  content: "";
  top: 7px;
  left: -5px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--brand);
  box-shadow: 0 0 0 4px var(--settings-card-bg, var(--bg-surface));
}
.release-entry + .release-entry::before {
  background: var(--text-muted);
}
.release-date,
.release-description {
  margin: 7px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.7;
}
.last-update .update-meta {
  margin-top: 8px;
}
.update-error {
  margin: 8px 0 0;
  color: var(--danger-text);
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.log-empty {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 18px 0 4px;
}
.log-loading {
  padding-top: 18px;
}
.empty-log-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 42px;
  height: 42px;
  border-radius: 12px;
  color: var(--text-secondary);
  background: var(--bg-subtle);
  font-size: 22px;
}
.log-empty h3 {
  margin: 0 0 4px;
  color: var(--text-regular);
  font-size: 14px;
  font-weight: 500;
}
.log-empty p {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.7;
}
.install-confirm {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.install-confirm p {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.force-mcp-choice {
  height: auto;
  min-height: 36px;
  align-items: flex-start;
  margin-right: 0;
  padding: 8px 0;
}
.force-mcp-choice :deep(.el-checkbox__input) {
  margin-top: 4px;
}
.force-mcp-choice :deep(.el-checkbox__label) {
  white-space: normal;
  line-height: 1.7;
}
.mcp-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 8px 0;
}
.install-dialog-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.install-dialog-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.update-panel :deep(.el-alert__content),
.install-confirm :deep(.el-alert__content) {
  min-width: 0;
  overflow-wrap: anywhere;
}
@media (max-width: 900px) {
  .version-hero {
    grid-template-columns: 64px minmax(0, 1fr) auto;
    gap: 16px;
  }
  .version-art {
    width: 64px;
    height: 64px;
    font-size: 42px;
    border-radius: 14px;
  }
  .version-summary {
    padding-left: 16px;
  }
}
@media (max-width: 600px) {
  .version-hero {
    grid-template-columns: 52px minmax(0, 1fr);
    gap: 12px;
    padding: 16px;
  }
  .version-art {
    width: 52px;
    height: 52px;
    font-size: 34px;
    border-radius: 12px;
  }
  .version-summary {
    border-left: 0;
    padding-left: 0;
  }
  .version-summary h2 {
    margin-bottom: 6px;
    font-size: 18px;
  }
  .current-version strong {
    font-size: 26px;
  }
  .project-links {
    gap: 2px 12px;
    margin-top: 6px;
  }
  .project-links a {
    min-height: 44px;
  }
  .link-divider {
    display: none;
  }
  .version-actions {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .update-panel .version-actions :deep(.el-button) {
    width: 100%;
    margin: 0;
    padding-inline: 8px;
    font-size: 13px;
  }
  .check-update-button {
    width: 100%;
    margin: 0;
  }
  .update-state-area {
    padding: 0 16px 16px;
  }
  .update-card-footer {
    padding: 10px 16px;
  }
  .update-source {
    gap: 5px 16px;
  }
  .update-result {
    padding: 12px;
  }
  .update-log-panel {
    padding: 16px;
  }
  .log-heading {
    flex-wrap: wrap;
    gap: 8px;
  }
  .log-heading h2 {
    gap: 9px;
    font-size: 17px;
  }
  .log-heading a {
    min-height: 44px;
    margin-left: auto;
  }
  .release-timeline {
    margin-top: 14px;
  }
  .release-entry {
    padding-left: 20px;
  }
  .log-empty {
    align-items: flex-start;
    padding: 14px 0 2px;
    gap: 10px;
  }
  .update-panel :deep(.el-button),
  .install-dialog-actions :deep(.el-button) {
    height: auto;
    min-height: 44px;
    max-width: 100%;
    padding: 10px 14px;
    white-space: normal;
    line-height: 1.5;
  }
  .force-mcp-choice {
    min-height: 44px;
  }
  .update-install-dialog :deep(.el-dialog__headerbtn) {
    width: 44px;
    height: 44px;
  }
}
</style>
