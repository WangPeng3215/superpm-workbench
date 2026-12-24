<script setup lang="ts">
import { ref, watch } from "vue";
import { ElMessage } from "element-plus";
import {
  updateNetworkSchema,
  type UpdateNetwork,
  type UpdateProbe,
} from "@superpm/shared";
import {
  getUpdateNetwork,
  saveUpdateNetwork,
  diagnoseUpdate,
} from "../../api/update";
import { errorMessage } from "../../api/client";
const open = defineModel<boolean>();
const props = defineProps<{ version: string; updater: string | null }>();
const config = ref<UpdateNetwork>({ mode: "auto", proxy: "" });
const pending = ref("");
const results = ref<UpdateProbe[]>([]);
const problem = ref("");
const loaded = ref(false);
watch(open, async (visible) => {
  if (!visible) return;
  loaded.value = false;
  pending.value = "load";
  results.value = [];
  problem.value = "";
  try {
    config.value = await getUpdateNetwork();
    loaded.value = true;
  } catch (e) {
    problem.value = errorMessage(e);
  } finally {
    pending.value = "";
  }
});
watch(
  config,
  () => {
    results.value = [];
    problem.value = "";
  },
  { deep: true },
);
async function run(action: "test" | "save") {
  const { mode, proxy } = config.value;
  const parsed = updateNetworkSchema.safeParse({
    mode,
    proxy: mode === "manual" ? proxy : "",
  });
  if (!parsed.success) {
    problem.value = parsed.error.issues[0].message;
    return;
  }
  pending.value = action;
  problem.value = "";
  try {
    if (action === "test") results.value = await diagnoseUpdate(parsed.data);
    else {
      await saveUpdateNetwork(parsed.data);
      open.value = false;
      ElMessage.success("更新线路已保存，下次检查和下载时生效");
    }
  } catch (e) {
    problem.value = errorMessage(e);
  } finally {
    pending.value = "";
  }
}
async function copy() {
  const report = [
    "superPM " + props.version + " · 更新器 " + (props.updater ?? "未知"),
    ...results.value.map((r) =>
      [r.route, r.ok ? "通过" : "失败", r.elapsedMs + " ms", r.message].join(
        " · ",
      ),
    ),
  ].join("\n");
  try {
    await navigator.clipboard.writeText(report);
    ElMessage.success("已复制诊断结果");
  } catch {
    ElMessage.warning("复制失败，请手动选择诊断结果");
  }
}
</script>
<template>
  <el-dialog
    v-model="open"
    title="更新网络诊断"
    width="min(480px,94vw)"
    append-to-body
    :close-on-click-modal="false"
    :show-close="!pending"
    :close-on-press-escape="!pending"
  >
    <div class="probe" v-loading="pending === 'load'">
      <el-radio-group
        v-model="config.mode"
        :disabled="!!pending || !loaded"
        aria-label="更新线路"
      >
        <el-radio-button value="auto">自动切换</el-radio-button>
        <el-radio-button value="direct">直连</el-radio-button>
        <el-radio-button value="manual">手动代理</el-radio-button>
      </el-radio-group>
      <el-input
        v-if="config.mode === 'manual'"
        v-model="config.proxy"
        aria-label="更新代理地址"
        :disabled="!!pending"
        placeholder="http://127.0.0.1:7890"
      />
      <p>
        {{
          config.mode === "auto"
            ? "检测 Windows 静态代理和环境变量，连接失败时尝试其他线路及直连。暂不支持 PAC。"
            : config.mode === "direct"
              ? "仅直连 GitHub，不使用代理。"
              : "支持 HTTP、HTTPS 和 SOCKS5，例如 socks5://127.0.0.1:1080。请勿填写账号密码。"
        }}
      </p>
      <div v-if="problem" role="alert" class="problem">{{ problem }}</div>
      <div aria-live="polite">
        <div v-for="row in results" :key="row.route" class="line">
          <strong>{{ row.route }}</strong>
          <el-tag :type="row.ok ? 'success' : 'danger'" size="small">{{
            row.ok ? "通过" : "失败"
          }}</el-tag>
          <small>{{ row.elapsedMs }} ms</small>
          <p>{{ row.message }}</p>
        </div>
      </div>
      <el-button v-if="results.length" link type="primary" @click="copy"
        >复制诊断结果</el-button
      >
      <p>测试会检查 GitHub 版本清单和更新包连接，不会安装或保存设置。</p>
      <details>
        <summary>无法联网时，如何本地更新？</summary>
        <ol>
          <li>
            在联网设备打开<a
              href="https://github.com/WangPeng3215/superpm-workbench/releases/latest"
              target="_blank"
              rel="noopener noreferrer"
              >官方发布页</a
            >，下载同一版本的 <code>*-update-win-x64.zip</code> 和
            <code>update-manifest.offline.json</code>。
          </li>
          <li>
            原名复制到目标电脑的同一目录，无需解压。若已在线检查过该版本，只需增量
            ZIP。
          </li>
          <li>
            保存工作，关闭占用的 MCP
            客户端。回到「版本与更新」，点击「本地更新」，选择 ZIP 并确认版本。
          </li>
        </ol>
      </details>
    </div>
    <template #footer>
      <el-button
        :disabled="!!pending || !loaded"
        :loading="pending === 'test'"
        @click="run('test')"
        >测试连接</el-button
      >
      <el-button
        type="primary"
        :disabled="!!pending || !loaded"
        :loading="pending === 'save'"
        @click="run('save')"
        >保存设置</el-button
      >
    </template>
  </el-dialog>
</template>
<style scoped>
.probe details {
  overflow-wrap: anywhere;
  line-height: 1.7;
  font-size: 13px;
}
.probe summary,
.probe a {
  color: var(--brand);
  cursor: pointer;
}
.probe ol {
  padding-left: 20px;
  margin: 8px 0 0;
}
.probe li + li {
  margin-top: 6px;
}

.probe {
  display: grid;
  gap: 12px;
  text-align: left;
}
.probe p {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.65;
}
.line {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  align-items: center;
  padding: 12px 0;
  border-top: 1px solid var(--border-base);
}
.line small {
  margin-left: auto;
}
.line p {
  width: 100%;
  overflow-wrap: anywhere;
}
.problem {
  color: var(--el-color-danger);
}
</style>
