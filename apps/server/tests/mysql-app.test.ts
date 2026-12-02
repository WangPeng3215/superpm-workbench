import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";

let app: FastifyInstance | undefined;
let root: string | undefined;
afterEach(async () => {
  await app?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});
it.skipIf(!mysqlTestEnabled)(
  "serves the application through its MySQL runtime",
  async () => {
    root = mkdtempSync(join(tmpdir(), "superpm-mysql-app-"));
    app = await createApp({
      databasePath: join(root, "legacy-unused.sqlite"),
      workspacePath: join(root, "workspace"),
      database: await createMysqlTestDatabase(),
      logger: false,
      serveWeb: false,
    } as Parameters<typeof createApp>[0]);
    const health = await app.inject("/api/health");
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ edition: "full", databaseEngine: "mysql" });
  },
);
