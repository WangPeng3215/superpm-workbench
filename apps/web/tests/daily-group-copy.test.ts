import { afterEach, describe, expect, it, vi } from "vitest";
import { createDailyCopyFocusRestore, createDailyCopyFocusScope, createDailyDayRequestGuard, createDailyGroupCopy, writeDailyTaskClipboard } from "../src/features/daily-tasks/group-copy";

const actor = { id: 7, isAdmin: false };
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
function harness() {
  let date = "2026-12-11";
  let identity: typeof actor | null = { ...actor };
  const writes: string[] = [];
  const feedback: string[] = [];
  const group = { date, group: "completed" as const, actorUserId: 7, taskCount: 1, text: "2026-12-11 已完成\n1. 任务（1h）" };
  const fetchGroup = vi.fn(async () => ({ ...group }));
  const fetchMe = vi.fn(async () => ({ ...actor }));
  const write = vi.fn(async (text: string, current: () => boolean, beforeFallback: () => Promise<boolean>) => { if (current() && await beforeFallback()) writes.push(text); });
  const unauthorized = vi.fn();
  const mismatch = vi.fn();
  const copy = createDailyGroupCopy({
    date: () => date, identity: () => identity, canCopy: () => true,
    fetchGroup, fetchMe, write, feedback: (text: string) => feedback.push(text),
    onUnauthorized: unauthorized, onIdentityMismatch: mismatch,
  });
  return { copy, writes, feedback, fetchGroup, fetchMe, write, unauthorized, mismatch, group, setDate: (v: string) => { date = v; }, setIdentity: (v: typeof actor | null) => { identity = v; } };
}
afterEach(() => vi.useRealTimers());

