import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { DeliveryService } from "../services/deliveries.js";

const idSchema = z.coerce.number().int().positive();
const idempotencyKeySchema = z.string().trim().min(1).max(200).optional();

export function registerDeliveryRoutes(
  app: FastifyInstance,
  service: DeliveryService,
) {
  const id = (request: FastifyRequest, field = "id") =>
    idSchema.parse((request.params as Record<string, string>)[field]);
  const key = (request: FastifyRequest) =>
    idempotencyKeySchema.parse(request.headers["idempotency-key"]);

  app.get(
    "/api/projects/:id/deliveries",
    async (request) => await service.list(id(request)),
  );
  app.post("/api/projects/:id/deliveries", async (request, reply) =>
    reply
      .status(201)
      .send(await service.create(id(request), request.body, key(request))),
  );
  app.get(
    "/api/deliveries/:id",
    async (request) => await service.get(id(request)),
  );
  app.get(
    "/api/deliveries/:id/blocking-issues",
    async (request) => await service.listBlockingIssues(id(request)),
  );
  app.post(
    "/api/deliveries/:id/blocking-issues",
    async (request) =>
      await service.addBlockingIssue(id(request), request.body, key(request)),
  );
  app.patch(
    "/api/deliveries/:id/blocking-issues/:issueId",
    async (request) =>
      await service.resolveBlockingIssue(
        id(request, "issueId"),
        request.body,
        key(request),
      ),
  );
  app.post(
    "/api/delivery-blockers/:id/risk-acceptances",
    async (request) =>
      await service.acceptRisk(id(request), request.body, key(request)),
  );
  app.post(
    "/api/deliveries/:id/scope-confirmations",
    async (request) =>
      await service.confirmScope(id(request), request.body, key(request)),
  );
  app.get(
    "/api/deliveries/:id/acceptance-rounds",
    async (request) => await service.acceptanceRounds(id(request)),
  );
  app.post("/api/deliveries/:id/acceptance-rounds", async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.submitAcceptance(id(request), request.body, key(request)),
      ),
  );
  app.post(
    "/api/acceptance-rounds/:id/results",
    async (request) =>
      await service.recordAcceptanceResults(
        id(request),
        request.body,
        key(request),
      ),
  );
  app.get(
    "/api/acceptance-rounds/:id/customer-confirmation/evidence",
    async (request, reply) => {
      const snapshot = await service.readCustomerConfirmationEvidence(
        id(request),
      );
      return reply
        .type(snapshot.evidence.mimeType ?? "application/octet-stream")
        .header(
          "Content-Disposition",
          'attachment; filename="customer-confirmation-evidence"',
        )
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .send(snapshot.content);
    },
  );
  app.get(
    "/api/acceptance-rounds/:id/evidence/:evidenceId",
    async (request, reply) => {
      const evidenceId = id(request, "evidenceId");
      const snapshot = await service.readAcceptanceEvidence(
        id(request),
        evidenceId,
      );
      return reply
        .type(snapshot.evidence.mimeType ?? "application/octet-stream")
        .header(
          "Content-Disposition",
          'attachment; filename="acceptance-evidence"',
        )
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .send(snapshot.content);
    },
  );
}
