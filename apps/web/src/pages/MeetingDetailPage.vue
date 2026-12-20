<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  useRoute,
  useRouter,
} from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  ArrowLeftOutlined,
  ClockCircleOutlined,
  DeleteOutlined,
  EditOutlined,
} from "@ant-design/icons-vue";
import {
  meetingTypeLabels,
  type Meeting,
  type MeetingCreate,
} from "@superpm/shared";
import { meetingApi } from "../api/meetings";
import { errorMessage } from "../api/client";
import { decorative } from "../components/decorativeIcon";
import InlineRichTextEditor from "../features/requirements/InlineRichTextEditor.vue";
import MeetingForm from "../features/meetings/MeetingForm.vue";
import {
  createAutoSave,
  type AutoSaveState,
} from "../features/meetings/autosave";
import {
  formatMeetingTime,
  meetingTypeTone,
} from "../features/meetings/format";
import { removeTab, setTabLabel } from "../stores/tabs";
import {
  clearMeetingEditing,
  isMeetingEditing,
  markMeetingEditing,
} from "../stores/meeting-editing";

const BackIcon = decorative(ArrowLeftOutlined);
const ClockIcon = decorative(ClockCircleOutlined);
const EditIcon = decorative(EditOutlined);
const DeleteIcon = decorative(DeleteOutlined);

const route = useRoute();
const router = useRouter();
const id = computed(() => Number(route.params.id));
const meeting = ref<Meeting>();
const loading = ref(false);
const loadError = ref("");
const editing = ref(false);
const saveState = ref<AutoSaveState>("idle");
const saveError = ref("");
const savedAt = ref("");
const deleting = ref(false);
const form = ref<InstanceType<typeof MeetingForm>>();
let revision = 0;

// 编辑态实时保存：改动合并后落盘，离开页面或点「完成」时强制刷盘等待结果
const autoSave = createAutoSave<MeetingCreate>({
  snapshot: () => form.value?.snapshot() ?? null,
  persist: async (payload) => {
    if (!meeting.value) return;
    const formRevision = form.value?.currentRevision() ?? 0;
    const updated = await meetingApi.update(meeting.value.id, payload);
    meeting.value = updated;
    savedAt.value = updated.updatedAt;
    // 保存期间又有输入时不清脏标记，交给排队的那次继续保存
    form.value?.clearDirty(formRevision);
    setTabLabel(route.path, updated.title);
  },
  onStateChange: (state) => {
    saveState.value = state;
    if (state !== "error") saveError.value = "";
  },
  onError: (error) => {
    saveError.value = errorMessage(error);
  },
});

