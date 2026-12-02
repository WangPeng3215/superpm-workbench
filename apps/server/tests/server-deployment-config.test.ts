import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("server deployment configuration", () => {
  it("allows schema-scoped migrations to create triggers with binary logging enabled", () => {
    const compose = readFileSync(resolve("compose.yaml"), "utf8");
    const mysqlService = compose.match(
      /^  mysql:\r?\n([\s\S]*?)(?=^  app:)/m,
    )?.[1];
    const command = mysqlService?.match(/^    command:\s*(\[[\s\S]*?\])/m)?.[1];

    expect(command).toBeDefined();
    expect(command).toContain("--log-bin-trust-function-creators=ON");
    expect(command).not.toMatch(/--(?:skip|disable)-log-bin\b/);
  });
});
