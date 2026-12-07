import { z } from "zod";
import { dailyDateSchema } from "./daily-tasks.js";
import type { Stage } from "./stages.js";

export const homeQuerySchema = z
  .object({ date: dailyDateSchema.optional() })
  .strict();
export const homeListLimit = 8;
export const homeDueSoonLimit = 5;
export const homeDueSoonDays = 7;
export const homeTodoLimit = 6;
export type HomeItemKind = "daily_task" | "requirement" | "todo";

/** A navigable personal task or requirement summary. */
export interface HomeItem {
  key: string;
  id: number;
  kind: HomeItemKind;
  title: string;
  link: string;
  status: string;
  statusLabel: string;
  context: string | null;
  date: string | null;
  plannedStartAt: string | null;
  plannedEndAt: string | null;
  estimatedMinutes?: number;
  updatedAt: string;
  reason: string | null;
}

export interface HomeDailyTaskItem extends HomeItem {
  kind: "daily_task";
  estimatedMinutes: number;
}

export interface HomeRequirementItem extends HomeItem {
  kind: "requirement";
  requirementNo: string;
  priority: "P0" | "P1" | "P2" | "P3";
  currentStage: Stage;
}

/** Incomplete personal Todo projection; full Markdown is loaded in its editor. */
export interface HomeTodoItem extends HomeItem {
  kind: "todo";
  status: "in_progress";
  preview: string;
}

export interface HomeSection<T extends HomeItem = HomeItem> {
  items: T[];
  /** Matching records before the display limit. */
  total: number;
}

export interface HomeOverview {
  date: string;
  todayDate: string;
  timezone: string;
  today: HomeSection<HomeDailyTaskItem> & {
    completedCount: number;
    estimatedMinutes: number;
  };
  dueSoon: HomeSection<HomeRequirementItem>;
  inProgress: HomeSection<HomeRequirementItem>;
  todos: HomeSection<HomeTodoItem>;
}
