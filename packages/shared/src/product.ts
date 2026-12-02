export type ProductEdition = "full" | "lite";
export const PRODUCT_DEFINITIONS = {
  full: {
    edition: "full",
    name: "superpm-workbench",
    displayName: "superPM-workbench",
    databaseEngine: "mysql",
    tagPrefix: "workbench-v",
    defaultPort: 3001,
  },
  lite: {
    edition: "lite",
    name: "superpm-workbench-lite",
    displayName: "superPM-workbench-lite",
    databaseEngine: "sqlite",
    tagPrefix: "lite-v",
    defaultPort: 3002,
  },
} as const;
export type ProductDefinition = (typeof PRODUCT_DEFINITIONS)[ProductEdition];
export function resolveProductEdition(
  env: Record<string, string | undefined> = process.env,
): ProductEdition {
  const edition = env.SUPERPM_EDITION?.trim();
  if (edition && edition !== "full" && edition !== "lite")
    throw new Error(`未知产品版本：${edition}`);
  return edition === "lite" ? "lite" : "full";
}
export function getProduct(
  env: Record<string, string | undefined> = process.env,
): ProductDefinition {
  return PRODUCT_DEFINITIONS[resolveProductEdition(env)];
}
