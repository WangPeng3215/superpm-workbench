export type AppEdition = "full" | "lite";

/** 构建时固定产品能力，不能通过浏览器参数开启其他版本的功能。 */
export function productForEdition(edition: AppEdition) {
  const lite = edition === "lite";
  return {
    edition,
    name: lite ? "superPM-workbench-lite" : "superPM-workbench",
    label: lite ? "本地个人版" : "团队完整版",
    databaseEngine: lite ? "sqlite" : "mysql",
    capabilities: { collaboration: !lite },
  } as const;
}

export const appEdition: AppEdition =
  typeof __APP_EDITION__ !== "undefined" ? __APP_EDITION__ : "full";
export const appProduct = productForEdition(appEdition);
export const productCapabilities = appProduct.capabilities;

export function canAccessProductRoute(
  path: string,
  edition: AppEdition = appEdition,
): boolean {
  return (
    productForEdition(edition).capabilities.collaboration ||
    !/^\/(team|permissions)(?:\/|$|[?#])/.test(path)
  );
}
