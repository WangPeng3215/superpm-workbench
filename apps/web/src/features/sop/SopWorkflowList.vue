<script setup lang="ts">
import { computed, ref } from "vue";
import type { SopWorkflowSummary, SopWorkflowStatus } from "@superpm/shared";
import { formatSopDate } from "./model";
const props = defineProps<{
  workflows: SopWorkflowSummary[];
  selectedId: string | null;
  busy?: boolean;
  compact?: boolean;
  hideCreate?: boolean;
}>();
const emit = defineEmits<{
  create: [];
  select: [id: string];
  copy: [id: string];
  status: [id: string, value: SopWorkflowStatus];
  delete: [id: string];
}>();
const keyword = ref("");
const filtered = computed(() =>
  props.workflows.filter((workflow) =>
    `${workflow.name} ${workflow.description}`
      .toLowerCase()
      .includes(keyword.value.trim().toLowerCase()),
  ),
);
</script>

<template>
  <section
    class="sop-panel sop-workflow-list"
    :class="{ 'is-compact': compact }"
    aria-label="我的工作流"
  >
    <div class="sop-panel-title sop-workflow-heading">
      <div v-if="!compact">
        <strong>我的工作流</strong>
        <p class="sop-muted">当前账号私有 · {{ workflows.length }} 个工作流</p>
      </div>
      <div class="sop-actions">
        <el-input
          v-if="workflows.length"
          v-model="keyword"
          aria-label="搜索工作流"
          placeholder="搜索工作流"
          clearable
        /><el-button
          v-if="!hideCreate"
          type="primary"
          :disabled="busy"
          @click="emit('create')"
          >新建空白工作流</el-button
        >
      </div>
    </div>
    <div v-if="!workflows.length" class="sop-workflow-empty">
      <h2>尚无工作流</h2>
      <p class="sop-muted">从空白草稿开始，按自己的工作方式添加节点。</p>
    </div>
    <p v-else-if="!filtered.length" class="sop-node-empty sop-muted">
      没有匹配的工作流
    </p>
    <ul v-else class="sop-workflow-cards">
      <li
        v-for="workflow in filtered"
        :key="workflow.id"
        class="sop-workflow-card"
        :class="{ selected: selectedId === workflow.id }"
      >
        <button
          class="sop-workflow-select"
          :aria-label="`编辑工作流 ${workflow.name || '未命名工作流'} ${workflow.id}`"
          :aria-current="selectedId === workflow.id ? 'true' : undefined"
          :disabled="busy"
          @click="emit('select', workflow.id)"
        >
          <strong>{{ workflow.name || "未命名工作流" }}</strong>
          <p>{{ workflow.description || "暂无说明" }}</p>
          <span
            >{{ workflow.nodeCount }} 个节点 · 草稿 v{{ workflow.draftVersion }}
            ·
            {{
              workflow.publishedVersion
                ? `已发布 v${workflow.publishedVersion}`
                : "尚未发布"
            }}</span
          ><small
            >{{ workflow.status === "active" ? "已启用" : "已停用" }} ·
            {{ workflow.runCount }} 次运行 · 最近运行：{{
              workflow.lastRunAt ? formatSopDate(workflow.lastRunAt) : "暂无"
            }}</small
          >
        </button>
        <div class="sop-actions sop-workflow-actions">
          <el-button
            size="small"
            :disabled="busy"
            :aria-label="`复制工作流 ${workflow.name || '未命名工作流'} ${workflow.id}`"
            @click="emit('copy', workflow.id)"
            >复制</el-button
          ><el-button
            size="small"
            :disabled="busy"
            :aria-label="`${workflow.status === 'active' ? '停用' : '启用'}工作流 ${workflow.name || '未命名工作流'} ${workflow.id}`"
            @click="
              emit(
                'status',
                workflow.id,
                workflow.status === 'active' ? 'inactive' : 'active',
              )
            "
            >{{ workflow.status === "active" ? "停用" : "启用" }}</el-button
          ><el-button
            v-if="!workflow.publishedVersion && !workflow.runCount"
            size="small"
            type="danger"
            plain
            :disabled="busy"
            :aria-label="`删除工作流 ${workflow.name || '未命名工作流'} ${workflow.id}`"
            @click="emit('delete', workflow.id)"
            >删除</el-button
          >
        </div>
      </li>
    </ul>
  </section>
</template>
