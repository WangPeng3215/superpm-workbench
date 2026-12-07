import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { TodoService } from "../services/todos.js";

const entryParams = z.object({
  id: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .refine(Number.isSafeInteger),
});

export function registerTodoRoutes(
  app: FastifyInstance,
  service: TodoService,
): void {
  app.get("/api/todo", async (request) => service.list(request.query));
  app.post("/api/todo", async (request, reply) =>
    reply.code(201).send(service.create(request.body)),
  );
  app.get("/api/todo/:id", async (request) =>
    service.get(entryParams.parse(request.params).id),
  );
  app.patch("/api/todo/:id", async (request) =>
    service.update(entryParams.parse(request.params).id, request.body),
  );
  app.delete("/api/todo/:id", async (request, reply) => {
    service.remove(entryParams.parse(request.params).id);
    return reply.code(204).send();
  });
}
