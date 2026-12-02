import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ProjectService } from "../services/projects.js";
import type { DeliveryService } from "../services/deliveries.js";
const idSchema = z.coerce.number().int().positive();
export function registerProjectRoutes(
  app: FastifyInstance,
  service: ProjectService,
  deliveries?: DeliveryService,
) {
  const id = (request: FastifyRequest) =>
    idSchema.parse((request.params as { id: string }).id);
  const key = (request: FastifyRequest) =>
    z
      .string()
      .min(1)
      .max(200)
      .optional()
      .parse(request.headers["idempotency-key"]);
  app.get(
    "/api/projects",
    async (request) => await service.list(request.query ?? {}),
  );
  app.get(
    "/api/projects/:id/overview",
    async (request) => await service.overview(id(request)),
  );
  app.post("/api/projects", async (request, reply) =>
    reply.status(201).send(await service.create(request.body, key(request))),
  );
  app.get(
    "/api/projects/:id",
    async (request) => await service.get(id(request)),
  );
  app.patch(
    "/api/projects/:id",
    async (request) => await service.update(id(request), request.body),
  );
  app.patch(
    "/api/projects/:id/leads",
    async (request) => await service.leads(id(request), request.body),
  );
  app.post(
    "/api/projects/:id/lifecycle",
    async (request) =>
      await (async () => {
        const projectId = id(request);
        const body = request.body as { action?: unknown };
        if (deliveries && body && body.action === "close")
          return await deliveries.lifecycle(
            projectId,
            request.body,
            key(request),
          );
        if (
          deliveries &&
          body &&
          body.action === "reopen" &&
          (await service.get(projectId)).project.status === "closed"
        )
          return await deliveries.lifecycle(
            projectId,
            request.body,
            key(request),
          );
        return await service.lifecycle(projectId, request.body, key(request));
      })(),
  );
  app.get("/api/projects/:id/closure-check", async (request) => {
    if (!deliveries) throw new Error("Delivery service unavailable");
    return await deliveries.closureCheck(id(request));
  });
  app.get("/api/projects/:id/closures", async (request) => {
    if (!deliveries) throw new Error("Delivery service unavailable");
    return await deliveries.closures(id(request));
  });
  app.patch(
    "/api/projects/:id/archive",
    async (request) =>
      await service.archive(id(request), request.body, key(request)),
  );
  app.get(
    "/api/projects/:id/member-candidates",
    async (request) =>
      await service.candidates(id(request), request.query ?? {}),
  );
  app.post(
    "/api/projects/:id/members",
    async (request) =>
      await service.writeMember(
        id(request),
        request.body,
        undefined,
        key(request),
      ),
  );
  app.patch(
    "/api/projects/:id/members/:userId",
    async (request) =>
      await service.writeMember(
        id(request),
        request.body,
        idSchema.parse((request.params as { userId: string }).userId),
        key(request),
      ),
  );
  app.delete(
    "/api/projects/:id/members/:userId",
    async (request) =>
      await service.removeMember(
        id(request),
        idSchema.parse((request.params as { userId: string }).userId),
        request.body,
        key(request),
      ),
  );
  app.post(
    "/api/projects/:id/requirements/share-preview",
    async (request) => await service.sharePreview(id(request), request.body),
  );
  app.post(
    "/api/projects/:id/requirements/share",
    async (request) =>
      await service.share(id(request), request.body, key(request)),
  );
  app.get(
    "/api/projects/:id/events",
    async (request) => await service.events(id(request), request.query ?? {}),
  );
}
