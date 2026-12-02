import Fastify, {
  type FastifyInstance,
  type FastifyServerOptions,
} from "fastify";
import fastifyStatic from "@fastify/static";
import { ZodError, z } from "zod";
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import {
  homeCleanupRequestSchema,
  homeMoveRequestSchema,
  homeValidateRequestSchema,
} from "@superpm/shared/data-root-contract";
import {
  projectRoot,
  allowSystemOpen,
  appVersion,
  homePath,
  installRoot,
  isPackagedInstall,
  resolveAppDataRoot,
  resolveRegistrationEnabled,
  resolveWebRoot,
} from "./config/index.js";
import { MYSQL_SCHEMA_VERSION as SCHEMA_VERSION } from "./db/mysql-migrate.js";
import { DomainError } from "./services/requirements.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerTeamRoutes } from "./routes/team.js";
import { registerProjectTaskRoutes } from "./routes/project-tasks.js";
import { registerProjectTaskRequirementRoutes } from "./routes/project-task-requirements.js";
import { registerProjectWorklogRoutes } from "./routes/project-worklog.js";
import { registerDeliveryRoutes } from "./routes/deliveries.js";
import { registerProjectDocumentRoutes } from "./routes/project-documents.js";
import {
  createServiceContainer,
  type ServiceContainerOptions,
} from "./services/container.js";
import {
  createUpdateService,
  type UpdateServiceOptions,
} from "./services/updates.js";
import {
  createDataRootService,
  HomeMoveError,
  type DataRootServiceOptions,
} from "./services/data-root.js";
import {
  parseAuthCookie,
  serializeAuthCookie,
  serializeClearAuthCookie,
  type AuthUser,
} from "./services/auth.js";
import { runAsUser } from "./db/scope.js";
import {
  artifactUploadMaxBytes,
  artifactUploadMaxLabel,
  dailyDateSchema,
  dailyMonthSchema,
  stages,
  updateInstallRequestSchema,
} from "@superpm/shared";

// 认证中间件写入的当前用户信息（由 Token 校验产生）
declare module "fastify" {
  interface FastifyRequest {
    authUserId?: number;
    authUser?: AuthUser;
  }
}

export interface CreateAppOptions extends ServiceContainerOptions {
  logger?: FastifyServerOptions["logger"];
  serveWeb?: boolean;
  /** 更新器通过本机回环地址请求优雅停止时使用的一次性令牌 */
  shutdownToken?: string;
  onShutdownRequested?: () => void;
  /** 测试或嵌入场景覆盖更新服务配置 */
  update?: Partial<UpdateServiceOptions>;
  /** 测试或嵌入场景覆盖数据根服务配置 */
  dataRoot?: Partial<DataRootServiceOptions>;
}
// 登录与改密请求体校验
const loginSchema = z
  .object({
    username: z.string().trim().min(1, "请输入账号").max(100),
    password: z.string().min(1, "请输入密码").max(200),
  })
  .strict();
const changePasswordSchema = z
  .object({
    oldPassword: z.string().min(1, "请输入原密码").max(200),
    newPassword: z
      .string()
      .min(6, "新密码至少 6 位")
      .max(100, "新密码最多 100 位"),
  })
  .strict();
// 注册请求体：账号规则由服务层统一校验，这里只做长度与必填约束
const registerSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(3, "账号至少 3 位")
      .max(32, "账号最多 32 位"),
    displayName: z.string().trim().max(50, "显示名最多 50 位").optional(),
    password: z.string().min(6, "密码至少 6 位").max(100, "密码最多 100 位"),
  })
  .strict();
const version = appVersion;
const roadmap = {
  files: "文件与版本",
  issues: "问题、决策与跟进",
  testing: "测试闭环",
  tasks: "每日任务",
  search: "全文检索与上下文",
  backup: "备份与恢复",
  mcp: "MCP 适配层",
};

