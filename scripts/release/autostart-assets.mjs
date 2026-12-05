import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

export async function stageAutostartApp(app, repoRoot) {
  const directory = join(app, "autostart");
  mkdirSync(directory, { recursive: true });
  copyFileSync(
    join(repoRoot, "scripts/install/Manage-Autostart.ps1"),
    join(directory, "Manage-Autostart.ps1"),
  );
  stageAutostartEntrypoints(directory, repoRoot);
  const compiler = ["Framework64", "Framework"]
    .map((arch) =>
      join(
        process.env.SystemRoot || "C:\\Windows",
        "Microsoft.NET",
        arch,
        "v4.0.30319",
        "csc.exe",
      ),
    )
    .find(existsSync);
  if (process.platform !== "win32" || !compiler)
    throw new Error(
      "Windows .NET Framework C# compiler is required to package the silent startup helper.",
    );
  const compiled = spawnSync(
    compiler,
    [
      "/nologo",
      "/target:winexe",
      "/platform:anycpu",
      `/out:${join(directory, "SuperPM-Silent.exe")}`,
      join(repoRoot, "scripts/install/SuperPM-Silent.cs"),
    ],
    { encoding: "utf8", windowsHide: true },
  );
  if (compiled.error || compiled.status !== 0)
    throw new Error(
      `Silent helper build failed: ${compiled.error?.message || compiled.stdout || compiled.stderr}`,
    );
  await build({
    absWorkingDir: repoRoot,
    entryPoints: [join(repoRoot, "scripts/install/launcher.mjs")],
    outfile: join(directory, "launcher.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    banner: {
      js: 'import{createRequire as __superpmCreateRequire}from"node:module";const require=__superpmCreateRequire(import.meta.url);',
    },
    legalComments: "none",
    logLevel: "warning",
  });
}

export function stageAutostartEntrypoints(install, repoRoot) {
  for (const name of ["Enable-Autostart.cmd", "Disable-Autostart.cmd"])
    copyFileSync(join(repoRoot, "scripts/install", name), join(install, name));
}
