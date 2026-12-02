import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";
import {
  resolveListenHost,
  resolveRegistrationEnabled,
  loadEnv,
} from "../src/config/index.js";
import { createServiceContainer } from "../src/services/container.js";
import { McpWriteService } from "../src/services/mcp-writes.js";
import { buildMcpTools } from "../src/services/mcp-gateway.js";

describe("SQLite Lite personal product", () => {
  let app: FastifyInstance;
  let directory: string;
  let cookie: string;
  let ownerId: number;
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-lite-test-"));
    app = await createApp({
      databasePath: join(directory, "personal.sqlite"),
      workspacePath: join(directory, "workspace"),
      logger: false,
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: "admin123" },
    });
    expect(login.statusCode, login.body).toBe(200);
    ownerId = login.json().id;
    cookie = login.cookies.map((x) => `${x.name}=${x.value}`).join("; ");
  });
  afterEach(async () => {
    await app?.close();
  });
  it("advertises SQLite personal capabilities and disables registration", async () => {
    expect((await app.inject("/api/health")).json()).toMatchObject({
      status: "ok",
      edition: "lite",
      databaseEngine: "sqlite",
      schemaVersion: 28,
    });
    expect((await app.inject("/api/auth/config")).json()).toMatchObject({
      registrationEnabled: false,
    });
    expect(
      resolveRegistrationEnabled({ SUPERPM_ALLOW_REGISTRATION: "1" }),
    ).toBe(false);
  });
  it("rejects direct collaboration endpoints while retaining personal project creation", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { cookie },
      payload: { name: "Personal delivery" },
    });
    expect(created.statusCode, created.body).toBe(201);
    const projectId = created.json().project.id;
    expect(created.json().project.ownerUserId).toBe(ownerId);
    expect(created.json().capabilities.canManageMembers).toBe(false);
    const cases = [
      [
        "POST",
        "/api/auth/register",
        { username: "another", password: "secret123" },
      ],
      ["GET", "/api/team", undefined],
      ["GET", "/api/team/members", undefined],
      ["GET", "/api/admin/users", undefined],
      ["GET", `/api/projects/${projectId}/member-candidates`, undefined],
      [
        "POST",
        `/api/projects/${projectId}/members`,
        { userId: ownerId, roles: ["owner"], expectedVersion: 1 },
      ],
      [
        "PATCH",
        `/api/projects/${projectId}/leads`,
        {
          ownerUserId: ownerId,
          productOwnerUserId: ownerId,
          expectedVersion: 1,
        },
      ],
    ] as const;
    for (const [method, url, payload] of cases) {
      const response = await app.inject({
        method,
        url,
        headers: { cookie },
        ...(payload ? { payload } : {}),
      });
      expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(
        403,
      );
      expect(response.json().error.code).toBe("EDITION_UNAVAILABLE");
    }
  });
  it("persists a personal project and self-owned project task across restart", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { cookie },
      payload: { name: "Daily personal work" },
    });
    const projectId = created.json().project.id;
    const task = await app.inject({
      method: "POST",
      url: `/api/projects/${projectId}/tasks`,
      headers: { cookie },
      payload: {
        title: "Write plan",
        type: "development",
        assigneeUserId: ownerId,
        confirmerUserId: ownerId,
      },
    });
    expect(task.statusCode, task.body).toBe(201);
    const other = await app.inject({
      method: "POST",
      url: `/api/projects/${projectId}/tasks`,
      headers: { cookie },
      payload: {
        title: "Cannot assign another person",
        type: "development",
        assigneeUserId: 999,
        confirmerUserId: ownerId,
      },
    });
    expect(other.statusCode, other.body).toBe(403);
    expect(other.json().error.code).toBe("EDITION_UNAVAILABLE");
    await app.close();
    app = await createApp({
      databasePath: join(directory, "personal.sqlite"),
      workspacePath: join(directory, "workspace"),
      logger: false,
    });
    const detail = await app.inject({
      url: `/api/projects/${projectId}`,
      headers: { cookie },
    });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().project.name).toBe("Daily personal work");
    expect(
      (
        await app.inject({
          url: `/api/projects/${projectId}/tasks`,
          headers: { cookie },
        })
      ).json().items,
    ).toHaveLength(1);
  });
  it("keeps full and personal sessions separate", async () => {
    expect(cookie.startsWith("superpm_lite_token=")).toBe(true);
    const response = await app.inject({
      url: "/api/auth/me",
      headers: {
        cookie: cookie.replace("superpm_lite_token", "superpm_token"),
      },
    });
    expect(response.statusCode).toBe(401);
  });
  it("gives local MCP the same fixed owner context as HTTP for personal project requirements", async () => {
    const project = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { cookie },
      payload: { name: "MCP personal project" },
    });
    const requirement = await app.inject({
      method: "POST",
      url: "/api/requirements",
      headers: { cookie },
      payload: {
        name: "Project requirement via local MCP",
        proposedAt: "2026-12-02",
        projectId: project.json().project.id,
      },
    });
    expect(requirement.statusCode, requirement.body).toBe(201);
    const requirementId =
      requirement.json().requirement?.id ?? requirement.json().id;
    const container = createServiceContainer({
      databasePath: join(directory, "personal.sqlite"),
      workspacePath: join(directory, "workspace"),
    });
    try {
      const gateway = buildMcpTools({
        ...container,
        writes: new McpWriteService(container.db),
        localOwnerScope: () => ({
          userId: ownerId,
          isAdmin: true,
          isLocalOwner: true,
        }),
      });
      const result = gateway.call("requirement.get", { id: requirementId });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(JSON.stringify(result)).toContain(
        "Project requirement via local MCP",
      );
      expect(gateway.call("note.create", { title: "Disabled write" }).ok).toBe(
        false,
      );
    } finally {
      container.close();
    }
  });
  it("lets one person execute and approve a project task", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { cookie },
      payload: { name: "Personal task lifecycle" },
    });
    const project = created.json().project;
    const activated = await app.inject({
      method: "POST",
      url: `/api/projects/${project.id}/lifecycle`,
      headers: { cookie },
      payload: { action: "start", expectedVersion: project.version },
    });
    expect(activated.statusCode, activated.body).toBe(200);
    let task = (
      await app.inject({
        method: "POST",
        url: `/api/projects/${project.id}/tasks`,
        headers: { cookie },
        payload: {
          title: "Write and review myself",
          type: "development",
          assigneeUserId: ownerId,
          confirmerUserId: ownerId,
        },
      })
    ).json();
    for (const action of ["start", "submit", "approve"]) {
      const response = await app.inject({
        method: "POST",
        url: `/api/project-tasks/${task.id}/actions`,
        headers: { cookie },
        payload: {
          action,
          expectedVersion: task.version,
          ...(action === "submit"
            ? { summary: "Verified personally", evidence: [] }
            : {}),
        },
      });
      expect(response.statusCode, response.body).toBe(200);
      task = response.json();
    }
    expect(task.status).toBe("completed");
  });
  it("refuses non-loopback Lite listen addresses", () => {
    for (const host of ["0.0.0.0", "192.168.1.5", "::"])
      expect(() => resolveListenHost({ SUPERPM_HOST: host })).toThrow(
        /本机|回环/,
      );
    expect(resolveListenHost({})).toBe("127.0.0.1");
  });
  it("loads only its personal development .env and ignores Full settings", () => {
    const root = join(directory, "repository");
    mkdirSync(join(root, ".local", "lite"), { recursive: true });
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "superpm-workbench", workspaces: ["apps/*"] }),
    );
    writeFileSync(
      join(root, ".env"),
      "SUPERPM_MODE=server\nSUPERPM_HOME=D:/never-use-full\nSUPERPM_MYSQL_DATABASE=full-db\n",
    );
    writeFileSync(
      join(root, ".local/lite/.env"),
      "PORT=3002\nSUPERPM_ADMIN_PASSWORD=personal-secret\nSUPERPM_HOME=D:/never-follow-nested-home\n",
    );
    const env: NodeJS.ProcessEnv = {};
    expect(loadEnv(root, env)).toBe(join(root, ".local", "lite"));
    expect(env.SUPERPM_ADMIN_PASSWORD).toBe("personal-secret");
    expect(env.SUPERPM_MODE).toBeUndefined();
    expect(env.SUPERPM_MYSQL_DATABASE).toBeUndefined();
    expect(env.SUPERPM_HOME).toBeUndefined();
  });
});
