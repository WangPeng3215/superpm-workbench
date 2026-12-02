import type Database from "../db/database.js";
import { z } from "zod";
import { assertRequirementAccess } from "./requirement-access.js";
import { assertResourceVersion } from "./requirement-files.js";
import { stageWorkspaceSchema, type StageWorkspace } from "@superpm/shared";
import { existsSync, lstatSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DomainError, RequirementService } from "./requirements.js";
import { RequirementDirectoryResolver } from "./requirement-directory.js";

/**
 * @deprecated 旧阶段工作区 JSON（`requirement_workspaces`）的读写实现，仅为
 * `GET/PUT /api/requirements/:id/workspace` 的旧客户端兼容保留。进度语义以需求字段、
 * 阶段历史与问题/产出物统计（`RequirementProgressService`）为准。图片上传与读取方法
 * （`/api/requirements/:id/images`）仍在使用，不要随旧接口一并删除。
 */
export class StageWorkspaceService {
  private readonly directories: RequirementDirectoryResolver;
  constructor(
    private db: Database.Database,
    private root: string,
    private requirements: RequirementService,
    directories?: RequirementDirectoryResolver,
  ) {
    this.directories =
      directories ?? new RequirementDirectoryResolver(db, root);
  }
  async get(id: number): Promise<Awaited<StageWorkspace>> {
    await this.requirements.get(id);
    const row = (await this.db
      .prepare(
        "SELECT content, version FROM requirement_workspaces WHERE requirement_id=?",
      )
      .get(id)) as { content: string; version: number } | undefined;
    return row
      ? { ...JSON.parse(row.content), version: row.version }
      : {
          version: 0,
          designUrl: "",
          analysis: { analysisText: "", prdText: "" },
          design: [],
          development: [],
          testing: [],
        };
  }
  private async directory(
    id: number,
    folder: string,
    action: "edit" | "artifact_write" = "edit",
  ) {
    // 需求根目录统一解析（可读目录名 + 越界/符号链接防护）
    return await this.directories.resolve(id, folder, true, action);
  }
  async save(id: number, input: unknown) {
    return await this.db
      .transaction(async () => {
        await assertRequirementAccess(this.db, id, "edit");
        const data = stageWorkspaceSchema
          .extend({
            expectedVersion: z.number().int().nonnegative().optional(),
          })
          .parse(input);
        return await this.db
          .transaction(async () => {
            const current = await this.get(id);
            await assertResourceVersion(
              this.db,
              id,
              current.version,
              data.expectedVersion ??
                ((await assertRequirementAccess(this.db, id)).project_id ===
                null
                  ? data.version
                  : undefined),
              current,
            );
            if (current.version !== data.version)
              throw new DomainError(
                "CONFLICT",
                "记录已被其他页面修改，请重新打开详情后编辑",
                409,
              );
            const directory = await this.directory(id, "analysis");
            for (const [name, content] of [
              ["analysis.md", data.analysis.analysisText],
              ["prd.md", data.analysis.prdText],
            ]) {
              const path = join(directory, name);
              if (existsSync(path) && lstatSync(path).isSymbolicLink())
                throw new DomainError("INVALID_PATH", "产物文件不能是符号链接");
              writeFileSync(path, content, "utf8");
            }
            const result = { ...data, version: current.version + 1 };
            await this.db
              .prepare(
                "INSERT INTO requirement_workspaces(requirement_id, content, version, updated_at) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE content=VALUES(content), version=VALUES(version), updated_at=VALUES(updated_at)",
              )
              .run(
                id,
                JSON.stringify(result),
                result.version,
                new Date().toISOString(),
              );
            return result;
          })
          .immediate();
      })
      .immediate();
  }
  async upload(id: number, input: { data: string; mime: string }) {
    return await this.db
      .transaction(async () => {
        await assertRequirementAccess(this.db, id, "artifact_write");
        await this.requirements.get(id);
        const buffer = Buffer.from(input.data, "base64");
        if (!buffer.length || buffer.length > 5 * 1024 * 1024)
          throw new DomainError(
            "VALIDATION_ERROR",
            "图片大小应为 1 字节至 5 MB",
          );
        const extensions: Record<string, string> = {
          "image/png": "png",
          "image/jpeg": "jpg",
          "image/gif": "gif",
          "image/webp": "webp",
        };
        const extension = extensions[input.mime];
        const valid =
          extension === "png"
            ? buffer
                .subarray(0, 8)
                .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
            : extension === "jpg"
              ? buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255
              : extension === "gif"
                ? /^GIF8[79]a$/.test(buffer.subarray(0, 6).toString())
                : extension === "webp"
                  ? buffer.subarray(0, 4).toString() === "RIFF" &&
                    buffer.subarray(8, 12).toString() === "WEBP"
                  : false;
        if (!valid)
          throw new DomainError(
            "VALIDATION_ERROR",
            "仅支持 PNG、JPEG、GIF 或 WebP 图片",
          );
        const filename = `${randomUUID()}.${extension}`;
        writeFileSync(
          join(await this.directory(id, "images", "artifact_write"), filename),
          buffer,
          {
            flag: "wx",
          },
        );
        return { url: `/api/requirements/${id}/images/${filename}` };
      })
      .immediate();
  }
  async image(id: number, filename: string) {
    await this.requirements.get(id);
    if (!/^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.test(filename))
      throw new DomainError("NOT_FOUND", "图片不存在", 404);
    const path = await this.directories.resolveReadOnly(
      id,
      "images/" + filename,
    );
    if (!existsSync(path) || lstatSync(path).isSymbolicLink())
      throw new DomainError("NOT_FOUND", "图片不存在", 404);
    return {
      data: readFileSync(path),
      mime: {
        png: "image/png",
        jpg: "image/jpeg",
        gif: "image/gif",
        webp: "image/webp",
      }[filename.split(".").pop()!]!,
    };
  }
}
