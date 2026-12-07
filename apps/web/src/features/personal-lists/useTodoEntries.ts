import { computed, reactive, ref } from "vue";
import {
  todoContentMaxLength,
  type TodoEntry,
  type TodoEntrySummary,
} from "@superpm/shared";
import { todoApi } from "../../api/todos";
import { errorMessage } from "../../api/client";

export function personalListsQueryNeedsFlush(
  from: Record<string, unknown>,
  to: Record<string, unknown>,
) {
  const notes = (query: Record<string, unknown>) =>
    query.view === "notes" || query.create === "1";
  return notes(from) !== notes(to) || to.create === "1";
}

export function useTodoEntries(options: { api?: typeof todoApi } = {}) {
  const api = options.api ?? todoApi;
  const items = ref<TodoEntrySummary[]>([]),
    query = ref("");
  const loading = ref(false),
    loadError = ref("");
  const selectedId = ref<number | null>(null),
    selected = ref<TodoEntry | null>(null);
  const content = ref(""),
    savedContent = ref("");
  const detailLoading = ref(false),
    detailError = ref("");
  const saving = ref(false),
    saveError = ref(""),
    conflict = ref(false);
  const busyIds = reactive(new Set<number>());
  const dirty = computed(() => content.value !== savedContent.value);
  let epoch = 0,
    listSequence = 0,
    editorSequence = 0;
  let savePromise: Promise<boolean> | null = null;
  const writes = new Set<Promise<boolean>>();

  function upsert(value: TodoEntry) {
    const reloadPendingList = loading.value;
    ++listSequence;
    loading.value = false;
    const { content: body, ...fields } = value;
    const summary = { ...fields, preview: body.slice(0, 500) };
    const rest = items.value.filter((item) => item.id !== value.id);
    items.value =
      !query.value ||
      body.toLocaleLowerCase().includes(query.value.toLocaleLowerCase())
        ? [summary, ...rest]
        : rest;
    items.value.sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id,
    );
    if (reloadPendingList) void loadEntries();
  }
  async function loadEntries(value = query.value) {
    query.value = value.trim();
    const account = epoch,
      sequence = ++listSequence;
    loading.value = true;
    loadError.value = "";
    try {
      const result = await api.list(query.value ? { q: query.value } : {});
      if (account !== epoch || sequence !== listSequence) return false;
      items.value = result;
      return true;
    } catch (error) {
      if (account === epoch && sequence === listSequence)
        loadError.value = errorMessage(error);
      return false;
    } finally {
      if (account === epoch && sequence === listSequence) loading.value = false;
    }
  }
  function closeEntry() {
    editorSequence++;
    savePromise = null;
    selectedId.value = null;
    selected.value = null;
    content.value = savedContent.value = "";
    detailLoading.value = saving.value = conflict.value = false;
    detailError.value = saveError.value = "";
  }
  function newEntry() {
    closeEntry();
  }
  async function openEntry(id: number) {
    closeEntry();
    selectedId.value = id;
    const account = epoch,
      sequence = editorSequence;
    detailLoading.value = true;
    try {
      const result = await api.get(id);
      if (account !== epoch || sequence !== editorSequence) return false;
      if (
        (items.value.find((item) => item.id === id)?.version ?? 0) >
        result.version
      ) {
        detailError.value = "这条待办已更新，请重新加载。";
        return false;
      }
      selected.value = result;
      content.value = savedContent.value = result.content;
      upsert(result);
      return true;
    } catch (error) {
      if (account === epoch && sequence === editorSequence)
        detailError.value = errorMessage(error);
      return false;
    } finally {
      if (account === epoch && sequence === editorSequence)
        detailLoading.value = false;
    }
  }
  function setContent(value: string) {
    if (value.length > todoContentMaxLength) {
      saveError.value = "待办内容最多100000字，请缩短后保存。";
      return false;
    }
    content.value = value;
    if (!conflict.value) saveError.value = "";
    return true;
  }
  function flush(): Promise<boolean> {
    if (writes.size)
      return Promise.all([...writes]).then((results) =>
        results.every(Boolean) ? flush() : false,
      );
    if (savePromise) return savePromise;
    if (conflict.value) return Promise.resolve(false);
    if (!dirty.value) return Promise.resolve(true);
    if (
      !content.value.trim() ||
      detailLoading.value ||
      (selectedId.value !== null && !selected.value)
    ) {
      saveError.value = !content.value.trim()
        ? "请输入待办内容。"
        : "请先成功加载完整待办内容。";
      return Promise.resolve(false);
    }
    const account = epoch,
      sequence = editorSequence;
    const promise = (async () => {
      saving.value = true;
      saveError.value = "";
      try {
        while (
          dirty.value &&
          account === epoch &&
          sequence === editorSequence
        ) {
          const submitted = content.value;
          const result = selected.value
            ? await api.update(selected.value.id, {
                content: submitted,
                expectedVersion: selected.value.version,
              })
            : await api.create({ content: submitted });
          if (account !== epoch || sequence !== editorSequence) return false;
          selected.value = result;
          selectedId.value = result.id;
          savedContent.value = submitted;
          upsert(result);
        }
        return account === epoch && sequence === editorSequence;
      } catch (error) {
        if (account === epoch && sequence === editorSequence) {
          conflict.value = Boolean(
            error &&
            typeof error === "object" &&
            "status" in error &&
            error.status === 409,
          );
          saveError.value = conflict.value
            ? "这条待办已在其他窗口更新。当前输入已保留，请复制所需内容后关闭并重新打开。"
            : errorMessage(error);
        }
        return false;
      } finally {
        if (account === epoch && sequence === editorSequence)
          saving.value = false;
      }
    })();
    savePromise = promise;
    void promise.finally(() => {
      if (savePromise === promise) savePromise = null;
    });
    return promise;
  }
  function setCompleted(id: number, isCompleted: boolean): Promise<boolean> {
    const item = items.value.find((value) => value.id === id);
    if (!item || busyIds.has(id)) return Promise.resolve(false);
    const account = epoch;
    busyIds.add(id);
    loadError.value = "";
    const promise = (async () => {
      try {
        const result = await api.update(id, {
          isCompleted,
          expectedVersion: item.version,
        });
        if (account !== epoch) return false;
        upsert(result);
        return true;
      } catch (error) {
        if (account === epoch) loadError.value = errorMessage(error);
        return false;
      } finally {
        if (account === epoch) busyIds.delete(id);
      }
    })();
    writes.add(promise);
    void promise.finally(() => writes.delete(promise));
    return promise;
  }
  function reset() {
    epoch++;
    listSequence++;
    closeEntry();
    writes.clear();
    busyIds.clear();
    items.value = [];
    query.value = loadError.value = "";
    loading.value = false;
  }
  return {
    items,
    query,
    loading,
    loadError,
    selectedId,
    selected,
    content,
    dirty,
    detailLoading,
    detailError,
    saving,
    saveError,
    conflict,
    busyIds,
    loadEntries,
    openEntry,
    newEntry,
    closeEntry,
    setContent,
    flush,
    setCompleted,
    reset,
  };
}
