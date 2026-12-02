import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Set all data/config paths before importing the backend: never open daily data.
const home = mkdtempSync(join(tmpdir(), "superpm-lite-browser-"));
process.env.SUPERPM_EDITION = "lite";
process.env.SUPERPM_MODE = "local";
process.env.SUPERPM_HOME = home;
process.env.SUPERPM_HOME_SOURCE = "env";
process.env.SUPERPM_CONFIG_DIR = join(home, "config");
process.env.SUPERPM_ADMIN_PASSWORD = "admin123";
process.env.SUPERPM_WEB_DIR = resolve("apps/web/dist-lite");
if (!existsSync(join(process.env.SUPERPM_WEB_DIR, "index.html")))
  throw new Error("先执行 npm run build:lite，浏览器验收需要 Lite 前端产物");

const { createApp } = await import("../apps/server-lite/src/app.js");
const app = await createApp({
  databasePath: join(home, "data", "superpm.sqlite"),
  workspacePath: join(home, "workspace"),
  logger: false,
  serveWeb: true,
});
await app.listen({ host: "127.0.0.1", port: 3013 });
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await app.close();
  // Retain the isolated home to diagnose failures; it contains fixture data only.
  process.exit(0);
}
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
