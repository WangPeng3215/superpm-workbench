import type {
  SopDefinitionInput,
  SopFeedback,
  SopFeedbackCreate,
  SopFeedbackList,
  SopOverview,
  SopRun,
  SopTemplate,
  SopWorkflowDetail,
  SopWorkflowSummary,
  SopWorkflowStatus,
  SopWorkflowVersionSummary,
  SopWorkflowVersion,
  SopConfigFile,
  SopConfigPreview,
  SopLibraryCreate,
  SopLibraryUpdate,
  SopLibraryTemplate,
  SopLibraryTemplateSummary,
  SopCapability,
  SopCapabilityCreate,
  SopCapabilityUpdate,
  SopSkillPreview,
} from "@superpm/shared";
import { request } from "./client";

export interface SopHarnessBindingSummary {
  id: number;
  name: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}
export interface SopHarnessBindingCreated extends SopHarnessBindingSummary {
  harnessToken: string;
}
export interface SopDefinitionVersionSummary {
  version: number;
  publishedAt: string;
}
export interface SopDefinitionVersion extends SopDefinitionVersionSummary {
  definition: SopDefinitionInput;
}
export interface SopFeedbackResponse {
  items: SopFeedback[];
  counts: Record<string, number>;
}
const post = <T>(path: string, payload?: unknown) =>
  request<T>(path, {
    method: "POST",
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
const runPath = (id: number) => `/sop/runs/${id}`;
const workflowPath = (id: string) => `/sop/workflows/${encodeURIComponent(id)}`;
const libraryPath = (id: string) =>
  `/sop/library-templates/${encodeURIComponent(id)}`;
const queryString = (query: SopFeedbackList = {}) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined && value !== "") params.set(key, String(value));
  const suffix = params.toString();
  return suffix ? `?${suffix}` : "";
};

