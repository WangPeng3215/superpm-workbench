import type { FastifyInstance } from "fastify";
import type { HomeService } from "../services/home.js";

export function registerHomeRoutes(app: FastifyInstance, service: HomeService) {
  app.get("/api/home", async (request) =>
    service.overview(request.query ?? {}),
  );
}
