import type {
  TodoEntry,
  TodoEntryCreate,
  TodoEntryQuery,
  TodoEntrySummary,
  TodoEntryUpdate,
} from "@superpm/shared";
import { request } from "./client";

export const todoApi = {
  list: (query: TodoEntryQuery = {}) =>
    request<TodoEntrySummary[]>(
      "/todo" + (query.q ? "?" + new URLSearchParams({ q: query.q }) : ""),
    ),
  get: (id: number) => request<TodoEntry>("/todo/" + id),
  create: (value: TodoEntryCreate) =>
    request<TodoEntry>("/todo", {
      method: "POST",
      body: JSON.stringify(value),
    }),
  update: (id: number, value: TodoEntryUpdate) =>
    request<TodoEntry>("/todo/" + id, {
      method: "PATCH",
      body: JSON.stringify(value),
    }),
  remove: (id: number) => request<void>("/todo/" + id, { method: "DELETE" }),
};