describe("每日分组复制上下文", () => {
  it("进入页面会向服务端核验身份，完成前不能复制", async () => {
    const h = harness();
    const gate = deferred<typeof actor>();
    h.fetchMe.mockReturnValueOnce(gate.promise);
    const activating = h.copy.activate();
    await h.copy.copyGroup("completed");
    expect(h.fetchMe).toHaveBeenCalledOnce();
    expect(h.fetchGroup).not.toHaveBeenCalled();
    expect(h.copy.state.ready).toBe(false);
    gate.resolve(actor); await activating;
    expect(h.copy.state.ready).toBe(true);
  });
  it("新分组服务独立生成并在写入前重新核验会话", async () => {
    const h = harness(); await h.copy.activate();
    await h.copy.copyGroup("completed");
    expect(h.fetchGroup).toHaveBeenCalledWith("2026-12-11", "completed", expect.any(AbortSignal));
    expect(h.fetchMe.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(h.writes).toEqual([h.group.text]);
    expect(h.feedback.at(-1)).toBe("已复制 2026-12-11 已完成");
  });
  it("空组不进入剪贴板且清楚提示日期与组别", async () => {
    const h = harness(); await h.copy.activate();
    h.fetchGroup.mockResolvedValueOnce({ ...h.group, taskCount: 0, text: "" });
    await h.copy.copyGroup("completed");
    expect(h.write).not.toHaveBeenCalled();
    expect(h.feedback.at(-1)).toBe("2026-12-11 暂无已完成任务");
  });
  it("切日意图立即丢弃生成中的旧日文本", async () => {
    const h = harness(); await h.copy.activate();
    const gate = deferred<typeof h.group>(); h.fetchGroup.mockReturnValueOnce(gate.promise);
    const copying = h.copy.copyGroup("completed");
    expect(h.fetchGroup).toHaveBeenCalledOnce();
    h.copy.invalidate(); h.setDate("2026-12-12");
    gate.resolve(h.group); await copying;
    expect(h.writes).toEqual([]);
    expect(h.copy.state.phase).toBe("idle");
  });
  it("旧请求finally不能解除新请求的生成状态", async () => {
    const h = harness(); await h.copy.activate();
    const a = deferred<typeof h.group>(); const b = deferred<typeof h.group>();
    h.fetchGroup.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const old = h.copy.copyGroup("completed"); h.copy.invalidate();
    const next = h.copy.copyGroup("completed");
    a.resolve(h.group); await old; expect(h.copy.state.phase).toBe("generating");
    b.resolve(h.group); await next; expect(h.writes).toHaveLength(1);
  });
  it("生成中不允许其他分组或全文并发复制", async () => {
    const h = harness(); await h.copy.activate();
    const gate = deferred<typeof h.group>(); h.fetchGroup.mockReturnValueOnce(gate.promise);
    const first = h.copy.copyGroup("completed");
    await h.copy.copyGroup("incomplete"); await h.copy.copyFullText("旧全文");
    expect(h.fetchGroup).toHaveBeenCalledOnce(); expect(h.write).not.toHaveBeenCalled();
    gate.resolve(h.group); await first;
  });
  it("写入Promise结束前保持全局复制写入锁且不提前报成功", async () => {
    const h = harness(); await h.copy.activate();
    const gate = deferred<void>(); h.write.mockReturnValueOnce(gate.promise);
    const copying = h.copy.copyGroup("completed"); await flush();
    expect(h.copy.state.phase).toBe("writing"); expect(h.feedback.some((x) => x.startsWith("已复制"))).toBe(false);
    await h.copy.copyFullText("全文"); expect(h.write).toHaveBeenCalledOnce();
    gate.resolve(); await copying; expect(h.copy.state.phase).toBe("idle");
    expect(h.feedback.at(-1)).toBe("已复制 2026-12-11 已完成");
  });
  it.each(["resolve", "reject"] as const)("原生写入中失活，迟到%s无反馈且结束前不解除锁", async (outcome) => {
    const h = harness(); await h.copy.activate(); const gate = deferred<void>();
    h.write.mockReturnValueOnce(gate.promise); const copying = h.copy.copyGroup("completed"); await flush();
    h.copy.deactivate(); const count = h.feedback.length; expect(h.copy.state.phase).toBe("writing");
    if (outcome === "resolve") gate.resolve(); else gate.reject(new Error("denied"));
    await copying; expect(h.feedback).toHaveLength(count); expect(h.copy.state.ready).toBe(false);
  });
  it("生成与写前会话核验共享15秒上限并忽略迟到响应", async () => {
    vi.useFakeTimers(); const h = harness(); await h.copy.activate();
    const gate = deferred<typeof actor>(); h.fetchMe.mockReturnValueOnce(gate.promise);
    const copying = h.copy.copyGroup("completed"); await flush();
    await vi.advanceTimersByTimeAsync(15_000); await copying;
    expect(h.copy.state.phase).toBe("idle"); expect(h.feedback.at(-1)).toContain("生成超时");
    gate.resolve(actor); await flush(); expect(h.writes).toEqual([]);
  });
  it("失败后可使用当前上下文重新生成", async () => {
    const h = harness(); await h.copy.activate(); h.fetchGroup.mockRejectedValueOnce(new Error("secret"));
    await h.copy.copyGroup("completed"); expect(h.feedback.at(-1)).toBe("2026-12-11 已完成生成失败，请重试");
    await h.copy.copyGroup("completed"); expect(h.writes).toEqual([h.group.text]);
  });
  it("缓存身份或管理员权限变化时丢弃在途结果", async () => {
    const h = harness(); await h.copy.activate(); const gate = deferred<typeof h.group>();
    h.fetchGroup.mockReturnValueOnce(gate.promise); const copying = h.copy.copyGroup("completed");
    h.setIdentity({ id: actor.id, isAdmin: true }); gate.resolve(h.group); await copying;
    expect(h.writes).toEqual([]); expect(h.copy.state.ready).toBe(false); expect(h.mismatch).toHaveBeenCalled();
  });
  it("跨标签Cookie改变由真实fetchMe检测，不能只依赖缓存", async () => {
    const h = harness(); await h.copy.activate(); h.fetchMe.mockResolvedValueOnce({ id: 8, isAdmin: false });
    await h.copy.copyGroup("completed"); expect(h.writes).toEqual([]); expect(h.mismatch).toHaveBeenCalled(); expect(h.copy.state.ready).toBe(false);
  });
  it("actor不匹配时清除内容并要求重载", async () => {
    const h = harness(); await h.copy.activate(); h.fetchGroup.mockResolvedValueOnce({ ...h.group, actorUserId: 8 });
    await h.copy.copyGroup("completed"); expect(h.write).not.toHaveBeenCalled(); expect(h.mismatch).toHaveBeenCalled();
  });
  it.each([{ date: "2026-12-12" }, { group: "incomplete" as const }])("拒绝与捕获日期/组别不一致的响应 %j", async (patch) => {
    const h = harness(); await h.copy.activate(); h.fetchGroup.mockResolvedValueOnce({ ...h.group, ...patch });
    await h.copy.copyGroup("completed"); expect(h.write).not.toHaveBeenCalled(); expect(h.feedback.at(-1)).toContain("生成失败");
  });
  it("写前401清除上下文并进入登录流程", async () => {
    const h = harness(); await h.copy.activate(); h.fetchMe.mockRejectedValueOnce({ status: 401 });
    await h.copy.copyGroup("completed"); expect(h.writes).toEqual([]); expect(h.unauthorized).toHaveBeenCalledOnce(); expect(h.copy.state.ready).toBe(false);
  });
  it("返回页面必须重新验证且失活期间的旧响应无效", async () => {
    const h = harness(); await h.copy.activate(); const gate = deferred<typeof h.group>(); h.fetchGroup.mockReturnValueOnce(gate.promise);
    const copying = h.copy.copyGroup("completed"); h.copy.deactivate(); await h.copy.activate(); gate.resolve(h.group); await copying;
    expect(h.writes).toEqual([]); expect(h.fetchMe).toHaveBeenCalledTimes(2);
  });
  it("原生写入未结束时重新激活要等待写锁结束再恢复日期加载", async () => {
    const h = harness(); await h.copy.activate();
    const gate = deferred<void>(); h.write.mockReturnValueOnce(gate.promise);
    const copying = h.copy.copyGroup("completed"); await flush(); h.copy.deactivate();
    let loading = false; let loaded = false; let resumed = false;
    const reactivating = (async () => {
      loading = true;
      if (!await h.copy.activate()) return;
      await h.copy.whenWritable();
      if (h.copy.state.phase === "writing") return;
      loaded = true; loading = false;
    })().finally(() => { resumed = true; });
    await flush();
    expect(h.copy.state.phase).toBe("writing"); expect(h.copy.state.ready).toBe(true);
    expect(resumed).toBe(false); expect(loaded).toBe(false);
    gate.resolve(); await copying; await reactivating;
    expect(loaded).toBe(true); expect(loading).toBe(false); expect(h.fetchMe).toHaveBeenCalledTimes(3);
    expect(h.feedback.some((message) => message.startsWith("已复制"))).toBe(false);
  });
  it("缓存用户ID从A切到B时拒绝A的在途结果", async () => {
    const h = harness(); await h.copy.activate(); const gate = deferred<typeof h.group>();
    h.fetchGroup.mockReturnValueOnce(gate.promise); const copying = h.copy.copyGroup("completed");
    h.setIdentity({ id: 8, isAdmin: false }); gate.resolve(h.group); await copying;
    expect(h.writes).toEqual([]); expect(h.copy.state.ready).toBe(false); expect(h.mismatch).toHaveBeenCalledOnce();
  });
  it("旧全文保留原文本并复用写入锁及身份检查", async () => {
    const h = harness(); await h.copy.activate(); await h.copy.copyFullText("原全文 0.0 小时");
    expect(h.writes).toEqual(["原全文 0.0 小时"]); expect(h.feedback.at(-1)).toBe("工作小结已复制");
  });
});

describe("复制触发控件焦点", () => {
  function focusHarness() {
    const listeners = new Map<string, EventListener>();
    const body = {};
    const doc = { body, activeElement: body, addEventListener: (name: string, listener: EventListener) => listeners.set(name, listener), removeEventListener: (name: string) => listeners.delete(name) };
    const button = { isConnected: true, disabled: false, contains: (target: unknown) => target === button, focus: vi.fn(() => { doc.activeElement = button; }) };
    const fire = (type: string, target: unknown, key?: string) => listeners.get(type)?.({ target, key } as unknown as Event);
    return { doc, button, fire, listeners, restore: () => createDailyCopyFocusRestore(button as unknown as HTMLElement, doc as unknown as Document) };
  }
  it("禁用使焦点落到body后，复制完成且按钮恢复可用时返回触发控件", () => {
    const h = focusHarness(); h.doc.activeElement = h.button; const restore = h.restore();
    h.button.disabled = true; h.doc.activeElement = h.doc.body; h.button.disabled = false;
    restore(true); expect(h.button.focus).toHaveBeenCalledOnce(); expect(h.listeners.size).toBe(0);
  });
  it("用户已移焦到其他控件再回到body时不拉回触发控件", () => {
    const h = focusHarness(); const restore = h.restore();
    h.fire("focusin", { getAttribute: () => null }); h.doc.activeElement = h.doc.body;
    restore(true); expect(h.button.focus).not.toHaveBeenCalled(); expect(h.listeners.size).toBe(0);
  });
  it("用户主动Tab或点击别处时即使最终是body也不抢焦点", () => {
    for (const event of ["keydown", "pointerdown"]) {
      const h = focusHarness(); const restore = h.restore(); h.fire(event, h.doc.body, "Tab");
      restore(true); expect(h.button.focus).not.toHaveBeenCalled(); expect(h.listeners.size).toBe(0);
    }
  });
  it("内部降级textarea的临时焦点不算用户移焦", () => {
    const h = focusHarness(); const restore = h.restore();
    h.fire("focusin", { getAttribute: (name: string) => name === "data-daily-copy-temporary" ? "true" : null });
    restore(true); expect(h.button.focus).toHaveBeenCalledOnce();
  });
  it("失活/日期变化或用户焦点仍在其他控件时不恢复", () => {
    const inactive = focusHarness(); inactive.restore()(false); expect(inactive.button.focus).not.toHaveBeenCalled();
    const focused = focusHarness(); const restore = focused.restore(); focused.doc.activeElement = {}; restore(true); expect(focused.button.focus).not.toHaveBeenCalled();
  });
  it("取消返焦后迟到finally重复恢复也不返焦", () => {
    const h = focusHarness(); const restore = h.restore();
    restore(false); restore(true); restore(false);
    expect(h.listeners.size).toBe(0); expect(h.button.focus).not.toHaveBeenCalled();
  });
  it.each(["deactivate", "dispose"] as const)("原生写pending后%s立即清理监听且保持写锁，迟到settle不返焦", async (lifecycle) => {
    const h = focusHarness(); const scope = createDailyCopyFocusScope();
    const copyHarness = harness(); await copyHarness.copy.activate();
    const gate = deferred<void>(); copyHarness.write.mockReturnValueOnce(gate.promise);
    const restore = scope.capture(h.button as unknown as HTMLElement, h.doc as unknown as Document);
    const copying = copyHarness.copy.copyGroup("completed").finally(() => restore(true)); await flush();
    expect(h.listeners.size).toBe(3); expect(copyHarness.copy.state.phase).toBe("writing");
    scope.clear(); copyHarness.copy[lifecycle]();
    expect(h.listeners.size).toBe(0); expect(copyHarness.copy.state.phase).toBe("writing");
    let writable = false; void copyHarness.copy.whenWritable().then(() => { writable = true; }); await flush();
    expect(writable).toBe(false); scope.clear();
    gate.resolve(); await copying;
    expect(h.listeners.size).toBe(0); expect(h.button.focus).not.toHaveBeenCalled(); expect(writable).toBe(true);
  });
});

describe("剪贴板降级", () => {
  it("原生拒绝后上下文已失效时不降级", async () => {
    const pending = deferred<void>(); let current = true; const fallback = vi.fn();
    void pending.promise.catch(() => {});
    const native = vi.fn(() => pending.promise);
    const writing = writeDailyTaskClipboard("文本", () => current, async () => true, { clipboard: { writeText: native }, fallback });
    expect(native).toHaveBeenCalledOnce();
    current = false; pending.reject(new Error("denied")); await writing; expect(fallback).not.toHaveBeenCalled();
  });
  it("降级前再次核验会话，核验失败不写", async () => {
    const fallback = vi.fn(); const verify = vi.fn(async () => false);
    await writeDailyTaskClipboard("文本", () => true, verify, { fallback });
    expect(verify).toHaveBeenCalledOnce(); expect(fallback).not.toHaveBeenCalled();
  });
  it("原生拒绝后真实降级返回false时报告失败", async () => {
    await expect(writeDailyTaskClipboard("文本", () => true, async () => true, { clipboard: { writeText: async () => { throw new Error("denied"); } }, fallback: () => false })).rejects.toThrow();
  });
});

describe("每日加载请求代次", () => {
  it("保存后后台刷新接替前台加载时继承loading责任，旧finally不清除新状态", async () => {
    const loading = { value: false }; const requests = createDailyDayRequestGuard(loading);
    const oldGate = deferred<void>(); const nextGate = deferred<void>();
    const front = requests.begin(false);
    const old = oldGate.promise.finally(() => front.finish());
    expect(loading.value).toBe(true);
    const background = requests.begin(true);
    const next = nextGate.promise.finally(() => background.finish());
    oldGate.resolve(); await old; expect(loading.value).toBe(true);
    expect(front.current()).toBe(false); expect(background.blocking).toBe(true);
    nextGate.resolve(); await next; expect(loading.value).toBe(false);
  });
  it("普通后台刷新不阻塞页面，失活立即使所有旧请求无效", () => {
    const loading = { value: false }; const requests = createDailyDayRequestGuard(loading);
    const background = requests.begin(true); expect(loading.value).toBe(false);
    requests.invalidate(); expect(background.current()).toBe(false);
    const front = requests.begin(false); requests.invalidate(); front.finish(); expect(loading.value).toBe(false);
  });
});
