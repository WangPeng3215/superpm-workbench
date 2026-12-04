import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const install = resolve(args[args.indexOf("--install") + 1]);
const reportPath = args.includes("--report")
  ? resolve(args[args.indexOf("--report") + 1])
  : null;
assert(args.includes("--install"), "--install is required");
const home = mkdtempSync(join(tmpdir(), "superpm-autostart-e2e-"));
const name = `superPM-autostart-test-${process.pid}-${Date.now()}`;
const powershell = join(
  process.env.SystemRoot,
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const helper = join(install, "app", "autostart", "SuperPM-Silent.exe");
const manager = join(install, "app", "autostart", "Manage-Autostart.ps1");
const steps = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const listener = createServer();
await new Promise((done) => listener.listen(0, "127.0.0.1", done));
const port = listener.address().port;
await new Promise((done) => listener.close(done));
const env = {
  ...process.env,
  SUPERPM_HOME: home,
  SUPERPM_CONFIG_DIR: join(home, "config"),
  SUPERPM_INSTALL_ROOT: install,
  PORT: String(port),
  SUPERPM_AUTOSTART_TEST_REGISTRATION: name,
  SUPERPM_NO_PAUSE: "1",
};

function command(file, argv, timeout = 70000, overrides = {}) {
  return new Promise((done, fail) => {
    const child = spawn(file, argv, {
      env: { ...env, ...overrides },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error(`Command timeout: ${file}`));
    }, timeout);
    child.once("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      done({ code, output });
    });
  });
}
const psQuote = (value) => `'${value.replaceAll("'", "''")}'`;
const ps = (argv) => {
  const script = argv[0] === "-File"
    ? `& ${argv.slice(1).map((value, index) => index > 0 && /^-[A-Za-z]+$/.test(value) ? value : psQuote(value)).join(" ")}`
    : argv[1];
  // A hidden Windows PowerShell child otherwise emits the local OEM codepage.
  const encoded = Buffer.from(
    `$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false); ${script}`,
    "utf16le",
  ).toString("base64");
  return command(powershell, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-OutputFormat", "Text",
    "-EncodedCommand", encoded,
  ]);
};
const manage = (action, extra = []) =>
  ps([
    "-File",
    manager,
    "-Action",
    action,
    "-RegistrationName",
    name,
    ...extra,
  ]);
const check = (result, label) =>
  assert.equal(result.code, 0, `${label}: ${result.output}`);
const health = async () =>
  fetch(`http://127.0.0.1:${port}/api/health`, {
    signal: AbortSignal.timeout(1500),
  }).then((r) => r.json());
const stop = () => ps(["-File", join(install, "Stop.ps1"), "-Home", home]);
let serverPid;
let failure;