const savedAtLabel = computed(() => {
  const time = new Date(savedAt.value).getTime();
  if (Number.isNaN(time)) return "已保存";
  const date = new Date(time);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `已保存 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
});

const saveLabel = computed(() => {
  if (saveState.value === "saving") return "保存中…";
  if (saveState.value === "pending") return "待保存…";
  if (saveState.value === "saved") return savedAtLabel.value;
  if (saveState.value === "blocked")
    return form.value?.blockedHint() || "暂不可保存";
  return "修改会自动保存";
});

async function load() {
  if (!Number.isInteger(id.value) || id.value <= 0) {
    loadError.value = "会议 ID 无效";
    return;
  }
  const token = ++revision;
  loading.value = true;
  loadError.value = "";
  try {
    const detail = await meetingApi.get(id.value);
    if (token !== revision) return;
    meeting.value = detail;
    // 页签不携带 ?edit=1，切页面再回来靠 store 记住的编辑态恢复
    const resumeEditing =
      route.query.edit === "1" || isMeetingEditing(id.value);
    if (resumeEditing) {
      markMeetingEditing(id.value);
      // 恢复后把 query 同步回去，刷新时也能停在编辑态
      if (route.query.edit !== "1")
        void router.replace({
          path: route.path,
          query: { ...route.query, edit: "1" },
        });
    }
    editing.value = resumeEditing;
    setTabLabel(route.path, detail.title);
  } catch (error) {
    if (token === revision) loadError.value = errorMessage(error);
  } finally {
    if (token === revision) loading.value = false;
  }
}

watch(id, load, { immediate: true });

/**
 * 离开前先把待保存内容刷盘：成功直接放行；
 * 必填项缺失或网络失败时明确提示，避免用户以为已经保存。
 */
async function confirmDiscard() {
  if (!editing.value) return true;
  await form.value?.waitForUpload();
  if (await autoSave.flush()) return true;
  try {
    await ElMessageBox.confirm(
      saveState.value === "blocked"
        ? "标题或会议时间还没有填完整，这部分内容不会保存。仍要离开吗？"
        : "最后一次修改没有保存成功，离开后会丢失。仍要离开吗？",
      "内容未保存",
      {
        type: "warning",
        confirmButtonText: "仍要离开",
        cancelButtonText: "继续编辑",
      },
    );
    return true;
  } catch {
    return false;
  }
}

onBeforeRouteLeave(() => confirmDiscard());
onBeforeRouteUpdate(() => confirmDiscard());
onBeforeUnmount(() => autoSave.dispose());

function startEdit() {
  saveError.value = "";
  saveState.value = "idle";
  editing.value = true;
  markMeetingEditing(id.value);
  if (route.query.edit !== "1")
    void router.replace({
      path: route.path,
      query: { ...route.query, edit: "1" },
    });
}

function closeEdit() {
  editing.value = false;
  saveError.value = "";
  clearMeetingEditing(id.value);
  if (route.query.edit) void router.replace({ path: route.path, query: {} });
}

/** 完成编辑：确认最后一次改动已落盘后才退出 */
async function finishEdit() {
  await form.value?.waitForUpload();
  if (saveState.value === "blocked") {
    ElMessage.warning(form.value?.blockedHint() || "请先补全必填项");
    return;
  }
  if (await autoSave.flush()) {
    closeEdit();
    return;
  }
  ElMessage.error(saveError.value || "保存失败，请稍后重试");
}

async function retrySave() {
  if (await autoSave.flush()) ElMessage.success("已保存");
}

async function back() {
  if (!(await confirmDiscard())) return;
  editing.value = false;
  await router.push("/meetings");
}

async function openRequirement(requirementId: number) {
  if (!(await confirmDiscard())) return;
  editing.value = false;
  await router.push(`/requirements/${requirementId}`);
}

async function removeMeeting() {
  if (!meeting.value || deleting.value) return;
  try {
    await ElMessageBox.confirm(
      "删除后，会议记录及其与需求的关联将一并移除。此操作不可撤销。",
      "删除会议记录",
      {
        type: "warning",
        confirmButtonText: "删除",
        cancelButtonText: "取消",
        confirmButtonClass: "el-button--danger",
      },
    );
  } catch {
    return;
  }
  deleting.value = true;
  try {
    await meetingApi.remove(meeting.value.id);
    ElMessage.success("会议记录已删除");
    editing.value = false;
    clearMeetingEditing(meeting.value.id);
    removeTab(route.path);
    await router.push("/meetings");
  } catch (error) {
    ElMessage.error(errorMessage(error));
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <div class="meeting-detail" v-loading="loading">
    <el-alert
      v-if="loadError"
      :title="loadError"
      type="error"
      show-icon
      :closable="false"
      class="load-error"
    />
    <template v-if="meeting">
      <section class="surface detail-head">
        <div class="head-row">
          <button
            type="button"
            class="back-button"
            title="返回会议列表"
            aria-label="返回会议列表"
            @click="back"
          >
            <el-icon aria-hidden="true"><component :is="BackIcon" /></el-icon>
          </button>
          <div class="head-identity">
            <el-tag
              size="small"
              class="enum-tag"
              :class="meetingTypeTone[meeting.type]"
            >
              {{ meetingTypeLabels[meeting.type] }}
            </el-tag>
            <h1 class="head-title" :title="meeting.title">
              {{ meeting.title }}
            </h1>
          </div>
          <div v-if="!editing" class="head-actions">
            <el-button size="small" :icon="EditIcon" @click="startEdit">
              编辑
            </el-button>
            <el-button
              size="small"
              type="danger"
              plain
              :icon="DeleteIcon"
              :loading="deleting"
              @click="removeMeeting"
            >
              删除
            </el-button>
          </div>
          <button
            v-if="saveState === 'error'"
            type="button"
            class="editing-hint is-error"
            title="点击重试保存"
            @click="retrySave"
          >
            保存失败，重试
          </button>
          <span v-else class="editing-hint" :class="`is-${saveState}`">
            {{ saveLabel }}
          </span>
        </div>
      </section>

      <section v-if="editing" class="surface edit-surface">
        <MeetingForm
          ref="form"
          :key="meeting.id"
          :meeting="meeting"
          :error="saveError"
          auto-save
          @change="autoSave.schedule()"
          @finish="finishEdit"
          @open-requirement="openRequirement"
        />
      </section>

      <div v-else class="detail-grid">
        <section class="surface content-panel">
          <InlineRichTextEditor
            v-if="meeting.contentHtml"
            :key="meeting.id"
            readonly
            :html="meeting.contentHtml"
            label="会议内容"
            @open-requirement="openRequirement"
          />
          <div v-else class="empty-content">
            <p class="muted empty-text">暂无会议内容。</p>
            <el-button size="small" :icon="EditIcon" @click="startEdit">
              编辑记录
            </el-button>
          </div>
        </section>

        <aside class="detail-side">
          <section class="surface side-card">
            <h2>会议信息</h2>
            <div class="meta-row">
              <span class="meta-label">类型</span>
              <el-tag
                size="small"
                class="enum-tag"
                :class="meetingTypeTone[meeting.type]"
              >
                {{ meetingTypeLabels[meeting.type] }}
              </el-tag>
            </div>
            <div class="meta-row">
              <span class="meta-label">时间</span>
              <span class="meta-value">
                <el-icon aria-hidden="true"
                  ><component :is="ClockIcon"
                /></el-icon>
                {{ formatMeetingTime(meeting.meetingTime) }}
              </span>
            </div>
          </section>

          <section class="surface side-card">
            <h2>关联需求</h2>
            <div v-if="meeting.requirements.length" class="requirement-list">
              <button
                v-for="item in meeting.requirements"
                :key="item.id"
                type="button"
                class="requirement-row"
                :title="`${item.requirementNo} ${item.name}`"
                @click="openRequirement(item.id)"
              >
                <span class="chip-no">{{ item.requirementNo }}</span>
                <span class="chip-name">{{ item.name }}</span>
              </button>
            </div>
            <p v-else class="muted empty-text">未关联需求。</p>
          </section>
        </aside>
      </div>
    </template>
  </div>
</template>

<style scoped>
.meeting-detail {
  /* 视口限高：页头固定，正文区左右分栏并各自消化溢出。
     40px = 全局 .page-content 的上下内边距（20px × 2） */
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  height: calc(100dvh - var(--app-header-h) - 40px);
  min-height: 0;
  margin: 0 auto;
}
.load-error {
  flex: none;
  margin-bottom: 0;
}
.detail-head {
  flex: none;
  padding: 8px 18px;
}
.head-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.back-button {
  display: grid;
  flex: none;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--border-base);
  border-radius: 7px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    color var(--duration-fast) var(--ease-standard),
    border-color var(--duration-fast) var(--ease-standard),
    background var(--duration-fast) var(--ease-standard);
}
.back-button:hover {
  border-color: var(--border-brand);
  background: var(--bg-brand-soft);
  color: var(--brand);
}
.head-identity {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1 1 auto;
  min-width: 0;
}
.head-title {
  margin: 0;
  overflow: hidden;
  font-size: 16px;
  font-weight: 650;
  letter-spacing: -0.2px;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.head-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
}
.head-actions :deep(.el-button) {
  margin: 0;
}
.editing-hint {
  flex: none;
  color: var(--text-faint);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.editing-hint.is-blocked {
  color: var(--warning-text);
}
.editing-hint.is-saved {
  color: var(--tone-green-fg);
}
.editing-hint.is-error {
  padding: 0;
  border: 0;
  background: none;
  color: var(--tone-red-fg);
  font-size: 11px;
  cursor: pointer;
}
.editing-hint.is-error:hover {
  text-decoration: underline;
}
.detail-grid {
  display: grid;
  flex: 1 1 auto;
  grid-template-columns: minmax(0, 1fr) minmax(280px, 340px);
  gap: 16px;
  min-height: 0;
}
.content-panel {
  position: relative;
  min-height: 0;
  padding: 0;
  overflow: hidden;
}
/* 只读编辑器没有工具条，直接铺满左栏并让正文内部滚动 */
.content-panel > .inline-rich {
  position: absolute;
  inset: 0;
  display: grid;
  grid-template-rows: minmax(0, 1fr);
}
.content-panel > .inline-rich :deep(.rich-document) {
  height: 100%;
  min-height: 0;
  max-height: none;
  padding: 16px 18px;
}
.empty-content {
  display: flex;
  height: 100%;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}
.empty-text {
  margin: 0;
}
.detail-side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
}
.side-card {
  flex: none;
  padding: 14px 16px;
}
.side-card h2 {
  margin: 0 0 10px;
  font-size: 13px;
}
.meta-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0;
  font-size: 12px;
}
.meta-label {
  flex: none;
  width: 32px;
  color: var(--text-faint);
  font-size: 11px;
}
.meta-value {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.requirement-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.requirement-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid var(--border-soft);
  border-radius: 6px;
  background: var(--bg-subtle);
  color: var(--text-regular);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--duration-fast) var(--ease-standard),
    background var(--duration-fast) var(--ease-standard),
    color var(--duration-fast) var(--ease-standard);
}
.requirement-row:hover {
  border-color: var(--border-brand);
  background: var(--bg-brand-soft);
  color: var(--brand);
}
.chip-no {
  flex: none;
  color: var(--text-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.chip-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.edit-surface {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  padding: 14px 18px;
  overflow: hidden;
}
.edit-surface :deep(.meeting-form) {
  height: 100%;
}
@media (max-width: 980px) {
  .meeting-detail {
    height: auto;
  }
  .detail-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .content-panel {
    min-height: 420px;
  }
  .detail-side {
    overflow: visible;
  }
  .edit-surface {
    padding: 14px 12px;
  }
}
@media (max-width: 700px) {
  .detail-head {
    padding-inline: 12px;
  }
  .head-row {
    flex-wrap: wrap;
  }
  .head-identity {
    flex-basis: calc(100% - 38px);
  }
  .head-actions,
  .editing-hint {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
