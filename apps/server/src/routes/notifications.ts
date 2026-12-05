import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { DomainError } from "../services/requirements.js";
import type { NotificationService } from "../services/notifications.js";

declare module "fastify" {
  interface FastifyRequest {
    authUserId?: number;
  }
}

const notificationIdSchema = z.coerce.number().int().positive();

export function registerNotificationRoutes(
  app: FastifyInstance,
  service: NotificationService,
) {
  const userId = (request: FastifyRequest) => {
    if (!Number.isSafeInteger(request.authUserId) || request.authUserId! <= 0)
      throw new DomainError("UNAUTHORIZED", "请先登录", 401);
    return request.authUserId!;
  };

  app.get("/api/notifications", async (request) =>
    service.list(userId(request)),
  );
  app.get("/api/notifications/unread-count", async (request) => ({
    unreadCount: service.unreadCount(userId(request)),
  }));
  app.patch("/api/notifications/:id/read", async (request) => {
    const id = notificationIdSchema.parse(
      (request.params as { id: string }).id,
    );
    return service.markRead(userId(request), id);
  });
  app.post("/api/notifications/read-all", async (request) =>
    service.markAllRead(userId(request)),
  );
}
