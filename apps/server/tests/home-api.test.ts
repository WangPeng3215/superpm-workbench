import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";
import { businessDate } from "../src/services/business-time.js";
import { authedInject } from "./auth-helper.js";

describe("personal home HTTP API", () => {
  let app: FastifyInstance;
  let directory: string;
  const now = new Date("2026-12-05T05:00:00.000Z");
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-home-api-"));
    app = await createApp({
      databasePath: join(directory, "test.sqlite"),
      workspacePath: join(directory, "workspace"),
      logger: false,
      serveWeb: false,
      dailyTaskNow: () => now,
    });
  });
  afterEach(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  it("requires an authenticated session", async () => {
    expect((await app.inject("/api/home")).statusCode).toBe(401);
  });
  it("returns a dated empty view and rejects malformed or unknown query fields", async () => {
    await authedInject(app);
    const response = await app.inject("/api/home");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      date: businessDate(now),
      todayDate: businessDate(now),
      today: { total: 0, items: [], completedCount: 0, estimatedMinutes: 0 },
      dueSoon: { total: 0, items: [] },
      inProgress: { total: 0, items: [] },
    });
    expect((await app.inject("/api/home?date=2026-02-30")).statusCode).toBe(
      400,
    );
    expect((await app.inject("/api/home?userId=2")).statusCode).toBe(400);
    expect((await app.inject("/api/home?date=2026-12-04")).json().date).toBe(
      "2026-12-04",
    );
  });
});
