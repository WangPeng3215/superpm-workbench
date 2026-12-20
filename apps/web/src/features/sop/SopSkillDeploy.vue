<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from "vue";
import {
  skillHarnesses,
  type SkillHarness,
  type SkillVersion,
  type DeploymentPreview,
} from "@superpm/shared";
import { sopApi } from "../../api/sop";
import { errorMessage } from "../../api/client";
import { ElMessage } from "element-plus";
const props = defineProps<{ id: string; currentDigest?: string }>();
const open = ref(false),
  busy = ref(false),
  error = ref(""),
  digest = ref("");
const selected = ref<SkillHarness[]>([]),
  versions = ref<SkillVersion[]>([]),
  plan = ref<DeploymentPreview>();
const actions = {
  create: "新建",
  update: "更新",
  unchanged: "已是此版本",
  conflict: "冲突",
};
const allowed = computed(
  () =>
    !!plan.value?.targets.length &&
    !plan.value.targets.some((t) => t.action === "conflict"),
);
let epoch = 0;
function invalidate() {
  epoch++;
  plan.value = undefined;
  error.value = "";
  busy.value = false;
}
function cancel() {
  invalidate();
  open.value = false;
}
watch([digest, selected], invalidate, { deep: true, flush: "sync" });
watch(() => props.id, cancel);
onBeforeUnmount(cancel);
async function run(fn: (token: number) => Promise<void>) {
  if (busy.value) return;
  const token = ++epoch;
  busy.value = true;
  error.value = "";
  try {
    await fn(token);
  } catch (e) {
    if (token === epoch) {
      plan.value = undefined;
      error.value = errorMessage(e);
    }
  } finally {
    if (token === epoch) busy.value = false;
  }
}
async function start() {
  open.value = true;
  selected.value = [];
  versions.value = [];
  digest.value = "";
  await run(async (token) => {
    const list = await sopApi.skillVersions(props.id);
    if (token !== epoch) return;
    versions.value = list;
    digest.value =
      list.find((v) => v.digest === props.currentDigest)?.digest ??
      list[0]?.digest ??
      "";
  });
}
const input = () => ({
  id: props.id,
  digest: digest.value,
  harnesses: [...selected.value],
});
async function preview() {
  if (!selected.value.length || !digest.value || !open.value) return;
  await run(async (token) => {
    const data = await sopApi.previewDeployment(input());
    if (token === epoch) plan.value = data;
  });
}
async function deploy() {
  if (!allowed.value || !open.value) return;
  await run(async (token) => {
    await sopApi.deploySkill({
      ...input(),
      expectedDigest: plan.value!.digest,
    });
    if (token === epoch) {
      ElMessage.success("部署完成，仍需在 Harness 中检查可用性");
      cancel();
    }
  });
}
</script>
<template>
  <el-button @click="start">历史版本与部署</el-button>
  <el-dialog
    v-model="open"
    title="部署完整版本"
    append-to-body
    width="min(640px, 95vw)"
    :show-close="!busy"
    :close-on-click-modal="false"
    :close-on-press-escape="!busy"
    @close="cancel"
  >
    <el-select v-model="digest" :disabled="busy" aria-label="完整版本"
      ><el-option
        v-for="v in versions"
        :key="v.digest"
        :value="v.digest"
        :label="
          v.version +
          ' · ' +
          v.digest.slice(0, 12) +
          ' · ' +
          v.createdAt +
          ' UTC'
        "
    /></el-select>
    <el-checkbox-group v-model="selected" :disabled="busy"
      ><el-checkbox v-for="h in skillHarnesses" :key="h" :value="h">{{
        h
      }}</el-checkbox></el-checkbox-group
    >
    <p class="sop-muted">
      仅复制文件，部署后仍需在目标环境检查依赖和加载状态。
    </p>
    <el-alert v-if="error" type="error" :title="error" :closable="false" />
    <div v-for="t in plan?.targets" :key="t.directory" class="target">
      <strong>{{ t.harnesses.join("、") }} · {{ actions[t.action] }}</strong>
      <div>{{ t.directory }}</div>
      <div v-if="t.shared">共享目录可能影响其他读取此处的工具。</div>
      <el-alert
        v-if="t.reason"
        type="warning"
        :title="t.reason"
        :closable="false"
      />
    </div>
    <template #footer
      ><el-button :disabled="busy" @click="cancel">取消</el-button
      ><el-button
        :disabled="busy || !selected.length || !digest"
        @click="preview"
        >预览部署</el-button
      ><el-button type="primary" :disabled="busy || !allowed" @click="deploy"
        >确认部署</el-button
      ></template
    >
  </el-dialog>
</template>
<style scoped>
.target {
  padding: 12px 0;
  border-top: 1px solid var(--el-border-color);
  overflow-wrap: anywhere;
  line-height: 1.7;
}
</style>