export async function createApp(
  options: CreateAppOptions = {},
): Promise<FastifyInstance> {
  const container = await createServiceContainer(options);
  const {
    databasePath,
    workspacePath,
    requirements: service,
    auth: authService,
    directories,
    workspace: workspaceService,
    files: fileService,
    issues: issueService,
    artifacts: artifactService,
    dailyTasks,
    notes,
    onlineTools,
    meetings,
    optimizationPoints,
  } = container;
  const paths = { databasePath, workspacePath };
  const updates = createUpdateService({
    edition: "full",
    home: homePath,
    installRoot,
    appRoot: projectRoot,
    currentVersion: version,
    schemaVersion: SCHEMA_VERSION,
    isPackaged: isPackagedInstall,
    manifestUrl: process.env.SUPERPM_UPDATE_MANIFEST_URL,
    ...options.update,
  });
  const dataRootResolution = resolveAppDataRoot();
  const dataRoot = createDataRootService({
    home: dataRootResolution.home,
    homeSource: dataRootResolution.source,
    configDir: dataRootResolution.configDir,
    installRoot,
    appRoot: projectRoot,
    isPackaged: isPackagedInstall,
    databasePath,
    workspacePath,
    ...options.dataRoot,
  });
  const serverMode = process.env.SUPERPM_MODE === "server";
  if (!serverMode) dataRoot.reconcileStartup();
  const app = Fastify({
    logger: options.logger ?? true,
    bodyLimit: 8 * 1024 * 1024,
  });
  // 文档上传以原始二进制提交，单独放宽到单文件上限；其它接口仍保持 8 MB
  app.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: artifactUploadMaxBytes },
    (_request, body, done) => done(null, body),
  );
  // 18:00 与每日 8 小时上限的兜底检查；启动时先补偿一次错过的边界。
  try {
    await dailyTasks.reconcile();
  } catch (error) {
    app.log.error(error, "启动时检查每日任务计时失败");
  }
  let dailyInFlight: Promise<void> | undefined;
  const dailyTimer = setInterval(() => {
    if (dailyInFlight) return;
    dailyInFlight = dailyTasks
      .reconcile()
      .then(() => undefined)
      .catch((error) => {
        app.log.error(error, "每日任务自动结束检查失败");
      })
      .finally(() => {
        dailyInFlight = undefined;
      });
  }, 15_000);
  dailyTimer.unref();
  app.addHook("onClose", async () => {
    clearInterval(dailyTimer);
    await dailyInFlight;
    await container.close();
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: "请求参数校验失败",
          details: error.flatten(),
        },
      });
    }
    if (error instanceof HomeMoveError)
      return reply.status(error.status).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      });
    if (error instanceof DomainError)
      return reply.status(error.status).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      });
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "FST_ERR_CTP_BODY_TOO_LARGE"
    )
      return reply.status(413).send({
        error: {
          code: "PAYLOAD_TOO_LARGE",
          message: `单个文件不能超过 ${artifactUploadMaxLabel}`,
        },
      });
    if (
      error instanceof Error &&
      "statusCode" in error &&
      typeof error.statusCode === "number" &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    ) {
      return reply.status(error.statusCode).send({
        error: { code: "VALIDATION_ERROR", message: "请求格式或内容无效" },
      });
    }
    app.log.error(error);
    return reply
      .status(500)
      .send({ error: { code: "INTERNAL_ERROR", message: "服务器内部错误" } });
  });
  app.get("/api/health", async (_request, reply) => {
    let database: "ok" | "error" = "ok";
    try {
      await container.db.prepare("SELECT 1").get();
    } catch {
      database = "error";
    }
    if (database !== "ok") reply.status(503);
    return {
      status: database === "ok" ? "ok" : "degraded",
      version,
      schemaVersion: SCHEMA_VERSION,
      database,
      edition: "full",
      databaseEngine: "mysql",
      pid: process.pid,
    };
  });
  // 更新器停止服务的唯一 HTTP 入口：只接受回环地址与运行时目录中的一次性令牌。
  if (options.shutdownToken && options.onShutdownRequested) {
    const expected = Buffer.from(options.shutdownToken);
    app.post("/api/shutdown", async (request, reply) => {
      if (!isLoopbackAddress(request.socket.remoteAddress))
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "仅允许本机停止服务" },
        });
      const provided = request.headers["x-superpm-shutdown-token"];
      if (
        typeof provided !== "string" ||
        Buffer.byteLength(provided) !== expected.length ||
        !timingSafeEqual(Buffer.from(provided), expected)
      )
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "停止令牌无效" },
        });
      await reply.status(202).send({ ok: true });
      setImmediate(() => options.onShutdownRequested?.());
    });
  }
  // 认证中间件：除公开端点外，全部 /api/* 均需有效会话 Cookie。
  // 同时在这里建立用户作用域——之后该请求链路上的所有同步 SQL 都自动带上 user_id 条件，
  // 业务代码即使漏写归属判断也不会越权（作用域代理见 db/scope.ts）。
  const registrationEnabled = resolveRegistrationEnabled();
  const publicApiPaths = new Set([
    "/api/health",
    "/api/auth/login",
    "/api/auth/config",
    "/api/auth/register",
    "/api/shutdown",
  ]);
  app.addHook("onRequest", (request, reply, done) => {
    const pathname = request.url.split("?")[0];
    if (!pathname.startsWith("/api/")) return done();
    if (publicApiPaths.has(pathname)) return done();
    void (async () => {
      const token = parseAuthCookie(request.headers.cookie);
      const userId = token ? await authService.verifyToken(token) : null;
      if (!userId) {
        reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "未登录或登录已过期，请重新登录",
          },
        });
        return done();
      }
      let user;
      try {
        user = await authService.getUser(userId);
      } catch {
        reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "登录已失效，请重新登录",
          },
        });
        return done();
      }
      request.authUserId = user.id;
      request.authUser = user;
      if (
        user.mustChangePassword &&
        ![
          "/api/auth/me",
          "/api/auth/change-password",
          "/api/auth/logout",
          "/api/system",
        ].includes(pathname)
      ) {
        reply.status(403).send({
          error: {
            code: "PASSWORD_CHANGE_REQUIRED",
            message: "请先修改初始密码后继续使用",
          },
        });
        return done();
      }
      if (
        pathname.startsWith("/api/system/home/") ||
        pathname.startsWith("/api/update/")
      ) {
        if (!user.isAdmin) {
          reply.status(403).send({
            error: { code: "FORBIDDEN", message: "此操作需要系统管理员权限" },
          });
          return done();
        }
        if (serverMode) {
          reply.status(409).send({
            error: {
              code: "SERVER_MODE_UNAVAILABLE",
              message: "服务器模式请使用部署和离线维护命令",
            },
          });
          return done();
        }
      }
      if (
        serverMode &&
        (pathname.endsWith("/open") || pathname.endsWith("/directory/open"))
      ) {
        reply.status(409).send({
          error: {
            code: "SERVER_MODE_UNAVAILABLE",
            message: "服务器模式不支持打开服务器本机程序",
          },
        });
        return done();
      }
      // 作用域必须覆盖后续处理链：runAsUser 内部调用 done()，异步上下文随之传递
      runAsUser({ userId: user.id, isAdmin: user.isAdmin }, () => done());
    })().catch(done);
  });
  app.get("/api/system", async (request) => {
    const rootInfo = dataRoot.info();
    const rootLocation = dataRoot.location();
    return {
      version,
      ...(!serverMode && request.authUser?.isAdmin
        ? paths
        : { databasePath: "", workspacePath: "" }),
      serverMode,
      databaseEngine: "mysql",
      homePath:
        !serverMode && request.authUser?.isAdmin ? rootLocation.home : "",
      homeSource: rootLocation.source,
      dataRootEditable:
        !serverMode &&
        Boolean(request.authUser?.isAdmin) &&
        rootInfo.dataRootEditable,
      ...(rootInfo.dataRootLockedReason
        ? { dataRootLockedReason: rootInfo.dataRootLockedReason }
        : {}),
      moveInProgress: rootInfo.moveInProgress,
      ...(rootInfo.pendingOldData
        ? { pendingOldData: rootInfo.pendingOldData }
        : {}),
      schemaVersion: SCHEMA_VERSION,
      systemOpenAvailable: !serverMode && allowSystemOpen,
      modules: [
        { key: "requirements", name: "需求管理", status: "available" },
        {
          key: "issues",
          name: roadmap.issues,
          status: "available",
        },
        { key: "tasks", name: roadmap.tasks, status: "available" },
        { key: "meetings", name: "会议记录", status: "available" },
        {
          key: "optimization-points",
          name: "优化点管理",
          status: "available",
        },
        { key: "online-tools", name: "工具箱", status: "available" },
        { key: "updates", name: "版本与更新", status: "available" },
        ...Object.entries(roadmap)
          .filter(([key]) => key !== "issues" && key !== "tasks")
          .map(([key, name]) => ({
            key,
            name,
            status: "planned",
          })),
      ],
    };
  });
  app.get("/api/system/home/move", async () => dataRoot.stateView());
  app.post("/api/system/home/pick", async () => await dataRoot.pick());
  app.post("/api/system/home/open", async () => await dataRoot.openHome());
  app.post("/api/system/home/validate", async (request) => {
    const body = homeValidateRequestSchema.parse(request.body);
    return dataRoot.validate(body.parent);
  });
  app.post("/api/system/home/move", async (request, reply) => {
    const body = homeMoveRequestSchema.parse(request.body);
    return reply
      .status(202)
      .send(await dataRoot.startMove(body, request.authUserId ?? 0));
  });
  app.post("/api/system/home/cleanup", async (request) =>
    dataRoot.cleanup(homeCleanupRequestSchema.parse(request.body)),
  );
  app.get("/api/update/status", async () => updates.status());
  app.post("/api/update/check", async () => await updates.check());
  app.post("/api/update/install", async (request, reply) => {
    const body = updateInstallRequestSchema.parse(request.body);
    return reply.status(202).send(await updates.startInstall(body));
  });
  // 登录页在未登录状态下就要知道是否显示注册入口
  app.get("/api/auth/config", async () => ({ registrationEnabled }));
  app.post("/api/auth/register", async (request, reply) => {
    if (!registrationEnabled)
      return reply.status(403).send({
        error: {
          code: "REGISTRATION_DISABLED",
          message: "本服务未开放自助注册，请联系管理员开通账号",
        },
      });
    const body = registerSchema.parse(request.body);
    const { user, token } = await authService.register({
      username: body.username,
      displayName: body.displayName?.trim() || body.username,
      password: body.password,
    });
    reply.header(
      "set-cookie",
      serializeAuthCookie(token, authService.tokenMaxAgeSeconds),
    );
    reply.status(201);
    return user;
  });
  app.post("/api/auth/login", async (request, reply) => {
    const body = loginSchema.parse(request.body);
    const { user, token } = await authService.login(
      body.username,
      body.password,
    );
    reply.header(
      "set-cookie",
      serializeAuthCookie(token, authService.tokenMaxAgeSeconds),
    );
    return user;
  });
  app.get(
    "/api/auth/me",
    async (request) => await authService.getUser(request.authUserId as number),
  );
  app.post("/api/auth/change-password", async (request, reply) => {
    const body = changePasswordSchema.parse(request.body);
    await authService.changePassword(
      request.authUserId as number,
      body.oldPassword,
      body.newPassword,
    );
    reply.header("set-cookie", serializeClearAuthCookie());
    return { ok: true };
  });
  app.post("/api/auth/logout", async (request, reply) => {
    const token = parseAuthCookie(request.headers.cookie);
    if (token) await authService.revokeToken(token);
    reply.header("set-cookie", serializeClearAuthCookie());
    return { ok: true };
  });
  // 静态路径先于 /:id 注册：编辑器按 ID 批量解析需求引用的最新名称。
  const requirementReferenceQuery = z
    .object({ ids: z.string().max(4000).default("") })
    .strict();
  app.get("/api/requirements/references", async (request) => {
    const query = requirementReferenceQuery.parse(request.query ?? {});
    const ids = [
      ...new Set(
        query.ids
          .split(",")
          .map((value) => Number(value.trim()))
          .filter((value) => Number.isInteger(value) && value > 0),
      ),
    ].slice(0, 200);
    return await service.references(ids);
  });
  app.get(
    "/api/requirements",
    async (request) => await service.list(request.query ?? {}),
  );
  registerProjectRoutes(app, container.projects, container.deliveries);
  registerTeamRoutes(app, container.team);
  registerProjectTaskRoutes(app, container.projectTasks, dailyTasks);
  registerProjectTaskRequirementRoutes(app, container.projectTasks);
  registerProjectWorklogRoutes(app, container.projectWorklog);
  registerDeliveryRoutes(app, container.deliveries);
  registerProjectDocumentRoutes(app, container.projectDocuments);
  app.post("/api/requirements", async (request, reply) => {
    // 建需与目录初始化走同一入口（优化点转换也调用它），
    // 初始化失败不阻断建需：状态落库为 failed 并记录阶段，前端可见并可重试。
    const { requirement, workspaceError } = await service.createWithWorkspace(
      request.body,
    );
    if (workspaceError) app.log.error(workspaceError, "初始化需求目录失败");
    return reply.status(201).send(requirement);
  });
  app.get<{ Params: { id: string } }>(
    "/api/requirements/:id",
    async (request) => await service.get(parseId(request.params.id)),
  );
  app.patch<{ Params: { id: string } }>(
    "/api/requirements/:id",
    async (request) =>
      await service.update(parseId(request.params.id), request.body),
  );
  app.delete<{ Params: { id: string } }>(
    "/api/requirements/:id",
    async (request, reply) => {
      const input = z
        .object({
          expectedVersion: z.coerce.number().int().positive().optional(),
        })
        .strict()
        .parse(request.body ?? request.query ?? {});
      await service.remove(parseId(request.params.id), input.expectedVersion);
      return reply.status(204).send();
    },
  );
  app.get<{ Params: { id: string } }>(
    "/api/requirements/:id/history",
    async (request) => await service.history(parseId(request.params.id)),
  );
  app.get<{ Params: { id: string } }>(
    "/api/requirements/:id/relations",
    async (request) => await service.relations(parseId(request.params.id)),
  );
  // 反查来源优化点：优化点转正式需求后，需求详情可回看来源记录
  app.get<{ Params: { id: string } }>(
    "/api/requirements/:id/optimization-points",
    async (request) => {
      await service.get(parseId(request.params.id));
      return await optimizationPoints.byRequirement(parseId(request.params.id));
    },
  );
  const fileListQuery = z.object({
    phase: z.union([z.enum(stages), z.literal("all")]).default("analysis"),
    all: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
  });
  app.get<{ Params: { id: string } }>(
    "/api/requirements/:id/files",
    async (request) => {
      const query = fileListQuery.parse(request.query ?? {});
      return await fileService.list(
        parseId(request.params.id),
        query.phase,
        query.all,
      );
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/files",
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await fileService.create(parseId(request.params.id), request.body),
        ),
  );
  app.get<{ Params: { id: string; fileId: string } }>(
    "/api/requirements/:id/files/:fileId/content",
    async (request) =>
      await fileService.content(
        parseId(request.params.id),
        parseId(request.params.fileId),
      ),
  );
  app.put<{ Params: { id: string; fileId: string } }>(
    "/api/requirements/:id/files/:fileId/content",
    async (request) =>
      await fileService.saveContent(
        parseId(request.params.id),
        parseId(request.params.fileId),
        request.body,
      ),
  );
  app.get<{ Params: { id: string; fileId: string } }>(
    "/api/requirements/:id/files/:fileId/raw",
    async (request, reply) => {
      const raw = await fileService.raw(
        parseId(request.params.id),
        parseId(request.params.fileId),
      );
      return reply
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .type(raw.mime)
        .send(raw.data);
    },
  );
  // 本地默认程序打开（补充文档 5.4）：路由层与服务层双重开关约束
  app.post<{ Params: { id: string; fileId: string } }>(
    "/api/requirements/:id/files/:fileId/open",
    async (request, reply) => {
      if (!allowSystemOpen)
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "本地程序打开功能已关闭（SUPERPM_ALLOW_SYSTEM_OPEN=0）",
          },
        });
      await fileService.openAsset(
        parseId(request.params.id),
        parseId(request.params.fileId),
      );
      return reply.status(204).send();
    },
  );
  app.patch<{ Params: { id: string; fileId: string } }>(
    "/api/requirements/:id/files/:fileId",
    async (request) =>
      await fileService.update(
        parseId(request.params.id),
        parseId(request.params.fileId),
        request.body,
      ),
  );
  app.delete<{ Params: { id: string; fileId: string } }>(
    "/api/requirements/:id/files/:fileId",
    async (request, reply) => {
      await fileService.remove(
        parseId(request.params.id),
        parseId(request.params.fileId),
        parseResourceVersion(request.body ?? request.query),
      );
      return reply.status(204).send();
    },
  );
  const issueListQuery = z.object({
    stage: z.enum(stages).optional(),
    status: z
      .enum(["pending", "to_confirm", "processing", "resolved", "wont_fix"])
      .optional(),
    type: z
      .enum(["analysis", "ui", "development", "testing", "other"])
      .optional(),
    q: z.string().trim().max(200).optional(),
  });
  app.get<{ Params: { id: string } }>(
    "/api/requirements/:id/issues",
    async (request) =>
      await issueService.list(
        parseId(request.params.id),
        issueListQuery.parse(request.query ?? {}),
      ),
  );
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/issues",
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await issueService.create(parseId(request.params.id), request.body),
        ),
  );
  app.get<{ Params: { id: string; issueId: string } }>(
    "/api/requirements/:id/issues/:issueId",
    async (request) =>
      await issueService.detail(
        parseId(request.params.id),
        parseId(request.params.issueId),
      ),
  );
  app.patch<{ Params: { id: string; issueId: string } }>(
    "/api/requirements/:id/issues/:issueId",
    async (request) =>
      await issueService.update(
        parseId(request.params.id),
        parseId(request.params.issueId),
        request.body,
      ),
  );
  // 问题正文（md 文件）直读/直写：面板自动保存走 PATCH 更新，此端点供外部工具与同步使用
  app.get<{ Params: { id: string; issueId: string } }>(
    "/api/requirements/:id/issues/:issueId/description",
    async (request) =>
      await issueService.getDescription(
        parseId(request.params.id),
        parseId(request.params.issueId),
      ),
  );
  app.put<{ Params: { id: string; issueId: string } }>(
    "/api/requirements/:id/issues/:issueId/description",
    async (request) =>
      await issueService.saveDescription(
        parseId(request.params.id),
        parseId(request.params.issueId),
        request.body,
      ),
  );
  app.post<{ Params: { id: string; issueId: string } }>(
    "/api/requirements/:id/issues/:issueId/activities",
    async (request) =>
      await issueService.comment(
        parseId(request.params.id),
        parseId(request.params.issueId),
        request.body,
        undefined,
        typeof request.headers["idempotency-key"] === "string"
          ? request.headers["idempotency-key"]
          : undefined,
      ),
  );
  app.delete<{ Params: { id: string; issueId: string } }>(
    "/api/requirements/:id/issues/:issueId",
    async (request, reply) => {
      await issueService.remove(
        parseId(request.params.id),
        parseId(request.params.issueId),
        parseResourceVersion(request.body ?? request.query),
      );
      return reply.status(204).send();
    },
  );
  // 问题与产出物关联
  app.get<{ Params: { id: string; issueId: string } }>(
    "/api/requirements/:id/issues/:issueId/assets",
    async (request) =>
      await issueService.listAssets(
        parseId(request.params.id),
        parseId(request.params.issueId),
      ),
  );
  app.post<{ Params: { id: string; issueId: string } }>(
    "/api/requirements/:id/issues/:issueId/assets",
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await issueService.linkAsset(
            parseId(request.params.id),
            parseId(request.params.issueId),
            request.body,
          ),
        ),
  );
  app.delete<{ Params: { id: string; issueId: string; assetId: string } }>(
    "/api/requirements/:id/issues/:issueId/assets/:assetId",
    async (request, reply) => {
      await issueService.unlinkAsset(
        parseId(request.params.id),
        parseId(request.params.issueId),
        parseId(request.params.assetId),
      );
      return reply.status(204).send();
    },
  );
  // ===== 每日任务与工时 =====
  const dailyDayQuery = z.object({ date: dailyDateSchema.optional() }).strict();
  const dailyCalendarQuery = z
    .object({ month: dailyMonthSchema.optional() })
    .strict();
  app.get("/api/daily-tasks/calendar", async (request) => {
    const query = dailyCalendarQuery.parse(request.query ?? {});
    return await dailyTasks.calendar(query.month ?? dailyTasks.currentMonth());
  });
  app.get(
    "/api/daily-tasks/active",
    async () => await dailyTasks.activeState(),
  );
  app.get("/api/daily-tasks/summary-text", async (request) => {
    const query = dailyDayQuery.parse(request.query ?? {});
    return await dailyTasks.summaryText(query.date ?? dailyTasks.today());
  });
  app.get("/api/daily-tasks", async (request) => {
    const query = dailyDayQuery.parse(request.query ?? {});
    return await dailyTasks.day(query.date);
  });
  app.post("/api/daily-tasks", async (request, reply) =>
    reply.status(201).send(await dailyTasks.create(request.body)),
  );
  // 静态路径先于 /:id 注册，避免排序与详情路由混淆
  app.patch(
    "/api/daily-tasks/order",
    async (request) => await dailyTasks.reorder(request.body),
  );
  app.get<{ Params: { id: string } }>(
    "/api/daily-tasks/:id/time-entries",
    async (request) =>
      await dailyTasks.listTaskEntries(
        parseScopedId(request.params.id, "任务"),
      ),
  );
  app.post<{ Params: { id: string } }>(
    "/api/daily-tasks/:id/start",
    async (request) =>
      await dailyTasks.start(parseScopedId(request.params.id, "任务")),
  );
  app.post<{ Params: { id: string } }>(
    "/api/daily-tasks/:id/stop",
    async (request) =>
      await dailyTasks.stop(parseScopedId(request.params.id, "任务")),
  );
  app.patch<{ Params: { id: string } }>(
    "/api/daily-tasks/:id",
    async (request) =>
      await dailyTasks.update(
        parseScopedId(request.params.id, "任务"),
        request.body,
      ),
  );
  app.delete<{ Params: { id: string } }>(
    "/api/daily-tasks/:id",
    async (request) =>
      await dailyTasks.remove(parseScopedId(request.params.id, "任务")),
  );
  app.patch<{ Params: { id: string } }>(
    "/api/daily-time-entries/:id",
    async (request) =>
      await dailyTasks.updateTimeEntry(
        parseScopedId(request.params.id, "工时记录"),
        request.body,
      ),
  );
  // ===== 便签 =====
  app.get(
    "/api/notes",
    async (request) => await notes.list(request.query ?? {}),
  );
  app.post("/api/notes", async (request, reply) =>
    reply.status(201).send(await notes.create(request.body)),
  );
  app.post<{ Params: { id: string } }>(
    "/api/notes/:id/convert",
    async (request) =>
      await notes.convert(parseScopedId(request.params.id, "便签")),
  );
  app.patch<{ Params: { id: string } }>(
    "/api/notes/:id",
    async (request) =>
      await notes.update(
        parseScopedId(request.params.id, "便签"),
        request.body,
      ),
  );
  app.delete<{ Params: { id: string } }>(
    "/api/notes/:id",
    async (request, reply) => {
      await notes.remove(parseScopedId(request.params.id, "便签"));
      return reply.status(204).send();
    },
  );
  // ===== 工具箱 =====
  app.get("/api/online-tools", async () => await onlineTools.list());
  app.get(
    "/api/online-tools/favorites",
    async () => await onlineTools.favorites(),
  );
  app.post("/api/online-tools", async (request, reply) =>
    reply.status(201).send(await onlineTools.create(request.body)),
  );
  // 静态路径先于 /:id 注册，避免排序路由被当作工具 ID
  app.patch(
    "/api/online-tools/order",
    async (request) => await onlineTools.reorder(request.body),
  );
  app.get<{ Params: { id: string } }>(
    "/api/online-tools/:id",
    async (request) =>
      await onlineTools.get(parseScopedId(request.params.id, "工具")),
  );
  app.patch<{ Params: { id: string } }>(
    "/api/online-tools/:id",
    async (request) =>
      await onlineTools.update(
        parseScopedId(request.params.id, "工具"),
        request.body,
      ),
  );
  app.delete<{ Params: { id: string } }>(
    "/api/online-tools/:id",
    async (request, reply) => {
      await onlineTools.remove(parseScopedId(request.params.id, "工具"));
      return reply.status(204).send();
    },
  );
  // ===== 会议记录 =====
  app.get(
    "/api/meetings",
    async (request) => await meetings.list(request.query ?? {}),
  );
  app.post("/api/meetings", async (request, reply) =>
    reply.status(201).send(await meetings.create(request.body)),
  );
  app.get<{ Params: { id: string } }>(
    "/api/meetings/:id",
    async (request) =>
      await meetings.get(parseScopedId(request.params.id, "会议")),
  );
  app.patch<{ Params: { id: string } }>(
    "/api/meetings/:id",
    async (request) =>
      await meetings.update(
        parseScopedId(request.params.id, "会议"),
        request.body,
      ),
  );
  app.delete<{ Params: { id: string } }>(
    "/api/meetings/:id",
    async (request, reply) => {
      await meetings.remove(parseScopedId(request.params.id, "会议"));
      return reply.status(204).send();
    },
  );
  // ===== 优化点管理 =====
  // 优化点与正式需求是两个独立实体：先轻量记录，评估后再转为正式需求。
  app.get(
    "/api/optimization-points",
    async (request) => await optimizationPoints.list(request.query ?? {}),
  );
  app.post("/api/optimization-points", async (request, reply) =>
    reply.status(201).send(await optimizationPoints.create(request.body)),
  );
  // 转换走独立动作，复用需求创建流程（含目录初始化），不允许用 PATCH 改状态绕过
  app.post<{ Params: { id: string } }>(
    "/api/optimization-points/:id/convert",
    async (request) =>
      await optimizationPoints.convert(
        parseScopedId(request.params.id, "优化点"),
        request.body ?? {},
      ),
  );
  app.get<{ Params: { id: string } }>(
    "/api/optimization-points/:id",
    async (request) =>
      await optimizationPoints.get(parseScopedId(request.params.id, "优化点")),
  );
  app.patch<{ Params: { id: string } }>(
    "/api/optimization-points/:id",
    async (request) =>
      await optimizationPoints.update(
        parseScopedId(request.params.id, "优化点"),
        request.body,
      ),
  );
  app.delete<{ Params: { id: string } }>(
    "/api/optimization-points/:id",
    async (request, reply) => {
      await optimizationPoints.remove(
        parseScopedId(request.params.id, "优化点"),
      );
      return reply.status(204).send();
    },
  );
  const webRoot = resolveWebRoot();
  // legacy：阶段工作区 JSON 接口，Web 已不再调用；进度以需求字段、阶段历史与问题/产出物统计为准。
  // 图片接口仍在用（富文本描述上传），与旧工作区 JSON 共用 workspaceService。
  app.get<{ Params: { id: string } }>(
    "/api/requirements/:id/workspace",
    async (request) => await workspaceService.get(parseId(request.params.id)),
  );
  app.put<{ Params: { id: string } }>(
    "/api/requirements/:id/workspace",
    async (request) =>
      await workspaceService.save(parseId(request.params.id), request.body),
  );
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/images",
    async (request) =>
      await workspaceService.upload(
        parseId(request.params.id),
        z
          .object({ data: z.string().max(7 * 1024 * 1024), mime: z.string() })
          .strict()
          .parse(request.body),
      ),
  );
  app.get<{ Params: { id: string; filename: string } }>(
    "/api/requirements/:id/images/:filename",
    async (request, reply) => {
      const image = await workspaceService.image(
        parseId(request.params.id),
        request.params.filename,
      );
      return reply
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .type(image.mime)
        .send(image.data);
    },
  );
  // ===== 需求知识库（artifact_nodes / artifact_links，迁移 0007；文档管理 tab 使用）=====
  app.get<{ Params: { id: string } }>(
    "/api/requirements/:id/artifacts",
    async (request) => {
      const query = (request.query ?? {}) as Record<string, unknown>;
      const parentIdRaw =
        typeof query.parentId === "string" ? query.parentId : "";
      const parentId = /^[1-9]\d*$/.test(parentIdRaw)
        ? Number(parentIdRaw)
        : null;
      const keyword = typeof query.q === "string" ? query.q.slice(0, 200) : "";
      return await artifactService.listNodes(
        parseId(request.params.id),
        parentId,
        keyword,
      );
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/artifacts/folders",
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await artifactService.createFolder(
            parseId(request.params.id),
            request.body,
          ),
        ),
  );
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/artifacts/files",
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await artifactService.createFile(
            parseId(request.params.id),
            request.body,
          ),
        ),
  );
  // 本地文件上传：原始二进制 + 查询参数携带目标目录与文件名
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/artifacts/upload",
    { bodyLimit: artifactUploadMaxBytes },
    async (request, reply) => {
      const query = (request.query ?? {}) as Record<string, unknown>;
      const parentIdRaw =
        typeof query.parentId === "string" ? query.parentId : "";
      if (parentIdRaw && !/^[1-9]\d*$/.test(parentIdRaw))
        throw new DomainError("VALIDATION_ERROR", "父目录参数无效");
      const name = typeof query.name === "string" ? query.name : "";
      if (!name) throw new DomainError("VALIDATION_ERROR", "缺少文件名");
      if (!Buffer.isBuffer(request.body))
        throw new DomainError("VALIDATION_ERROR", "缺少文件内容");
      return reply
        .status(201)
        .send(
          await artifactService.uploadFile(
            parseId(request.params.id),
            parentIdRaw ? Number(parentIdRaw) : null,
            name,
            request.body,
          ),
        );
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/artifacts/refresh",
    async (request) =>
      await artifactService.refreshDirectory(
        parseId(request.params.id),
        request.body ?? {},
      ),
  );
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/artifacts/links",
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await artifactService.createLink(
            parseId(request.params.id),
            request.body,
          ),
        ),
  );
  app.patch<{ Params: { linkId: string } }>(
    "/api/artifacts/links/:linkId",
    async (request) =>
      await artifactService.updateLink(
        parseId(request.params.linkId),
        request.body,
      ),
  );
  app.patch<{ Params: { linkId: string } }>(
    "/api/artifacts/links/:linkId/final",
    async (request) =>
      await artifactService.setLinkFinal(
        parseId(request.params.linkId),
        request.body,
      ),
  );
  app.delete<{ Params: { linkId: string } }>(
    "/api/artifacts/links/:linkId",
    async (request, reply) => {
      await artifactService.deleteLink(
        parseId(request.params.linkId),
        parseResourceVersion(request.body ?? request.query),
      );
      return reply.status(204).send();
    },
  );
  app.get<{ Params: { nodeId: string } }>(
    "/api/artifacts/nodes/:nodeId",
    async (request) =>
      await artifactService.getNodeDetails(parseId(request.params.nodeId)),
  );
  app.patch<{ Params: { nodeId: string } }>(
    "/api/artifacts/nodes/:nodeId",
    async (request) =>
      await artifactService.renameNode(
        parseId(request.params.nodeId),
        request.body,
      ),
  );
  app.patch<{ Params: { nodeId: string } }>(
    "/api/artifacts/nodes/:nodeId/final",
    async (request) =>
      await artifactService.setNodeFinal(
        parseId(request.params.nodeId),
        request.body,
      ),
  );
  app.post<{ Params: { nodeId: string } }>(
    "/api/artifacts/nodes/:nodeId/move",
    async (request) =>
      await artifactService.moveNode(
        parseId(request.params.nodeId),
        request.body,
      ),
  );
  app.delete<{ Params: { nodeId: string } }>(
    "/api/artifacts/nodes/:nodeId",
    async (request, reply) => {
      const query = (request.query ?? {}) as Record<string, unknown>;
      const recursive = query.recursive === "1" || query.recursive === "true";
      await artifactService.deleteNode(
        parseId(request.params.nodeId),
        recursive,
        parseResourceVersion(request.body ?? request.query),
      );
      return reply.status(204).send();
    },
  );
  app.get<{ Params: { nodeId: string } }>(
    "/api/artifacts/nodes/:nodeId/content",
    async (request) =>
      await artifactService.readText(parseId(request.params.nodeId)),
  );
  app.put<{ Params: { nodeId: string } }>(
    "/api/artifacts/nodes/:nodeId/content",
    async (request) =>
      await artifactService.saveText(
        parseId(request.params.nodeId),
        request.body,
      ),
  );
  // raw 读取：图片预览 / PDF 预览 / 下载（download=1 时按附件返回）
  app.get<{ Params: { nodeId: string } }>(
    "/api/artifacts/nodes/:nodeId/raw",
    async (request, reply) => {
      const raw = await artifactService.raw(parseId(request.params.nodeId));
      const query = (request.query ?? {}) as Record<string, unknown>;
      if (query.download === "1" || query.download === "true") {
        reply.header(
          "Content-Disposition",
          `attachment; filename*=UTF-8''${encodeURIComponent(raw.fileName)}`,
        );
      }
      return reply
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .type(raw.mime)
        .send(raw.data);
    },
  );
  // 打开物理位置：目录与 reveal 始终可用；文件默认程序打开由服务层总开关约束
  app.post<{ Params: { nodeId: string }; Querystring: { reveal?: string } }>(
    "/api/artifacts/nodes/:nodeId/open",
    async (request, reply) => {
      await artifactService.openSystem(parseId(request.params.nodeId), {
        reveal: request.query.reveal === "1",
      });
      return reply.status(204).send();
    },
  );
  // 需求记忆：读取（懒初始化）与元数据刷新
  app.get<{ Params: { id: string } }>(
    "/api/requirements/:id/memory",
    async (request) =>
      await artifactService.ensureMemory(parseId(request.params.id)),
  );
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/memory/refresh",
    async (request) =>
      await artifactService.refreshMemory(parseId(request.params.id)),
  );
  // ===== 需求物理目录初始化与系统级资源（文档 §12）=====
  // 初始化状态：目录名、初始化结果、失败阶段与磁盘缺失资源（供前端提示与重试入口）
  app.get<{ Params: { id: string } }>(
    "/api/requirements/:id/directory",
    async (request) => await directories.state(parseId(request.params.id)),
  );
  // 重新初始化：幂等，已存在的文件与目录不覆盖
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/directory/initialize",
    async (request) => await directories.initialize(parseId(request.params.id)),
  );
  // 修复默认结构：显式补建缺失的系统级资源与默认目录（普通刷新不会重建）
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/directory/repair",
    async (request) => await directories.repair(parseId(request.params.id)),
  );
  // 打开物理目录：relativePath 为空时打开需求根目录，便于从当前浏览位置直达磁盘
  app.post<{
    Params: { id: string };
    Body: { relativePath?: string } | undefined;
  }>("/api/requirements/:id/directory/open", async (request, reply) => {
    await artifactService.openDirectory(
      parseId(request.params.id),
      request.body?.relativePath ?? "",
    );
    return reply.status(204).send();
  });
  // 图片上传：落盘到需求根目录 images/，返回按文档目录计算的相对路径（文档 §12.4）
  app.post<{ Params: { id: string } }>(
    "/api/requirements/:id/artifacts/images",
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await artifactService.uploadImage(
            parseId(request.params.id),
            request.body,
          ),
        ),
  );
  // 图片读取：按文档相对路径解析（../images/a.png），供 Markdown 图片预览
  app.get<{
    Params: { id: string };
    Querystring: { path?: string; nodeId?: string };
  }>("/api/requirements/:id/artifacts/image", async (request, reply) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const relativePath = typeof query.path === "string" ? query.path : "";
    if (!relativePath)
      return reply.status(400).send({
        error: { code: "VALIDATION_ERROR", message: "缺少图片路径" },
      });
    const nodeId =
      typeof query.nodeId === "string" && query.nodeId
        ? parseId(query.nodeId)
        : null;
    const image = await artifactService.imageByPath(
      parseId(request.params.id),
      nodeId,
      relativePath,
    );
    return reply
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Cache-Control", "private, max-age=300")
      .type(image.mime)
      .send(image.data);
  });
  const webAvailable =
    options.serveWeb && existsSync(join(webRoot, "index.html"));
  try {
    if (webAvailable)
      await app.register(fastifyStatic, {
        root: webRoot,
        // 应用内更新会整体替换 web 产物：入口页每次回源校验，带哈希的静态资源长期缓存
        setHeaders(reply, filePath) {
          const relativePath = relative(webRoot, filePath).split(sep).join("/");
          reply.header(
            "Cache-Control",
            relativePath.startsWith("assets/")
              ? "public, max-age=31536000, immutable"
              : "no-cache",
          );
        },
      });
    app.setNotFoundHandler((request, reply) => {
      const pathname = request.url.split("?")[0];
      if (pathname === "/api" || pathname.startsWith("/api/"))
        return reply
          .status(404)
          .send({ error: { code: "NOT_FOUND", message: "接口不存在" } });
      if (
        webAvailable &&
        request.method === "GET" &&
        !pathname.split("/").pop()?.includes(".")
      )
        return reply.sendFile("index.html");
      return reply
        .status(404)
        .send({ error: { code: "NOT_FOUND", message: "资源不存在" } });
    });
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
function isLoopbackAddress(address: string | undefined): boolean {
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1"
  );
}
function parseResourceVersion(input: unknown): number | undefined {
  return z
    .object({ expectedVersion: z.coerce.number().int().positive().optional() })
    .passthrough()
    .parse(input ?? {}).expectedVersion;
}
function parseId(value: string) {
  if (!/^[1-9]\d*$/.test(value))
    throw new DomainError("VALIDATION_ERROR", "需求 ID 无效");
  const id = Number(value);
  if (!Number.isSafeInteger(id))
    throw new DomainError("VALIDATION_ERROR", "需求 ID 无效");
  return id;
}
function parseScopedId(value: string, label: string) {
  if (!/^[1-9]\d*$/.test(value))
    throw new DomainError("VALIDATION_ERROR", `${label} ID 无效`);
  const id = Number(value);
  if (!Number.isSafeInteger(id))
    throw new DomainError("VALIDATION_ERROR", `${label} ID 无效`);
  return id;
}
