import { test, expect, afterEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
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
import { defaultSopNodes } from "@superpm/shared";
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

test("rejects stale resource preview and preserves old version", () =>
  own(() => {
    const expectedDigest = caps.previewSkill(dir, true).digest;
    writeFileSync(asset, "changed");
    expect(() => caps.create({ ...input, expectedDigest })).toThrow(/变化/);
    const old = caps.create({
      ...input,
      expectedDigest: caps.previewSkill(dir, true).digest,
    }).skill!;
    caps.freezePublication(1, "flow", 1, {
      name: "flow",
      description: "",
      nodes: [{ ...defaultSopNodes[0], skillIds: [input.id] }],
    });
    writeFileSync(asset, "new");
    caps.update(input.id, {
      expectedRevision: 1,
      directory: dir,
      capturePackage: true,
      expectedDigest: caps.previewSkill(dir, true).digest,
    });
    expect(readFileSync(join(old.sourceDirectory!, "asset.bin"), "utf8")).toBe(
      "changed",
    );
    expect(caps.publicationSnapshot(1, "flow", 1)?.skills[0]).toEqual(old);
    expect(old.originalDirectory).toBe(dir);
    expect(old.packageDigest).toBe(old.digest);
  }));
