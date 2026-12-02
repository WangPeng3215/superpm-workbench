#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import yauzl from "yauzl";
import yazl from "yazl";
import { stageDesktopApp, stageDesktopEntrypoints } from "./desktop-assets.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FIXED_MTIME = new Date("2020-01-01T00:00:00Z");

function parseArgs(argv) {
  const root = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  const options = {
    version: root.version,
    out: join(repoRoot, "release"),
    nodeVersion: "22.22.0",
    runtimeSource: "download",
    repo: "WangPeng3215/superpm-workbench",
    tag: undefined,
    notes: "",
    smoke: true,
    skipBuild: false,
    skillOnly: false,
    edition: "full",
  };
  for (let index = 0; index < argv.length; index++) {
    const item = argv[index];
    if (item === "--edition") options.edition = argv[++index];
    else if (item === "--version") options.version = argv[++index];
    else if (item === "--out") options.out = argv[++index];
    else if (item === "--node-version") options.nodeVersion = argv[++index];
    else if (item === "--runtime-source") options.runtimeSource = argv[++index];
    else if (item === "--repo") options.repo = argv[++index];
    else if (item === "--tag") options.tag = argv[++index];
    else if (item === "--notes") options.notes = argv[++index];
    else if (item === "--notes-file")
      options.notes = readFileSync(argv[++index], "utf8");
    else if (item === "--no-smoke") options.smoke = false;
    else if (item === "--skip-build") options.skipBuild = true;
    else if (item === "--skill-only") options.skillOnly = true;
    else if (item === "--help" || item === "-h") options.help = true;
    else throw new Error(`未知参数：${item}`);
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(options.version))
    throw new Error(`版本号无效：${options.version}`);
  if (!["download", "local"].includes(options.runtimeSource))
    throw new Error(`--runtime-source 只能是 download 或 local`);
  if (!["full", "lite"].includes(options.edition))
    throw new Error("--edition 只能是 full 或 lite");
  const lite = options.edition === "lite";
  options.productName = lite ? "superpm-workbench-lite" : "superpm-workbench";
  options.displayName = lite ? "superPM-workbench-lite" : "superPM-workbench";
  options.databaseEngine = lite ? "sqlite" : "mysql";
  options.serverDirectory = lite ? "apps/server-lite" : "apps/server";
  options.serverWorkspace = lite ? "@superpm/server-lite" : "@superpm/server";
  options.webDirectory = lite ? "apps/web/dist-lite" : "apps/web/dist";
  options.migrationsDirectory = lite ? "drizzle" : "drizzle-mysql";
  options.tagPrefix = lite ? "lite-v" : "workbench-v";
  return options;
}

function run(command, args, env = process.env) {
  const windows = process.platform === "win32";
  const result = spawnSync(
    windows && command === "npm" ? "npm.cmd" : command,
    args,
    {
      cwd: repoRoot,
      stdio: "inherit",
      env,
      shell: windows && command === "npm",
    },
  );
  if (result.error)
    throw new Error(
      `命令启动失败（${command} ${args.join(" ")}）：${result.error.message}`,
    );
  if (result.status !== 0)
    throw new Error(
      `命令失败（${result.status}）：${command} ${args.join(" ")}`,
    );
}

function sha256File(path) {
  return new Promise((done, fail) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => done(hash.digest("hex")));
    stream.on("error", fail);
  });
}

function walk(root) {
  const entries = [];
  const visit = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const absolute = join(directory, name);
      const stat = lstatSync(absolute);
      if (stat.isSymbolicLink())
        throw new Error(`发布暂存目录不允许符号链接：${absolute}`);
      if (stat.isDirectory()) visit(absolute);
      else if (stat.isFile())
        entries.push({
          absolute,
          relative: relative(root, absolute).split(sep).join("/"),
        });
    }
  };
  visit(root);
  return entries;
}

