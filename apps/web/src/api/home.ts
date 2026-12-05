import type { HomeOverview } from "@superpm/shared";
import { request } from "./client";

export const homeApi = {
  overview: () => request<HomeOverview>("/home"),
};
