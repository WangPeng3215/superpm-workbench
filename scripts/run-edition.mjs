import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import concurrently from "concurrently";

const [edition, action] = process.argv.slice(2);
if (!["full", "lite"].includes(edition))
  throw new Error("Edition must be full or lite");
if (!["dev", "build", "start", "mcp", "backup", "config"].includes(action))
  throw new Error("Action must be dev, build, start, mcp, backup or config");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspace =
  edition === "lite" ? "@superpm/server-lite" : "@superpm/server";
const development = action === "dev" || action === "config";
const backendPort =
  process.env.PORT ||
  process.env.SUPERPM_API_PORT ||
  (edition === "lite" ? "3002" : development ? "13317" : "3001");
const env = {
  ...process.env,
  SUPERPM_EDITION: edition,
  PORT: backendPort,
  SUPERPM_API_PORT: backendPort,
  SUPERPM_WEB_PORT:
    process.env.SUPERPM_WEB_PORT || (edition === "lite" ? "5174" : "5175"),
};
// CLI modes inherit only their product's data root; no legacy data is copied.
env.SUPERPM_HOME ||= join(root, ".local", edition);
if (action === "config") {
  process.stdout.write(
    JSON.stringify({
      edition,
      workspace,
      port: env.PORT,
      webPort: env.SUPERPM_WEB_PORT,
      home: env.SUPERPM_HOME,
    }) + "\n",
  );
} else if (action === "dev") {
  const { result } = concurrently(
    [
      { name: "server", command: `npm run dev -w ${workspace}`, env },
      { name: "web", command: "npm run dev -w @superpm/web", env },
    ],
    {
      cwd: root,
      killOthersOn: ["failure", "success"],
      prefixColors: ["cyan", "green"],
    },
  );
  await result.catch(() => {
    process.exitCode = 1;
  });
} else {
  const npmCli =
    process.env.npm_execpath ||
    join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  async function npm(args) {
    const child = spawn(process.execPath, [npmCli, ...args], {
      cwd: root,
      env,
      stdio: "inherit",
    });
    for (const signal of ["SIGINT", "SIGTERM"])
      process.once(signal, () => child.kill(signal));
    const status = await new Promise((done, fail) => {
      child.once("error", fail);
      child.once("exit", (code) => done(code ?? 1));
    });
    if (status !== 0) process.exit(Number(status));
  }
  if (action === "build") await npm(["run", "build", "-w", "@superpm/web"]);
  await npm(["run", action, "-w", workspace, "--", ...process.argv.slice(4)]);
}
