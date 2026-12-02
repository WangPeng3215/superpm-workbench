<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import type { FormInstance, FormRules } from "element-plus";
import type { TeamProjectImpact, TeamRole, TeamUser } from "@superpm/shared";
import { teamApi } from "../../api/team";
import { ApiError, errorMessage } from "../../api/client";
import { responsibilityLabels, type UserAction } from "./labels";

const props = defineProps<{
  user: TeamUser;
  action: UserAction;
  project?: TeamProjectImpact;
}>();
const visible = defineModel<boolean>({ required: true });
const emit = defineEmits<{ updated: [user: TeamUser]; transferred: [] }>();
const formRef = ref<FormInstance>();
const snapshot = ref<TeamUser>(props.user);
const targetStatus = ref<TeamUser["status"]>(
  props.user.status === "active" ? "disabled" : "active",
);
const projectSnapshot = ref(props.project);
const form = reactive({
  reason: "",
  password: "",
  teamRole: "member" as TeamRole,
  toUserId: undefined as number | undefined,
});
const busy = ref(false);
const reloading = ref(false);
const error = ref("");
const conflict = ref(false);
const title = computed(
  () =>
    ({
      role: "分配团队角色",
      status: targetStatus.value === "disabled" ? "停用账号" : "启用账号",
      password: "重置密码",
      sessions: "撤销全部会话",
      transfer: "交接项目责任",
    })[props.action],
);
const rules: FormRules = {
  reason: [
    {
      required: true,
      whitespace: true,
      message: "请填写操作原因",
      trigger: "blur",
    },
    { max: 2000, message: "操作原因最多 2000 字", trigger: "blur" },
  ],
  password: [
    { required: true, message: "请输入新密码", trigger: "blur" },
    {
      min: 6,
      max: 100,
      message: "密码长度需在 6 到 100 位之间",
      trigger: "blur",
    },
  ],
  toUserId: [{ required: true, message: "请选择接收人员", trigger: "change" }],
};
watch(
  visible,
  (open) => {
    if (!open) {
      form.password = "";
      return;
    }
    snapshot.value = props.user;
    targetStatus.value = props.user.status === "active" ? "disabled" : "active";
    projectSnapshot.value = props.project;
    Object.assign(form, {
      reason: "",
      password: "",
      teamRole: props.user.teamRole,
      toUserId: undefined,
    });
    error.value = "";
    conflict.value = false;
    formRef.value?.clearValidate();
  },
  { immediate: true },
);
async function reloadVersion() {
  reloading.value = true;
  try {
    if (props.action === "transfer") {
      const impact = await teamApi.impact(props.user.id);
      projectSnapshot.value = impact.projects.find(
        (project) => project.projectId === props.project?.projectId,
      );
      if (!projectSnapshot.value) {
        error.value = "该项目已没有待交接责任，请关闭并刷新责任列表。";
        return;
      }
    } else {
      snapshot.value = await teamApi.user(props.user.id);
    }
    conflict.value = false;
    error.value = "";
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    reloading.value = false;
  }
}
async function submit() {
  if (
    busy.value ||
    reloading.value ||
    conflict.value ||
    !(await formRef.value?.validate().catch(() => false))
  )
    return;
  busy.value = true;
  error.value = "";
  try {
    const base = {
      expectedVersion: snapshot.value.version,
      reason: form.reason.trim(),
    };
    let updated: TeamUser | undefined;
    if (props.action === "transfer") {
      const project = projectSnapshot.value;
      if (
        !project ||
        !project.candidates.some(
          (candidate) => candidate.userId === form.toUserId,
        )
      ) {
        error.value = "接收人员不再具备交接资格，请重新加载后选择。";
        return;
      }
      await teamApi.transfer(project.projectId, {
        fromUserId: props.user.id,
        toUserId: form.toUserId!,
        expectedVersion: project.version,
        reason: base.reason,
      });
      emit("transferred");
    } else if (props.action === "role")
      updated = await teamApi.setRole(props.user.id, {
        ...base,
        teamRole: form.teamRole,
      });
    else if (props.action === "status")
      updated = await teamApi.setStatus(props.user.id, {
        ...base,
        status: targetStatus.value,
      });
    else if (props.action === "password")
      updated = await teamApi.resetPassword(props.user.id, {
        ...base,
        password: form.password,
      });
    else updated = await teamApi.revokeSessions(props.user.id, base);
    if (updated) emit("updated", updated);
    visible.value = false;
  } catch (e) {
    conflict.value = e instanceof ApiError && e.code === "VERSION_CONFLICT";
    error.value =
      errorMessage(e) +
      (conflict.value ? "。输入已保留，请加载最新版本后核对并重试。" : "");
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <el-dialog
    v-model="visible"
    :title="title"
    width="min(540px, 94vw)"
    :close-on-click-modal="false"
    :close-on-press-escape="!busy"
    :show-close="!busy"
    append-to-body
  >
    <div class="team-action-summary">
      <strong>{{ user.displayName }}（{{ user.username }}）</strong>
      <p v-if="action === 'status' && targetStatus === 'disabled'">
        停用后立即失去登录和项目访问权限，现有责任保留，可随后完成交接。紧急冻结不受唯一负责人的限制。
      </p>
      <p v-else-if="action === 'status'">
        重新启用后需重新登录，停用前的会话不会恢复。
      </p>
      <p v-else-if="action === 'role'">
        团队角色变更会撤销现有会话。该操作不改变项目角色，不能授予系统管理员身份。
      </p>
      <p v-else-if="action === 'password'">
        重置后撤销全部会话。人员下次登录必须修改密码，请通过可信渠道交付新密码。
      </p>
      <p v-else-if="action === 'sessions'">
        所有已登录设备将需要重新登录。撤销当前账号的会话后，也会要求你重新登录。
      </p>
      <template v-else-if="projectSnapshot"
        ><p>
          将
          {{ projectSnapshot.projectNo }}
          的全部待办责任一次性交给接收人，作者和历史记录保持原有归属。
        </p>
        <ul>
          <li
            v-for="item in projectSnapshot.responsibilities"
            :key="`${item.type}-${item.id}`"
          >
            {{ responsibilityLabels[item.type] }} #{{ item.id }}
          </li>
        </ul></template
      >
    </div>
    <el-alert
      v-if="error"
      :title="error"
      type="error"
      :closable="false"
      show-icon
      class="team-form-alert"
    />
    <el-button
      v-if="conflict"
      :loading="reloading"
      class="team-form-alert"
      @click="reloadVersion"
      >加载最新版本并保留输入</el-button
    >
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      :disabled="busy || reloading"
      @submit.prevent="submit"
    >
      <el-form-item v-if="action === 'role'" label="团队角色" prop="teamRole"
        ><el-select v-model="form.teamRole" aria-label="团队角色"
          ><el-option label="普通成员" value="member" /><el-option
            label="团队管理员"
            value="team_admin" /></el-select
      ></el-form-item>
      <el-form-item v-if="action === 'password'" label="新密码" prop="password"
        ><el-input
          v-model="form.password"
          aria-label="新密码"
          type="password"
          show-password
          autocomplete="new-password"
          maxlength="100"
      /></el-form-item>
      <el-form-item
        v-if="action === 'transfer'"
        label="接收人员"
        prop="toUserId"
        ><el-select
          v-model="form.toUserId"
          aria-label="接收人员"
          placeholder="选择有效项目成员"
          filterable
          ><el-option
            v-for="candidate in projectSnapshot?.candidates ?? []"
            :key="candidate.userId"
            :value="candidate.userId"
            :label="`${candidate.displayName}（${candidate.username}）`" /></el-select
      ></el-form-item>
      <el-form-item label="操作原因" prop="reason"
        ><el-input
          v-model="form.reason"
          aria-label="操作原因"
          type="textarea"
          :rows="3"
          maxlength="2000"
          show-word-limit
      /></el-form-item>
      <p class="team-help">确认后立即生效，操作与原因会记录到团队审计。</p>
      <button
        type="submit"
        class="team-hidden-submit"
        tabindex="-1"
        aria-hidden="true"
      ></button>
    </el-form>
    <template #footer
      ><el-button :disabled="busy" @click="visible = false">取消</el-button
      ><el-button
        :type="
          action === 'status' && targetStatus === 'disabled'
            ? 'danger'
            : 'primary'
        "
        :loading="busy"
        :disabled="
          conflict || reloading || (action === 'transfer' && !projectSnapshot)
        "
        @click="submit"
        >确认操作</el-button
      ></template
    >
  </el-dialog>
</template>
