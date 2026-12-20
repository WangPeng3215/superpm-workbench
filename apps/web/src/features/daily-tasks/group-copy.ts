import { reactive } from "vue";
import type { DailyTaskSummaryGroup, DailyTaskSummaryGroupName } from "@superpm/shared";

export interface CopyIdentity { id: number; isAdmin: boolean }
type FeedbackKind = "success" | "error" | "info";
interface CopyOptions {
  date: () => string;
  identity: () => CopyIdentity | null;
  canCopy: () => boolean;
  fetchMe: () => Promise<CopyIdentity>;
  fetchGroup: (date: string, group: DailyTaskSummaryGroupName, signal: AbortSignal) => Promise<DailyTaskSummaryGroup>;
  write: (text: string, current: () => boolean, beforeFallback: () => Promise<boolean>) => Promise<void>;
  feedback: (message: string, kind: FeedbackKind) => void;
  onUnauthorized: () => void;
  onIdentityMismatch: () => void;
}
const TIMEOUT_MS = 15_000;
const groupName = (group: DailyTaskSummaryGroupName) => group === "completed" ? "已完成" : "未完成";
const sameIdentity = (a: CopyIdentity | null, b: CopyIdentity | null) => Boolean(a && b && a.id === b.id && a.isAdmin === b.isAdmin);
class CopyTimeout extends Error {}
class CopyCancelled extends Error {}
class CopyIdentityChanged extends Error {}

export function createDailyDayRequestGuard(loading: { value: boolean }) {
  let sequence = 0;
  return {
    begin(background: boolean) {
      const token = ++sequence;
      // A mutation refresh can supersede a pending date load and must finish its loading state.
      const blocking = !background || loading.value;
      if (blocking) loading.value = true;
      const current = () => token === sequence;
      return { current, blocking, finish() { if (current() && blocking) loading.value = false; } };
    },
    invalidate() { sequence++; loading.value = false; },
  };
}

