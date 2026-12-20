import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sopWorkflowIdSchema } from "@superpm/shared";
import type { SopService } from "../services/sop.js";
import { registerSopLibraryRoutes } from "./sop-library.js";
import { registerSkillManagerRoutes } from "./sop-skill-manager.js";
import { registerSopCapabilityRoutes } from "./sop-capabilities.js";

const params = z.object({
  id: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .refine(Number.isSafeInteger),
});
const versionParams = z.object({
  version: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .refine(Number.isSafeInteger),
});
const workflowParams = z.object({ workflowId: sopWorkflowIdSchema });
const workflowVersionParams = workflowParams.extend({
  version: versionParams.shape.version,
});
export function registerSopRoutes(
  app: FastifyInstance,
  service: SopService,
): void {
  registerSopLibraryRoutes(app, service.library);
  registerSopCapabilityRoutes(app, service.capabilities);
  registerSkillManagerRoutes(app, service.skillManager);
  app.get("/api/sop", async () => service.overview());
  app.get("/api/sop/workflows", async () => service.listWorkflows());
  app.post("/api/sop/workflows", async (request, reply) =>
    reply.code(201).send(service.createWorkflow(request.body ?? {})),
  );
  app.get("/api/sop/workflows/:workflowId", async (request) =>
    service.getWorkflow(workflowParams.parse(request.params).workflowId),
  );
  app.patch("/api/sop/workflows/:workflowId", async (request) =>
    service.saveWorkflow(
      workflowParams.parse(request.params).workflowId,
      request.body,
    ),
  );
  app.delete("/api/sop/workflows/:workflowId", async (request, reply) => {
    service.deleteWorkflow(
      workflowParams.parse(request.params).workflowId,
      request.body,
    );
    return reply.code(204).send();
  });
  app.post("/api/sop/workflows/:workflowId/publish", async (request) =>
    service.publishWorkflow(
      workflowParams.parse(request.params).workflowId,
      request.body,
    ),
  );
  app.post("/api/sop/workflows/:workflowId/copy", async (request, reply) =>
    reply
      .code(201)
      .send(
        service.copyWorkflow(
          workflowParams.parse(request.params).workflowId,
          request.body ?? {},
        ),
      ),
  );
  app.patch("/api/sop/workflows/:workflowId/status", async (request) =>
    service.setWorkflowStatus(
      workflowParams.parse(request.params).workflowId,
      request.body,
    ),
  );
  app.get("/api/sop/workflows/:workflowId/versions", async (request) =>
    service.listWorkflowVersions(
      workflowParams.parse(request.params).workflowId,
    ),
  );
  app.get(
    "/api/sop/workflows/:workflowId/versions/:version",
    async (request) => {
      const { workflowId, version } = workflowVersionParams.parse(
        request.params,
      );
      return service.getWorkflowVersion(workflowId, version);
    },
  );
  app.post(
    "/api/sop/workflows/:workflowId/versions/:version/restore",
    async (request) => {
      const { workflowId, version } = workflowVersionParams.parse(
        request.params,
      );
      return service.restoreWorkflowVersion(workflowId, version, request.body);
    },
  );
  app.get("/api/sop/harness-bindings", async () =>
    service.listHarnessBindings(),
  );
  app.post("/api/sop/harness-bindings", async (request, reply) =>
    reply.code(201).send(service.createHarnessBinding(request.body)),
  );
  app.patch("/api/sop/harness-bindings/:id", async (request) =>
    service.updateHarnessBindingPermissions(
      params.parse(request.params).id,
      request.body,
    ),
  );
  const requirementQuery = z
    .object({
      q: z.string().trim().max(200).optional(),
      page: z.coerce.number().int().positive().optional(),
      pageSize: z.coerce.number().int().positive().max(100).optional(),
    })
    .strict();
  app.get("/api/sop/harness-bindings/:id/requirements", async (request) =>
    service.listHarnessRequirements(
      params.parse(request.params).id,
      requirementQuery.parse(request.query),
    ),
  );
  app.delete("/api/sop/harness-bindings/:id", async (request, reply) => {
    service.revokeHarnessBinding(params.parse(request.params).id);
    return reply.code(204).send();
  });
  app.patch("/api/sop/definition", async (request) =>
    service.saveDefinition(request.body),
  );
  app.post("/api/sop/definition/publish", async (request) =>
    service.publish(request.body),
  );
  app.get("/api/sop/definition/versions", async () =>
    service.listPublishedVersions(),
  );
  app.get("/api/sop/definition/versions/:version", async (request) =>
    service.getPublishedVersion(versionParams.parse(request.params).version),
  );
  app.post(
    "/api/sop/definition/versions/:version/restore",
    async (request) => ({
      template: service.restorePublishedVersion(
        versionParams.parse(request.params).version,
        request.body,
      ),
    }),
  );
  app.get("/api/sop/requirements/:id/runs", async (request) =>
    service.listRunsForRequirement(params.parse(request.params).id),
  );
  app.post("/api/sop/runs", async (request, reply) =>
    reply.code(201).send(service.start(request.body)),
  );
  app.get("/api/sop/runs/:id", async (request) =>
    service.getRun(params.parse(request.params).id),
  );
  app.post("/api/sop/runs/:id/session-decision", async (request) =>
    service.decideSessionTakeover(
      params.parse(request.params).id,
      request.body,
    ),
  );
  app.post("/api/sop/runs/:id/requirement-sync/preview", async (request) =>
    service.previewRequirementSync(
      params.parse(request.params).id,
      request.body,
    ),
  );
  app.post("/api/sop/runs/:id/requirement-sync/confirm", async (request) =>
    service.confirmRequirementSync(
      params.parse(request.params).id,
      request.body,
    ),
  );
  app.post("/api/sop/runs/:id/input", async (request) =>
    service.addInput(params.parse(request.params).id, request.body),
  );
  app.post("/api/sop/runs/:id/submit", async (request) =>
    service.submit(params.parse(request.params).id, request.body),
  );
  app.post("/api/sop/runs/:id/approve", async (request) =>
    service.approve(params.parse(request.params).id, request.body),
  );
  app.post("/api/sop/runs/:id/return", async (request) =>
    service.returnTo(params.parse(request.params).id, request.body),
  );
  app.post("/api/sop/runs/:id/skip", async (request) =>
    service.skip(params.parse(request.params).id, request.body),
  );
  app.post("/api/sop/runs/:id/lifecycle", async (request) =>
    service.lifecycle(params.parse(request.params).id, request.body),
  );
  app.post("/api/sop/runs/:id/feedback", async (request, reply) =>
    reply
      .code(201)
      .send(
        service.createFeedback(params.parse(request.params).id, request.body),
      ),
  );
  app.get("/api/sop/feedback", async (request) =>
    service.listFeedback(request.query),
  );
  app.get("/api/sop/feedback/export", async (request, reply) =>
    reply
      .type("application/json; charset=utf-8")
      .send(service.exportFeedback(request.query)),
  );
  app.post("/api/sop/runs/:id/executor", async (request) =>
    service.grant(params.parse(request.params).id),
  );
  app.delete("/api/sop/runs/:id/executor", async (request, reply) => {
    service.revokeGrants(params.parse(request.params).id);
    return reply.code(204).send();
  });
}
