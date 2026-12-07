import { computed, reactive, ref } from "vue";
import {
  personalItemContentMaxLength,
  type PersonalItem,
  type PersonalItemSummary,
} from "@superpm/shared";
import { personalItemApi } from "../../api/personal-items";
import { errorMessage } from "../../api/client";
type Kind = PersonalItem["kind"];
type Status = NonNullable<PersonalItem["status"]>;
export const personalItemKey = (kind: Kind, id: number) => `${kind}:${id}`;

export function usePersonalItems(
  options: { api?: typeof personalItemApi } = {},
) {
  const api = options.api ?? personalItemApi;
  const items = ref<PersonalItemSummary[]>([]),
    query = ref("");
  const loading = ref(false),
    loadError = ref("");
  const selectedId = ref<number | null>(null),
    kind = ref<Kind>("todo"),
    selected = ref<PersonalItem | null>(null);
  const content = ref(""),
    savedContent = ref("");
  const detailLoading = ref(false),
    detailError = ref("");
  const saving = ref(false),
    saveError = ref(""),
    conflict = ref(false);
  const busyKeys = reactive(new Set<string>()),
    deletedKeys = new Set<string>();
  const dirty = computed(() => content.value !== savedContent.value);
  let epoch = 0,
    listSequence = 0,
    editorSequence = 0;
  let savePromise: Promise<boolean> | null = null;
  const writes = new Set<Promise<boolean>>();
  const currentKey = () =>
    selectedId.value === null
      ? null
      : personalItemKey(kind.value, selectedId.value);

  function upsert(value: PersonalItem) {
    const key = personalItemKey(value.kind, value.id);
    if (deletedKeys.has(key)) return;
    const reload = loading.value;
    ++listSequence;
    loading.value = false;
    const { content: body, ...fields } = value;
    const summary = { ...fields, preview: body.slice(0, 500) };
    const rest = items.value.filter(
      (item) => personalItemKey(item.kind, item.id) !== key,
    );
    items.value =
      !query.value ||
      (value.title + "\n" + body)
        .toLocaleLowerCase()
        .includes(query.value.toLocaleLowerCase())
        ? [summary, ...rest]
        : rest;
    items.value.sort(
      (a, b) =>
        b.updatedAt.localeCompare(a.updatedAt) ||
        b.id - a.id ||
        a.kind.localeCompare(b.kind),
    );
    if (reload) void loadEntries();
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
      items.value = result.filter(
        (item) => !deletedKeys.has(personalItemKey(item.kind, item.id)),
      );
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
  function newEntry(value: Kind = "todo") {
    closeEntry();
    kind.value = value;
  }
  function setKind(value: Kind) {
    if (selectedId.value === null && !saving.value) kind.value = value;
  }
  async function openEntry(value: Kind, id: number) {
    closeEntry();
    kind.value = value;
    selectedId.value = id;
    const account = epoch,
      sequence = editorSequence;
    detailLoading.value = true;
    try {
      const result = await api.get(value, id);
      if (
        account !== epoch ||
        sequence !== editorSequence ||
        deletedKeys.has(personalItemKey(value, id))
      )
        return false;
      if (
        (items.value.find((item) => item.kind === value && item.id === id)
          ?.version ?? 0) > result.version
      ) {
        detailError.value = "这条记录已更新，请重新加载。";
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
    content.value = value;
    if (value.length > personalItemContentMaxLength) {
      saveError.value = "内容最多100000字，请缩短后保存。";
      return false;
    }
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
    if (content.value.length > personalItemContentMaxLength) {
      saveError.value = "内容最多100000字，请缩短后保存。";
      return Promise.resolve(false);
    }
    if (!dirty.value) return Promise.resolve(true);
    if (
      !content.value.trim() ||
      detailLoading.value ||
      (selectedId.value !== null && !selected.value)
    ) {
      saveError.value = !content.value.trim()
        ? "请输入内容。"
        : "请先成功加载完整内容。";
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
          if (content.value.length > personalItemContentMaxLength) {
            saveError.value = "内容最多100000字，请缩短后保存。";
            return false;
          }
          const submitted = content.value;
          const result = selected.value
            ? await api.update(selected.value.kind, selected.value.id, {
                content: submitted,
                expectedVersion: selected.value.version,
              })
            : await api.create({ kind: kind.value, content: submitted });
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
            ? "这条记录已在其他窗口更新。当前输入已保留，请复制所需内容后关闭并重新打开。"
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
  function setStatus(
    value: Kind,
    id: number,
    status: Status,
  ): Promise<boolean> {
    const key = personalItemKey(value, id),
      item = items.value.find((item) => item.kind === value && item.id === id);
    if (!item || value !== "todo" || busyKeys.has(key))
      return Promise.resolve(false);
    const account = epoch;
    busyKeys.add(key);
    loadError.value = "";
    const promise = (async () => {
      try {
        const result = await api.update(value, id, {
          status,
          expectedVersion: item.version,
        });
        if (account !== epoch) return false;
        upsert(result);
        if (
          currentKey() === key &&
          selected.value &&
          !dirty.value &&
          !saving.value
        )
          selected.value = result;
        return true;
      } catch (error) {
        if (account === epoch) loadError.value = errorMessage(error);
        return false;
      } finally {
        if (account === epoch) busyKeys.delete(key);
      }
    })();
    writes.add(promise);
    void promise.finally(() => writes.delete(promise));
    return promise;
  }
  function removeEntry(value: Kind, id: number): Promise<boolean> {
    const key = personalItemKey(value, id);
    if (busyKeys.has(key) || (currentKey() === key && saving.value))
      return Promise.resolve(false);
    const account = epoch;
    busyKeys.add(key);
    loadError.value = "";
    const promise = (async () => {
      try {
        await api.remove(value, id);
        if (account !== epoch) return false;
        deletedKeys.add(key);
        const reload = loading.value;
        ++listSequence;
        loading.value = false;
        items.value = items.value.filter(
          (item) => personalItemKey(item.kind, item.id) !== key,
        );
        if (currentKey() === key) closeEntry();
        if (reload) void loadEntries();
        return true;
      } catch (error) {
        if (account === epoch) loadError.value = errorMessage(error);
        return false;
      } finally {
        if (account === epoch) busyKeys.delete(key);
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
    busyKeys.clear();
    deletedKeys.clear();
    items.value = [];
    query.value = loadError.value = "";
    loading.value = false;
    kind.value = "todo";
  }
  return {
    items,
    query,
    loading,
    loadError,
    selectedId,
    kind,
    selected,
    content,
    dirty,
    detailLoading,
    detailError,
    saving,
    saveError,
    conflict,
    busyKeys,
    loadEntries,
    openEntry,
    newEntry,
    setKind,
    closeEntry,
    setContent,
    flush,
    setStatus,
    removeEntry,
    reset,
  };
}
