import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Local bridge for Codex sessions which do not have the refreshed MCP tools.
// The token is read only from stdin, never from argv, a URL, or a file.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const command = args.shift();
const workflowTools = new Map([
  ["create-workflow", "sop.workflow.create"],
  ["list-workflows", "sop.workflow.list"],
  ["get-workflow", "sop.workflow.get"],
  ["update-workflow", "sop.workflow.update"],
]);
const readCommands = new Set([
  "get",
  "current",
  "list-workflows",
  "get-workflow",
]);
const controlCommands = new Set([
  "update-workflow",
  "create-workflow",
  "takeover",
  "input",
  "confirm",
  "skip",
  "return",
  "lifecycle",
  "start",
  "resume",
  "check-capabilities",
]);
function option(name) {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error("INVALID_ARGUMENTS");
  args.splice(index, 2);
  return value;
}
let client;
try {
  const home = option("--home");
  const file = option("--file");
  if (
    args.length ||
    (!readCommands.has(command) &&
      command !== "submit" &&
      !controlCommands.has(command)) ||
    (["submit", ...controlCommands].includes(command) && !file) ||
    (command === "current" && !!file)
  )
    throw new Error("INVALID_ARGUMENTS");
  const entry = resolve(root, "apps/server/dist/mcp/stdio.js");
  if (!existsSync(entry)) throw new Error("BUILD_REQUIRED");
  const configuredHome = home || process.env.SUPERPM_HOME;
  if (configuredHome) {
    try {
      const path = resolve(configuredHome);
      if (!statSync(path).isDirectory() || readdirSync(path).length === 0)
        throw new Error("SOP_HOME_UNAVAILABLE");
    } catch {
      throw new Error("SOP_HOME_UNAVAILABLE");
    }
  }
  // Older stdio builds ignore bridge mode and can run legacy home migration.
  if (!readFileSync(entry, "utf8").includes("SUPERPM_SOP_BRIDGE"))
    throw new Error("BUILD_REQUIRED");
  const executionToken = readFileSync(0, "utf8").trim();
  const harnessMode = /^sop_harness_[A-Za-z0-9_-]{43}$/.test(executionToken);
  const legacyMode = /^sop_[A-Za-z0-9_-]{43}$/.test(executionToken);
  if (!harnessMode && !legacyMode) throw new Error("INVALID_CREDENTIAL");
  if (
    (workflowTools.has(command) || ["current", "takeover"].includes(command)) &&
    !harnessMode
  )
    throw new Error("INVALID_CREDENTIAL");
  if (
    !["current", "list-workflows"].includes(command) &&
    (harnessMode || command !== "get") &&
    !file
  )
    throw new Error("INVALID_ARGUMENTS");
  const submission = file
    ? JSON.parse(readFileSync(resolve(file), "utf8").replace(/^\uFEFF/, ""))
    : {};
  if (submission.executionToken !== undefined)
    throw new Error("INVALID_ARGUMENTS");
  const env = Object.fromEntries(
    Object.entries(process.env).filter((entry) => entry[1] !== undefined),
  );
  if (home) env.SUPERPM_HOME = resolve(home);
  // The stdio entry validates its resolved, existing SOP database before startup.
  env.SUPERPM_SOP_BRIDGE = "1";
  if (harnessMode) env.SUPERPM_SOP_HARNESS_TOKEN = executionToken;
  // Harness get is read-only; mutations require the explicit local write switch.
  env.SUPERPM_MCP_WRITE = readCommands.has(command) ? "0" : "1";
  client = new Client({ name: "superpm-sop-codex-bridge", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    cwd: root,
    env,
    stderr: "pipe",
  });
  // Recognize only this fixed safe startup error; never forward server details.
  let unavailableHome = false;
  transport.stderr?.on("data", (chunk) => {
    if (chunk.toString().includes("SOP_HOME_UNAVAILABLE"))
      unavailableHome = true;
  });
  try {
    await client.connect(transport);
  } catch (error) {
    if (unavailableHome) throw new Error("SOP_HOME_UNAVAILABLE");
    throw error;
  }
  const toolArguments = harnessMode
    ? submission
    : { ...submission, executionToken };
  const result = await client.callTool({
    name: workflowTools.has(command)
      ? workflowTools.get(command)
      : command === "check-capabilities"
        ? "superpm_sop_check_capabilities"
        : `sop.execution.${command}`,
    arguments: toolArguments,
  });
  if (result.isError) {
    process.stdout.write(JSON.stringify(result) + "\n");
    process.exitCode = 1;
  } else {
    process.stdout.write(
      JSON.stringify(result.structuredContent ?? result.content, null, 2) +
        "\n",
    );
  }
} catch (error) {
  const known = new Set([
    "INVALID_ARGUMENTS",
    "BUILD_REQUIRED",
    "INVALID_CREDENTIAL",
    "SOP_HOME_UNAVAILABLE",
  ]);
  const code = known.has(error?.message) ? error.message : "SOP_BRIDGE_FAILED";
  const message =
    code === "BUILD_REQUIRED"
      ? "先执行 npm run build -w @superpm/server"
      : code === "SOP_HOME_UNAVAILABLE"
        ? "指定的数据根不存在或为空；请选择已经运行 superPM 并签发本次 SOP 凭据的数据根。"
        : "使用 start、resume、get、submit、check-capabilities、input、confirm、skip、return 或 lifecycle；Harness 绑定或旧执行凭据从标准输入传入，Harness 请求与写操作参数通过 --file <request.json> 提供。";
  process.stderr.write(JSON.stringify({ error: { code, message } }) + "\n");
  process.exitCode = 1;
} finally {
  await client?.close();
}
