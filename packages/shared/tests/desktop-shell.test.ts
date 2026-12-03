import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const windows = process.platform === "win32";
const powershell = join(
  process.env.SystemRoot || "C:/Windows",
  "System32/WindowsPowerShell/v1.0/powershell.exe",
);
const scriptSource = resolve("scripts/install/SuperPM-Desktop.ps1");
const roots: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await new Promise<void>((done) => child.once("exit", () => done()));
    }
  }
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function quote(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

function runPowerShell(command: string) {
  return spawnSync(powershell, ["-NoProfile", "-Command", command], {
    encoding: "utf8",
    timeout: 20000,
    windowsHide: true,
  });
}

function createFixture(edition = "lite", tempRoot = tmpdir()) {
  const root = realpathSync.native(
    mkdtempSync(join(tempRoot, "superpm desktop & shortcut's ")),
  );
  roots.push(root);
  const install = join(root, "install with spaces");
  const desktop = join(root, "test desktop");
  const startup = join(root, "test startup");
  const entry = join(install, "app/desktop/SuperPM-Desktop.ps1");
  const commands = join(root, "commands.jsonl");
  mkdirSync(join(install, "app/desktop"), { recursive: true });
  copyFileSync(scriptSource, entry);
  writeFileSync(
    join(install, "app/desktop/runtime.mjs"),
    `import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(commands)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const result = { ok: true, edition: ${JSON.stringify(edition)}, displayName: "superPM Lite", version: "1.4.0", running: false, home: ${JSON.stringify(join(root, "home"))}, configDir: ${JSON.stringify(join(root, "config"))}, logPath: ${JSON.stringify(join(root, "home/runtime/server.log"))}, url: "http://127.0.0.1:4173/", pid: null };
process.stdout.write(JSON.stringify(result));
`,
  );
  return { root, install, desktop, startup, entry, commands };
}

function runDesktop(
  fixture: ReturnType<typeof createFixture>,
  args: string[],
  env: NodeJS.ProcessEnv = {},
) {
  return spawnSync(
    powershell,
    [
      "-NoProfile",
      "-STA",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      fixture.entry,
      "-InstallRoot",
      fixture.install,
      "-DesktopDirectory",
      fixture.desktop,
      "-StartupDirectory",
      fixture.startup,
      ...args,
    ],
    {
      encoding: "utf8",
      timeout: 20000,
      windowsHide: true,
      env: { ...process.env, ...env },
    },
  );
}

function readShortcut(path: string) {
  const result = runPowerShell(
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${quote(path)}); @{ target = $s.TargetPath; arguments = $s.Arguments; workingDirectory = $s.WorkingDirectory } | ConvertTo-Json -Compress`,
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
  return JSON.parse(result.stdout.trim()) as {
    target: string;
    arguments: string;
    workingDirectory: string;
  };
}

describe("Lite desktop shell package", () => {
  it("ships a BOM encoded Windows PowerShell 5.1 script and hidden launchers", () => {
    const source = readFileSync(scriptSource);
    expect([...source.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    for (const name of ["Desktop.cmd", "Create-Shortcut.cmd"]) {
      const launcher = readFileSync(resolve("scripts/install", name), "utf8");
      expect(launcher).toContain(
        String.raw`WindowsPowerShell\v1.0\powershell.exe`,
      );
      expect(launcher).toContain(
        "-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden",
      );
      expect(launcher).toContain(String.raw`app\desktop\SuperPM-Desktop.ps1`);
      expect(launcher.includes("-CreateShortcut")).toBe(
        name === "Create-Shortcut.cmd",
      );
    }
  });
});

describe.skipIf(!windows)("Windows Lite desktop shortcuts", () => {
  it("parses without Windows PowerShell 5.1 syntax errors", () => {
    const result = runPowerShell(
      `$tokens = $null; $errors = $null; [System.Management.Automation.Language.Parser]::ParseFile(${quote(scriptSource)}, [ref]$tokens, [ref]$errors) | Out-Null; if ($errors.Count) { $errors | Out-String | Write-Output; exit 1 }`,
    );
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  it("creates a desktop shortcut without enabling startup or starting the server", () => {
    const fixture = createFixture();
    const result = runDesktop(fixture, ["-CreateShortcut"]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const link = readShortcut(
      join(fixture.desktop, "superPM-workbench-lite.lnk"),
    );
    expect(link.target.toLowerCase()).toBe(powershell.toLowerCase());
    expect(link.arguments).toBe(
      `-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "${fixture.entry}" -InstallRoot "${fixture.install}"`,
    );
    expect(link.workingDirectory).toBe(fixture.install);
    expect(existsSync(fixture.startup)).toBe(false);
    expect(readFileSync(fixture.commands, "utf8").trim()).toBe('["info"]');
  });

  it("keeps exact shortcut paths when the temporary root uses a Windows 8.3 alias", ({
    skip,
  }) => {
    const tempRoot = mkdtempSync(join(tmpdir(), "superpm short temp root "));
    roots.push(tempRoot);
    const shortPath = runPowerShell(
      `(New-Object -ComObject Scripting.FileSystemObject).GetFolder(${quote(tempRoot)}).ShortPath`,
    );
    expect(shortPath.status, shortPath.stdout + shortPath.stderr).toBe(0);
    const shortRoot = shortPath.stdout.trim();
    if (shortRoot.toLowerCase() === tempRoot.toLowerCase())
      skip("当前文件系统未提供 8.3 短路径别名");
    const fixture = createFixture("lite", shortRoot);
    const result = runDesktop(fixture, ["-CreateShortcut"]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const link = readShortcut(
      join(fixture.desktop, "superPM-workbench-lite.lnk"),
    );
    expect(link.arguments).toBe(
      `-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "${fixture.entry}" -InstallRoot "${fixture.install}"`,
    );
    expect(link.workingDirectory).toBe(fixture.install);
  });

  it("enables a quiet login shortcut only when explicitly requested and disables it", () => {
    const fixture = createFixture();
    let result = runDesktop(fixture, ["-EnableStartup"]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const path = join(fixture.startup, "superPM-workbench-lite.lnk");
    const link = readShortcut(path);
    expect(link.arguments).toBe(
      `-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "${fixture.entry}" -InstallRoot "${fixture.install}" -NoBrowser`,
    );
    expect(existsSync(fixture.desktop)).toBe(false);
    result = runDesktop(fixture, ["-DisableStartup"]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(existsSync(path)).toBe(false);
  });

  it("uses its installed location when InstallRoot is omitted", () => {
    const fixture = createFixture();
    const result = runPowerShell(
      `& ${quote(fixture.entry)} -CreateShortcut -DesktopDirectory ${quote(fixture.desktop)} -StartupDirectory ${quote(fixture.startup)}; exit $LASTEXITCODE`,
    );
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(
      readShortcut(join(fixture.desktop, "superPM-workbench-lite.lnk"))
        .workingDirectory,
    ).toBe(fixture.install);
  });

  it("rejects non Lite identity before creating shortcut directories", () => {
    const fixture = createFixture("full");
    const result = runDesktop(fixture, ["-CreateShortcut"]);
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stdout + result.stderr).toContain("Lite");
    expect(existsSync(fixture.desktop)).toBe(false);
    expect(existsSync(fixture.startup)).toBe(false);
  });

  it("does not create shortcuts when lifecycle validation fails", () => {
    const fixture = createFixture();
    writeFileSync(
      join(fixture.install, "app/desktop/runtime.mjs"),
      'process.stdout.write(JSON.stringify({ok:false,error:"identity mismatch"})); process.exitCode = 1;',
    );
    const result = runDesktop(fixture, ["-EnableStartup"]);
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stdout + result.stderr).toContain("identity mismatch");
    expect(existsSync(fixture.startup)).toBe(false);
  });

  it.each([
    ["http://127.0.0.1:4173/", true],
    ["http://localhost:4173/", true],
    ["http://[::1]:4173/", true],
    ["https://example.com/", false],
    ["http://localhost.example.com/", false],
    ["http://user:secret@127.0.0.1:4173/", false],
    ["file:///C:/Windows/system.ini", false],
    ["not a URL", false],
  ])("only accepts loopback browser URLs: %s", (url, accepted) => {
    const command =
      "$tokens = $null; $errors = $null; $ast = [System.Management.Automation.Language.Parser]::ParseFile(" +
      quote(scriptSource) +
      ", [ref]$tokens, [ref]$errors); $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Test-LoopbackUrl' }, $true); if (-not $f) { exit 2 }; . ([ScriptBlock]::Create($f.Extent.Text)); Test-LoopbackUrl " +
      quote(url) +
      " | ConvertTo-Json -Compress";
    const result = runPowerShell(command);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toBe(accepted);
  });

  it("binds lifecycle commands to the selected installation instead of inherited environment", () => {
    const fixture = createFixture();
    const runtime = join(fixture.install, "app/desktop/runtime.mjs");
    const check =
      "if (process.env.SUPERPM_INSTALL_ROOT !== " +
      JSON.stringify(fixture.install) +
      ") { process.stdout.write(JSON.stringify({ ok: false, error: 'wrong install root' })); process.exit(1); }\n";
    writeFileSync(runtime, check + readFileSync(runtime, "utf8"));
    const result = runDesktop(fixture, ["-CreateShortcut"], {
      SUPERPM_INSTALL_ROOT: join(fixture.root, "other-install"),
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  it("retains the lifecycle error log path for tray diagnostics", () => {
    const logPath = join(tmpdir(), "superpm desktop startup failure.log");
    const response = JSON.stringify({
      ok: false,
      error: "startup failed",
      logPath,
    });
    const command =
      "$tokens = $null; $errors = $null; $ast = [System.Management.Automation.Language.Parser]::ParseFile(" +
      quote(scriptSource) +
      ", [ref]$tokens, [ref]$errors); $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Complete-LifecycleProcess' }, $true); . ([ScriptBlock]::Create($f.Extent.Text)); $script:ServiceLogPath = $null; $output = New-Object 'System.Threading.Tasks.TaskCompletionSource[string]'; $output.SetResult(" +
      quote(response) +
      "); $errorOutput = New-Object 'System.Threading.Tasks.TaskCompletionSource[string]'; $errorOutput.SetResult(''); $process = [pscustomobject]@{ ExitCode = 1 }; $process | Add-Member -MemberType ScriptMethod -Name Dispose -Value { }; $operation = [pscustomobject]@{ Process = $process; Output = $output.Task; ErrorOutput = $errorOutput.Task }; $caught = ''; try { Complete-LifecycleProcess $operation | Out-Null } catch { $caught = $_.Exception.Message }; @{ message = $caught; logPath = $script:ServiceLogPath } | ConvertTo-Json -Compress";
    const result = runPowerShell(command);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toEqual({
      message: "startup failed",
      logPath,
    });
  });

  it("keeps one tray instance, ignores quiet duplicates, and starts on explicit reopen", async () => {
    const fixture = createFixture();
    const child = spawn(
      powershell,
      [
        "-NoProfile",
        "-STA",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        fixture.entry,
        "-InstallRoot",
        fixture.install,
        "-DesktopDirectory",
        fixture.desktop,
        "-StartupDirectory",
        fixture.startup,
        "-NoBrowser",
      ],
      { windowsHide: true, stdio: "pipe" },
    );
    children.push(child);
    let output = "";
    child.stdout?.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk;
    });
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (
        existsSync(fixture.commands) &&
        readFileSync(fixture.commands, "utf8").includes('["start"]')
      )
        break;
      if (child.exitCode !== null) break;
      await new Promise((done) => setTimeout(done, 100));
    }
    expect(child.exitCode, output).toBeNull();
    expect(readFileSync(fixture.commands, "utf8")).toContain('["start"]');
    const second = runDesktop(fixture, ["-NoBrowser"]);
    expect(second.status, second.stdout + second.stderr).toBe(0);
    expect(
      readFileSync(fixture.commands, "utf8")
        .split("\n")
        .filter((line) => line === '["start"]'),
    ).toHaveLength(1);
    const statusDeadline = Date.now() + 7500;
    while (
      Date.now() < statusDeadline &&
      !readFileSync(fixture.commands, "utf8").includes('["status"]')
    ) {
      await new Promise((done) => setTimeout(done, 100));
    }
    expect(readFileSync(fixture.commands, "utf8")).toContain('["status"]');
    expect(
      readFileSync(fixture.commands, "utf8")
        .split("\n")
        .filter((line) => line === '["start"]'),
    ).toHaveLength(1);
    const reopen = runDesktop(fixture, []);
    expect(reopen.status, reopen.stdout + reopen.stderr).toBe(0);
    const reopenDeadline = Date.now() + 5000;
    while (
      Date.now() < reopenDeadline &&
      readFileSync(fixture.commands, "utf8")
        .split("\n")
        .filter((line) => line === '["start"]').length < 2
    ) {
      await new Promise((done) => setTimeout(done, 100));
    }
    expect(
      readFileSync(fixture.commands, "utf8")
        .split("\n")
        .filter((line) => line === '["start"]'),
    ).toHaveLength(2);
    expect(existsSync(fixture.desktop)).toBe(false);
    expect(existsSync(fixture.startup)).toBe(false);
  }, 20000);
});
