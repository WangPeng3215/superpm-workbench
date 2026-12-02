// Lite desktop assets live inside app/ so updates and rollbacks include them.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { build } from "esbuild";

export async function stageDesktopApp(app, { edition, repoRoot }) {
  if (edition !== "lite") return;
  const desktop = join(app, "desktop");
  mkdirSync(desktop, { recursive: true });
  copyFileSync(
    join(repoRoot, "scripts/install/SuperPM-Desktop.ps1"),
    join(desktop, "SuperPM-Desktop.ps1"),
  );
  await build({
    absWorkingDir: repoRoot,
    entryPoints: [join(repoRoot, "scripts/install/desktop-runtime.mjs")],
    outfile: join(desktop, "runtime.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    packages: "bundle",
    banner: {
      js: 'import{createRequire as __superpmCreateRequire}from"node:module";const require=__superpmCreateRequire(import.meta.url);',
    },
    legalComments: "none",
    logLevel: "warning",
  });
}

export function stageDesktopEntrypoints(install, { edition, repoRoot }) {
  if (edition !== "lite") return;
  for (const name of ["Desktop.cmd", "Create-Shortcut.cmd"]) {
    const target = join(install, name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(repoRoot, "scripts/install", name), target);
  }
}