try {
  const pe = readFileSync(helper);
  assert.equal(
    pe.readUInt16LE(pe.readUInt32LE(0x3c) + 24 + 68),
    2,
    "Helper must use the GUI subsystem, not a console",
  );
  steps.push("helper-is-windows-gui-subsystem");
  check(await manage("Enable", ["-NoStart"]), "enable");
  const status = await manage("Status");
  check(status, "status");
  assert.equal(JSON.parse(status.output).enabled, true);
  const registered = await ps([
    "-Command",
    String.raw`Get-ItemPropertyValue -LiteralPath "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name $env:SUPERPM_AUTOSTART_TEST_REGISTRATION | ConvertTo-Json -Compress`,
  ]);
  check(registered, "registration");
  assert.equal(JSON.parse(registered.output), `"${helper}"`);
  steps.push("current-user-login-registration");

  check(await command(helper, []), "silent helper");
  const first = await health();
  assert.equal(first.status, "ok");
  assert.equal(first.database, "ok");
  assert.equal(
    first.version,
    JSON.parse(readFileSync(join(install, "app", "package.json"), "utf8"))
      .version,
  );
  serverPid = first.pid;
  steps.push("registered-helper-starts-ready-backend-and-exits");

  // AttachConsole returns ERROR_INVALID_HANDLE when the target has no console.
  env.SUPERPM_AUTOSTART_TEST_PID = String(serverPid);
  const consoleCheck = await ps([
    "-Command",
    `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class SuperPMConsoleProbe { [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AttachConsole(uint pid); [DllImport("kernel32.dll")] public static extern bool FreeConsole(); }'; [SuperPMConsoleProbe]::FreeConsole() | Out-Null; $attached = [SuperPMConsoleProbe]::AttachConsole([uint32]$env:SUPERPM_AUTOSTART_TEST_PID); $errorCode = [Runtime.InteropServices.Marshal]::GetLastWin32Error(); if ($attached) { [SuperPMConsoleProbe]::FreeConsole() | Out-Null; throw "Backend has a console" }; if ($errorCode -ne 6) { throw "Console check failed: $errorCode" }; Write-Output "no-console"`,
  ]);
  check(consoleCheck, "console probe");
  assert.match(consoleCheck.output, /no-console/);
  steps.push("running-backend-has-no-console");

  check(await manage("Enable"), "enable and start again");
  assert.equal((await health()).pid, serverPid);
  steps.push("enable-immediately-starts-and-reuses-running-instance");

  const other = join(home, "other-install", "app", "autostart");
  mkdirSync(other, { recursive: true });
  copyFileSync(manager, join(other, "Manage-Autostart.ps1"));
  const conflict = await ps([
    "-File",
    join(other, "Manage-Autostart.ps1"),
    "-Action",
    "Disable",
    "-RegistrationName",
    name,
  ]);
  assert.notEqual(conflict.code, 0);
  assert.equal(JSON.parse((await manage("Status")).output).enabled, true);
  steps.push("another-install-cannot-remove-registration");

  check(await manage("Disable"), "disable");
  assert.equal(JSON.parse((await manage("Status")).output).enabled, false);
  assert.equal((await health()).pid, serverPid);
  steps.push("disable-removes-only-autostart-and-keeps-current-server");
  check(await stop(), "stop");
  for (
    let n = 0;
    n < 30 && existsSync(join(home, "runtime", "server.json"));
    n++
  )
    await sleep(100);
  assert.equal(existsSync(join(home, "runtime", "server.json")), false);
  steps.push("existing-stop-script-gracefully-stops-silent-server");

  const entryDirectories = [install, join(install, "app", "autostart")]
    .filter((directory) => existsSync(join(directory, "Enable-Autostart.cmd")));
  assert(entryDirectories.includes(join(install, "app", "autostart")), "App-only updates must include the setup entry");
  for (const directory of entryDirectories) {
    // Both the full package root and the app-only update include these entries.
    const enabled = await ps([
      "-Command", `& ${psQuote(join(directory, "Enable-Autostart.cmd"))} -RegistrationName ${psQuote(name)} -NoStart; exit $LASTEXITCODE`,
    ]);
    check(enabled, "CMD enable entry");
    assert.equal(JSON.parse((await manage("Status")).output).enabled, true);
    const disabled = await ps([
      "-Command", `& ${psQuote(join(directory, "Disable-Autostart.cmd"))} -RegistrationName ${psQuote(name)}; exit $LASTEXITCODE`,
    ]);
    check(disabled, "CMD disable entry");
    assert.equal(JSON.parse((await manage("Status")).output).enabled, false);
  }
  steps.push("available-cmd-entries-manage-autostart");

  const failedInstall = join(home, "failure-install");
  const failedHelper = join(failedInstall, "app", "autostart");
  const failureHome = join(home, "failure-home");
  mkdirSync(failedHelper, { recursive: true });
  mkdirSync(join(failedInstall, "runtime"), { recursive: true });
  copyFileSync(helper, join(failedHelper, "SuperPM-Silent.exe"));
  copyFileSync(join(install, "runtime", "node.exe"), join(failedInstall, "runtime", "node.exe"));
  const stdoutChinese = "启动诊断";
  const stderrChinese = "启动失败";
  writeFileSync(join(failedHelper, "launcher.mjs"),
    `console.log(${JSON.stringify(stdoutChinese)}); console.error(${JSON.stringify(stderrChinese)}); process.exit(42);`);
  const diagnostic = await command(join(failedHelper, "SuperPM-Silent.exe"), [], 70000, { SUPERPM_HOME: failureHome });
  assert.equal(diagnostic.code, 42);
  const logged = readFileSync(join(failureHome, "logs", "autostart-bootstrap.log"), "utf8");
  assert(logged.includes(stdoutChinese), "Bootstrap stdout must preserve Chinese UTF-8");
  assert(logged.includes(stderrChinese), "Bootstrap stderr must preserve Chinese UTF-8");
  steps.push("failed-helper-preserves-chinese-stdout-and-stderr");
} catch (error) {
  failure = error;
} finally {
  const disabled = await manage("Disable");
  if (disabled.code !== 0 && !failure)
    failure = new Error(`Test registration cleanup failed: ${disabled.output}`);
  if (existsSync(join(home, "runtime", "server.json"))) await stop();
  if (!failure)
    rmSync(home, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
}
const report = {
  ok: !failure,
  install,
  registration: name,
  steps,
  ...(failure ? { error: failure.message, home } : {}),
};
if (reportPath)
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
if (failure) process.exitCode = 1;
