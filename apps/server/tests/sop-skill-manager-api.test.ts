import { test, expect } from "vitest";
import { createApp } from "../src/app.js";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("skill routes require login and deploy only the reviewed version", async () => {
  const root = mkdtempSync(join(tmpdir(), "skill-http-"));
  const app = await createApp({
    databasePath: join(root, "db.sqlite"),
    workspacePath: join(root, "data"),
    skillRoots: { home: root, project: root },
    logger: false,
  });
  try {
    const directory = join(root, ".codex", "skills", "sample");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "SKILL.md"),
      "---\nname: Sample\ndescription: test\n---\nbody",
    );
    const base = "/api/sop/skill-manager";
    expect(
      (await app.inject({ method: "POST", url: base + "/scan", payload: {} }))
        .statusCode,
    ).toBe(401);
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: "admin123" },
    });
    const headers = {
      cookie: login.cookies.map((c) => c.name + "=" + c.value).join("; "),
    };
    const post = (url: string, payload: object) =>
      app.inject({ method: "POST", url, headers, payload });
    const [found] = (await post(base + "/scan", {})).json();
    expect(found).toMatchObject({
      name: "Sample",
      description: "test",
      directory,
      status: "new",
    });
    const payload = {
      id: "sample",
      kind: "skill",
      name: found.name,
      version: "1",
      directory,
      capturePackage: true,
      expectedDigest: found.digest,
    };
    expect((await post("/api/sop/capabilities", payload)).statusCode).toBe(201);
    const versions = await app.inject({
      method: "GET",
      url: base + "/sample/versions",
      headers,
    });
    expect(versions.json()[0].digest).toBe(found.digest);
    const input = { id: "sample", digest: found.digest, harnesses: ["Codex"] };
    const plan = (await post(base + "/preview", input)).json();
    expect(plan.targets[0].shared).toBe(true);
    expect(existsSync(plan.targets[0].directory)).toBe(false);
    expect(
      (await post(base + "/deploy", { ...input, expectedDigest: plan.digest }))
        .statusCode,
    ).toBe(200);
    expect(existsSync(join(plan.targets[0].directory, "SKILL.md"))).toBe(true);
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
