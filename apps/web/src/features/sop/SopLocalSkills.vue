<script setup lang="ts">
import { computed, ref, onBeforeUnmount, watch } from "vue";
import type { LocalSkill } from "@superpm/shared";
import { sopApi } from "../../api/sop";
import { errorMessage } from "../../api/client";
import { ElMessage } from "element-plus";
const emit = defineEmits<{ changed: [] }>();
const open = ref(false),
  root = ref(""),
  query = ref(""),
  error = ref(""),
  busy = ref(false);
const items = ref<LocalSkill[]>([]),
  selected = ref<LocalSkill[]>([]);
const labels = {
  new: "未登记",
  registered: "已登记",
  changed: "有变化",
  error: "读取失败",
};
const visible = computed(() =>
  items.value.filter((s) =>
    [s.name, s.directory, s.description]
      .join(" ")
      .toLowerCase()
      .includes(query.value.toLowerCase().trim()),
  ),
);
const generation = ref(0);
let epoch = 0;
function reset() {
  epoch++;
  generation.value++;
  items.value = [];
  selected.value = [];
  error.value = "";
  busy.value = false;
}
watch(root, reset, { flush: "sync" });
onBeforeUnmount(reset);
async function scan() {
  reset();
  open.value = true;
  const token = epoch;
  busy.value = true;
  try {
    const result = await sopApi.scanSkills(
      root.value.trim() ? [root.value.trim()] : [],
    );
    if (token === epoch) items.value = result;
  } catch (e) {
    if (token === epoch) error.value = errorMessage(e);
  } finally {
    if (token === epoch) busy.value = false;
  }
}
async function save() {
  if (busy.value || !selected.value.length) return;
  const token = epoch;
  busy.value = true;
  const failures: string[] = [];
  let count = 0;
  for (const item of [...selected.value]) {
    if (token !== epoch) return;
    if (!item.digest || !["new", "changed"].includes(item.status)) continue;
    const source = {
      directory: item.directory,
      expectedDigest: item.digest,
      capturePackage: true,
    };
    try {
      if (item.revision)
        await sopApi.updateCapability(item.id, {
          ...source,
          expectedRevision: item.revision,
          version: String(item.revision + 1),
        });
      else
        await sopApi.createCapability({
          ...source,
          kind: "skill",
          id: item.id,
          name: item.name,
          description: item.description,
          version: "1",
          enabled: true,
        });
      count++;
    } catch (e) {
      failures.push(item.name + " · " + errorMessage(e));
    }
  }
  if (token !== epoch) return;
  if (count) {
    emit("changed");
    ElMessage.success("已保存 " + count + " 个完整快照");
  }
  const refresh = scan();
  const current = epoch;
  await refresh;
  if (current === epoch)
    error.value = [...failures, error.value].filter(Boolean).join(" · ");
}
</script>
<template>
  <el-button @click="scan">发现本机 Skill</el-button>
  <el-dialog
    v-model="open"
    append-to-body
    title="发现本机 Skill"
    width="min(820px, 95vw)"
    :close-on-click-modal="false"
    :before-close="
      (done: () => void) => {
        if (!busy) {
          reset();
          done();
        }
      }
    "
  >
    <p class="sop-muted">
      扫描五种 Harness 和项目目录。登记会保存脚本与资源，请先移除敏感文件。
    </p>
    <div class="scan">
      <el-input
        v-model="root"
        :disabled="busy"
        placeholder="附加扫描根目录（可选，填绝对路径）"
      /><el-button :loading="busy" @click="scan">重新扫描</el-button>
    </div>
    <el-input v-model="query" clearable placeholder="搜索名称、描述或路径" />
    <el-alert v-if="error" type="error" :title="error" :closable="false" />
    <el-table
      :key="generation"
      :data="visible"
      row-key="directory"
      max-height="380"
      @selection-change="selected = $event"
    >
      <el-table-column
        type="selection"
        reserve-selection
        :selectable="
          (s: LocalSkill) =>
            !busy && (s.status === 'new' || s.status === 'changed')
        "
      />
      <el-table-column label="名称与来源"
        ><template #default="{ row }"
          ><strong>{{ row.name }}</strong>
          <div>{{ row.description }}</div>
          <small>{{ row.directory }}</small>
          <div v-if="row.error">{{ row.error }}</div></template
        ></el-table-column
      >
      <el-table-column label="快照" width="175"
        ><template #default="{ row }"
          >{{ labels[row.status as LocalSkill["status"]] }}
          <div v-if="row.fileCount">
            {{ row.fileCount }} 个文件 · {{ row.totalBytes }} B
          </div></template
        ></el-table-column
      >
    </el-table>
    <template #footer
      ><el-button
        :disabled="busy"
        @click="
          reset();
          open = false;
        "
        >取消</el-button
      ><el-button
        type="primary"
        :disabled="busy || !selected.length"
        @click="save"
        >登记所选（{{ selected.length }}）</el-button
      ></template
    >
  </el-dialog>
</template>
<style scoped>
.scan {
  display: flex;
  gap: 8px;
  margin: 12px 0;
}
small {
  overflow-wrap: anywhere;
}
</style>
