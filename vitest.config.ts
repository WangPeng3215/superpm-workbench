import { defineConfig } from "vitest/config";

const mysqlTestEnabled = Boolean(process.env.SUPERPM_TEST_MYSQL_URL);

export default defineConfig({
  test: {
    include: [
      "apps/server/tests/**/*.test.ts",
      "apps/server-lite/tests/**/*.test.ts",
      "apps/web/tests/**/*.test.ts",
      "packages/shared/tests/**/*.test.ts",
    ],
    maxWorkers: mysqlTestEnabled ? 2 : undefined,
    testTimeout: mysqlTestEnabled ? 60000 : 10000,
    hookTimeout: mysqlTestEnabled ? 60000 : 10000,
  },
});
