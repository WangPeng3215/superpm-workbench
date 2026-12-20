import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sopCapabilityIdSchema } from "@superpm/shared";
import type { SopSkillManagerService } from "../services/sop-skill-manager.js";
export function registerSkillManagerRoutes(
  app: FastifyInstance,
  service: SopSkillManagerService,
) {
  const base = "/api/sop/skill-manager";
  app.post(base + "/scan", async (req) =>
    service.scan(
      z
        .object({
          roots: z
            .array(z.string().trim().min(1).max(4000))
            .max(20)
            .default([]),
        })
        .strict()
        .parse(req.body).roots,
    ),
  );
  app.get(base + "/:id/versions", async (req) =>
    service.versions(
      z.object({ id: sopCapabilityIdSchema }).parse(req.params).id,
    ),
  );
  app.post(base + "/preview", async (req) => service.preview(req.body));
  app.post(base + "/deploy", async (req) => service.deploy(req.body));
}
