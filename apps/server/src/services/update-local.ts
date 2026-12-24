import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { readFile, stat, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { updateManifestSchema, type UpdateManifest } from "@superpm/shared";
import { DomainError } from "./requirements.js";

function invalid(message: string): never {
  throw new DomainError("UPDATE_LOCAL_INVALID", message, 400);
}

// Only accept a path selected on the desktop, never one submitted by an API client.
export async function pickUpdateZip() {
  if (process.platform !== "win32")
    return invalid("本地更新仅适用于 Windows 安装版");
  const script = `
    Add-Type -AssemblyName System.Windows.Forms
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    $dialog.Title = '选择来自官方 Release 的 superPM 增量更新包'
    $dialog.Filter = 'superPM 更新包|*-update-win-x64.zip|ZIP|*.zip'
    if ($dialog.ShowDialog() -eq 'OK') { [Console]::Write($dialog.FileName) }
  `;
  try {
    const { stdout } = await promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { windowsHide: true, timeout: 120000 },
    );
    return stdout.trim() || null;
  } catch {
    return invalid("无法打开文件窗口或选择超时，请在安装设备上重试");
  }
}

export async function localManifest(path: string, cached?: UpdateManifest) {
  const name = basename(path);
  if (!/^superpm-workbench-\d+\.\d+\.\d+-update-win-x64\.zip$/i.test(name))
    return invalid("请保留增量更新包原文件名，不能选择完整安装包或修复包");
  if (cached?.update.file === name) return cached;
  const file = join(dirname(path), "update-manifest.offline.json");
  try {
    if ((await stat(file)).size > 1024 * 1024) throw Error();
    const data = JSON.parse(await readFile(file, "utf8"));
    // Offline manifests omit URLs. Never follow any address from the sidecar.
    for (const item of [data.update, data.full]) if (item) item.url = "offline";
    const m = updateManifestSchema.parse(data);
    if (
      m.update.file !== name ||
      name !== "superpm-workbench-" + m.version + "-update-win-x64.zip"
    )
      throw Error();
    return m;
  } catch {
    return invalid(
      "找不到匹配的官方清单。请把同一版本的 update-manifest.offline.json 和更新包放在同一目录，或先在线检查更新。",
    );
  }
}

export async function stageLocal(
  path: string,
  target: string,
  manifest: UpdateManifest,
) {
  const hash = createHash("sha256");
  let size = 0;
  try {
    if ((await stat(path)).size !== manifest.update.size) throw Error();
    await pipeline(
      createReadStream(path),
      new Transform({
        transform(chunk: Buffer, _, done) {
          size += chunk.length;
          if (size > manifest.update.size) return done(Error());
          hash.update(chunk);
          done(null, chunk);
        },
      }),
      createWriteStream(target, { flags: "wx", mode: 0o600 }),
    );
    if (
      size !== manifest.update.size ||
      hash.digest("hex") !== manifest.update.sha256.toLowerCase()
    )
      throw Error();
  } catch {
    await rm(target, { force: true });
    invalid(
      "本地更新包读取或 SHA-256 校验失败，请检查磁盘空间并重新获取官方文件。",
    );
  }
}
