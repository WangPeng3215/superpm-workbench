<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import type { FormInstance, FormRules } from "element-plus";
import type {
  TeamProjectImpact,
  TeamUser,
  TeamUserImpact,
} from "@superpm/shared";
import { teamApi } from "../../api/team";
import { ApiError, errorMessage } from "../../api/client";
import { authStore } from "../../stores/auth";
import TeamPermissionsPanel from "./TeamPermissionsPanel.vue";
import TeamUserActionDialog from "./TeamUserActionDialog.vue";
import {
  formatTeamDate,
  responsibilityLabels,
  teamRoleLabels,
  type UserAction,
} from "./labels";

const props = defineProps<{ userId?: number }>();
const visible = defineModel<boolean>({ required: true });
const emit = defineEmits<{ changed: [] }>();
const user = ref<TeamUser>();
const loading = ref(false);
const error = ref("");
const success = ref("");
const saving = ref(false);
const conflict = ref(false);
const active = ref<"profile" | "permissions" | "impact">("profile");
const form = reactive({ displayName: "" });
const formRef = ref<FormInstance>();
const rules: FormRules = {
  displayName: [
    {
      required: true,
      whitespace: true,
      message: "请输入显示名称",
      trigger: "blur",
    },
    { max: 50, message: "显示名称最多 50 字", trigger: "blur" },
  ],
};
const restricted = computed(() =>
  Boolean(user.value?.isAdmin && !authStore.user?.isAdmin),
);
const action = ref<UserAction>("role");
const actionVisible = ref(false);
const actionProject = ref<TeamProjectImpact>();
const impact = ref<TeamUserImpact>();
const impactLoading = ref(false);
const impactError = ref("");
let revision = 0;
let impactRevision = 0;
async function load(preserveInput = false) {
  if (props.userId === undefined) return;
  const hadUser = Boolean(user.value);
  const token = ++revision;
  loading.value = true;
  error.value = "";
  try {
    const updated = await teamApi.user(props.userId);
    if (token !== revision) return;
    user.value = updated;
    if (!preserveInput || !hadUser) form.displayName = updated.displayName;
    conflict.value = false;
  } catch (e) {
    if (token === revision) error.value = errorMessage(e);
  } finally {
    if (token === revision) loading.value = false;
  }
}
watch(
  () => [visible.value, props.userId],
  () => {
    ++impactRevision;
    impactLoading.value = false;
    if (!visible.value) {
      ++revision;
      return;
    }
    user.value = undefined;
    impact.value = undefined;
    active.value = "profile";
    success.value = "";
    error.value = "";
    conflict.value = false;
    void load();
  },
  { immediate: true },
);
async function save() {
  if (
    !user.value ||
    saving.value ||
    conflict.value ||
    !(await formRef.value?.validate().catch(() => false))
  )
    return;
  saving.value = true;
  error.value = "";
  success.value = "";
  try {
    user.value = await teamApi.updateUser(user.value.id, {
      displayName: form.displayName.trim(),
      expectedVersion: user.value.version,
    });
    form.displayName = user.value.displayName;
    const currentUser = authStore.user;
    if (currentUser && currentUser.id === user.value.id)
      currentUser.displayName = user.value.displayName;
    success.value = "人员资料已保存";
    emit("changed");
  } catch (e) {
    conflict.value = e instanceof ApiError && e.code === "VERSION_CONFLICT";
    error.value =
      errorMessage(e) +
      (conflict.value ? "。输入已保留，请加载最新版本后核对并重试。" : "");
  } finally {
    saving.value = false;
  }
}
function openAction(next: UserAction, project?: TeamProjectImpact) {
  action.value = next;
  actionProject.value = project;
  actionVisible.value = true;
  success.value = "";
}
function onUpdated(updated: TeamUser) {
  user.value = updated;
  const currentUser = authStore.user;
  if (currentUser && currentUser.id === updated.id)
    Object.assign(currentUser, {
      teamRole: updated.teamRole,
      displayName: updated.displayName,
      mustChangePassword: updated.mustChangePassword,
    });
  success.value = "操作已生效并记录审计";
  emit("changed");
}
async function loadImpact() {
  if (!user.value) return;
  const token = ++impactRevision;
  impactLoading.value = true;
  impactError.value = "";
  try {
    const result = await teamApi.impact(user.value.id);
    if (token === impactRevision) impact.value = result;
  } catch (e) {
    if (token === impactRevision) impactError.value = errorMessage(e);
  } finally {
    if (token === impactRevision) impactLoading.value = false;
  }
}
watch(active, (tab) => {
  if (tab === "impact") void loadImpact();
});
function transferred() {
  success.value = "项目责任已交接并记录审计";
  emit("changed");
  void loadImpact();
}
</script>
<template>
  <el-dialog
    v-model="visible"
    title="人员资料"
    width="min(840px, 94vw)"
    :close-on-click-modal="false"
    :close-on-press-escape="!saving"
    :show-close="!saving"
  >
    <div class="team-user-detail" :aria-busy="loading">
      <el-skeleton v-if="loading && !user" :rows="5" animated />
      <el-alert
        v-if="error"
        :title="error"
        type="error"
        :closable="false"
        show-icon
      />
      <el-button v-if="error" :loading="loading" @click="load(true)">{{
        conflict ? "加载最新版本并保留输入" : "重新加载人员资料"
      }}</el-button>
      <p v-if="success" role="status" class="team-success">{{ success }}</p>
      <template v-if="user">
        <div class="team-user-heading">
          <div>
            <h2>{{ user.displayName }}</h2>
            <p class="team-help">{{ user.username }} · 人员 #{{ user.id }}</p>
          </div>
          <div class="team-tag-list">
            <el-tag data-testid="team-user-role">{{
              teamRoleLabels[user.teamRole]
            }}</el-tag
            ><el-tag
              data-testid="team-user-status"
              :type="user.status === 'active' ? 'success' : 'info'"
              >{{ user.status === "active" ? "正常" : "已停用" }}</el-tag
            ><el-tag v-if="user.isAdmin" type="warning">系统管理员</el-tag>
          </div>
        </div>
        <nav class="team-subnav" aria-label="人员资料分类">
          <button
            type="button"
            :aria-pressed="active === 'profile'"
            :class="{ active: active === 'profile' }"
            @click="active = 'profile'"
          >
            资料与账号
          </button>
          <button
            type="button"
            :aria-pressed="active === 'permissions'"
            :class="{ active: active === 'permissions' }"
            @click="active = 'permissions'"
          >
            有效权限
          </button>
          <button
            type="button"
            :aria-pressed="active === 'impact'"
            :class="{ active: active === 'impact' }"
            @click="active = 'impact'"
          >
            责任交接
          </button>
        </nav>
        <div v-if="active === 'profile'" class="team-profile-content">
          <el-alert
            v-if="restricted"
            title="系统管理员账号的安全操作需由系统管理员执行。"
            type="info"
            :closable="false"
            show-icon
          />
          <el-form
            ref="formRef"
            :model="form"
            :rules="rules"
            label-position="top"
            :disabled="saving || restricted || loading"
            @submit.prevent="save"
          >
            <el-form-item label="显示名称" prop="displayName"
              ><el-input
                v-model="form.displayName"
                aria-label="显示名称"
                maxlength="50"
            /></el-form-item>
            <el-button
              type="primary"
              :loading="saving"
              :disabled="conflict"
              @click="save"
              >保存资料</el-button
            >
          </el-form>
          <dl class="team-metadata">
            <div>
              <dt>加入时间</dt>
              <dd>{{ formatTeamDate(user.joinedAt) }}</dd>
            </div>
            <div>
              <dt>最近更新</dt>
              <dd>{{ formatTeamDate(user.updatedAt) }}</dd>
            </div>
            <div>
              <dt>密码状态</dt>
              <dd>
                {{
                  user.mustChangePassword
                    ? "下次登录需修改密码"
                    : "已设置个人密码"
                }}
              </dd>
            </div>
          </dl>
          <section class="team-account-actions">
            <h3>账号管理</h3>
            <p class="team-help">
              所有操作需确认并填写原因。最后一名有效管理员受保护；紧急停用不影响随后交接责任。
            </p>
            <div class="team-action-buttons">
              <el-button
                :disabled="restricted || saving || loading"
                @click="openAction('role')"
                >分配团队角色</el-button
              >
              <el-button
                :type="user.status === 'active' ? 'danger' : 'primary'"
                plain
                :disabled="restricted || saving || loading"
                @click="openAction('status')"
                >{{
                  user.status === "active" ? "停用账号" : "启用账号"
                }}</el-button
              >
              <el-button
                :disabled="restricted || saving || loading"
                @click="openAction('password')"
                >重置密码</el-button
              >
              <el-button
                :disabled="restricted || saving || loading"
                @click="openAction('sessions')"
                >撤销全部会话</el-button
              >
            </div>
          </section>
        </div>
        <TeamPermissionsPanel
          v-else-if="active === 'permissions'"
          :user-id="user.id"
        />
        <section
          v-else
          data-testid="team-responsibility-impact"
          class="team-impact"
          :aria-busy="impactLoading"
        >
          <div class="team-inline-toolbar">
            <h3>待交接责任</h3>
            <el-button :loading="impactLoading" @click="loadImpact"
              >刷新责任</el-button
            >
          </div>
          <p class="team-help">
            此处仅提供项目编号、责任类型与标识。接收人必须是已启用且具有非只读角色的项目成员；作者与历史记录不移交。
          </p>
          <el-alert
            v-if="impactError"
            :title="impactError"
            type="error"
            :closable="false"
            show-icon
          />
          <el-skeleton v-if="impactLoading && !impact" :rows="3" animated />
          <el-empty
            v-if="impact && !impact.projects.length"
            description="没有待交接责任"
            :image-size="64"
          />
          <article
            v-for="project in impact?.projects ?? []"
            :key="project.projectId"
            class="team-impact-project"
          >
            <div class="team-inline-toolbar">
              <strong>{{ project.projectNo }}</strong
              ><el-button
                type="primary"
                plain
                :aria-label="`交接 ${project.projectNo}`"
                :disabled="!project.candidates.length || restricted"
                @click="openAction('transfer', project)"
                >交接责任</el-button
              >
            </div>
            <ul>
              <li
                v-for="item in project.responsibilities"
                :key="`${item.type}-${item.id}`"
              >
                {{ responsibilityLabels[item.type] }} #{{ item.id }}
              </li>
            </ul>
            <p v-if="!project.candidates.length" class="team-help">
              暂无合格接收人。请先由项目管理员添加有效项目成员，再刷新责任。
            </p>
          </article>
        </section>
      </template>
    </div>
    <template #footer
      ><el-button
        :disabled="saving"
        aria-label="关闭人员资料"
        @click="visible = false"
        >关闭</el-button
      ></template
    >
  </el-dialog>
  <TeamUserActionDialog
    v-if="user && actionVisible"
    v-model="actionVisible"
    :user="user"
    :action="action"
    :project="actionProject"
    @updated="onUpdated"
    @transferred="transferred"
  />
</template>
