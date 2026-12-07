import type {
  PersonalItem,
  PersonalItemCreate,
  PersonalItemQuery,
  PersonalItemSummary,
  PersonalItemUpdate,
} from "@superpm/shared";
import { request } from "./client";
type Kind = PersonalItem["kind"];
const path = (kind: Kind, id: number) => `/personal-items/${kind}/${id}`;
export const personalItemApi = {
  list: (query: PersonalItemQuery = {}) =>
    request<PersonalItemSummary[]>(
      "/personal-items" +
        (query.q ? "?" + new URLSearchParams({ q: query.q }) : ""),
    ),
  get: (kind: Kind, id: number) => request<PersonalItem>(path(kind, id)),
  create: (value: PersonalItemCreate) =>
    request<PersonalItem>("/personal-items", {
      method: "POST",
      body: JSON.stringify(value),
    }),
  update: (kind: Kind, id: number, value: PersonalItemUpdate) =>
    request<PersonalItem>(path(kind, id), {
      method: "PATCH",
      body: JSON.stringify(value),
    }),
  remove: (kind: Kind, id: number) =>
    request<void>(path(kind, id), { method: "DELETE" }),
};
