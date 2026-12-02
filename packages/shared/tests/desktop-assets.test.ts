import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const directories: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "superpm-desktop-assets-"));
  directories.push(root);
  return { install: join(root, "install"), app: join(root, "install/app") };
}
afterEach(() => {
  for (const root of directories.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("Lite desktop release assets", () => {
  it("puts the tray and bundled lifecycle under the app-only update boundary", async () => {
    const { stageDesktopApp } =
      await import("../../../scripts/release/desktop-assets.mjs");
    const { app } = fixture();
    await stageDesktopApp(app, { edition: "lite", repoRoot: resolve(".") });
    const script = readFileSync(join(app, "desktop/SuperPM-Desktop.ps1"));
    expect(script.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const runtime = readFileSync(join(app, "desktop/runtime.mjs"), "utf8");
    expect(runtime).not.toContain('from "@superpm/');
    expect(runtime).not.toContain('from "../../packages/');
  });

  it("includes convenience entrypoints in a complete Lite installation", async () => {
    const { stageDesktopEntrypoints } =
      await import("../../../scripts/release/desktop-assets.mjs");
    const { install } = fixture();
    stageDesktopEntrypoints(install, {
      edition: "lite",
      repoRoot: resolve("."),
    });
    for (const file of ["Desktop.cmd", "Create-Shortcut.cmd"]) {
      expect(readFileSync(join(install, file), "utf8")).toContain(
        "SuperPM-Desktop.ps1",
      );
    }
  });

  it("does not add personal desktop resources to the Full product", async () => {
    const { stageDesktopApp, stageDesktopEntrypoints } =
      await import("../../../scripts/release/desktop-assets.mjs");
    const { install, app } = fixture();
    const options = { edition: "full" as const, repoRoot: resolve(".") };
    await stageDesktopApp(app, options);
    stageDesktopEntrypoints(install, options);
    expect(existsSync(join(app, "desktop"))).toBe(false);
    expect(existsSync(join(install, "Desktop.cmd"))).toBe(false);
    expect(existsSync(join(install, "Create-Shortcut.cmd"))).toBe(false);
  });
});
