import { test, expect, afterEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const root = mkdtempSync(join(tmpdir(), "skill-test-"));
const dir = join(root, "source");
mkdirSync(dir);
writeFileSync(join(dir, "SKILL.md"), "hello");
const asset = join(dir, "asset.bin");
writeFileSync(asset, Buffer.from([255, 0]));
afterEach(() => rmSync(root, { recursive: true, force: true }));
import Database from "better-sqlite3";
import { migrate } from "../src/db/migrate.js";
import { runAsUser } from "../src/db/scope.js";
import { AuthService } from "../src/services/auth.js";
import { SopCapabilityService } from "../src/services/sop-capabilities.js";
const db = new Database(":memory:");
migrate(db);
new AuthService(db).ensureSeed();
const caps = new SopCapabilityService(db, join(root, "workspace"));
const own = <T>(fn: () => T) => runAsUser({ userId: 1, isAdmin: true }, fn);
const input = {
  id: "sample",
  kind: "skill",
  name: "Sample",
  version: "1",
  directory: dir,
  capturePackage: true,
};

import { SopSkillManagerService } from "../src/services/sop-skill-manager.js";
import { skillHarnesses } from "@superpm/shared";
test("discovers once, deploys pinned version and rejects drift", () =>
  own(() => {
    const manager = new SopSkillManagerService(db, caps, {
      home: root,
      project: root,
    });
    const skill = caps.create({
      ...input,
      expectedDigest: caps.previewSkill(dir, true).digest,
    }).skill!;
    expect(
      manager.scan([root, root]).filter((x) => x.directory === dir),
    ).toHaveLength(1);
    const duplicate = join(root, "other", "source");
    mkdirSync(duplicate, { recursive: true });
    writeFileSync(join(duplicate, "SKILL.md"), "another");
    const sources = manager
      .scan([root, join(root, "other")])
      .filter((item) => item.status !== "error");
    expect(new Set(sources.map((s) => s.id)).size).toBe(2);
    const selection = {
      id: skill.id,
      digest: skill.digest,
      harnesses: [...skillHarnesses],
    };
    const plan = manager.preview(selection);
    expect(plan.targets).toHaveLength(5);
    manager.deploy({ ...selection, expectedDigest: plan.digest });
    expect(manager.scan()).toEqual([]);
    for (const t of plan.targets)
      expect(readFileSync(join(t.directory, "SKILL.md"), "utf8")).toBe("hello");
    writeFileSync(asset, "next");
    const updated = caps.update(input.id, {
      expectedRevision: 1,
      directory: dir,
      capturePackage: true,
      expectedDigest: caps.previewSkill(dir, true).digest,
    }).skill!;
    expect(manager.versions(input.id)).toHaveLength(2);
    const next = { ...selection, digest: updated.digest };
    const upgrade = manager.preview(next);
    expect(upgrade.targets.every((t) => t.action === "update")).toBe(true);
    db.exec(
      "CREATE TRIGGER simulate_failure BEFORE UPDATE ON sop_skill_deployments WHEN NEW.directory LIKE '%qoder%' BEGIN SELECT RAISE(ABORT,'simulated'); END",
    );
    expect(() =>
      manager.deploy({ ...next, expectedDigest: upgrade.digest }),
    ).toThrow(/simulated/);
    db.exec("DROP TRIGGER simulate_failure");
    for (const t of plan.targets)
      expect(readFileSync(join(t.directory, "asset.bin"))).toEqual(
        Buffer.from([255, 0]),
      );
    manager.deploy({ ...next, expectedDigest: upgrade.digest });
    expect(() =>
      manager.deploy({ ...next, expectedDigest: upgrade.digest }),
    ).toThrow(/重新预览/);
    const revert = manager.preview(selection);
    manager.deploy({ ...selection, expectedDigest: revert.digest });
    new AuthService(db).register({
      username: "second",
      password: "secret123",
      displayName: "Second",
    });
    runAsUser({ userId: 2, isAdmin: false }, () => {
      expect(manager.versions(input.id)).toEqual([]);
      expect(() => manager.preview(selection)).toThrow();
      writeFileSync(asset, Buffer.from([255, 0]));
      caps.create({ ...input, expectedDigest: skill.digest });
      expect(
        manager
          .preview(selection)
          .targets.every((t) => t.action === "conflict"),
      ).toBe(true);
    });
    const second = manager.preview(selection);
    writeFileSync(join(plan.targets[0]!.directory, "asset.bin"), "local");
    expect(() =>
      manager.deploy({ ...selection, expectedDigest: second.digest }),
    ).toThrow();
    expect(
      manager.preview(selection).targets.some((t) => t.action === "conflict"),
    ).toBe(true);
  }));
