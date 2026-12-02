// Run after building: node apps/server-lite/tests/bundle-smoke.mjs
// Optionally pass an extracted release's app/apps/server directory to test it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const serverDirectory = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = join(serverDirectory, "dist/index.js");
const mcpEntry = join(serverDirectory, "dist/mcp/stdio.js");
assert.ok(existsSync(entry), "Build the Lite server before this smoke test");
assert.ok(existsSync(mcpEntry), "The built Lite MCP entry is missing");
const home = mkdtempSync(join(tmpdir(), "superpm-lite-bundle-"));
const port = await new Promise((resolvePort, reject) => {
  const socket = createServer();
  socket.once("error", reject);
  socket.listen(0, "127.0.0.1", () => {
    const address = socket.address();
    socket.close((error) => {
      if (error) reject(error);
      else resolvePort(address.port);
    });
  });
});
const env = {
  ...process.env,
  SUPERPM_EDITION: "lite",
  SUPERPM_HOME: home,
  SUPERPM_CONFIG_DIR: join(home, "config"),
  SUPERPM_HOST: "127.0.0.1",
  SUPERPM_DATA_DIR: "data",
  SUPERPM_WORKSPACE_DIR: "workspace",
  SUPERPM_ADMIN_PASSWORD: "smoke-personal-only",
  SUPERPM_MCP_WRITE: "0",
  PORT: String(port),
};
delete env.SUPERPM_MODE;
delete env.SUPERPM_HOME_SOURCE;
const origin = `http://127.0.0.1:${port}`;
let child;
let client;
let transport;
let output = "";
const checks = [];

async function start() {
  child = spawn(process.execPath, [entry], {
    cwd: serverDirectory,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (value) => {
    output = (output + value).slice(-6000);
  });
  child.stderr.on("data", (value) => {
    output = (output + value).slice(-6000);
  });
  let spawnError;
  child.once("error", (error) => {
    spawnError = error;
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(`Lite process exited before becoming ready: ${output}`);
    try {
      const response = await fetch(`${origin}/api/health`);
      if (response.ok) return await response.json();
    } catch {
      /* Wait for this process's listening socket. */
    }
    await delay(100);
  }
  throw new Error(`Timed out starting Lite: ${output}`);
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exiting = new Promise((resolveExit) => child.once("exit", resolveExit));
  child.kill("SIGTERM");
  const force = setTimeout(() => child.kill("SIGKILL"), 5000);
  try {
    await exiting;
  } finally {
    clearTimeout(force);
  }
}
async function request(
  path,
  { cookie, body, status = 200, method = "GET" } = {},
) {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  assert.equal(
    response.status,
    status,
    `${method} ${path}: ${JSON.stringify(data)}`,
  );
  return { response, data };
}
function toolData(result) {
  assert.ok(!result.isError, "MCP tool returned an error");
  return (
    result.structuredContent ??
    JSON.parse(result.content.find((item) => item.type === "text").text)
  );
}

try {
  const health = await start();
  assert.equal(health.edition, "lite");
  assert.equal(health.databaseEngine, "sqlite");
  assert.equal(health.schemaVersion, 27);
  checks.push("SQLite bundle health");
  const marker = JSON.parse(
    readFileSync(join(home, ".superpm-product.json"), "utf8"),
  );
  assert.deepEqual(marker, {
    name: "superpm-workbench-lite",
    edition: "lite",
    databaseEngine: "sqlite",
  });
  checks.push("product data-root marker");
  const login = await request("/api/auth/login", {
    method: "POST",
    body: { username: "admin", password: env.SUPERPM_ADMIN_PASSWORD },
  });
  const cookie = login.response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(
    cookie?.startsWith("superpm_lite_token="),
    "Expected isolated Lite session",
  );
  checks.push("local login");
  const created = await request("/api/projects", {
    method: "POST",
    cookie,
    status: 201,
    body: { name: "Bundle personal project" },
  });
  const project = created.data.project;
  assert.equal(created.data.capabilities.canManageMembers, false);
  checks.push("personal project");
  const requirement = await request("/api/requirements", {
    method: "POST",
    cookie,
    status: 201,
    body: {
      name: "Bundle requirement",
      proposedAt: "2026-12-02",
      projectId: project.id,
    },
  });
  const requirementId = requirement.data.requirement?.id ?? requirement.data.id;
  assert.ok(requirementId);
  checks.push("project requirement");
  const collaboration = await request("/api/team", { cookie, status: 403 });
  assert.equal(collaboration.data.error.code, "EDITION_UNAVAILABLE");
  checks.push("collaboration API gate");
  await stop();
  await start();
  const persisted = await request(`/api/projects/${project.id}`, { cookie });
  assert.equal(persisted.data.project.name, project.name);
  checks.push("restart persistence");
  await stop();

  transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcpEntry],
    cwd: serverDirectory,
    env: Object.fromEntries(
      Object.entries(env).filter(([, value]) => typeof value === "string"),
    ),
    stderr: "pipe",
  });
  client = new Client({ name: "lite-bundle-smoke", version: "1.0.0" });
  await client.connect(transport);
  const info = toolData(
    await client.callTool({ name: "system.info", arguments: {} }),
  );
  assert.equal(info.name, "superpm-workbench-lite");
  assert.equal(info.edition, "lite");
  assert.equal(info.databaseEngine, "sqlite");
  checks.push("MCP SQLite identity");
  const result = toolData(
    await client.callTool({
      name: "requirement.get",
      arguments: { id: requirementId },
    }),
  );
  assert.ok(JSON.stringify(result).includes("Bundle requirement"));
  checks.push("MCP personal project read");
  const tools = await client.listTools();
  assert.ok(!tools.tools.some((tool) => tool.name === "note.create"));
  checks.push("MCP write disabled");
  console.log(
    JSON.stringify({ ok: true, checks, isolatedHome: home, port }, null, 2),
  );
} finally {
  await client?.close();
  await transport?.close();
  await stop();
}
