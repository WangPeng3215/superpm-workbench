export interface DesktopAssetOptions {
  edition: "full" | "lite";
  repoRoot: string;
}

export function stageDesktopApp(
  app: string,
  options: DesktopAssetOptions,
): Promise<void>;

export function stageDesktopEntrypoints(
  install: string,
  options: DesktopAssetOptions,
): void;