/** All generated text belongs to one date, actor and operation generation. */
export function createDailyGroupCopy(options: CopyOptions) {
  const state = reactive({ ready: false, phase: "idle" as "idle" | "generating" | "writing", message: "", messageKind: "info" as FeedbackKind });
  let active = true;
  let disposed = false;
  let epoch = 0;
  let verified: CopyIdentity | null = null;
  let abort: AbortController | null = null;
  let cancelPending: (() => void) | null = null;
  let writeSequence = 0;
  let writing: number | null = null;
  let writeSettled = Promise.resolve();
  let resolveWriteSettled: (() => void) | null = null;

  function feedback(message: string, kind: FeedbackKind) {
    state.message = message; state.messageKind = kind; options.feedback(message, kind);
  }
  function invalidate(resetIdentity = false) {
    epoch++; abort?.abort(); abort = null; cancelPending?.(); cancelPending = null;
    state.message = "";
    if (writing === null) state.phase = "idle";
    if (resetIdentity) { state.ready = false; verified = null; }
  }
  function identityChanged() {
    invalidate(true);
    feedback("登录身份已变化，请重新加载每日任务", "error");
    options.onIdentityMismatch();
  }
  function unauthorized() {
    invalidate(true); options.onUnauthorized();
  }
  function bounded<T>(work: Promise<T>, controller: AbortController): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const finish = (settle: () => void) => {
        if (done) return; done = true; clearTimeout(timer);
        if (cancelPending === cancel) cancelPending = null; settle();
      };
      const cancel = () => finish(() => reject(new CopyCancelled()));
      const timer = setTimeout(() => { controller.abort(); finish(() => reject(new CopyTimeout())); }, TIMEOUT_MS);
      cancelPending = cancel;
      work.then((value) => finish(() => resolve(value)), (error) => finish(() => reject(error)));
    });
  }
  async function activate() {
    if (disposed) return false;
    active = true; invalidate(true); const token = epoch;
    const captured = options.identity();
    if (!captured) { unauthorized(); return false; }
    const controller = new AbortController(); abort = controller;
    try {
      const identity = await bounded(options.fetchMe(), controller);
      if (token !== epoch || !active || disposed) return false;
      if (!sameIdentity(captured, identity) || !sameIdentity(options.identity(), identity)) { identityChanged(); return false; }
      verified = { ...identity }; state.ready = true; return true;
    } catch (error) {
      if (token !== epoch || !active || disposed || error instanceof CopyCancelled) return false;
      if ((error as { status?: number })?.status === 401) unauthorized();
      else feedback(error instanceof CopyTimeout ? "身份校验超时，请重新加载" : "身份校验失败，请重新加载", "error");
      return false;
    } finally { if (token === epoch) abort = null; }
  }
  async function copy(group: DailyTaskSummaryGroupName | null, fullText?: string) {
    if (disposed || !active || !state.ready || state.phase !== "idle" || !options.canCopy()) return;
    const identity = options.identity();
    if (!sameIdentity(identity, verified)) { identityChanged(); return; }
    const captured = { ...identity! };
    const date = options.date(); const token = ++epoch; const controller = new AbortController(); abort = controller;
    state.phase = "generating"; state.message = "";
    let localWrite: number | null = null;
    let stage: "generating" | "writing" = "generating";
    const contextCurrent = () => active && !disposed && token === epoch && options.date() === date && options.canCopy();
    const current = () => contextCurrent() && sameIdentity(options.identity(), captured);
    const checkIdentity = async () => {
      if (!contextCurrent()) throw new CopyCancelled();
      if (!sameIdentity(options.identity(), captured)) throw new CopyIdentityChanged();
      const actual = await options.fetchMe();
      if (!contextCurrent()) throw new CopyCancelled();
      if (!sameIdentity(actual, captured) || !sameIdentity(options.identity(), captured)) throw new CopyIdentityChanged();
    };
    try {
      const generated = await bounded((async () => {
        let text = fullText ?? ""; let empty = !text;
        if (group) {
          const result = await options.fetchGroup(date, group, controller.signal);
          if (!contextCurrent()) throw new CopyCancelled();
          if (!sameIdentity(options.identity(), captured) || result.actorUserId !== captured.id) throw new CopyIdentityChanged();
          if (result.date !== date || result.group !== group || !Number.isInteger(result.taskCount) || result.taskCount < 0 || typeof result.text !== "string" || (result.taskCount === 0) !== (result.text.length === 0)) throw new Error("invalid summary context");
          text = result.text; empty = result.taskCount === 0;
        }
        await checkIdentity();
        return { text, empty };
      })(), controller);
      if (!current()) { if (contextCurrent()) identityChanged(); return; }
      if (generated.empty) { if (group) feedback(`${date} 暂无${groupName(group)}任务`, "info"); return; }
      stage = "writing"; state.phase = "writing";
      localWrite = ++writeSequence; writing = localWrite;
      writeSettled = new Promise<void>((resolve) => { resolveWriteSettled = resolve; });
      await options.write(generated.text, current, async () => {
        if (!current()) return false;
        const fallbackController = new AbortController();
        await bounded(checkIdentity(), fallbackController);
        return current();
      });
      if (current()) feedback(group ? `已复制 ${date} ${groupName(group)}` : "工作小结已复制", "success");
    } catch (error) {
      if (!contextCurrent() || error instanceof CopyCancelled) return;
      if (error instanceof CopyIdentityChanged || !sameIdentity(options.identity(), captured)) identityChanged();
      else if ((error as { status?: number })?.status === 401) unauthorized();
      else if (stage === "writing") feedback("复制失败，请重试", "error");
      else feedback(group ? `${date} ${groupName(group)}${error instanceof CopyTimeout ? "生成超时，请重试" : "生成失败，请重试"}` : "工作小结生成失败，请重试", "error");
    } finally {
      if (localWrite !== null && writing === localWrite) {
        writing = null; state.phase = "idle"; resolveWriteSettled?.(); resolveWriteSettled = null;
      }
      else if (token === epoch && writing === null) state.phase = "idle";
      if (token === epoch) abort = null;
    }
  }
  return {
    state, activate, invalidate,
    whenWritable: () => writeSettled,
    deactivate() { active = false; invalidate(true); },
    dispose() { disposed = true; active = false; invalidate(true); },
    copyGroup: (group: DailyTaskSummaryGroupName) => copy(group),
    copyFullText: (text: string) => copy(null, text),
  };
}

