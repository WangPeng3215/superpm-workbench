<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import type { TeamAuditListResult } from "@superpm/shared";
import { teamApi } from "../../api/team";
import { errorMessage } from "../../api/client";
import { auditActionLabels, formatTeamDate } from "./labels";
const filters = reactive({
  action: "",
  targetUserId: undefined as number | undefined,
  page: 1,
  pageSize: 20,
});
const result = ref<TeamAuditListResult>({
  items: [],
  total: 0,
  page: 1,
  pageSize: 20,
});
const loading = ref(false);
const error = ref("");
let revision = 0;
async function load() {
  const token = ++revision;
  loading.value = true;
  error.value = "";
  try {
    const response = await teamApi.audit(filters);
    if (token === revision) result.value = response;
  } catch (e) {
    if (token === revision) error.value = errorMessage(e);
  } finally {
    if (token === revision) loading.value = false;
  }
}
function search() {
  filters.page = 1;
  void load();
}
function changePage(page: number) {
  filters.page = page;
  void load();
}
onMounted(load);
</script>
<template>
  <section
    data-testid="team-audit-list"
    class="team-audit"
    :aria-busy="loading"
  >
    <h2>操作审计</h2>
    <p class="team-help">
      记录团队信息、人员安全与责任交接操作。审计保留执行人、目标、原因和时间。
    </p>
    <el-form class="team-filter-toolbar" @submit.prevent="search">
      <el-select
        v-model="filters.action"
        aria-label="筛选审计操作"
        clearable
        placeholder="全部操作"
        ><el-option
          v-for="(label, key) in auditActionLabels"
          :key="key"
          :value="key"
          :label="label"
      /></el-select>
      <el-input-number
        v-model="filters.targetUserId"
        aria-label="目标人员编号"
        :min="1"
        :controls="false"
        placeholder="目标人员编号"
      />
      <el-button :loading="loading" @click="search">查询审计</el-button>
    </el-form>
    <el-alert
      v-if="error"
      :title="error"
      type="error"
      :closable="false"
      show-icon
    />
    <el-button v-if="error" :loading="loading" @click="load"
      >重新加载审计</el-button
    >
    <div class="team-table-scroll">
      <el-table v-loading="loading" :data="result.items" row-key="id">
        <el-table-column label="操作时间" min-width="170"
          ><template #default="{ row }">{{
            formatTeamDate(row.createdAt)
          }}</template></el-table-column
        >
        <el-table-column
          prop="actorNameSnapshot"
          label="执行人"
          min-width="120"
        />
        <el-table-column label="操作" min-width="150"
          ><template #default="{ row }">{{
            auditActionLabels[row.action] ?? row.action
          }}</template></el-table-column
        >
        <el-table-column label="目标人员" width="110"
          ><template #default="{ row }">{{
            row.targetUserId ? `#${row.targetUserId}` : "团队"
          }}</template></el-table-column
        >
        <el-table-column label="原因" min-width="200"
          ><template #default="{ row }"
            ><span class="team-audit-reason">{{
              row.reason || "—"
            }}</span></template
          ></el-table-column
        >
        <template #empty
          ><el-empty description="没有符合条件的审计记录" :image-size="64"
        /></template>
      </el-table>
    </div>
    <div class="team-list-footer">
      <span>共 {{ result.total }} 条记录</span
      ><el-pagination
        :current-page="filters.page"
        :page-size="filters.pageSize"
        :total="result.total"
        layout="prev, pager, next"
        @update:current-page="changePage"
      />
    </div>
  </section>
</template>
