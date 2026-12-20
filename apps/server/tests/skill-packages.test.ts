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
import { readPackage, materialize } from "../src/services/skill-packages.js";
test("binary round trip, resource digest, bounds and links", () => {
  for (const name of [".git", "node_modules"]) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "ignored"), "ignore");
  }
  const pkg = readPackage(dir);
  expect(pkg.fileCount).toBe(2);
  const copy = join(root, "copy");
  materialize(copy, pkg);
  expect(readFileSync(join(copy, "asset.bin"))).toEqual(readFileSync(asset));
  writeFileSync(asset, "new");
  expect(readPackage(dir).digest).not.toBe(pkg.digest);
  expect(() =>
    materialize(join(root, "bad"), {
      ...pkg,
      resources: [{ path: "../escaped", content: "x" }],
    }),
  ).toThrow();
  writeFileSync(asset, Buffer.alloc(16 * 1024 * 1024));
  expect(() => readPackage(dir)).toThrow();
  writeFileSync(asset, "ok");
  writeFileSync(join(dir, "SKILL.md"), Buffer.alloc(512 * 1024 + 1));
  expect(() => readPackage(dir)).toThrow(/512/);
  writeFileSync(join(dir, "SKILL.md"), "hello");
  rmSync(asset);
  symlinkSync(copy, asset, "junction");
  expect(() => readPackage(dir)).toThrow();
});
