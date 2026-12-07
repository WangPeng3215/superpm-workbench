<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  watch,
} from "vue";
import { onBeforeRouteLeave, useRoute, useRouter } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  AppstoreOutlined,
  CheckCircleFilled,
  CheckCircleOutlined,
  CloseOutlined,
  DeleteOutlined,
  EyeOutlined,
  FileTextOutlined,
  PlusOutlined,
  SearchOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons-vue";
import {
  personalItemContentMaxLength,
  type PersonalItemKind,
  type PersonalItemSummary,
} from "@superpm/shared";
import { decorative } from "../components/decorativeIcon";
import { registerEditingSession } from "../stores/editing-sessions";
import { authStore } from "../stores/auth";
import {
  documentToEditorHtml,
  htmlToMarkdown,
} from "../features/requirements/doc-markdown";
import { entryPreview } from "../features/personal-lists/todo-markdown";
import {
  personalItemKey,
  usePersonalItems,
} from "../features/personal-lists/usePersonalItems";

const InlineRichTextEditor = defineAsyncComponent(
  () => import("../features/requirements/InlineRichTextEditor.vue"),
);
const route = useRoute(),
  router = useRouter();
const PlusIcon = decorative(PlusOutlined);
const state = usePersonalItems();
const {
  items,
  loading,
  loadError,
  content,
  dirty,
  selected,
  selectedId,
  kind,
  detailLoading,
  detailError,
  saving,
  saveError,
  conflict,
  busyKeys,
} = state;
const accountKey = ref(0);
const displayView = ref<"list" | "notes">(
  route.query.view === "notes" ? "notes" : "list",
);
const searchText = ref("");
const kindFilter = ref<"all" | PersonalItemKind>("all");
let searchTimer: number | undefined;
const rows = computed(() =>
  items.value
    .filter(
      (item) => kindFilter.value === "all" || item.kind === kindFilter.value,
    )
    .map((item) => {
      const preview = entryPreview(item.preview);
      return {
        ...item,
        displayTitle: item.title || preview.title,
        excerpt: preview.excerpt,
      };
    }),
);
const completedCount = computed(
  () =>
    rows.value.filter(
      (item) => item.kind === "todo" && item.status === "completed",
    ).length,
);
const emptyMessage = computed(() => {
  if (kindFilter.value === "todo") return "没有匹配的Todo";
  if (kindFilter.value === "note") return "没有匹配的便签";
  return searchText.value.trim()
    ? "没有匹配的记录"
    : "还没有记录，点击“添加待办”记下第一件事。";
});
const dialogOpen = ref(false),
  pageActive = ref(true);
const dialogMode = ref<"create" | "view" | "edit">("view");
const dialogTitle = computed(
  () =>
    ({ create: "添加待办", view: "待办详情", edit: "编辑待办" })[
      dialogMode.value
    ],
);
const editorSession = ref(0),
  editorHtml = ref("");
const dialogPanel = ref<HTMLElement>(),
  dialogBody = ref<HTMLElement>();
let editorPosition: {
  node: HTMLElement;
  range: Range | null;
  scrollTop: number;
  bodyScrollTop: number;
  focused: boolean;
} | null = null;

