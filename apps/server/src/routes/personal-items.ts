import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { personalItemKinds } from "@superpm/shared";
import type { PersonalItemService } from "../services/personal-items.js";

const itemParams = z.object({
  kind: z.enum(personalItemKinds),
  id: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .refine(Number.isSafeInteger),
});

export function registerPersonalItemRoutes(
  app: FastifyInstance,
  service: PersonalItemService,
): void {
  app.get("/api/personal-items", async (request) =>
    service.list(request.query),
  );
  app.post("/api/personal-items", async (request, reply) =>
    reply.code(201).send(service.create(request.body)),
  );
  app.get("/api/personal-items/:kind/:id", async (request) => {
    const { kind, id } = itemParams.parse(request.params);
    return service.get(kind, id);
  });
  app.patch("/api/personal-items/:kind/:id", async (request) => {
    const { kind, id } = itemParams.parse(request.params);
    return service.update(kind, id, request.body);
  });
  app.delete("/api/personal-items/:kind/:id", async (request, reply) => {
    const { kind, id } = itemParams.parse(request.params);
    service.remove(kind, id);
    return reply.code(204).send();
  });
}
