import {
  test,
  expect,
  chromium,
  type Browser,
  type CDPSession,
} from "@playwright/test";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Official noDefaults prevents Playwright from simulating a focused/active page.
// Only an owned temporary default context is used. No document property override,
// synthetic event, Emulation API or lifecycle API is used in this test.
test("AC34 原生窗口hidden后生成失效，visible先重新验身再恢复真实复制", async ({}, testInfo) => {
  test.setTimeout(40_000);
  const profile = mkdtempSync(
    join(tmpdir(), "acceptance-browser-round2-business-"),
  );
  const args = [
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--no-sandbox",
    "--new-window",
    "about:blank",
  ];
  const child = spawn(chromium.executablePath(), args, {
    windowsHide: false,
    stdio: "ignore",
  });
  let browser: Browser | undefined;
  let session: CDPSession | undefined;
  let windowId: number | undefined;
  let releaseGroup = () => {};
  let releaseMe = () => {};
  let originalClock: { date: string; time: string } | undefined;
  const evidence: Record<string, unknown> = {
    startedAt: new Date().toISOString(),
    nativeWindowOperation: "Browser.setWindowBounds minimized/normal",
    noDefaults: true,
    browserPid: child.pid,
    profile,
    args,
    contextKind: "owned temporary default context",
    lifecycleOrVisibilityInjection: false,
  };
  try {
    const devtoolsFile = join(profile, "DevToolsActivePort");
    for (let attempt = 0; attempt < 100 && !existsSync(devtoolsFile); attempt++)
      await delay(100);
    expect(existsSync(devtoolsFile)).toBe(true);
    const port = Number(
      readFileSync(devtoolsFile, "utf8")
        .split(String.fromCharCode(10))[0]
        .trim(),
    );
    evidence.cdpHost = "127.0.0.1";
    evidence.cdpPort = port;
    browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, {
      noDefaults: true,
      isLocal: true,
    });
    evidence.browserVersion = browser.version();
    const context = browser.contexts()[0];
    const page = context.pages()[0];
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: "http://127.0.0.1:3012",
    });
    const clockResponse = await context.request.get(
      "http://127.0.0.1:3012/__test/clock",
    );
    expect(clockResponse.ok()).toBeTruthy();
    originalClock = await clockResponse.json();
    const chosenDate = new Date(originalClock!.date + "T00:00:00Z");
    chosenDate.setUTCDate(chosenDate.getUTCDate() - 120);
    const date = chosenDate.toISOString().slice(0, 10);
    expect(
      (
        await context.request.post("http://127.0.0.1:3012/__test/clock", {
          data: { date, time: "10:00" },
        })
      ).ok(),
    ).toBeTruthy();
    const username = "native_" + Date.now().toString(36);
    expect(
      (
        await context.request.post("http://127.0.0.1:3012/api/auth/register", {
          data: {
            username,
            password: "native-secret123",
            displayName: username,
          },
        })
      ).status(),
    ).toBe(201);
    const created = await context.request.post(
      "http://127.0.0.1:3012/api/daily-tasks",
      {
        data: {
          title: "原生隐藏前旧标题",
          planDate: date,
          estimatedMinutes: 60,
        },
      },
    );
    expect(created.status()).toBe(201);
    const task = await created.json();
    expect(
      (
        await context.request.patch(
          "http://127.0.0.1:3012/api/daily-tasks/" + task.id,
          { data: { status: "completed" } },
        )
      ).ok(),
    ).toBeTruthy();
    await page.goto("http://127.0.0.1:3012/tasks");
    await page.bringToFront();
    const copyButton = page.getByRole("button", {
      name: "复制已完成",
      exact: true,
    });
    await expect(copyButton).toBeEnabled();
    await page.evaluate(() => {
      const state = {
        events: [
          {
            source: "initial-read",
            hidden: document.hidden,
            state: document.visibilityState,
            trusted: null as boolean | null,
            at: Date.now(),
          },
        ],
        writes: [] as { text: string; hidden: boolean; at: number }[],
      };
      (window as any).__nativeAcceptance = state;
      document.addEventListener("visibilitychange", (event) =>
        state.events.push({
          source: "visibilitychange",
          hidden: document.hidden,
          state: document.visibilityState,
          trusted: event.isTrusted,
          at: Date.now(),
        }),
      );
      const nativeWrite = navigator.clipboard.writeText.bind(
        navigator.clipboard,
      );
      Object.defineProperty(navigator.clipboard, "writeText", {
        configurable: true,
        value: (text: string) => {
          state.writes.push({ text, hidden: document.hidden, at: Date.now() });
          return nativeWrite(text);
        },
      });
    });
    const retained = "REQ-0048 native visibility retained clipboard";
    await page.evaluate(
      (text) => navigator.clipboard.writeText(text),
      retained,
    );
    await page.evaluate(() => {
      (window as any).__nativeAcceptance.writes = [];
    });
    let heldGroup = false;
    let groupDone = false;
    let groupCalls = 0;
    const groupGate = new Promise<void>((resolveGate) => {
      releaseGroup = resolveGate;
    });
    await page.route("**/api/daily-tasks/summary-group?**", async (route) => {
      groupCalls += 1;
      if (groupCalls > 1) return route.continue();
      const response = await route.fetch();
      heldGroup = true;
      await groupGate;
      try {
        await route.fulfill({ response });
      } catch {
        /* browser aborted invalidated generation */
      }
      groupDone = true;
    });
    await copyButton.click();
    await expect.poll(() => heldGroup).toBe(true);
    session = await context.newCDPSession(page);
    ({ windowId } = await session.send("Browser.getWindowForTarget"));
    await session.send("Browser.setWindowBounds", {
      windowId,
      bounds: { windowState: "minimized" },
    });
    await expect.poll(() => page.evaluate(() => document.hidden)).toBe(true);
    const minimized = await session.send("Browser.getWindowBounds", {
      windowId,
    });
    expect(minimized.bounds.windowState).toBe("minimized");
    evidence.minimized = minimized;
    evidence.hiddenState = await page.evaluate(() => ({
      hidden: document.hidden,
      visibilityState: document.visibilityState,
      events: (window as any).__nativeAcceptance.events,
    }));
    expect(
      (evidence.hiddenState as any).events.some(
        (event: any) => event.hidden && event.trusted === true,
      ),
    ).toBe(true);
    releaseGroup();
    await expect.poll(() => groupDone).toBe(true);
    expect(
      await page.evaluate(() => (window as any).__nativeAcceptance.writes),
    ).toEqual([]);
    await expect(page.locator(".summary-group-feedback")).not.toContainText(
      "已复制",
    );
    expect(
      (
        await context.request.patch(
          "http://127.0.0.1:3012/api/daily-tasks/" + task.id,
          { data: { title: "原生恢复后新标题" } },
        )
      ).ok(),
    ).toBeTruthy();
    let meHeld = false;
    let meDone = false;
    const meGate = new Promise<void>((resolveGate) => {
      releaseMe = resolveGate;
    });
    await page.route(
      "**/api/auth/me",
      async (route) => {
        const response = await route.fetch();
        meHeld = true;
        await meGate;
        try {
          await route.fulfill({ response });
        } catch {
          /* page cleanup */
        }
        meDone = true;
      },
      { times: 1 },
    );
    await session.send("Browser.setWindowBounds", {
      windowId,
      bounds: { windowState: "normal" },
    });
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hidden)).toBe(false);
    await expect.poll(() => meHeld).toBe(true);
    await expect(copyButton).toBeDisabled();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      retained,
    );
    expect(
      await page.evaluate(() => (window as any).__nativeAcceptance.writes),
    ).toEqual([]);
    evidence.visibleBeforeMeReleased = {
      hidden: await page.evaluate(() => document.hidden),
      copyDisabled: await copyButton.isDisabled(),
      clipboard: await page.evaluate(() => navigator.clipboard.readText()),
      writes: await page.evaluate(
        () => (window as any).__nativeAcceptance.writes,
      ),
      meHeld,
    };
    await page.screenshot({
      path: "runtime/skill/sop/req-0048/acceptance-browser-round2-visible-revalidating.png",
      fullPage: true,
      animations: "disabled",
    });
    releaseMe();
    await expect.poll(() => meDone).toBe(true);
    await expect(copyButton).toBeEnabled();
    await expect(page.locator(".task-card")).toContainText("原生恢复后新标题");
    await expect(page.locator(".summary-group-feedback")).not.toContainText(
      "已复制",
    );
    await copyButton.click();
    await expect(page.locator(".summary-group-feedback")).toHaveText(
      "已复制 " + date + " 已完成",
    );
    const expectedText = date + " 已完成\n1. 原生恢复后新标题（1h，预设）";
    await expect
      .poll(async () =>
        (await page.evaluate(() => navigator.clipboard.readText())).replaceAll(
          String.fromCharCode(13, 10),
          String.fromCharCode(10),
        ),
      )
      .toBe(expectedText);
    const final = await page.evaluate(() => (window as any).__nativeAcceptance);
    expect(
      final.events.some(
        (event: any) =>
          !event.hidden &&
          event.source === "visibilitychange" &&
          event.trusted === true,
      ),
    ).toBe(true);
    expect(final.writes).toEqual([
      { text: expectedText, hidden: false, at: expect.any(Number) },
    ]);
    evidence.final = final;
    evidence.groupCalls = groupCalls;
    evidence.result = "passed";
    await page.screenshot({
      path: "runtime/skill/sop/req-0048/acceptance-browser-round2-native-copy-success.png",
      fullPage: true,
      animations: "disabled",
    });
  } catch (error) {
    evidence.result = "failed";
    evidence.error = String(error);
    throw error;
  } finally {
    releaseGroup();
    releaseMe();
    if (browser && originalClock)
      await browser
        .contexts()[0]
        .request.post("http://127.0.0.1:3012/__test/clock", {
          data: originalClock,
        })
        .catch(() => {});
    if (session && windowId !== undefined)
      await session
        .send("Browser.setWindowBounds", {
          windowId,
          bounds: { windowState: "normal" },
        })
        .catch(() => {});
    if (session) await session.send("Browser.close").catch(() => {});
    if (browser) await browser.close().catch(() => {});
    for (let attempt = 0; attempt < 30 && child.exitCode === null; attempt++)
      await delay(100);
    if (child.exitCode === null) child.kill();
    const resolvedProfile = resolve(profile);
    const expectedParent = resolve(tmpdir());
    if (
      dirname(resolvedProfile) !== expectedParent ||
      !resolvedProfile.startsWith(
        expectedParent + sep + "acceptance-browser-round2-business-",
      )
    )
      throw new Error("Unexpected temporary profile cleanup path");
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        rmSync(resolvedProfile, { recursive: true, force: true });
        break;
      } catch {
        await delay(200);
      }
    }
    evidence.finishedAt = new Date().toISOString();
    evidence.cleanup = {
      browserExitCode: child.exitCode,
      profileRemoved: !existsSync(resolvedProfile),
      profileVerifiedUnderTemp: true,
    };
    writeFileSync(
      "runtime/skill/sop/req-0048/acceptance-browser-round2-native-business.json",
      JSON.stringify(evidence, null, 2) + String.fromCharCode(10),
    );
    await testInfo.attach("native-visibility-business-evidence", {
      body: JSON.stringify(evidence, null, 2),
      contentType: "application/json",
    });
    console.log(JSON.stringify(evidence));
  }
});