function captureEditorPosition() {
  if (!dialogOpen.value) return;
  const node = dialogPanel.value?.querySelector<HTMLElement>(".rich-document");
  if (!node) return;
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  editorPosition = {
    node,
    range:
      range && node.contains(range.commonAncestorContainer)
        ? range.cloneRange()
        : null,
    scrollTop: node.scrollTop,
    bodyScrollTop: dialogBody.value?.scrollTop ?? 0,
    focused:
      node.contains(document.activeElement) || document.activeElement === node,
  };
}
async function restoreEditorPosition() {
  await nextTick();
  const position = editorPosition;
  if (!dialogOpen.value || !pageActive.value || !position?.node.isConnected)
    return;
  if (position.focused || position.range)
    position.node.focus({ preventScroll: true });
  if (position.range) {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(position.range);
  }
  position.node.scrollTop = position.scrollTop;
  if (dialogBody.value) dialogBody.value.scrollTop = position.bodyScrollTop;
}
// Leaving an app tab preserves the live editor; only closing the tab or logout flushes its editing session.
onBeforeRouteLeave(() => {
  captureEditorPosition();
  return true;
});
onActivated(() => {
  pageActive.value = true;
  void restoreEditorPosition();
});
onDeactivated(() => {
  pageActive.value = false;
});
async function flushSession() {
  if (await state.flush()) return true;
  ElMessage.warning("内容尚未保存，请处理保存错误后再关闭页签。");
  return false;
}
function disposeSession() {
  window.clearTimeout(searchTimer);
  dialogOpen.value = false;
  editorPosition = null;
  state.reset();
}
const unregister = registerEditingSession("/notes", {
  flush: flushSession,
  dispose: disposeSession,
});
function search() {
  window.clearTimeout(searchTimer);
  void state.loadEntries(searchText.value);
}
function scheduleSearch() {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(search, 250);
}
function searchKey(event: KeyboardEvent) {
  if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    search();
  }
}
function openCreate(
  value: PersonalItemKind = kindFilter.value === "note" ? "note" : "todo",
) {
  if (dialogOpen.value) return;
  state.newEntry(value);
  editorPosition = null;
  editorHtml.value = "";
  editorSession.value++;
  dialogMode.value = "create";
  dialogOpen.value = true;
}
async function openExisting(item: Pick<PersonalItemSummary, "kind" | "id">) {
  if (dialogOpen.value || busyKeys.has(personalItemKey(item.kind, item.id)))
    return;
  editorPosition = null;
  editorHtml.value = "";
  editorSession.value++;
  dialogMode.value = "view";
  dialogOpen.value = true;
  if (await state.openEntry(item.kind, item.id))
    editorHtml.value = documentToEditorHtml(content.value);
}
async function reloadDetail() {
  if (selectedId.value === null) return;
  if (await state.openEntry(kind.value, selectedId.value))
    editorHtml.value = documentToEditorHtml(content.value);
}
function editEntry() {
  editorPosition = null;
  dialogMode.value = "edit";
}
async function closeDialog() {
  if (saving.value || busyKeys.size) return false;
  if (dirty.value) {
    try {
      await ElMessageBox.confirm(
        "有未保存内容，关闭后将放弃这些修改。",
        "关闭待办",
        {
          confirmButtonText: "放弃修改",
          cancelButtonText: "继续编辑",
          type: "warning",
        },
      );
    } catch {
      return false;
    }
  }
  dialogOpen.value = false;
  editorPosition = null;
  state.closeEntry();
  return true;
}
async function saveEntry() {
  if (!content.value.trim() || !(await state.flush())) return;
  editorPosition = null;
  if (dialogMode.value === "create") {
    dialogOpen.value = false;
    state.closeEntry();
  } else dialogMode.value = "view";
}
function updateContent(value: string) {
  editorHtml.value = value;
  state.setContent(htmlToMarkdown(value));
}
async function toggleStatus(item: PersonalItemSummary) {
  if (dialogOpen.value || item.kind !== "todo") return;
  await state.setStatus(
    item.kind,
    item.id,
    item.status === "completed" ? "in_progress" : "completed",
  );
}
async function deleteEntry(
  item: Pick<PersonalItemSummary, "kind" | "id">,
  fromDialog = false,
) {
  if (
    saving.value ||
    busyKeys.has(personalItemKey(item.kind, item.id)) ||
    (dialogOpen.value && !fromDialog)
  )
    return;
  const account = accountKey.value;
  try {
    await ElMessageBox.confirm(
      "删除后无法恢复，确定永久删除这条" +
        (item.kind === "note" ? "便签" : "Todo") +
        "吗？",
      "删除记录",
      {
        confirmButtonText: "永久删除",
        cancelButtonText: "取消",
        type: "warning",
      },
    );
  } catch {
    return;
  }
  if (account !== accountKey.value) return;
  if (await state.removeEntry(item.kind, item.id)) {
    if (fromDialog) {
      dialogOpen.value = false;
      editorPosition = null;
    }
    ElMessage.success("已删除");
  }
}
function openRequirement(id: number) {
  void router.push("/requirements/" + id);
}
function dialogKey(event: KeyboardEvent) {
  if (event.key === "Escape" && !event.defaultPrevented) {
    event.preventDefault();
    void closeDialog();
  }
}
function unload(event: BeforeUnloadEvent) {
  if (dirty.value || saving.value || busyKeys.size) {
    event.preventDefault();
    event.returnValue = "";
  }
}
watch(
  () => authStore.user?.id,
  () => {
    disposeSession();
    accountKey.value++;
    searchText.value = "";
    kindFilter.value = "all";
    displayView.value = "list";
    if (authStore.user) void state.loadEntries();
  },
  { flush: "sync" },
);
watch(
  () => [
    route.path,
    route.query.create,
    route.query.view,
    route.query.kind,
    route.query.item,
  ],
  () => {
    if (route.path !== "/notes") return;
    if (route.query.view === "notes") displayView.value = "notes";
    const query = { ...route.query };
    const requestedKind = route.query.kind;
    let consumed = false;
    if (requestedKind === "todo" || requestedKind === "note") {
      kindFilter.value = requestedKind;
      delete query.kind;
      consumed = true;
    }
    if (route.query.create === "1") {
      openCreate("note");
      delete query.create;
      consumed = true;
    } else if (route.query.item !== undefined) {
      const rawId = route.query.item;
      const id =
        typeof rawId === "string" && /^[1-9]\d*$/.test(rawId)
          ? Number(rawId)
          : NaN;
      if (
        (requestedKind === "todo" || requestedKind === "note") &&
        Number.isSafeInteger(id)
      ) {
        if (!dialogOpen.value) void openExisting({ kind: requestedKind, id });
        else if (kind.value !== requestedKind || selectedId.value !== id)
          ElMessage.warning(
            "已保留当前打开的记录，请先关闭弹窗再查看其他待办。",
          );
      }
      delete query.item;
      consumed = true;
    }
    if (!consumed) return;
    void router.replace({ path: "/notes", query });
  },
  { immediate: true },
);
onMounted(() => {
  window.addEventListener("beforeunload", unload);
  void state.loadEntries();
});
onBeforeUnmount(() => {
  unregister();
  disposeSession();
  window.removeEventListener("beforeunload", unload);
});
</script>

