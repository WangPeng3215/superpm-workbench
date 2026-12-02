import { describe, createApp } from "./mysql-legacy-helper.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type {
  OptimizationPoint,
  OptimizationPointConversion,
  OptimizationPointSummary,
  Requirement,
  RequirementListResult,
  RequirementOptimizationPointRef,
} from "@superpm/shared";

import { authedInject } from "./auth-helper.js";

describe("optimization points HTTP API", () => {
  let app: FastifyInstance;
  let directory: string;
  let workspacePath: string;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "superpm-optimization-"));
    workspacePath = join(directory, "workspace");
    app = await createApp({
      databasePath: join(directory, "test.sqlite"),
      workspacePath,
      logger: false,
      serveWeb: false,
    });
    await authedInject(app);
  });

  afterEach(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function payload(overrides: Record<string, unknown> = {}) {
    return {
      name: "需求列表操作繁琐",
      module: "需求管理",
      description:
        "需求列表的批量操作需要逐行点击，效率偏低。\n优化思路：增加行内快捷操作与批量选择。",
      descriptionHtml:
        "<p>需求列表的批量操作需要逐行点击，效率偏低。</p><p>优化思路：增加行内快捷操作与批量选择。</p>",
      remark: "",
      ...overrides,
    };
  }

  async function createPoint(
    overrides: Record<string, unknown> = {},
  ): Promise<OptimizationPoint> {
    const response = await app.inject({
      method: "POST",
      url: "/api/optimization-points",
      payload: payload(overrides),
    });
    expect(response.statusCode).toBe(201);
    return response.json<OptimizationPoint>();
  }

  it("requires a session", async () => {
    const bare = await createApp({
      databasePath: join(directory, "bare.sqlite"),
      workspacePath: join(directory, "bare-workspace"),
      logger: false,
      serveWeb: false,
    });
    try {
      expect((await bare.inject("/api/optimization-points")).statusCode).toBe(
        401,
      );
      expect(
        (
          await bare.inject({
            method: "POST",
            url: "/api/optimization-points",
            payload: payload(),
          })
        ).statusCode,
      ).toBe(401);
    } finally {
      await bare.close();
    }
  });

  it("creates a pending point and allows an empty module", async () => {
    const created = await createPoint({ module: "" });
    expect(created.status).toBe("pending");
    expect(created.module).toBe("");
    expect(created.requirement).toBeNull();
    expect(created.createdAt).toBe(created.updatedAt);

    const detail = await app.inject(`/api/optimization-points/${created.id}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json<OptimizationPoint>()).toMatchObject({
      id: created.id,
      description:
        "需求列表的批量操作需要逐行点击，效率偏低。\n优化思路：增加行内快捷操作与批量选择。",
      descriptionHtml:
        "<p>需求列表的批量操作需要逐行点击，效率偏低。</p><p>优化思路：增加行内快捷操作与批量选择。</p>",
    });
  });

  it("rejects an empty name or description", async () => {
    const noName = await app.inject({
      method: "POST",
      url: "/api/optimization-points",
      payload: payload({ name: "   " }),
    });
    expect(noName.statusCode).toBe(400);
    const noDescription = await app.inject({
      method: "POST",
      url: "/api/optimization-points",
      payload: payload({ description: "" }),
    });
    expect(noDescription.statusCode).toBe(400);
  });

  it("searches by name, filters by status and sorts by updated time", async () => {
    const first = await createPoint({ name: "首页加载慢" });
    const second = await createPoint({ name: "导出按钮不明显" });
    await app.inject({
      method: "PATCH",
      url: `/api/optimization-points/${first.id}`,
      payload: { status: "in_progress" },
    });

    const all = (await app.inject("/api/optimization-points")).json<
      OptimizationPointSummary[]
    >();
    // 更新时间倒序：刚改过状态的那条排在最前
    expect(all.map((item) => item.id)).toEqual([first.id, second.id]);

    const searched = (await app.inject("/api/optimization-points?q=导出")).json<
      OptimizationPointSummary[]
    >();
    expect(searched.map((item) => item.id)).toEqual([second.id]);

    const inProgress = (
      await app.inject("/api/optimization-points?status=in_progress")
    ).json<OptimizationPointSummary[]>();
    expect(inProgress.map((item) => item.id)).toEqual([first.id]);
  });

  it("searches percent, underscore and exclamation marks literally", async () => {
    const literal = await createPoint({ name: "折扣 50%_! 验证" });
    await createPoint({ name: "折扣 50AB 验证" });

    for (const keyword of ["%", "_", "!", "%_!"]) {
      const response = await app.inject(
        `/api/optimization-points?q=${encodeURIComponent(keyword)}`,
      );
      expect(response.statusCode).toBe(200);
      expect(
        response.json<OptimizationPointSummary[]>().map((item) => item.id),
      ).toEqual([literal.id]);
    }
  });

  it("updates, filters and persists all five editable states", async () => {
    const created = await createPoint();

    for (const status of [
      "pending",
      "rejected",
      "in_progress",
      "completed",
      "postponed",
    ]) {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/optimization-points/${created.id}`,
        payload: { status },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json<OptimizationPoint>().status).toBe(status);
      expect(
        (
          await app.inject(`/api/optimization-points/${created.id}`)
        ).json<OptimizationPoint>().status,
      ).toBe(status);
      const filtered = await app.inject(
        `/api/optimization-points?status=${status}`,
      );
      expect(filtered.statusCode).toBe(200);
      expect(
        filtered.json<OptimizationPointSummary[]>().map((point) => point.id),
      ).toEqual([created.id]);
    }
    for (const status of ["evaluating", "converted", "unknown"]) {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/optimization-points/${created.id}`,
        payload: { status },
      });
      expect(response.statusCode).toBe(400);
      expect(
        (await app.inject(`/api/optimization-points?status=${status}`))
          .statusCode,
      ).toBe(400);
    }
  });

  it("converts through the existing requirement creation flow", async () => {
    const created = await createPoint();
    const response = await app.inject({
      method: "POST",
      url: `/api/optimization-points/${created.id}/convert`,
      payload: { name: "需求列表支持批量操作" },
    });
    expect(response.statusCode).toBe(200);
    const conversion = response.json<OptimizationPointConversion>();
    expect(conversion.point.status).toBe("in_progress");
    expect(conversion.point.requirement).toMatchObject({
      id: conversion.requirement.id,
      exists: true,
    });
    expect(conversion.requirement.requirementNo).toMatch(/^REQ-\d{4}$/);
    expect(conversion.requirement.name).toBe("需求列表支持批量操作");
    expect(conversion.requirement.workspaceReady).toBe(true);

    // 复用正式需求创建流程：记录存在、类型为优化、正文整段继承为需求详情
    const requirement = (
      await app.inject(`/api/requirements/${conversion.requirement.id}`)
    ).json<Requirement>();
    expect(requirement.type).toBe("improvement");
    expect(requirement.description).toBe(created.description);
    expect(requirement.descriptionHtml).toBe(created.descriptionHtml);

    // 复用目录初始化：需求文件夹与默认目录都已建好
    const root = join(
      workspacePath,
      "requirements",
      `${requirement.requirementNo} ${requirement.name}`,
    );
    expect(existsSync(root)).toBe(true);
    const entries = readdirSync(root);
    for (const name of [
      "需求记忆.md",
      "images",
      "需求分析",
      "PRD",
      "原型图",
      "资料",
    ])
      expect(entries).toContain(name);

    // 需求详情可反查来源优化点
    const reversed = (
      await app.inject(
        `/api/requirements/${conversion.requirement.id}/optimization-points`,
      )
    ).json<RequirementOptimizationPointRef[]>();
    expect(reversed).toHaveLength(1);
    expect(reversed[0]).toMatchObject({
      id: created.id,
      status: "in_progress",
    });

    // 不允许重复转换
    const again = await app.inject({
      method: "POST",
      url: `/api/optimization-points/${created.id}/convert`,
      payload: {},
    });
    expect(again.statusCode).toBe(409);

    // 状态独立于关联需求，任一状态都保留关联并阻止重复转换。
    for (const status of [
      "pending",
      "rejected",
      "in_progress",
      "completed",
      "postponed",
    ]) {
      const changed = await app.inject({
        method: "PATCH",
        url: `/api/optimization-points/${created.id}`,
        payload: { status },
      });
      expect(changed.statusCode).toBe(200);
      expect(changed.json<OptimizationPoint>()).toMatchObject({
        status,
        requirement: { id: conversion.requirement.id, exists: true },
      });
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/optimization-points/${created.id}/convert`,
            payload: {},
          })
        ).statusCode,
      ).toBe(409);
    }
  });

  it("converts concurrent requests into exactly one requirement", async () => {
    const point = await createPoint();
    const responses = await Promise.all(
      [1, 2].map(() =>
        app.inject({
          method: "POST",
          url: `/api/optimization-points/${point.id}/convert`,
          payload: {},
        }),
      ),
    );
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 409,
    ]);
    const conversion = responses
      .find((response) => response.statusCode === 200)!
      .json<OptimizationPointConversion>();
    const requirements = (
      await app.inject("/api/requirements")
    ).json<RequirementListResult>();
    expect(requirements.total).toBe(1);
    expect(requirements.items.map((item) => item.id)).toEqual([
      conversion.requirement.id,
    ]);
    const detail = (
      await app.inject(`/api/optimization-points/${point.id}`)
    ).json<OptimizationPoint>();
    expect(detail.requirement).toMatchObject({
      id: conversion.requirement.id,
      exists: true,
    });
  });

  it("keeps the association traceable after the requirement is removed", async () => {
    const created = await createPoint();
    const conversion = (
      await app.inject({
        method: "POST",
        url: `/api/optimization-points/${created.id}/convert`,
        payload: {},
      })
    ).json<OptimizationPointConversion>();

    await app.inject({
      method: "PATCH",
      url: `/api/optimization-points/${created.id}`,
      payload: { status: "completed" },
    });
    const removed = await app.inject({
      method: "DELETE",
      url: `/api/requirements/${conversion.requirement.id}`,
    });
    expect(removed.statusCode).toBe(204);

    // 关联被清理，优化点保留原始内容与状态，可重新转换
    const detail = (
      await app.inject(`/api/optimization-points/${created.id}`)
    ).json<OptimizationPoint>();
    expect(detail.requirement).toBeNull();
    expect(detail.status).toBe("completed");
    expect(detail.description).toBe(created.description);
    expect(detail.descriptionHtml).toBe(created.descriptionHtml);

    const second = await app.inject({
      method: "POST",
      url: `/api/optimization-points/${created.id}/convert`,
      payload: {},
    });
    expect(second.statusCode).toBe(200);
    const reconverted = second.json<OptimizationPointConversion>();
    expect(reconverted.point.requirement?.exists).toBe(true);
    expect(reconverted.point.status).toBe("in_progress");
    expect(reconverted.requirement.id).not.toBe(conversion.requirement.id);
  });

  it("removes a point without touching its requirement", async () => {
    const created = await createPoint();
    const conversion = (
      await app.inject({
        method: "POST",
        url: `/api/optimization-points/${created.id}/convert`,
        payload: {},
      })
    ).json<OptimizationPointConversion>();

    const removed = await app.inject({
      method: "DELETE",
      url: `/api/optimization-points/${created.id}`,
    });
    expect(removed.statusCode).toBe(204);
    expect(
      (await app.inject(`/api/optimization-points/${created.id}`)).statusCode,
    ).toBe(404);
    // 删除正式需求时不会级联删除优化点，反向同理：删除优化点不动正式需求
    expect(
      (await app.inject(`/api/requirements/${conversion.requirement.id}`))
        .statusCode,
    ).toBe(200);
  });
});
