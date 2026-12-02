import { resolve } from "node:path";
import { afterAll, afterEach, describe as suite } from "vitest";
import type { CreateAppOptions } from "../src/app.js";
import type { ServiceContainerOptions } from "../src/services/container.js";
import type { SqlDatabase } from "../src/db/database.js";
import { createMysqlDatabase } from "../src/db/mysql.js";
const mysqlTestEnabled = Boolean(process.env.SUPERPM_TEST_MYSQL_URL);

// Business regressions use real MySQL. A logical filename retains its database
// across app restarts, while every test owns and eventually drops its schemas.
export const describe = suite.skipIf(!mysqlTestEnabled);
type FixtureDatabase = Awaited<
  ReturnType<typeof import("./mysql-test-helper.js").createMysqlTestDatabase>
>;
const databases = new Map<string, Promise<FixtureDatabase>>();
const connections = new Set<SqlDatabase>();
const runtimes = new Set<{ close(): Promise<unknown> }>();
let anonymous = 0;
let suiteLifetime = false;

/** Preserve an existing beforeAll/afterAll fixture shared by one test file. */
export function useSuiteFixtures() {
  suiteLifetime = true;
}

export async function testDatabaseUrl(databasePath?: string): Promise<string> {
  const key =
    databasePath && databasePath !== ":memory:"
      ? resolve(databasePath)
      : `anonymous:${++anonymous}`;
  let pending = databases.get(key);
  if (!pending) {
    pending = import("./mysql-test-helper.js").then(
      ({ createMysqlTestDatabase }) => createMysqlTestDatabase(),
    );
    databases.set(key, pending);
  }
  const keeper = await pending;
  const url = new URL(process.env.SUPERPM_TEST_MYSQL_URL!);
  url.pathname = `/${keeper.databaseName}`;
  return url.toString();
}

export async function openTestDatabase(
  databasePath?: string,
): Promise<SqlDatabase> {
  const db = createMysqlDatabase(await testDatabaseUrl(databasePath));
  const close = db.close.bind(db);
  let closing: Promise<void> | undefined;
  db.close = () => (closing ??= close().finally(() => connections.delete(db)));
  connections.add(db);
  return db;
}

async function fixtureEnvironment<T>(work: () => Promise<T>): Promise<T> {
  const password = process.env.SUPERPM_ADMIN_PASSWORD;
  const registration = process.env.SUPERPM_ALLOW_REGISTRATION;
  // Existing business fixtures explicitly choose their test administrator and
  // registration setup; dedicated auth-policy tests bypass this wrapper.
  process.env.SUPERPM_ADMIN_PASSWORD ??= "admin123";
  process.env.SUPERPM_ALLOW_REGISTRATION ??= "on";
  try {
    return await work();
  } finally {
    if (password === undefined) delete process.env.SUPERPM_ADMIN_PASSWORD;
    else process.env.SUPERPM_ADMIN_PASSWORD = password;
    if (registration === undefined)
      delete process.env.SUPERPM_ALLOW_REGISTRATION;
    else process.env.SUPERPM_ALLOW_REGISTRATION = registration;
  }
}

export async function createApp(options: CreateAppOptions = {}) {
  const { createApp: createRuntimeApp } = await import("../src/app.js");
  const database =
    options.database ?? (await openTestDatabase(options.databasePath));
  const app = await fixtureEnvironment(() =>
    createRuntimeApp({ ...options, database }),
  );
  runtimes.add(app);
  return app;
}

export async function createServiceContainer(
  options: ServiceContainerOptions = {},
) {
  const { createServiceContainer: createRuntimeContainer } =
    await import("../src/services/container.js");
  const database =
    options.database ?? (await openTestDatabase(options.databasePath));
  const container = await fixtureEnvironment(() =>
    createRuntimeContainer({ ...options, database }),
  );
  runtimes.add(container);
  return container;
}

async function closeFixtures() {
  await Promise.all([...runtimes].map((runtime) => runtime.close()));
  runtimes.clear();
  await Promise.all([...connections].map((db) => db.close()));
  const owned = [...databases.values()];
  databases.clear();
  await Promise.all(
    owned.map(async (pending) => {
      const db = await pending.catch(() => undefined);
      if (db) await db.close();
    }),
  );
}

afterEach(async () => {
  if (!suiteLifetime) await closeFixtures();
}, 60000);
afterAll(closeFixtures, 60000);
