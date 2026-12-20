import {
  lstatSync,
  realpathSync,
  readdirSync,
  closeSync,
  openSync,
  constants,
  fstatSync,
  readSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
  mkdtempSync,
} from "node:fs";
import { join, dirname, resolve, isAbsolute } from "node:path";
import { SOP_SKILL_MAX_BYTES, type SopSkill } from "@superpm/shared";
import { sopSkillDigest } from "./sop-skills.js";
import { DomainError } from "./domain-error.js";
function invalid(message: string): never {
  throw new DomainError("INVALID_PACKAGE", message);
}
export function statIfPresent(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}
export function checkDirectory(path: string) {
  if (!isAbsolute(path)) invalid("需要绝对目录");
  for (let p = resolve(path); ; p = dirname(p)) {
    const stat = statIfPresent(p);
    if (stat && !stat.isDirectory()) invalid("目录包含链接或非目录文件");
    if (dirname(p) === p) break;
  }
}
function checkName(name: string) {
  if (
    !name ||
    /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name) ||
    /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
  )
    invalid("包内路径无效");
}
export function readPackage(directory: string, strict = false) {
  try {
    checkDirectory(directory);
    const root = realpathSync(directory);
    const resources: SopSkill["resources"] = [];
    let instructions = "",
      fileCount = 0,
      totalBytes = 0;
    function visit(folder: string, prefix = "") {
      for (const name of readdirSync(folder).sort()) {
        checkName(name);
        const path = join(folder, name),
          key = prefix + name;
        const stat = lstatSync(path);
        if (stat.isSymbolicLink()) invalid("包内不能包含链接");
        if (/^(\.git|node_modules)$/i.test(name)) {
          if (strict) invalid("目标含额外文件");
          continue;
        }
        if (stat.isDirectory()) {
          if (strict && !readdirSync(path).length) invalid("目标含额外空目录");
          visit(path, key + "/");
          continue;
        }
        if (!stat.isFile() || stat.nlink !== 1) invalid("仅允许普通文件");
        if (++fileCount > 1000) invalid("文件数不能超过 1000");
        if ((totalBytes += stat.size) > 16 * 1024 * 1024)
          invalid("包不能超过 16 MiB");
        if (key === "SKILL.md" && stat.size > SOP_SKILL_MAX_BYTES)
          invalid("入口不能超过 512 KiB");
        const fd = openSync(
          path,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
        );
        const bytes = Buffer.alloc(stat.size);
        try {
          const opened = fstatSync(fd);
          if (
            !opened.isFile() ||
            opened.ino !== stat.ino ||
            opened.dev !== stat.dev ||
            opened.size !== stat.size
          )
            invalid("文件已变化");
          let offset = 0;
          while (offset < bytes.length) {
            const n = readSync(fd, bytes, offset, bytes.length - offset, null);
            if (!n) invalid("文件已变化");
            offset += n;
          }
          if (fstatSync(fd).mtimeMs !== stat.mtimeMs) invalid("文件已变化");
        } finally {
          closeSync(fd);
        }
        const content = bytes.toString("utf8"),
          text = Buffer.from(content).equals(bytes);
        if (key === "SKILL.md") {
          if (!text || !content.trim()) invalid("入口必须为非空 UTF-8 正文");
          instructions = content;
        } else
          resources.push(
            text
              ? { path: key, content, encoding: "utf8" }
              : {
                  path: key,
                  content: bytes.toString("base64"),
                  encoding: "base64",
                },
          );
      }
    }
    visit(root);
    if (!instructions) invalid("缺少 SKILL.md");
    return {
      directory: root,
      instructions,
      resources,
      totalBytes,
      fileCount,
      digest: sopSkillDigest({ instructions, resources }),
    };
  } catch (e) {
    if (e instanceof DomainError) throw e;
    return invalid("无法读取完整 Skill 包");
  }
}
export function materialize(
  directory: string,
  pkg: Pick<SopSkill, "instructions" | "resources" | "digest">,
) {
  checkDirectory(directory);
  if (statIfPresent(directory)) invalid("目标目录已存在");
  const parent = dirname(directory);
  mkdirSync(parent, { recursive: true });
  const temp = mkdtempSync(join(parent, ".superpm-"));
  try {
    writeFileSync(join(temp, "SKILL.md"), pkg.instructions, { flag: "wx" });
    for (const resource of pkg.resources) {
      const parts = resource.path.split("/");
      parts.forEach(checkName);
      const path = join(temp, ...parts);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        Buffer.from(resource.content, resource.encoding ?? "utf8"),
        { flag: "wx" },
      );
    }
    if (readPackage(temp, true).digest !== pkg.digest)
      invalid("版本内容校验失败");
    if (statIfPresent(directory)) invalid("目标目录已存在");
    renameSync(temp, directory);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
