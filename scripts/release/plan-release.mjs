import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function parts(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw new Error("Invalid release version: " + version);
  return version.split(".").map(BigInt);
}

export function releaseTag(ref, previous, version, workspaces) {
  if (ref === "refs/heads/main") {
    if (previous === version) return "";
    const before = parts(previous);
    const after = parts(version);
    const index = after.findIndex((n, i) => n !== before[i]);
    if (index < 0 || after[index] < before[index])
      throw new Error("Release version must increase");
  } else if (ref.startsWith("refs/tags/v")) {
    parts(version);
    if (ref !== "refs/tags/v" + version) throw new Error("Tag mismatch");
  } else return "";
  if (workspaces.some((v) => v !== version))
    throw new Error("Workspace version mismatch");
  return "v" + version;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { GITHUB_REF: ref, GITHUB_OUTPUT, BEFORE } = process.env;
  let previous;
  if (ref === "refs/heads/main") {
    if (!/^[a-f0-9]{40}$/.test(BEFORE) || /^0+$/.test(BEFORE))
      throw new Error("Missing previous main commit");
    previous = JSON.parse(
      execFileSync("git", ["show", BEFORE + ":package.json"], {
        encoding: "utf8",
      }),
    ).version;
  }
  const read = (path) =>
    JSON.parse(readFileSync(path + "/package.json", "utf8")).version;
  const tag = releaseTag(
    ref,
    previous,
    read("."),
    ["apps/server", "apps/web", "packages/shared"].map(read),
  );
  appendFileSync(GITHUB_OUTPUT, "tag=" + tag + "\n");
}
