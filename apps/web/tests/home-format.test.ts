import { describe, expect, it } from "vitest";
import { deadlineState } from "../src/features/home/format";

describe("homepage requirement deadlines", () => {
  it("labels today, tomorrow, upcoming and overdue in business calendar days", () => {
    expect(deadlineState("2026-12-05", "2026-12-05")).toEqual({
      label: "今天到期",
      tone: "today",
      days: 0,
    });
    expect(deadlineState("2026-12-06", "2026-12-05")).toEqual({
      label: "明天到期",
      tone: "upcoming",
      days: 1,
    });
    expect(deadlineState("2026-12-12", "2026-12-05")).toEqual({
      label: "7 天后到期",
      tone: "upcoming",
      days: 7,
    });
    expect(deadlineState("2026-12-02", "2026-12-05")).toEqual({
      label: "已逾期 3 天",
      tone: "overdue",
      days: -3,
    });
  });

  it("handles leap days and year boundaries without a browser timezone", () => {
    expect(deadlineState("2027-01-01", "2026-12-31").days).toBe(1);
    expect(deadlineState("2028-03-01", "2028-02-28").days).toBe(2);
    expect(deadlineState("2026-03-09", "2026-03-08").days).toBe(1);
  });

  it("does not invent a deadline for missing or invalid dates", () => {
    for (const date of [null, "", "2026-02-30", "2026-13-01", "not-a-date"]) {
      expect(deadlineState(date, "2026-12-05")).toEqual({
        label: "未设截止日期",
        tone: "none",
        days: null,
      });
    }
  });
});
