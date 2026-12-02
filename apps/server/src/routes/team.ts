import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { TeamManagementService } from "../services/team-management.js";

const idSchema = z.coerce.number().int().positive();
export function registerTeamRoutes(
  app: FastifyInstance,
  service: TeamManagementService,
) {
  const userId = (request: FastifyRequest) =>
    idSchema.parse((request.params as { userId: string }).userId);
  app.get("/api/team", async () => service.getTeam());
  app.patch("/api/team", async (request) => service.updateTeam(request.body));
  app.get("/api/team/roles", async () => service.roles());
  app.get("/api/team/permissions", async () => service.permissions());
  app.get("/api/team/users", async (request) =>
    service.listUsers(request.query ?? {}),
  );
  app.post("/api/team/users", async (request, reply) =>
    reply.status(201).send(await service.createUser(request.body)),
  );
  app.get("/api/team/users/:userId", async (request) =>
    service.getUser(userId(request)),
  );
  app.patch("/api/team/users/:userId", async (request) =>
    service.updateUser(userId(request), request.body),
  );
  app.patch("/api/team/users/:userId/role", async (request) =>
    service.changeRole(userId(request), request.body),
  );
  app.post("/api/team/users/:userId/status", async (request) =>
    service.changeStatus(userId(request), request.body),
  );
  app.post("/api/team/users/:userId/reset-password", async (request) =>
    service.resetPassword(userId(request), request.body),
  );
  app.post("/api/team/users/:userId/revoke-sessions", async (request) =>
    service.revokeSessions(userId(request), request.body),
  );
  app.get("/api/team/users/:userId/permissions", async (request) =>
    service.permissions(userId(request)),
  );
  app.get("/api/team/users/:userId/impact", async (request) =>
    service.impact(userId(request)),
  );
  app.get("/api/team/audit", async (request) =>
    service.audit(request.query ?? {}),
  );
  app.post(
    "/api/team/projects/:projectId/transfer-responsibilities",
    async (request) =>
      service.transferResponsibilities(
        idSchema.parse((request.params as { projectId: string }).projectId),
        request.body,
      ),
  );
}