<template>
  <section
    class="personal-lists-page"
    :class="{ 'is-card-page': displayView === 'notes' }"
    aria-label="待办事项"
  >
    <div class="todo-toolbar">
      <div class="todo-search">
        <SearchOutlined aria-hidden="true" />
        <input
          v-model="searchText"
          type="search"
          aria-label="搜索待办"
          maxlength="200"
          placeholder="搜索便签和 Todo"
          @input="scheduleSearch"
          @keydown="searchKey"
        />
      </div>
      <div class="todo-type-filter" role="group" aria-label="记录类型筛选">
        <button
          type="button"
          :aria-pressed="kindFilter === 'all'"
          @click="kindFilter = 'all'"
        >
          全部
        </button>
        <button
          type="button"
          :aria-pressed="kindFilter === 'todo'"
          @click="kindFilter = 'todo'"
        >
          Todo
        </button>
        <button
          type="button"
          :aria-pressed="kindFilter === 'note'"
          @click="kindFilter = 'note'"
        >
          便签
        </button>
      </div>
      <div class="todo-toolbar-actions">
        <div class="todo-view-switch" aria-label="待办展示方式">
          <button
            type="button"
            aria-label="列表视图"
            title="列表视图"
            :aria-pressed="displayView === 'list'"
            @click="displayView = 'list'"
          >
            <UnorderedListOutlined aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="便签视图"
            title="便签视图"
            :aria-pressed="displayView === 'notes'"
            @click="displayView = 'notes'"
          >
            <AppstoreOutlined aria-hidden="true" />
          </button>
        </div>
        <el-button
          type="primary"
          :icon="PlusIcon"
          :disabled="dialogOpen"
          @click="openCreate()"
          >添加待办</el-button
        >
      </div>
    </div>
    <div class="todo-list-area">
      <div v-if="loadError" class="todo-error" role="alert">
        <span>{{ loadError }}</span><el-button
          text
          size="small"
          @click="state.loadEntries()"
          >重新加载</el-button
        >
      </div>
      <el-skeleton v-if="loading && !items.length" :rows="4" animated />
      <div
        v-else
        class="todo-entries"
        :class="{ 'is-card-view': displayView === 'notes' }"
        :aria-busy="loading"
      >
        <article
          v-for="item in rows"
          :key="personalItemKey(item.kind, item.id)"
          :data-testid="'personal-item-' + item.kind + '-' + item.id"
          class="todo-entry"
          :class="{
            'is-completed': item.status === 'completed',
            'is-note': item.kind === 'note',
            'is-busy': busyKeys.has(personalItemKey(item.kind, item.id)),
          }"
        >
          <div
            class="todo-entry-icon"
            :data-tone="item.kind === 'note' ? item.id % 4 : undefined"
            :class="{ 'is-completed': item.status === 'completed' }"
            aria-hidden="true"
          >
            <FileTextOutlined v-if="item.kind === 'note'" />
            <CheckCircleFilled v-else-if="displayView === 'notes'" />
            <CheckCircleOutlined v-else />
          </div>
          <button
            type="button"
            class="todo-entry-open"
            :aria-label="
              '查看' + (item.kind === 'note' ? '便签 ' : 'Todo ') + item.id
            "
            :disabled="
              dialogOpen || busyKeys.has(personalItemKey(item.kind, item.id))
            "
            @click="openExisting(item)"
          >
            <span class="todo-entry-title">{{ item.displayTitle }}</span><span
              v-if="item.excerpt"
              class="todo-entry-excerpt"
              >{{ item.excerpt }}</span
            >
          </button>
          <div class="todo-entry-actions">
            <span v-if="item.kind === 'note'" class="todo-kind">便签</span>
            <button
              v-else
              type="button"
              class="todo-status"
              :class="{ 'is-completed': item.status === 'completed' }"
              :disabled="
                dialogOpen || busyKeys.has(personalItemKey(item.kind, item.id))
              "
              :aria-label="
                (item.status === 'completed' ? '标记进行中 ' : '标记已完成 ') +
                item.id
              "
              @click="toggleStatus(item)"
            >
              {{ item.status === "completed" ? "已完成" : "进行中" }}
            </button>
            <button
              type="button"
              class="todo-delete"
              :aria-label="
                '删除' + (item.kind === 'note' ? '便签 ' : 'Todo ') + item.id
              "
              title="删除"
              :disabled="
                dialogOpen || busyKeys.has(personalItemKey(item.kind, item.id))
              "
              @click="deleteEntry(item)"
            >
              <DeleteOutlined aria-hidden="true" />
            </button>
          </div>
        </article>
        <button
          v-if="displayView === 'notes' && rows.length"
          type="button"
          class="todo-create-card"
          aria-label="新建记录"
          :disabled="dialogOpen"
          @click="openCreate()"
        >
          <span class="todo-create-icon"
            ><PlusOutlined aria-hidden="true"
          /></span>
          <strong>{{
            kindFilter === "note" ? "记下一条便签" : "添加一件待办"
          }}</strong>
          <span>记录想法，或安排下一步行动</span>
          <span class="todo-create-label">立即新建</span>
        </button>
      </div>
      <p
        v-if="!loading && !rows.length && !loadError"
        class="todo-empty"
        role="status"
      >
        {{ emptyMessage }}
      </p>
      <div v-if="!loading && !loadError" class="todo-footer">
        <span role="status" aria-live="polite" aria-atomic="true"
          >共 {{ rows.length }} 条<template v-if="kindFilter !== 'note'">
            · Todo 已完成 {{ completedCount }} 条</template
          ></span
        ><span class="todo-privacy"
          ><EyeOutlined aria-hidden="true" />仅自己可见</span
        >
      </div>
    </div>

    <Teleport to="body">
      <div v-show="dialogOpen && pageActive" class="personal-item-dialog-layer">
        <section
          ref="dialogPanel"
          class="personal-item-dialog"
          role="dialog"
          aria-modal="false"
          :aria-label="dialogTitle"
          tabindex="-1"
          @keydown="dialogKey"
        >
          <header class="personal-item-dialog-header">
            <h2>{{ dialogTitle }}</h2>
            <button
              type="button"
              class="personal-item-close"
              aria-label="关闭弹窗"
              :disabled="saving"
              @click="closeDialog"
            >
              <CloseOutlined aria-hidden="true" />
            </button>
          </header>
          <div ref="dialogBody" class="personal-item-dialog-body">
            <el-skeleton v-if="detailLoading" :rows="5" animated />
            <div v-else-if="detailError" class="todo-error" role="alert">
              <span>{{ detailError }}</span><el-button
                text
                @click="reloadDetail"
                >重新加载</el-button
              >
            </div>
            <template v-else>
              <div
                v-if="dialogMode === 'create'"
                class="personal-item-kind"
                role="radiogroup"
                aria-label="记录类型"
              >
                <label :class="{ selected: kind === 'note' }"
                  ><input
                    type="radio"
                    name="personal-item-kind"
                    value="note"
                    :checked="kind === 'note'"
                    :disabled="saving"
                    @change="state.setKind('note')"
                  /><FileTextOutlined aria-hidden="true" />便签</label
                >
                <label :class="{ selected: kind === 'todo' }"
                  ><input
                    type="radio"
                    name="personal-item-kind"
                    value="todo"
                    :checked="kind === 'todo'"
                    :disabled="saving"
                    @change="state.setKind('todo')"
                  /><CheckCircleOutlined aria-hidden="true" />Todo</label
                >
              </div>
              <div v-else class="personal-item-info">
                <span class="todo-kind">{{
                  kind === "note" ? "便签" : "Todo"
                }}</span><span v-if="selected?.kind === 'todo'">{{
                  selected.status === "completed" ? "已完成" : "进行中"
                }}</span>
              </div>
              <p v-if="selected?.title" class="personal-item-legacy-title">
                {{ selected.title }}
              </p>
              <div v-if="saveError" class="todo-error" role="alert">
                {{ saveError }}
              </div>
              <div
                v-if="loadError && dialogOpen"
                class="todo-error"
                role="alert"
              >
                {{ loadError }}
              </div>
              <InlineRichTextEditor
                v-if="dialogOpen"
                :key="accountKey + ':' + editorSession + ':' + dialogMode"
                :html="editorHtml"
                :text="content"
                label="待办内容"
                placeholder="写下你的想法或待办，支持 Markdown 粘贴…"
                :readonly="dialogMode === 'view'"
                :active="pageActive"
                @update:html="updateContent"
                @open-requirement="openRequirement"
              />
              <div v-if="dialogMode !== 'view'" class="todo-editor-meta">
                <span>{{
                  saving
                    ? "正在保存…"
                    : dirty
                      ? "未保存"
                      : selected
                        ? "已保存"
                        : "Markdown 内容保存在数据库中"
                }}</span><span
                  >{{ content.length.toLocaleString() }} /
                  {{ personalItemContentMaxLength.toLocaleString() }} 字</span
                >
              </div>
            </template>
          </div>
          <footer class="personal-item-dialog-footer">
            <el-button
              v-if="selected"
              type="danger"
              plain
              :disabled="saving || busyKeys.size > 0"
              @click="deleteEntry(selected, true)"
              >删除</el-button
            >
            <div class="personal-item-dialog-footer-actions">
              <el-button
                :disabled="saving || busyKeys.size > 0"
                @click="closeDialog"
                >{{
                  dialogMode === "view" ? "关闭" : "取消"
                }}</el-button><el-button
                v-if="dialogMode === 'view'"
                type="primary"
                :disabled="!selected || detailLoading || Boolean(detailError)"
                @click="editEntry"
                >编辑</el-button
              ><el-button
                v-else
                type="primary"
                :loading="saving"
                :disabled="
                  !content.trim() ||
                  content.length > personalItemContentMaxLength ||
                  conflict ||
                  detailLoading ||
                  Boolean(detailError) ||
                  busyKeys.size > 0
                "
                @click="saveEntry"
                >保存</el-button
              >
            </div>
          </footer>
        </section>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.personal-lists-page {
  min-width: 0;
  padding: 18px 20px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
  box-shadow: var(--shadow-sm);
}
.personal-lists-page.is-card-page {
  min-height: calc(100dvh - 154px);
  box-sizing: border-box;
  padding: 24px;
  border-color: color-mix(in srgb, var(--border-brand) 35%, var(--border-base));
  background:
    radial-gradient(ellipse at 0 0, var(--bg-brand-soft), transparent 55%),
    radial-gradient(ellipse at 100% 0, var(--tone-blue-bg), transparent 42%),
    var(--bg-subtle);
  box-shadow: none;
}
.todo-toolbar,
.todo-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.todo-toolbar {
  gap: 12px;
  flex-wrap: wrap;
}
.todo-toolbar-actions {
  flex: none;
  gap: 8px;
  margin-left: auto;
}
.todo-search {
  display: flex;
  flex: 1 1 220px;
  align-items: center;
  gap: 8px;
  max-width: 520px;
  min-width: 0;
  padding: 9px 12px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  color: var(--text-secondary);
  background: var(--bg-subtle);
}
.is-card-page .todo-search {
  border-color: color-mix(in srgb, var(--border-brand) 40%, var(--bg-surface));
  background: var(--bg-surface);
  box-shadow: 0 3px 12px color-mix(in srgb, var(--tone-blue-fg) 5%, transparent);
}
.todo-search:focus-within {
  border-color: var(--brand);
  box-shadow: 0 0 0 2px var(--brand-ring);
}
.todo-search input {
  width: 100%;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text-body);
  font: inherit;
  font-size: 13px;
  line-height: 18px;
}
.todo-view-switch {
  display: flex;
  padding: 2px;
  border: 1px solid var(--border-base);
  border-radius: 9px;
  background: var(--bg-subtle);
}
.todo-view-switch button {
  display: grid;
  place-items: center;
  width: 34px;
  height: 30px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 15px;
  cursor: pointer;
}
.todo-view-switch button[aria-pressed="true"] {
  background: var(--bg-surface);
  color: var(--brand);
  box-shadow: var(--shadow-sm);
}
.todo-type-filter {
  display: flex;
  flex: none;
  gap: 3px;
  padding: 3px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: var(--bg-surface);
}
.todo-type-filter button {
  min-width: 54px;
  min-height: 30px;
  padding: 4px 12px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  line-height: 22px;
  cursor: pointer;
}
.todo-type-filter button:hover {
  background: var(--bg-hover);
  color: var(--text-title);
}
.todo-type-filter button[aria-pressed="true"] {
  background: var(--bg-brand-soft);
  color: var(--tone-blue-fg);
  font-weight: 600;
}
.is-card-page .todo-toolbar-actions :deep(.el-button) {
  min-height: 38px;
  border-radius: 10px;
}
.todo-list-area {
  margin-top: 16px;
}
.is-card-page .todo-list-area {
  margin-top: 24px;
}
.todo-entries {
  display: grid;
}
.todo-entry {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  min-width: 0;
  padding: 14px 5px;
  border-bottom: 1px solid var(--border-base);
}
.todo-entry:hover {
  background: var(--bg-hover);
}
.todo-entry-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 27px;
  height: 27px;
  border-radius: 6px;
  color: var(--brand);
  background: var(--bg-brand-soft);
  font-size: 15px;
}
.is-note .todo-entry-icon {
  color: var(--tone-amber-fg, #9b6d11);
  background: var(--tone-amber-bg, #fff5d9);
}
.todo-entry-icon.is-completed {
  color: var(--text-secondary);
  background: var(--bg-subtle);
}
.todo-entry-open {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-body);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.todo-entry-title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
  color: var(--text-title);
  font-size: 13px;
  line-height: 22px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.todo-entry-excerpt {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.todo-entry-actions {
  display: flex;
  align-items: center;
  flex: none;
  gap: 8px;
}
.todo-kind,
.todo-status {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 24px;
  box-sizing: border-box;
  padding: 2px 8px;
  border: 1px solid var(--border-base);
  border-radius: 5px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font: inherit;
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}
.todo-status {
  border-color: var(--border-brand);
  color: var(--brand);
  background: var(--bg-brand-soft);
  cursor: pointer;
}
.todo-status.is-completed {
  color: var(--text-secondary);
  border-color: var(--border-base);
  background: var(--bg-subtle);
}
.todo-delete,
.personal-item-close {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.todo-delete:hover {
  color: var(--danger-text);
  background: var(--tone-red-bg);
}
.personal-item-close:hover {
  color: var(--text-title);
  background: var(--bg-hover);
}
button:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 2px;
}
button:disabled {
  cursor: default;
  opacity: 0.55;
}
.todo-entry.is-completed .todo-entry-title {
  color: var(--text-secondary);
  text-decoration: line-through;
}
.todo-entry.is-busy {
  opacity: 0.6;
}
.todo-entries.is-card-view {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr));
  grid-auto-rows: 284px;
  gap: 20px;
}
.is-card-view .todo-entry {
  position: relative;
  display: grid;
  grid-template-rows: 52px minmax(0, 1fr) 32px;
  align-items: start;
  gap: 16px;
  box-sizing: border-box;
  padding: 20px;
  border: 1px solid
    color-mix(in srgb, var(--border-base) 65%, var(--bg-surface));
  border-radius: 16px;
  background: var(--bg-surface);
  box-shadow:
    0 3px 5px color-mix(in srgb, var(--tone-blue-fg) 6%, transparent),
    0 8px 24px color-mix(in srgb, var(--tone-blue-fg) 3%, transparent);
}
.is-card-view .todo-entry-icon {
  width: 52px;
  height: 52px;
  border-radius: 15px;
  color: var(--brand);
  background: var(--bg-brand-soft);
  font-size: 30px;
}
.is-card-view .is-note .todo-entry-icon {
  color: var(--tone-amber-fg);
  background: var(--tone-amber-bg);
}
.is-card-view .is-note .todo-entry-icon[data-tone="1"] {
  color: var(--tone-blue-fg);
  background: var(--tone-blue-bg);
}
.is-card-view .is-note .todo-entry-icon[data-tone="2"] {
  color: var(--tone-purple-fg);
  background: var(--tone-purple-bg);
}
.is-card-view .is-note .todo-entry-icon[data-tone="3"] {
  color: var(--tone-green-fg);
  background: var(--tone-green-bg);
}
.is-card-view .todo-entry:not(.is-note) {
  border-color: var(--border-brand);
  background: linear-gradient(
    145deg,
    color-mix(in srgb, var(--bg-brand-soft) 78%, var(--bg-surface)),
    var(--bg-surface) 72%
  );
}
.is-card-view .todo-entry.is-completed {
  border-color: var(--tone-green-bd);
  background: var(--bg-surface);
}
.is-card-view .todo-entry-icon.is-completed {
  color: var(--tone-green-fg);
  background: var(--tone-green-bg);
}
.is-card-view .todo-entry:hover {
  border-color: var(--border-brand);
  box-shadow:
    0 5px 10px color-mix(in srgb, var(--tone-blue-fg) 7%, transparent),
    0 14px 32px color-mix(in srgb, var(--tone-blue-fg) 7%, transparent);
}
.is-card-view .todo-entry-open {
  align-self: stretch;
  gap: 10px;
  min-height: 0;
}
.is-card-view .todo-entry-open::after {
  position: absolute;
  inset: 0;
  border-radius: 16px;
  content: "";
}
.is-card-view .todo-entry-open:focus-visible {
  outline: none;
}
.is-card-view .todo-entry-open:focus-visible::after {
  outline: 2px solid var(--brand);
  outline-offset: 3px;
}
.is-card-view .todo-entry-title {
  -webkit-line-clamp: 2;
  flex: none;
  font-size: 16px;
  font-weight: 600;
  line-height: 24px;
}
.is-card-view .todo-entry-excerpt {
  -webkit-line-clamp: 3;
  font-size: 14px;
  line-height: 23px;
}
.is-card-view .todo-entry-actions {
  position: relative;
  z-index: 1;
  align-self: end;
  justify-content: space-between;
  width: 100%;
  pointer-events: none;
}
.is-card-view .todo-entry-actions > * {
  pointer-events: auto;
}
.is-card-view .todo-kind,
.is-card-view .todo-status {
  gap: 6px;
  min-height: 28px;
  padding: 3px 10px;
  border: 0;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 500;
}
.is-card-view .todo-status {
  color: var(--tone-blue-fg);
}
.is-card-view .todo-status::before {
  width: 6px;
  height: 6px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
  content: "";
}
.is-card-view .todo-status.is-completed {
  color: var(--tone-green-fg);
  background: var(--tone-green-bg);
}
.is-card-view .todo-status.is-completed::before {
  background: currentColor;
}
.is-card-view .todo-delete {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  font-size: 16px;
}
.todo-create-card {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 24px;
  border: 1px dashed var(--border-brand);
  border-radius: 16px;
  background: color-mix(in srgb, var(--bg-brand-soft) 38%, transparent);
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.todo-create-icon {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  margin-bottom: 3px;
  border: 1px solid var(--border-brand);
  border-radius: 14px;
  background: var(--bg-surface);
  color: var(--brand);
  font-size: 25px;
}
.todo-create-card strong {
  color: var(--text-title);
  font-size: 16px;
  font-weight: 600;
}
.todo-create-label {
  margin-top: 8px;
  padding: 6px 16px;
  border: 1px solid var(--border-brand);
  border-radius: 8px;
  background: var(--bg-surface);
  color: var(--tone-blue-fg);
  font-weight: 500;
  line-height: 22px;
}
.todo-create-card:hover {
  border-color: var(--brand);
  background: var(--bg-brand-soft);
}
.todo-empty {
  margin: 0;
  padding: 60px 12px;
  color: var(--text-secondary);
  font-size: 13px;
  text-align: center;
}
.todo-footer {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-top: 15px;
  color: var(--text-secondary);
  font-size: 11px;
}
.is-card-page .todo-footer {
  margin-top: 28px;
  font-size: 12px;
}
.todo-privacy {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 6px;
}
@media (prefers-reduced-motion: no-preference) {
  .is-card-view .todo-entry,
  .todo-create-card {
    transition:
      transform 160ms ease,
      box-shadow 160ms ease,
      border-color 160ms ease,
      background-color 160ms ease;
  }
  .is-card-view .todo-entry:hover,
  .todo-create-card:hover {
    transform: translateY(-2px);
  }
}
.todo-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--tone-red-bg);
  color: var(--danger-text);
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.todo-error > span {
  flex: 1;
}
.personal-item-dialog-layer {
  position: fixed;
  inset: 0;
  z-index: 2000;
  pointer-events: none;
}
.personal-item-dialog {
  position: absolute;
  top: max(82px, 10dvh);
  left: 50%;
  display: flex;
  flex-direction: column;
  width: min(840px, calc(100vw - 32px));
  max-height: calc(100dvh - max(82px, 10dvh) - 24px);
  box-sizing: border-box;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  outline: none;
  background: var(--bg-surface);
  box-shadow: 0 18px 65px rgb(15 23 42 / 20%);
  transform: translateX(-50%);
  pointer-events: auto;
}
.personal-item-dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: none;
  gap: 16px;
  padding: 15px 20px;
  border-bottom: 1px solid var(--border-base);
}
.personal-item-dialog-header h2 {
  margin: 0;
  color: var(--text-title);
  font-size: 15px;
  font-weight: 600;
  line-height: 24px;
}
.personal-item-dialog-body {
  min-height: 160px;
  padding: 18px 20px;
  overflow: auto;
}
.personal-item-kind {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
}
.personal-item-kind label {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid var(--border-base);
  border-radius: 6px;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 20px;
  cursor: pointer;
}
.personal-item-kind label.selected {
  border-color: var(--border-brand);
  background: var(--bg-brand-soft);
  color: var(--brand);
}
.personal-item-kind input {
  margin: 0;
  accent-color: var(--brand);
}
.personal-item-info {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
  color: var(--text-secondary);
  font-size: 12px;
}
.personal-item-legacy-title {
  margin: 0 0 14px;
  color: var(--text-title);
  font-size: 15px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.todo-editor-meta {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
  color: var(--text-secondary);
  font-size: 11px;
}
.personal-item-dialog-body :deep(.rich-document) {
  min-height: 280px;
  max-height: 43dvh;
}
.personal-item-dialog-body :deep(.readonly .rich-document) {
  min-height: 180px;
  max-height: 43dvh;
}
.personal-item-dialog-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: none;
  gap: 12px;
  padding: 13px 20px;
  border-top: 1px solid var(--border-base);
}
.personal-item-dialog-footer-actions {
  display: flex;
  gap: 8px;
  margin-left: auto;
}
.personal-item-dialog-footer-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
@media (min-width: 1600px) {
  .todo-entries.is-card-view {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
@media (max-width: 640px) {
  .personal-lists-page,
  .personal-lists-page.is-card-page {
    padding: 14px;
  }
  .todo-search {
    flex-basis: 100%;
    max-width: none;
  }
  .todo-search input {
    font-size: 16px;
    line-height: 22px;
  }
  .todo-toolbar {
    gap: 10px;
  }
  .todo-type-filter {
    flex: 1;
    min-width: 0;
  }
  .todo-type-filter button {
    flex: 1;
    min-width: 0;
    min-height: 36px;
    padding: 4px 9px;
  }
  .todo-toolbar-actions {
    flex-basis: 100%;
    justify-content: space-between;
    margin-left: 0;
  }
  .todo-view-switch button {
    width: 40px;
    height: 36px;
  }
  .todo-entry {
    gap: 8px;
    flex-wrap: wrap;
  }
  .todo-entry-open {
    flex-basis: calc(100% - 35px);
  }
  .todo-entry-actions {
    flex-basis: 100%;
    justify-content: flex-end;
  }
  .todo-entries.is-card-view {
    grid-template-columns: 1fr;
    grid-auto-rows: 300px;
    gap: 14px;
  }
  .is-card-view .todo-entry {
    grid-template-rows: 52px minmax(0, 1fr) 40px;
  }
  .is-card-view .todo-delete {
    width: 40px;
    height: 40px;
  }
  .is-card-view .todo-status {
    min-height: 36px;
  }
  .todo-footer {
    flex-wrap: wrap;
    row-gap: 8px;
  }
  .personal-item-dialog {
    top: 112px;
    max-height: calc(100dvh - 124px);
  }
  .personal-item-dialog-header,
  .personal-item-dialog-footer {
    padding: 12px 14px;
  }
  .personal-item-dialog-body {
    padding: 14px;
  }
  .personal-item-dialog-body :deep(.rich-document) {
    min-height: 220px;
    max-height: 40dvh;
  }
}
</style>
