import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["apps/server-lite/tests/**/*.test.ts"],
    testTimeout: 15000,
  },
});
