<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import type { FormInstance, FormRules } from "element-plus";
import type { TeamInfo, TeamUser, TeamUserListResult } from "@superpm/shared";
import { teamApi } from "../../api/team";
import { ApiError, errorMessage } from "../../api/client";
import TeamAuditPanel from "./TeamAuditPanel.vue";
import TeamPermissionsPanel from "./TeamPermissionsPanel.vue";
import TeamUserCreateDialog from "./TeamUserCreateDialog.vue";
import TeamUserDialog from "./TeamUserDialog.vue";
import { formatTeamDate, teamRoleLabels } from "./labels";
import "./team.css";

const active = ref<"people" | "info" | "roles" | "audit">("people");
const sections = [
  { id: "people", label: "团队人员" },
  { id: "info", label: "团队信息" },
  { id: "roles", label: "角色与权限" },
  { id: "audit", label: "操作审计" },
] as const;
const filters = reactive({
  q: "",
  status: "all" as "all" | "active" | "disabled",
  page: 1,
  pageSize: 20,
});
const result = ref<TeamUserListResult>({
  items: [],
  total: 0,
  page: 1,
  pageSize: 20,
});
const loading = ref(false);
const error = ref("");
const success = ref("");
const creating = ref(false);
const userId = ref<number>();
const userVisible = ref(false);
let revision = 0;
async function loadUsers() {
  const token = ++revision;
  loading.value = true;
  error.value = "";
  try {
    const response = await teamApi.users(filters);
    if (token === revision) result.value = response;
  } catch (e) {
    if (token === revision) error.value = errorMessage(e);
  } finally {
    if (token === revision) loading.value = false;
  }
}
function search() {
  filters.page = 1;
  void loadUsers();
}
function changePage(page: number) {
  filters.page = page;
  void loadUsers();
}
function openUser(user: TeamUser) {
  userId.value = user.id;
  userVisible.value = true;
  success.value = "";
}
function created(user: TeamUser) {
  success.value = `人员 ${user.displayName} 已创建，首次登录需修改密码。`;
  Object.assign(filters, { q: user.username, status: "all", page: 1 });
  void loadUsers();
}
const team = ref<TeamInfo>();
const teamForm = reactive({ name: "", description: "" });
const teamFormRef = ref<FormInstance>();
const teamLoading = ref(false);
const teamSaving = ref(false);
const teamError = ref("");
const teamSuccess = ref("");
const teamConflict = ref(false);
const teamRules: FormRules = {
  name: [
    {
      required: true,
      whitespace: true,
      message: "请输入团队名称",
      trigger: "blur",
    },
    { max: 200, message: "团队名称最多 200 字", trigger: "blur" },
  ],
  description: [
    { max: 5000, message: "团队说明最多 5000 字", trigger: "blur" },
  ],
};
async function loadTeam(preserveInput = false) {
  const hadTeam = Boolean(team.value);
  teamLoading.value = true;
  teamError.value = "";
  try {
    team.value = await teamApi.get();
    if (!preserveInput || !hadTeam)
      Object.assign(teamForm, {
        name: team.value.name,
        description: team.value.description,
      });
    teamConflict.value = false;
  } catch (e) {
    teamError.value = errorMessage(e);
  } finally {
    teamLoading.value = false;
  }
}
async function saveTeam() {
  if (
    !team.value ||
    teamSaving.value ||
    teamConflict.value ||
    !(await teamFormRef.value?.validate().catch(() => false))
  )
    return;
  teamSaving.value = true;
  teamError.value = "";
  teamSuccess.value = "";
  try {
    team.value = await teamApi.update({
      ...teamForm,
      name: teamForm.name.trim(),
      expectedVersion: team.value.version,
    });
    Object.assign(teamForm, {
      name: team.value.name,
      description: team.value.description,
    });
    teamSuccess.value = "团队信息已保存";
  } catch (e) {
    teamConflict.value = e instanceof ApiError && e.code === "VERSION_CONFLICT";
    teamError.value =
      errorMessage(e) +
      (teamConflict.value ? "。输入已保留，请加载最新版本后核对并重试。" : "");
  } finally {
    teamSaving.value = false;
  }
}
onMounted(() => {
  void loadUsers();
  void loadTeam();
});
</script>
<template>
  <div class="team-page">
    <header class="team-page-heading">
      <div>
        <h1>团队管理</h1>
        <p>维护内部团队的人员、固定角色与账号安全。</p>
      </div>
      <RouterLink to="/permissions" class="team-text-link"
        >查看我的权限</RouterLink
      >
    </header>
    <el-alert
      title="团队管理与业务内容访问分开。管理身份不自动授予个人内容或项目正文的访问权限。"
      type="info"
      :closable="false"
      show-icon
    />
    <nav class="team-section-nav surface" aria-label="团队管理分类">
      <button
        v-for="section in sections"
        :key="section.id"
        type="button"
        :class="{ active: active === section.id }"
        :aria-pressed="active === section.id"
        @click="active = section.id"
      >
        {{ section.label }}
      </button>
    </nav>
    <section
      v-if="active === 'people'"
      class="surface team-section"
      :aria-busy="loading"
    >
      <div class="team-inline-toolbar">
        <div>
          <h2>团队人员</h2>
          <p class="team-help">
            账号统一创建与停启。项目参与资格由项目单独管理。
          </p>
        </div>
        <el-button type="primary" @click="creating = true">新建人员</el-button>
      </div>
      <p v-if="success" role="status" class="team-success">{{ success }}</p>
      <el-form class="team-filter-toolbar" @submit.prevent="search">
        <el-input
          v-model="filters.q"
          aria-label="搜索人员"
          placeholder="搜索账号或显示名称"
          clearable
          maxlength="100"
          @keyup.enter="search"
        />
        <el-select
          v-model="filters.status"
          aria-label="人员状态"
          @change="search"
          ><el-option label="全部状态" value="all" /><el-option
            label="正常"
            value="active" /><el-option label="已停用" value="disabled"
        /></el-select>
        <el-button :loading="loading" @click="search">查询人员</el-button>
      </el-form>
      <el-alert
        v-if="error"
        :title="error"
        type="error"
        :closable="false"
        show-icon
      />
      <el-button v-if="error" :loading="loading" @click="loadUsers"
        >重新加载人员</el-button
      >
      <div class="team-table-scroll">
        <el-table v-loading="loading" :data="result.items" row-key="id">
          <el-table-column label="人员 / 账号" min-width="210"
            ><template #default="{ row }"
              ><div class="team-user-cell">
                <strong>{{ row.displayName }}</strong
                ><el-button link type="primary" @click="openUser(row)">{{
                  row.username
                }}</el-button>
              </div></template
            ></el-table-column
          >
          <el-table-column label="团队角色" min-width="140"
            ><template #default="{ row }"
              ><div class="team-tag-list">
                <el-tag effect="plain">{{
                  teamRoleLabels[row.teamRole as keyof typeof teamRoleLabels]
                }}</el-tag
                ><el-tag v-if="row.isAdmin" type="warning" effect="plain"
                  >系统管理员</el-tag
                >
              </div></template
            ></el-table-column
          >
          <el-table-column label="账号状态" width="110"
            ><template #default="{ row }"
              ><el-tag :type="row.status === 'active' ? 'success' : 'info'">{{
                row.status === "active" ? "正常" : "已停用"
              }}</el-tag></template
            ></el-table-column
          >
          <el-table-column label="密码状态" min-width="150"
            ><template #default="{ row }">{{
              row.mustChangePassword ? "首次登录需改密" : "已设置"
            }}</template></el-table-column
          >
          <el-table-column label="加入时间" min-width="170"
            ><template #default="{ row }">{{
              formatTeamDate(row.joinedAt)
            }}</template></el-table-column
          >
          <template #empty
            ><el-empty description="没有符合条件的人员" :image-size="64"
          /></template>
        </el-table>
      </div>
      <div class="team-list-footer">
        <span>共 {{ result.total }} 人</span
        ><el-pagination
          :current-page="filters.page"
          :page-size="filters.pageSize"
          :total="result.total"
          layout="prev, pager, next"
          @update:current-page="changePage"
        />
      </div>
    </section>
    <section
      v-else-if="active === 'info'"
      class="surface team-section team-info"
      :aria-busy="teamLoading"
    >
      <div class="team-inline-toolbar">
        <h2>团队信息</h2>
        <el-button
          :loading="teamLoading"
          :disabled="teamSaving"
          @click="loadTeam(true)"
          >刷新版本</el-button
        >
      </div>
      <el-alert
        v-if="teamError"
        :title="teamError"
        type="error"
        :closable="false"
        show-icon
      />
      <el-button
        v-if="teamError"
        :loading="teamLoading"
        @click="loadTeam(true)"
        >{{
          teamConflict ? "加载最新版本并保留输入" : "重新加载团队信息"
        }}</el-button
      >
      <p v-if="teamSuccess" role="status" class="team-success">
        {{ teamSuccess }}
      </p>
      <el-skeleton v-if="teamLoading && !team" :rows="4" animated />
      <el-form
        v-if="team"
        ref="teamFormRef"
        :model="teamForm"
        :rules="teamRules"
        label-position="top"
        :disabled="teamSaving || teamLoading"
        @submit.prevent="saveTeam"
      >
        <el-form-item label="团队名称" prop="name"
          ><el-input
            v-model="teamForm.name"
            aria-label="团队名称"
            maxlength="200"
        /></el-form-item>
        <el-form-item label="团队说明" prop="description"
          ><el-input
            v-model="teamForm.description"
            aria-label="团队说明"
            type="textarea"
            :rows="5"
            maxlength="5000"
            show-word-limit
        /></el-form-item>
        <el-button
          type="primary"
          :loading="teamSaving"
          :disabled="teamConflict"
          @click="saveTeam"
          >保存团队信息</el-button
        >
        <p class="team-help">最近更新：{{ formatTeamDate(team.updatedAt) }}</p>
      </el-form>
    </section>
    <section v-else-if="active === 'roles'" class="surface team-section">
      <TeamPermissionsPanel />
    </section>
    <section v-else class="surface team-section"><TeamAuditPanel /></section>
    <TeamUserCreateDialog v-model="creating" @created="created" />
    <TeamUserDialog
      v-model="userVisible"
      :user-id="userId"
      @changed="loadUsers"
    />
  </div>
</template>
