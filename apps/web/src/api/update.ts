import type {
  UpdateCheckResult,
  UpdateStatus,
  UpdateNetwork,
  UpdateProbe,
} from "@superpm/shared";
import { request } from "./client";

export function fetchUpdateStatus() {
  return request<UpdateStatus>("/update/status");
}

export function checkUpdate() {
  return request<UpdateCheckResult>("/update/check", { method: "POST" });
}

export function installUpdate(
  version: string,
  force: boolean,
  localId?: string,
) {
  return request<{ accepted: true }>("/update/install", {
    method: "POST",
    body: JSON.stringify({ version, force, localId }),
  });
}

export function getUpdateNetwork() {
  return request<UpdateNetwork>("/update/network");
}
export function saveUpdateNetwork(config: UpdateNetwork) {
  return request<UpdateNetwork>("/update/network", {
    method: "POST",
    body: JSON.stringify(config),
  });
}
export function diagnoseUpdate(config: UpdateNetwork) {
  return request<UpdateProbe[]>("/update/diagnose", {
    method: "POST",
    body: JSON.stringify(config),
  });
}
export function selectUpdateZip() {
  return request<{ result: UpdateCheckResult | null }>("/update/local", {
    method: "POST",
    body: "{}",
  });
}
