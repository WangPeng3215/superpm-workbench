<script setup lang="ts">
import { reactive, ref, watch } from "vue";
import type { FormInstance, FormRules } from "element-plus";
import type { TeamUser, TeamUserCreate } from "@superpm/shared";
import { teamApi } from "../../api/team";
import { errorMessage } from "../../api/client";

const visible = defineModel<boolean>({ required: true });
const emit = defineEmits<{ created: [user: TeamUser] }>();
const form = reactive<TeamUserCreate>({
  username: "",
  displayName: "",
  password: "",
  teamRole: "member",
});
const formRef = ref<FormInstance>();
const busy = ref(false);
const error = ref("");
const rules: FormRules = {
  username: [
    { required: true, message: "请输入登录账号", trigger: "blur" },
    {
      pattern: /^[A-Za-z0-9_-]{3,32}$/,
      message: "账号需为 3–32 位字母、数字、下划线或中划线",
      trigger: "blur",
    },
  ],
  displayName: [{ max: 50, message: "显示名称最多 50 字", trigger: "blur" }],
  password: [
    { required: true, message: "请输入初始密码", trigger: "blur" },
    {
      min: 6,
      max: 100,
      message: "密码长度需在 6 到 100 位之间",
      trigger: "blur",
    },
  ],
};
watch(visible, (open) => {
  if (!open) {
    form.password = "";
    return;
  }
  Object.assign(form, {
    username: "",
    displayName: "",
    password: "",
    teamRole: "member",
  });
  error.value = "";
  formRef.value?.clearValidate();
});
async function submit() {
  if (busy.value || !(await formRef.value?.validate().catch(() => false)))
    return;
  busy.value = true;
  error.value = "";
  try {
    const user = await teamApi.createUser(form);
    visible.value = false;
    emit("created", user);
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <el-dialog
    v-model="visible"
    title="新建人员"
    width="min(520px, 94vw)"
    :close-on-click-modal="false"
    :close-on-press-escape="!busy"
    :show-close="!busy"
  >
    <el-alert
      v-if="error"
      :title="error"
      type="error"
      :closable="false"
      show-icon
      class="team-form-alert"
    />
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      :disabled="busy"
      @submit.prevent="submit"
    >
      <el-form-item label="登录账号" prop="username"
        ><el-input
          v-model.trim="form.username"
          aria-label="登录账号"
          autocomplete="off"
          maxlength="32"
      /></el-form-item>
      <el-form-item label="显示名称" prop="displayName"
        ><el-input
          v-model.trim="form.displayName"
          aria-label="显示名称"
          maxlength="50"
      /></el-form-item>
      <el-form-item label="初始密码" prop="password"
        ><el-input
          v-model="form.password"
          aria-label="初始密码"
          type="password"
          autocomplete="new-password"
          show-password
          maxlength="100"
      /></el-form-item>
      <el-form-item label="团队角色" prop="teamRole"
        ><el-select v-model="form.teamRole" aria-label="团队角色"
          ><el-option label="普通成员" value="member" /><el-option
            label="团队管理员"
            value="team_admin" /></el-select
      ></el-form-item>
      <p class="team-help">
        请通过可信渠道告知初始密码。首次登录需修改密码，账号不会自动加入任何项目。
      </p>
      <button
        type="submit"
        class="team-hidden-submit"
        tabindex="-1"
        aria-hidden="true"
      ></button>
    </el-form>
    <template #footer
      ><el-button :disabled="busy" @click="visible = false">取消</el-button
      ><el-button type="primary" :loading="busy" @click="submit"
        >创建人员</el-button
      ></template
    >
  </el-dialog>
</template>
