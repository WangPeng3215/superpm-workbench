<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import {
  projectRoleLabels,
  type TeamPermissionPreview,
  type TeamRoleDefinition,
} from "@superpm/shared";
import { teamApi } from "../../api/team";
import { errorMessage } from "../../api/client";
import { capabilityLabels, teamRoleLabels } from "./labels";

const props = defineProps<{ userId?: number }>();
const preview = ref<TeamPermissionPreview>();
const roles = ref<TeamRoleDefinition[]>([]);
const loading = ref(false);
const error = ref("");
let revision = 0;
async function load() {
  const token = ++revision;
  loading.value = true;
  error.value = "";
  try {
    const [permissions, catalog] = await Promise.all([
      teamApi.permissions(props.userId),
      teamApi.roles(),
    ]);
    if (token !== revision) return;
    preview.value = permissions;
    roles.value = catalog.items;
  } catch (e) {
    if (token === revision) error.value = errorMessage(e);
  } finally {
    if (token === revision) loading.value = false;
  }
}
const scopeLabels = { system: "系统级", team: "团队级", project: "项目级" };
function enabledCapabilities(
  capabilities: TeamPermissionPreview["projects"][number]["capabilities"],
) {
  return Object.entries(capabilities)
    .filter(([, enabled]) => enabled)
    .map(([key]) => capabilityLabels[key] ?? key);
}
onMounted(load);
watch(() => props.userId, load);
</script>

<template>
  <div class="team-permissions" :aria-busy="loading">
    <div class="team-inline-toolbar">
      <p class="team-help">团队角色决定管理能力；项目角色由各项目单独分配。</p>
      <el-button :loading="loading" @click="load">刷新权限</el-button>
    </div>
    <el-alert
      v-if="error"
      :title="error"
      type="error"
      :closable="false"
      show-icon
    />
    <el-skeleton v-if="loading && !preview" :rows="5" animated />
    <section
      v-if="preview"
      data-testid="team-permission-preview"
      class="team-permission-summary"
    >
      <h2>有效权限</h2>
      <div class="team-tag-list">
        <el-tag>{{ teamRoleLabels[preview.teamRole] }}</el-tag>
        <el-tag v-if="preview.isAdmin" type="warning">系统管理员</el-tag>
      </div>
      <ul class="team-permission-list">
        <li>
          {{
            preview.management.canManageTeam
              ? "可以维护团队信息"
              : "不能维护团队信息"
          }}
        </li>
        <li>
          {{
            preview.management.canManageUsers
              ? "可以管理人员、会话和有限责任交接"
              : "不能管理其他人员的账号与责任"
          }}
        </li>
        <li>
          {{
            preview.management.canManageSystemAdmins
              ? "可以执行系统管理员安全恢复"
              : "不能管理系统管理员身份"
          }}
        </li>
      </ul>
      <el-alert
        title="管理员身份不自动授予个人内容或项目正文的访问权限。加入团队后，仍需由项目分配角色。"
        type="info"
        :closable="false"
        show-icon
      />
      <h3>项目授权</h3>
      <el-empty
        v-if="!preview.projects.length"
        description="尚未加入任何项目"
        :image-size="64"
      />
      <article
        v-for="project in preview.projects"
        :key="project.projectId"
        class="team-project-permission"
      >
        <strong>{{ project.projectNo }}</strong>
        <div class="team-tag-list">
          <el-tag
            v-for="role in project.roles"
            :key="role"
            type="info"
            effect="plain"
            >{{ projectRoleLabels[role] }}</el-tag
          >
        </div>
        <p>
          {{
            enabledCapabilities(project.capabilities).join("、") ||
            "具体操作权限按项目角色及任务/资源单独授权"
          }}
        </p>
      </article>
    </section>
    <section
      v-if="roles.length"
      data-testid="team-role-catalog"
      class="team-role-catalog"
    >
      <h2>内置角色与权限说明</h2>
      <p class="team-help">
        角色目录固定。团队管理员不能通过分配团队角色获得系统管理员身份。
      </p>
      <div class="team-role-grid">
        <article v-for="role in roles" :key="role.id" class="team-role-card">
          <div class="team-inline-toolbar">
            <h3>{{ role.label }}</h3>
            <el-tag type="info" size="small" effect="plain">{{
              scopeLabels[role.scope]
            }}</el-tag>
          </div>
          <ul>
            <li v-for="permission in role.permissions" :key="permission">
              {{ permission }}
            </li>
          </ul>
        </article>
      </div>
    </section>
  </div>
</template>