export const sopApi = {
  listCapabilities: () =>
    request<{ capabilities: SopCapability[] }>("/sop/capabilities"),
  getCapability: (id: string) =>
    request<SopCapability>(`/sop/capabilities/${encodeURIComponent(id)}`),
  previewSkill: (payload: { directory: string }) =>
    post<SopSkillPreview>("/sop/capabilities/skill-preview", payload),
  createCapability: (payload: SopCapabilityCreate) =>
    post<SopCapability>("/sop/capabilities", payload),
  updateCapability: (id: string, payload: SopCapabilityUpdate) =>
    request<SopCapability>(`/sop/capabilities/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  listLibraryTemplates: () =>
    request<{ templates: SopLibraryTemplateSummary[] }>(
      "/sop/library-templates",
    ),
  createLibraryTemplate: (payload: SopLibraryCreate) =>
    post<SopLibraryTemplate>("/sop/library-templates", payload),
  getLibraryTemplate: (id: string) =>
    request<SopLibraryTemplate>(libraryPath(id)),
  updateLibraryTemplate: (id: string, payload: SopLibraryUpdate) =>
    request<SopLibraryTemplate>(libraryPath(id), {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteLibraryTemplate: (id: string, payload: { expectedVersion: number }) =>
    request<void>(libraryPath(id), {
      method: "DELETE",
      body: JSON.stringify(payload),
    }),
  applyLibraryTemplate: (id: string, payload: { expectedVersion: number }) =>
    post<SopConfigPreview>(`${libraryPath(id)}/apply`, payload),
  createWorkflowFromTemplate: (
    id: string,
    payload: { expectedVersion: number },
  ) => post<SopWorkflowDetail>(`${libraryPath(id)}/create-workflow`, payload),
  exportLibraryTemplate: (id: string) =>
    request<SopConfigFile>(`${libraryPath(id)}/export`),
  previewConfig: (config: SopConfigFile) =>
    post<SopConfigPreview>("/sop/config/preview", config),
  importConfig: (config: SopConfigFile) =>
    post<SopWorkflowDetail>("/sop/config/import", config),
  exportConfig: (config: SopConfigFile) =>
    post<SopConfigFile>("/sop/config/export", config),
  overview: () => request<SopOverview>("/sop"),
  listWorkflows: () =>
    request<{ workflows: SopWorkflowSummary[] }>("/sop/workflows"),
  createWorkflow: (payload: { name?: string; description?: string } = {}) =>
    post<SopWorkflowDetail>("/sop/workflows", payload),
  getWorkflow: (id: string) => request<SopWorkflowDetail>(workflowPath(id)),
  saveWorkflow: (
    id: string,
    payload: { expectedVersion: number; definition: SopDefinitionInput },
  ) =>
    request<SopWorkflowDetail>(workflowPath(id), {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  publishWorkflow: (id: string, payload: { expectedVersion: number }) =>
    post<SopWorkflowDetail>(`${workflowPath(id)}/publish`, payload),
  copyWorkflow: (id: string, payload: { name?: string } = {}) =>
    post<SopWorkflowDetail>(`${workflowPath(id)}/copy`, payload),
  setWorkflowStatus: (
    id: string,
    payload: { expectedVersion: number; status: SopWorkflowStatus },
  ) =>
    request<SopWorkflowDetail>(`${workflowPath(id)}/status`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteWorkflow: (id: string, payload: { expectedVersion: number }) =>
    request<void>(workflowPath(id), {
      method: "DELETE",
      body: JSON.stringify(payload),
    }),
  listWorkflowVersions: (id: string) =>
    request<{ versions: SopWorkflowVersionSummary[] }>(
      `${workflowPath(id)}/versions`,
    ),
  getWorkflowVersion: (id: string, version: number) =>
    request<SopWorkflowVersion>(`${workflowPath(id)}/versions/${version}`),
  restoreWorkflowVersion: (
    id: string,
    version: number,
    payload: { expectedVersion: number },
  ) =>
    post<SopWorkflowDetail>(
      `${workflowPath(id)}/versions/${version}/restore`,
      payload,
    ),
  saveDefinition: (expectedVersion: number, definition: SopDefinitionInput) =>
    request<SopTemplate>("/sop/definition", {
      method: "PATCH",
      body: JSON.stringify({ expectedVersion, definition }),
    }),
  publishDefinition: (expectedVersion: number) =>
    post<SopTemplate>("/sop/definition/publish", { expectedVersion }),
  definitionVersions: () =>
    request<{ versions: SopDefinitionVersionSummary[] }>(
      "/sop/definition/versions",
    ),
  definitionVersion: (version: number) =>
    request<SopDefinitionVersion>("/sop/definition/versions/" + version),
  restoreDefinitionVersion: (version: number, expectedVersion: number) =>
    post<{ template: SopTemplate }>(
      "/sop/definition/versions/" + version + "/restore",
      { expectedVersion },
    ),
  getRun: (id: number) => request<SopRun>(runPath(id)),
  harnessBindings: () =>
    request<{ bindings: SopHarnessBindingSummary[] }>("/sop/harness-bindings"),
  createHarnessBinding: (payload: { name: string; expiresInDays: number }) =>
    post<SopHarnessBindingCreated>("/sop/harness-bindings", payload),
  revokeHarnessBinding: (id: number) =>
    request<void>(`/sop/harness-bindings/${id}`, { method: "DELETE" }),
  feedback: (query: SopFeedbackList = {}) =>
    request<SopFeedbackResponse>(`/sop/feedback${queryString(query)}`),
  createFeedback: (runId: number, payload: SopFeedbackCreate) =>
    post<SopFeedback>(`/sop/runs/${runId}/feedback`, payload),
  exportFeedback: async (query: SopFeedbackList = {}) => {
    const value = await request<unknown>(
      `/sop/feedback/export${queryString(query)}`,
    );
    return typeof value === "string" ? value : JSON.stringify(value, null, 2);
  },
};
