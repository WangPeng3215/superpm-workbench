import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import {
  assertDataRootAvailable,
  defaultDataHome,
  ensureProductDataRoot,
  isPackagedRoot,
  resolveDataRoot,
  type DataRootResolution,
} from "@superpm/shared/data-root";

export { isPackagedRoot };
// This executable's product cannot be selected by a caller.
process.env.SUPERPM_EDITION = "lite";
if (process.env.SUPERPM_MODE === "server")
  throw new Error(
    "SQLite Lite 只支持本机个人使用，不能设置 SUPERPM_MODE=server",
  );
function findProjectRoot() {
  let directory = dirname(fileURLToPath(import.meta.url));
  while (true) {
    const manifest = join(directory, "package.json");
    if (
      existsSync(manifest) &&
      ["superpm-workbench", "superpm-workbench-lite"].includes(
        JSON.parse(readFileSync(manifest, "utf8")).name,
      )
    )
      return directory;
    const parent = dirname(directory);
    if (parent === directory)
      throw new Error("找不到 superpm-workbench 项目根目录");
    directory = parent;
  }
}
export const projectRoot = findProjectRoot();
export const isPackagedInstall = isPackagedRoot(projectRoot);
export const developmentHome = join(projectRoot, ".local", "lite");
export const installRoot = resolve(
  process.env.SUPERPM_INSTALL_ROOT ||
    (isPackagedInstall ? dirname(projectRoot) : projectRoot),
);
export const defaultHomePath = defaultDataHome;

/**
 * 解析当前进程的数据根。
 * 优先级：SUPERPM_HOME > Lite 配置指针 > Lite 平台目录；开发默认 .local/lite。
 */
export function resolveAppDataRoot(
  env: NodeJS.ProcessEnv = process.env,
): DataRootResolution {
  return resolveDataRoot({
    env: { ...env, SUPERPM_EDITION: "lite" },
    packaged: isPackagedInstall,
    developmentRoot: developmentHome,
  });
}

// Only personal data-home settings are loaded in development.
// Process environment values keep priority over the Lite data-home .env.
export function loadEnv(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const original = { ...env };
  env.SUPERPM_EDITION = "lite";
  // Never inherit Full's developer .env or default workspace.
  if (isPackagedRoot(root))
    config({ path: join(root, ".env"), quiet: true, processEnv: env });
  const resolution = resolveDataRoot({
    env,
    packaged: isPackagedRoot(root),
    developmentRoot: join(root, ".local", "lite"),
  });
  if (!original.SUPERPM_HOME && resolution.source !== "env")
    env.SUPERPM_HOME = resolution.home;
  config({
    path: join(resolution.home, ".env"),
    quiet: true,
    override: true,
    processEnv: env,
  });
  // override 无法区分进程变量与项目根 .env，这里恢复进程变量原始值。
  for (const [key, value] of Object.entries(original))
    if (value !== undefined) env[key] = value;
  env.SUPERPM_EDITION = "lite";
  if (resolution.source === "development") {
    // A data-home .env cannot redirect the product into another workspace.
    delete env.SUPERPM_HOME;
    delete env.SUPERPM_HOME_SOURCE;
  } else {
    env.SUPERPM_HOME = resolution.home;
    env.SUPERPM_HOME_SOURCE = resolution.source;
  }
  assertDataRootAvailable(resolution, env);
  return resolution.home;
}
export const appHome = loadEnv(projectRoot);
if (process.env.SUPERPM_MODE === "server")
  throw new Error(
    "SQLite Lite 只支持本机个人使用，不能设置 SUPERPM_MODE=server",
  );
export const homePath = appHome ?? developmentHome;
ensureProductDataRoot(homePath, { ...process.env, SUPERPM_EDITION: "lite" });
// 旧安装目录中可能保存着 data/、workspace/ 与 .env；发布包升级后由启动器指向原安装根。
export const legacyRoot = resolve(
  process.env.SUPERPM_LEGACY_ROOT || projectRoot,
);
// 本地默认程序打开（补充文档 5.4）：服务仅监听 127.0.0.1，默认开启；
// 在远程/共享部署等不希望触发本机程序的场景可显式设为 0、false 或 off 关闭。
export function resolveAllowSystemOpen(value?: string): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized !== "0" && normalized !== "false" && normalized !== "off";
}
export const allowSystemOpen = resolveAllowSystemOpen(
  process.env.SUPERPM_ALLOW_SYSTEM_OPEN,
);
/** SQLite Lite always stays on a loopback interface. */
export function resolveListenHost(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const host = env.SUPERPM_HOST?.trim();
  if (host && !["127.0.0.1", "::1"].includes(host))
    throw new Error("SQLite Lite 仅支持本机回环地址（127.0.0.1 或 ::1）");
  return host ? host : "127.0.0.1";
}
/**
 * Web 静态产物目录：默认仓库内 apps/web/dist。
 * 部署到托管环境时常把前端产物放在别处（服务端 bundle 与前端产物分开上传），
 * 用 SUPERPM_WEB_DIR 指定相对项目根的路径或绝对路径。
 */
export function resolveWebRoot(env: NodeJS.ProcessEnv = process.env): string {
  const fallback = join(
    projectRoot,
    "apps",
    "web",
    isPackagedInstall ? "dist" : "dist-lite",
  );
  const configured = env.SUPERPM_WEB_DIR?.trim();
  if (!configured) return fallback;
  return isAbsolute(configured)
    ? resolve(configured)
    : resolve(projectRoot, configured);
}
/** The personal edition never permits additional accounts. */
export function resolveRegistrationEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return false;
}
function readAppVersion(): string {
  try {
    const manifest = JSON.parse(
      readFileSync(join(projectRoot, "package.json"), "utf8"),
    ) as { version?: unknown };
    return typeof manifest.version === "string" ? manifest.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}
// 根 package.json 是版本号唯一来源；服务端、MCP 与 Web 构建都从这里取。
export const appVersion = readAppVersion();
function resolveSetting(base: string, value: string): string {
  return isAbsolute(value) ? resolve(value) : resolve(base, value);
}
export function defaultPaths() {
  const base = homePath;
  return {
    databasePath: join(
      resolveSetting(base, process.env.SUPERPM_DATA_DIR || "data"),
      "superpm.sqlite",
    ),
    workspacePath: resolveSetting(
      base,
      process.env.SUPERPM_WORKSPACE_DIR || "workspace",
    ),
  };
}
export function ensurePaths(databasePath: string, workspacePath: string) {
  if (databasePath !== ":memory:")
    mkdirSync(dirname(databasePath), { recursive: true });
  mkdirSync(workspacePath, { recursive: true });
}