export function createDailyCopyFocusScope() {
  const pending = new Set<(allowed: boolean) => void>();
  return {
    capture(origin: HTMLElement | null, ownerDocument: Document = document) {
      const restore = createDailyCopyFocusRestore(origin, ownerDocument);
      const finish = (allowed: boolean) => { pending.delete(finish); restore(allowed); };
      pending.add(finish);
      return finish;
    },
    clear() { for (const finish of pending) finish(false); },
  };
}

export function createDailyCopyFocusRestore(origin: HTMLElement | null, ownerDocument: Document = document) {
  let userMoved = false;
  let finished = false;
  const insideOrigin = (target: EventTarget | null) => target === origin || Boolean(origin && target && origin.contains(target as Node));
  const onFocus = (event: Event) => {
    const temporary = (event.target as Element | null)?.getAttribute?.("data-daily-copy-temporary") === "true";
    if (!insideOrigin(event.target) && !temporary && event.target !== ownerDocument.body) userMoved = true;
  };
  const onPointer = (event: Event) => { if (!insideOrigin(event.target)) userMoved = true; };
  const onKey = (event: Event) => { if ((event as KeyboardEvent).key === "Tab") userMoved = true; };
  ownerDocument.addEventListener("focusin", onFocus, true);
  ownerDocument.addEventListener("pointerdown", onPointer, true);
  ownerDocument.addEventListener("keydown", onKey, true);
  return (allowed: boolean) => {
    if (finished) return;
    finished = true;
    ownerDocument.removeEventListener("focusin", onFocus, true);
    ownerDocument.removeEventListener("pointerdown", onPointer, true);
    ownerDocument.removeEventListener("keydown", onKey, true);
    if (allowed && !userMoved && ownerDocument.activeElement === ownerDocument.body && origin?.isConnected && !origin.matches?.(":disabled")) {
      origin.focus({ preventScroll: true });
    }
  };
}

interface ClipboardEnvironment {
  clipboard?: { writeText(text: string): Promise<void> };
  fallback?: (text: string) => boolean;
}
/** Never begin fallback after a native write settles in an expired context. */
export async function writeDailyTaskClipboard(
  text: string, current: () => boolean, beforeFallback: () => Promise<boolean>,
  environment: ClipboardEnvironment = { clipboard: globalThis.navigator?.clipboard },
): Promise<void> {
  if (!current()) return;
  if (environment.clipboard?.writeText) {
    try { await environment.clipboard.writeText(text); return; } catch { if (!current()) return; }
  }
  if (!current() || !await beforeFallback() || !current()) return;
  if (!(environment.fallback ?? fallbackClipboard)(text)) throw new Error("copy failed");
}

function fallbackClipboard(text: string) {
  const previousFocus = document.activeElement;
  const selection = window.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
  const area = document.createElement("textarea");
  area.setAttribute("data-daily-copy-temporary", "true");
  area.value = text; area.setAttribute("readonly", ""); area.setAttribute("aria-label", "复制工作小结");
  area.style.position = "fixed"; area.style.opacity = "0"; area.style.pointerEvents = "none";
  try { document.body.appendChild(area); area.focus({ preventScroll: true }); area.select(); return document.execCommand("copy"); }
  finally {
    const shouldRestore = document.activeElement === area; area.remove();
    if (shouldRestore && previousFocus instanceof HTMLElement && previousFocus.isConnected) {
      previousFocus.focus({ preventScroll: true });
      if (selection && ranges.length) { selection.removeAllRanges(); for (const range of ranges) selection.addRange(range); }
    }
  }
}