function copy(relativeSource, targetRoot, relativeTarget = relativeSource) {
  const source = join(repoRoot, relativeSource);
  if (!existsSync(source)) throw new Error(`缺少文件：${source}`);
  const target = join(targetRoot, relativeTarget);
  mkdirSync(dirname(target), { recursive: true });
  if (lstatSync(source).isDirectory())
    cpSync(source, target, { recursive: true, force: true });
  else copyFileSync(source, target);
}

function schemaVersionOf(directory) {
  const versions = readdirSync(directory)
    .map((file) => /^(\d+)_.*\.sql$/.exec(file)?.[1])
    .filter(Boolean)
    .map(Number);
  return versions.length ? Math.max(...versions) : 0;
}

async function fetchBuffer(url) {
  const response = await fetch(url, {
    headers: { "user-agent": "superpm-release-builder/1.0" },
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error(`下载失败：${url} HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function downloadFile(url, target) {
  const response = await fetch(url, {
    headers: { "user-agent": "superpm-release-builder/1.0" },
    signal: AbortSignal.timeout(300000),
  });
  if (!response.ok) throw new Error(`下载失败：${url} HTTP ${response.status}`);
  await pipeline(response.body, createWriteStream(target));
}

function extractSelected(zipPath, targetDir, wanted) {
  return new Promise((done, fail) => {
    yauzl.open(zipPath, { lazyEntries: true }, (error, zip) => {
      if (error || !zip)
        return fail(error ?? new Error("无法读取 Node 压缩包"));
      zip.on("entry", (entry) => {
        const name = entry.fileName;
        const target = wanted[name];
        if (!target) {
          zip.readEntry();
          return;
        }
        mkdirSync(dirname(target), { recursive: true });
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return fail(streamError);
          const output = createWriteStream(target);
          stream.on("error", fail);
          output.on("error", fail);
          output.on("finish", () => output.close(() => zip.readEntry()));
          stream.pipe(output);
        });
      });
      zip.on("end", () => done());
      zip.on("error", fail);
      zip.readEntry();
    });
  });
}

async function ensureRuntime(cacheRoot, version, source) {
  const key = `node-v${version}-win-x64`;
  const cache = join(cacheRoot, key);
  const node = join(cache, "node.exe");
  const license = join(cache, "LICENSE");
  const marker = join(cache, ".ready");
  if (existsSync(node) && existsSync(license) && existsSync(marker))
    return { node, license };
  rmSync(cache, { recursive: true, force: true });
  mkdirSync(cache, { recursive: true });
  if (source === "local") {
    if (
      process.execPath.endsWith("node.exe") &&
      process.version === `v${version}`
    )
      copyFileSync(process.execPath, node);
    else if (process.version === `v${version}`)
      copyFileSync(process.execPath, node);
    else
      throw new Error(
        `本地 Node 版本 ${process.version} 与要求 v${version} 不一致`,
      );
    console.log(`[release] 使用本地 Node：${process.execPath}`);
    const licenseText = await fetchBuffer(
      `https://nodejs.org/dist/v${version}/LICENSE`,
    );
    writeFileSync(license, licenseText);
  } else {
    const base = `https://nodejs.org/dist/v${version}`;
    console.log(`[release] 下载 Node v${version} win-x64…`);
    const shasums = (await fetchBuffer(`${base}/SHASUMS256.txt`)).toString(
      "utf8",
    );
    const line = shasums
      .split(/\r?\n/)
      .find((item) => item.trim().endsWith(`${key}.zip`));
    if (!line) throw new Error("Node SHASUMS256 中缺少 win-x64 包");
    const expected = line.trim().split(/\s+/)[0];
    const zipPath = join(cacheRoot, `${key}.zip`);
    await downloadFile(`${base}/${key}.zip`, zipPath);
    const actual = await sha256File(zipPath);
    if (actual !== expected)
      throw new Error(
        `Node 压缩包摘要不一致：期望 ${expected}，实际 ${actual}`,
      );
    await extractSelected(zipPath, cache, {
      [`${key}/node.exe`]: node,
      [`${key}/LICENSE`]: license,
    });
    rmSync(zipPath, { force: true });
  }
  if (!existsSync(node) || !existsSync(license))
    throw new Error("Node 运行时准备失败：缺少 node.exe 或 LICENSE");
  writeFileSync(marker, `${version}\n`);
  return { node, license };
}

async function stageApp(work, options) {
  const { version } = options;
  const app = join(work, "app");
  mkdirSync(app, { recursive: true });
  writeFileSync(
    join(app, "package.json"),
    `${JSON.stringify(
      {
        name: options.productName,
        edition: options.edition,
        databaseEngine: options.databaseEngine,
        version,
        private: true,
        type: "module",
        dependencies: { "better-sqlite3": "12.11.1" },
      },
      null,
      2,
    )}\n`,
  );
  copy(`${options.serverDirectory}/dist`, app, "apps/server/dist");
  copy(
    `${options.serverDirectory}/${options.migrationsDirectory}`,
    app,
    `apps/server/${options.migrationsDirectory}`,
  );
  // Full retains the read-only legacy import CLI, whose schema guard reads SQLite migrations.
  if (options.edition === "full")
    copy("apps/server/drizzle", app, "apps/server/drizzle");
  copy(options.webDirectory, app, "apps/web/dist");

  const modules = join(app, "node_modules");
  const copyPackage = (name, files) => {
    const source = join(repoRoot, "node_modules", name);
    for (const file of files) {
      const absolute = join(source, file);
      const target = join(modules, name, file);
      mkdirSync(dirname(target), { recursive: true });
      if (lstatSync(absolute).isDirectory())
        cpSync(absolute, target, { recursive: true, force: true });
      else copyFileSync(absolute, target);
    }
  };
  copyPackage("better-sqlite3", [
    "package.json",
    "LICENSE",
    "lib",
    "build/Release/better_sqlite3.node",
  ]);
  copyPackage("bindings", ["package.json", "LICENSE.md", "bindings.js"]);
  copyPackage("file-uri-to-path", ["package.json", "LICENSE", "index.js"]);

  writeFileSync(
    join(app, "README.txt"),
    `${options.displayName} v${version} (${options.databaseEngine})\n\n此目录为可替换程序目录，请勿手工修改。\n默认数据根 %LOCALAPPDATA%\\${options.displayName}。\n`,
  );
  const schema = schemaVersionOf(
    join(app, "apps", "server", options.migrationsDirectory),
  );
  const expected = schemaVersionOf(
    join(repoRoot, options.serverDirectory, options.migrationsDirectory),
  );
  if (schema !== expected)
    throw new Error(
      `数据库迁移文件不完整：包内 schema ${schema}，仓库 schema ${expected}`,
    );
  await stageDesktopApp(app, { edition: options.edition, repoRoot });
  return { app, schema };
}

function stageSkill(work, version, options) {
  const root = join(work, "skill");
  const skill = join(root, options.productName);
  mkdirSync(skill, { recursive: true });
  copy(".agents/skills/superpm/SKILL.md", skill, "SKILL.md");
  copy(".agents/skills/superpm/references", skill, "references");
  copy("docs/mcp.md", skill, "docs/mcp.md");
  // 同一份说明按安装产品生成，避免两个 Skill 覆盖或连接另一版默认数据根。
  for (const file of walk(skill).filter((item) =>
    item.relative.endsWith(".md"),
  )) {
    let text = readFileSync(file.absolute, "utf8")
      .replace(/\r+\n/g, "\n")
      .replaceAll("superPM Workbench", options.displayName)
      .replaceAll("%APPDATA%\\superPM\\", `%APPDATA%\\${options.displayName}\\`)
      .replace(
        /%LOCALAPPDATA%\\superPM(?![-A-Za-z0-9])/g,
        `%LOCALAPPDATA%\\${options.displayName}`,
      );
    if (options.edition === "lite")
      text = text.replaceAll("127.0.0.1:3001", "127.0.0.1:3002");
    writeFileSync(file.absolute, text);
  }
  const entry = join(skill, "SKILL.md");
  let skillText = readFileSync(entry, "utf8").replace(
    /^name: superpm$/m,
    `name: ${options.productName}`,
  );
  const editionNotice =
    options.edition === "lite"
      ? `产品固定为 ${options.displayName}（SQLite 单人本地版）。无团队、成员、角色或多人分配功能；个人项目与任务能力保留。默认端口 3002；不要连接完整版的数据根或 MySQL。`
      : `产品固定为 ${options.displayName}（MySQL 团队完整版）。需配置 MySQL；云端和私有部署见部署文档。自动更新与 SQLite 文件备份/迁移不适用于本产品，须使用服务端离线备份及停机部署。`;
  skillText = skillText.replace(/(# [^\n]+\n)/, `$1\n${editionNotice}\n`);
  if (options.edition === "lite") {
    skillText = skillText.replaceAll("127.0.0.1:3001", "127.0.0.1:3002");
    skillText = skillText.replace(
      /^- 项目管理：.*$/m,
      "- 项目管理：个人项目需求、跨日任务、交付验收、结项与项目资料；概览展示执行进度、风险和工时。",
    );
  } else {
    skillText = skillText.replace(
      /^- 本地数据：.*$/m,
      "- 服务端数据：MySQL 数据库和数据根 workspace 文件目录；需独立备份数据库与业务文件。禁止使用 SQLite 数据根迁移、文件式备份或自动回滚更新。",
    );
  }
  writeFileSync(entry, skillText);
  writeFileSync(
    join(skill, "EDITION.txt"),
    `${options.displayName}\n产品：${options.productName}\n数据库：${options.databaseEngine}\n版本：${version}\n默认数据根：%LOCALAPPDATA%\\${options.displayName}\n请使用对应产品的安装目录和 MCP，不连接另一版数据根。\n`,
  );
  writeFileSync(
    join(skill, "INSTALL.txt"),
    `superPM Workbench Skill v${version}

适用：从 GitHub Release 安装包部署的 superPM Workbench。

安装：把 ${options.productName} 目录复制到 AI 客户端的用户级 skills 目录，例如：
  Qoder        %USERPROFILE%\\.qoder\\skills\\${options.productName}
  Claude Code  %USERPROFILE%\\.claude\\skills\\${options.productName}
其他客户端：放入其支持的 skills 目录，或让 AI 直接读取 SKILL.md。

说明：
- 先读 references/install-mode.md，用安装目录的 SuperPM.cmd / Stop.cmd 启停。
- MCP 能力见 references/mcp-guide.md，完整契约见 docs/mcp.md。
- 本包不包含源码、开发脚本或安装包；源码开发按仓库 AGENTS.md 执行。
- 原型任务按原型项目自身的 AGENTS.md 与 prototype-management Skill 执行。
`,
  );
  return skill;
}

async function stageInstall(work, options, appStage, runtime) {
  const install = join(work, "install");
  mkdirSync(join(install, "bin"), { recursive: true });
  mkdirSync(join(install, "runtime"), { recursive: true });
  stageDesktopEntrypoints(install, { edition: options.edition, repoRoot });
  for (const file of ["dual-edition.md", "deploy-server.md", "deploy-linux.md"])
    copy(`docs/${file}`, install);
  if (options.edition === "full")
    copy(".env.example", install, "Full.env.example");
  copyFileSync(
    join(repoRoot, "scripts/install/SuperPM.cmd"),
    join(install, "SuperPM.cmd"),
  );
  copyFileSync(
    join(repoRoot, "scripts/install/Update.cmd"),
    join(install, "Update.cmd"),
  );
  copyFileSync(
    join(repoRoot, "scripts/install/Stop.cmd"),
    join(install, "Stop.cmd"),
  );
  copyFileSync(
    join(repoRoot, "scripts/install/Stop.ps1"),
    join(install, "Stop.ps1"),
  );
  const bundleEntry = async (entry, target) => {
    await build({
      absWorkingDir: repoRoot,
      entryPoints: [join(repoRoot, "scripts/install", entry)],
      outfile: join(install, "bin", target),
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
  };
  await bundleEntry("launcher.mjs", "launcher.mjs");
  await bundleEntry("updater.mjs", "updater.mjs");
  await bundleEntry("move-home.mjs", "move-home.mjs");
  copyFileSync(runtime.node, join(install, "runtime", "node.exe"));
  copyFileSync(runtime.license, join(install, "runtime", "LICENSE"));
  writeFileSync(
    join(install, "runtime", "version.txt"),
    `Node.js v${options.nodeVersion} win-x64\n`,
  );
  cpSync(appStage.app, join(install, "app"), {
    recursive: true,
    force: true,
  });
  writeFileSync(
    join(install, "install.json"),
    `${JSON.stringify(
      {
        name: options.productName,
        edition: options.edition,
        databaseEngine: options.databaseEngine,
        version: options.version,
        platform: "win32-x64",
        schemaVersion: appStage.schema,
        builtAt: new Date().toISOString(),
        updaterVersion: "1.4.0",
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(install, "README.txt"),
    `${options.displayName} v${options.version} (${options.databaseEngine})

启动：${options.edition === "lite" ? "首次双击 Create-Shortcut.cmd 创建桌面图标，之后双击桌面图标或 Desktop.cmd；后台启动后自动打开网页" : "双击 SuperPM.cmd"}
停止：${options.edition === "lite" ? "托盘菜单 → 退出，或 Stop.cmd（关闭浏览器不会停止服务）" : "Stop.cmd（服务无响应时用 Stop.cmd -Force 强制结束）"}
${options.edition === "lite" ? "托盘：打开、重启、查看日志、登录后自动启动（默认关闭）、退出；SuperPM.cmd 保留为前台命令行入口\n" : ""}
更新：${options.edition === "lite" ? "Update.cmd --manifest <Lite 更新清单地址>" : "完成 MySQL 与文件备份后，停机手动替换程序；不使用 Update.cmd"}
数据根：%LOCALAPPDATA%\\${options.displayName}（可用 SUPERPM_HOME 覆盖）
${options.edition === "lite" ? "      可在应用「设置 → 数据存储位置」中修改并迁移 Lite 数据；迁移须独立备份" : "      业务数据位于 MySQL；文件目录与数据库须成套维护，不使用 SQLite 数据根迁移"}
日志：数据根 logs\\ 目录
${options.edition === "full" ? "\nMySQL 完整版：启动前在数据根 .env 配置 SUPERPM_DATABASE_URL 和初始管理员凭据。需先部署 MySQL；服务默认只监听本机，反向代理部署请按 docs/deploy-server.md 配置。先停止 HTTP/MCP，再离线备份 MySQL 与业务文件并替换程序；禁止使用 SQLite 文件式更新器。" : "\nSQLite 本地个人版：默认端口 3002，只监听本机；不支持团队、成员、角色或多人分配。初次启动为独立空数据库，不自动读取旧版本数据。"}
`,
  );
  return install;
}

async function createZip(zipPath, root, prefix) {
  mkdirSync(dirname(zipPath), { recursive: true });
  const zip = new yazl.ZipFile();
  const entries = walk(root);
  for (const entry of entries)
    zip.addFile(entry.absolute, `${prefix}${entry.relative}`, {
      mtime: FIXED_MTIME,
      mode: 0o100644,
    });
  const output = createWriteStream(zipPath);
  const finished = new Promise((done, fail) => {
    output.on("close", done);
    output.on("error", fail);
  });
  zip.outputStream.pipe(output);
  zip.end();
  await finished;
  return { size: statSync(zipPath).size, sha256: await sha256File(zipPath) };
}

async function extractZip(zipPath, targetDir) {
  mkdirSync(targetDir, { recursive: true });
  await new Promise((done, fail) => {
    yauzl.open(zipPath, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return fail(error ?? new Error("无法读取发布包"));
      zip.on("entry", (entry) => {
        const normalized = entry.fileName.replace(/\\/g, "/");
        const segments = normalized.split("/").filter(Boolean);
        if (
          normalized.startsWith("/") ||
          /^[A-Za-z]:/.test(normalized) ||
          segments.some((segment) => segment === "..")
        )
          return fail(new Error(`压缩包路径非法：${entry.fileName}`));
        const target = join(targetDir, ...segments);
        const distance = relative(targetDir, target);
        if (distance.startsWith("..")) return fail(new Error("压缩包路径越界"));
        if (normalized.endsWith("/")) {
          mkdirSync(target, { recursive: true });
          zip.readEntry();
          return;
        }
        mkdirSync(dirname(target), { recursive: true });
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return fail(streamError);
          const output = createWriteStream(target);
          stream.on("error", fail);
          output.on("error", fail);
          output.on("finish", () => output.close(() => zip.readEntry()));
          stream.pipe(output);
        });
      });
      zip.on("end", () => done());
      zip.on("error", fail);
      zip.readEntry();
    });
  });
}

function writeManifest(out, options, manifest, full, update) {
  const baseUrl = `https://github.com/${options.repo}/releases/download/${options.tag}`;
  const result = {
    manifestVersion: 1,
    name: options.productName,
    edition: options.edition,
    databaseEngine: options.databaseEngine,
    version: options.version,
    platform: "win32-x64",
    releasedAt: new Date().toISOString(),
    schemaVersion: manifest.schemaVersion,
    minUpdaterVersion: "1.4.0",
    notes: options.notes || `superPM Workbench v${options.version}`,
    full: {
      file: full.file,
      url: `${baseUrl}/${encodeURIComponent(full.file)}`,
      sha256: full.sha256,
      size: full.size,
    },
    update: {
      file: update.file,
      url: `${baseUrl}/${encodeURIComponent(update.file)}`,
      sha256: update.sha256,
      size: update.size,
    },
  };
  const path = join(out, "update-manifest.json");
  writeFileSync(path, `${JSON.stringify(result, null, 2)}\n`);
  return { path, manifest: result };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`用法：node scripts/release/build-release.mjs [选项]

  --version <版本>        覆盖包版本（默认根 package.json）
  --edition <产品>        full（MySQL）| lite（SQLite）
  --out <目录>            输出目录（默认 release/）
  --node-version <版本>   自带 Node 版本（默认 22.22.0）
  --runtime-source <来源> download | local（默认 download）
  --repo <owner/repo>     GitHub 仓库
  --tag <标签>            Release 标签（默认 workbench-v<版本> / lite-v<版本>）
  --notes <说明>          更新说明
  --no-smoke              跳过安装包冒烟测试
  --skill-only            只生成 AI Skill 包，不构建安装包`);
    return;
  }
  options.tag = options.tag ?? `${options.tagPrefix}${options.version}`;
  if (options.tag !== `${options.tagPrefix}${options.version}`)
    throw new Error("Release 标签必须与产品及版本匹配");
  const out = resolve(options.out);
  const cache = join(repoRoot, ".release-cache");
  // 安装包需要真实执行自带运行时；放在仓库内会被开发环境的写入沙箱限制。
  const work = mkdtempSync(
    join(tmpdir(), `superpm-release-${options.version}-`),
  );
  console.log(`[release] 暂存目录 ${work}`);
  mkdirSync(out, { recursive: true });

  if (options.skillOnly) {
    const skillFile = `${options.productName}-skill-${options.version}.zip`;
    const skillPath = join(out, skillFile);
    console.log("[release] 生成 AI Skill 包…");
    const skill = await createZip(
      skillPath,
      stageSkill(work, options.version, options),
      `${options.productName}/`,
    );
    rmSync(work, { recursive: true, force: true });
    console.log(
      `\n[release] 完成：\n  Skill 包 ${skillPath}（${skill.size} 字节）`,
    );
    return;
  }

  if (!options.skipBuild) {
    console.log(`[release] 构建 v${options.version}…`);
    const env = {
      ...process.env,
      SUPERPM_BUILD_VERSION: options.version,
      SUPERPM_EDITION: options.edition,
    };
    run("npm", ["run", "build", "-w", "@superpm/web"], env);
    run("npm", ["run", "build", "-w", options.serverWorkspace], env);
  }

  const appStage = await stageApp(work, options);
  const runtime = await ensureRuntime(
    cache,
    options.nodeVersion,
    options.runtimeSource,
  );
  const install = await stageInstall(work, options, appStage, runtime);

  const folder = `${options.productName}-${options.version}-win-x64`;
  const fullFile = `${folder}.zip`;
  const updateFile = `${options.productName}-${options.version}-update-win-x64.zip`;
  const fullPath = join(out, fullFile);
  const updatePath = join(out, updateFile);

  console.log("[release] 生成完整安装包…");
  const full = await createZip(fullPath, install, `${folder}/`);
  console.log("[release] 生成增量更新包…");
  const update = await createZip(updatePath, join(install, "app"), "app/");
  const repairStage = join(work, "mcp-update-repair");
  mkdirSync(repairStage, { recursive: true });
  copyFileSync(
    join(install, "bin", "updater.mjs"),
    join(repairStage, "updater.mjs"),
  );
  writeFileSync(
    join(repairStage, "使用说明.txt"),
    `${options.displayName} 更新器 v${options.version}（更新器 1.4.0）

本工具仅供相同产品的新安装版维护。禁止复制到另一产品或旧 superPM 1.3 安装目录。

${options.edition === "full" ? "MySQL 完整版：此更新器明确禁止 SQLite 文件式自动更新和回滚。请先执行服务端离线备份，再停机替换部署包。" : "SQLite 个人版：建议直接使用完整安装包自带的 bin/updater.mjs。应用内检查更新会限定 lite-v 发布渠道，安装前核对产品身份、文件摘要并备份数据库及工作区。"}

本包不执行数据迁移；不要改动原型目录。
`,
  );
  const repairFile = `${options.productName}-updater-${options.version}.zip`;
  const repairPath = join(out, repairFile);
  console.log("[release] 生成更新器修复包…");
  const repair = await createZip(repairPath, repairStage, "");
  const skillFile = `${options.productName}-skill-${options.version}.zip`;
  const skillPath = join(out, skillFile);
  console.log("[release] 生成 AI Skill 包…");
  const skill = await createZip(
    skillPath,
    stageSkill(work, options.version, options),
    `${options.productName}/`,
  );
  const manifest = writeManifest(
    out,
    options,
    { schemaVersion: appStage.schema },
    { file: fullFile, ...full },
    { file: updateFile, ...update },
  );

  if (options.smoke) {
    console.log("[release] 解压完整安装包并执行冒烟测试…");
    const smokeRoot = join(work, "smoke");
    await extractZip(fullPath, smokeRoot);
    const result = spawnSync(
      process.execPath,
      [
        join(repoRoot, "scripts/release/smoke-test.mjs"),
        "--install",
        join(smokeRoot, folder),
        "--json",
      ],
      { stdio: "inherit", cwd: repoRoot, env: process.env },
    );
    if (result.status !== 0) throw new Error("安装包冒烟测试失败");
  }

  rmSync(work, { recursive: true, force: true });
  console.log(
    `\n[release] 完成：\n  完整包 ${fullPath}（${full.size} 字节）\n  更新包 ${updatePath}（${update.size} 字节）\n  Skill 包 ${skillPath}（${skill.size} 字节）\n  MCP 修复包 ${repairPath}（${repair.size} 字节）\n  清单   ${manifest.path}`,
  );
}

await main();
