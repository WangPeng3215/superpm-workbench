import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  sopCapabilityIdSchema,
  sopSkillPreviewInputSchema,
} from "@superpm/shared";
import type { SopCapabilityService } from "../services/sop-capabilities.js";
const params = z.object({ id: sopCapabilityIdSchema }).strict();
export function registerSopCapabilityRoutes(
  app: FastifyInstance,
  service: SopCapabilityService,
): void {
  app.get("/api/sop/capabilities", async () => service.list());
  app.post("/api/sop/capabilities/skill-preview", async (request) =>
    service.previewSkill(
      sopSkillPreviewInputSchema.parse(request.body).directory,
    ),
  );
  app.get("/api/sop/capabilities/:id", async (request) =>
    service.get(params.parse(request.params).id),
  );
  app.post("/api/sop/capabilities", async (request, reply) =>
    reply.code(201).send(service.create(request.body)),
  );
  app.patch("/api/sop/capabilities/:id", async (request) =>
    service.update(params.parse(request.params).id, request.body),
  );
}
