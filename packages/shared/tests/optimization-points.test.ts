import { describe, expect, it } from "vitest";
import {
  editableOptimizationPointStatuses,
  optimizationPointCreateSchema,
  optimizationPointListSchema,
  optimizationPointStatuses,
  optimizationPointStatusLabels,
  optimizationPointUpdateSchema,
} from "../src/optimization-points.js";

const statuses = [
  "pending",
  "rejected",
  "in_progress",
  "completed",
  "postponed",
] as const;

describe("优化点五状态契约", () => {
  it("展示顺序为待评估、不采纳、处理中、已完成、暂缓，全部允许手工调整", () => {
    expect(optimizationPointStatuses).toEqual(statuses);
    expect(editableOptimizationPointStatuses).toEqual(statuses);
    expect(
      statuses.map((status) => optimizationPointStatusLabels[status]),
    ).toEqual(["待评估", "不采纳", "处理中", "已完成", "暂缓"]);
  });

  it.each(statuses)("更新和筛选接受状态 %s", (status) => {
    expect(optimizationPointUpdateSchema.parse({ status })).toEqual({ status });
    expect(optimizationPointListSchema.parse({ status })).toEqual({
      q: "",
      status,
    });
  });

  it.each(["evaluating", "converted", "done", ""])(
    "更新和筛选拒绝旧状态或非法状态 %s",
    (status) => {
      expect(optimizationPointUpdateSchema.safeParse({ status }).success).toBe(
        false,
      );
      expect(optimizationPointListSchema.safeParse({ status }).success).toBe(
        false,
      );
    },
  );

  it("新建仍由后端使用默认待评估，不能通过创建请求绕过状态规则", () => {
    const input = { name: "导出入口", description: "使入口更易发现" };
    expect(optimizationPointCreateSchema.safeParse(input).success).toBe(true);
    expect(
      optimizationPointCreateSchema.safeParse({ ...input, status: "completed" })
        .success,
    ).toBe(false);
  });
});
