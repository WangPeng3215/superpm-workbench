import test from "node:test";
import assert from "node:assert/strict";
import { releaseTag } from "./plan-release.mjs";

const main = "refs/heads/main";
const plan = (before, next, ref = main) =>
  releaseTag(ref, before, next, [next, next, next]);
test("skip unchanged versions and non-release branches", () => {
  assert.equal(plan("1.6.5", "1.6.5"), "");
  assert.equal(plan("1.6.5", "1.6.6", "refs/heads/feature"), "");
});
test("compare numeric version components across the push", () => {
  assert.equal(plan("1.6.9", "1.6.10"), "v1.6.10");
  assert.equal(plan("1.6.9", "1.7.0"), "v1.7.0");
  assert.equal(plan("1.9.9", "2.0.0"), "v2.0.0");
});
test("reject downgrades, malformed versions and inconsistent workspaces", () => {
  for (const v of ["1.5.9", "1.6.06", "x", "1.6.6\ntag=v9", "1.6.6-beta"])
    assert.throws(() => plan("1.6.5", v));
  assert.throws(() => releaseTag(main, "1.6.5", "1.6.6", ["1.6.5"]));
});
test("manual tags must match the package", () => {
  assert.equal(plan(null, "1.6.6", "refs/tags/v1.6.6"), "v1.6.6");
  assert.throws(() => plan(null, "1.6.6", "refs/tags/v1.6.7"));
});
