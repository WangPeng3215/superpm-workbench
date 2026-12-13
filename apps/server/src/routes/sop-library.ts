import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  SOP_CONFIG_MAX_BYTES,
  sopWorkflowIdSchema,
  type SopConfigFile,
} from "@superpm/shared";
import type { SopLibraryService } from "../services/sop-library.js";

const params = z.object({ id: sopWorkflowIdSchema });
const wrapperAllowance = 64 * 1024;

export function registerSopLibraryRoutes(
  app: FastifyInstance,
  service: SopLibraryService,
): void {
  const errorHandler: FastifyInstance["errorHandler"] = function (
    this: FastifyInstance,
    error,
    request,
    reply,
  ) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "FST_ERR_CTP_BODY_TOO_LARGE"
    )
      return reply.status(413).send({
        error: {
          code: "PAYLOAD_TOO_LARGE",
          message: "SOP 配置文件不能超过 2 MiB",
        },
      });
    return app.errorHandler.call(this, error, request, reply);
  };
  const configOptions = { bodyLimit: SOP_CONFIG_MAX_BYTES, errorHandler };
  // Library metadata and JSON punctuation sit outside the bounded configuration envelope.
  const libraryOptions = {
    bodyLimit: SOP_CONFIG_MAX_BYTES + wrapperAllowance,
    errorHandler,
  };
  const sendConfig = (
    reply: import("fastify").FastifyReply,
    config: SopConfigFile,
  ) =>
    reply
      .type("application/json; charset=utf-8")
      .header(
        "content-disposition",
        `attachment; filename="superpm-sop-${config.kind}.json"`,
      )
      .send(config);

  app.get("/api/sop/library-templates", async () => service.list());
  app.post(
    "/api/sop/library-templates",
    libraryOptions,
    async (request, reply) =>
      reply.code(201).send(service.create(request.body)),
  );
  app.get("/api/sop/library-templates/:id", async (request) =>
    service.get(params.parse(request.params).id),
  );
  app.patch("/api/sop/library-templates/:id", libraryOptions, async (request) =>
    service.update(params.parse(request.params).id, request.body),
  );
  app.delete("/api/sop/library-templates/:id", async (request, reply) => {
    service.delete(params.parse(request.params).id, request.body);
    return reply.code(204).send();
  });
  app.post("/api/sop/library-templates/:id/apply", async (request) =>
    service.apply(params.parse(request.params).id, request.body),
  );
  app.post(
    "/api/sop/library-templates/:id/create-workflow",
    async (request, reply) =>
      reply
        .code(201)
        .send(
          service.createWorkflow(params.parse(request.params).id, request.body),
        ),
  );
  app.get("/api/sop/library-templates/:id/export", async (request, reply) =>
    sendConfig(reply, service.export(params.parse(request.params).id)),
  );
  app.post("/api/sop/config/preview", configOptions, async (request) =>
    service.preview(request.body),
  );
  app.post("/api/sop/config/import", configOptions, async (request, reply) =>
    reply.code(201).send(service.import(request.body)),
  );
  app.post("/api/sop/config/export", configOptions, async (request, reply) =>
    sendConfig(reply, service.exportConfig(request.body)),
  );
}
