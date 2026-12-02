import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import yauzl from "yauzl";

function readSkill(path: string): Promise<{ name: string; text: string }> {
  return new Promise((done, fail) =>
    yauzl.open(path, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return fail(error);
      zip.on("error", fail);
      zip.on("entry", (entry) => {
        if (!entry.fileName.endsWith("/SKILL.md")) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return fail(streamError);
          const chunks: Buffer[] = [];
          stream.on("data", (chunk) => chunks.push(chunk));
          stream.on("error", fail);
          stream.on("end", () => {
            zip.close();
            done({
              name: entry.fileName,
              text: Buffer.concat(chunks).toString("utf8"),
            });
          });
        });
      });
      zip.readEntry();
    }),
  );
}

describe("双版本发布入口", () => {
  it.each(["full", "lite"])(
    "%s Skill 包使用独立名称且路径只替换一次",
    async (edition) => {
      const directory = mkdtempSync(join(tmpdir(), "superpm-skill-product-"));
      try {
        const productName =
          edition === "lite" ? "superpm-workbench-lite" : "superpm-workbench";
        const result = spawnSync(
          process.execPath,
          [
            resolve("scripts/release/build-release.mjs"),
            "--edition",
            edition,
            "--version",
            "1.4.0",
            "--skill-only",
            "--out",
            directory,
          ],
          { encoding: "utf8" },
        );
        expect(result.status, result.stderr).toBe(0);
        const skill = await readSkill(
          join(directory, `${productName}-skill-1.4.0.zip`),
        );
        expect(skill.name).toBe(`${productName}/SKILL.md`);
        expect(skill.text).toContain(`name: ${productName}`);
        expect(skill.text).not.toMatch(/workbench(?:-lite)?-workbench/);
        expect(skill.text).not.toContain("\r\r\n");
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
  it.each(["full", "lite"])("接受 %s 并公开独立后端发布选项", (edition) => {
    const result = spawnSync(
      process.execPath,
      [
        resolve("scripts/release/build-release.mjs"),
        "--edition",
        edition,
        "--help",
      ],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("--edition");
  });
  it("拒绝未知产品，避免错误地构建默认版", () => {
    const result = spawnSync(
      process.execPath,
      [
        resolve("scripts/release/build-release.mjs"),
        "--edition",
        "unknown",
        "--help",
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("full 或 lite");
  });
});
