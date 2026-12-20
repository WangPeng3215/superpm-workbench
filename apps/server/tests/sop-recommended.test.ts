import { expect, it } from "vitest";
import Database from "better-sqlite3";
import { migrate } from "../src/db/migrate.js";
import { runAsUser } from "../src/db/scope.js";
import { AuthService } from "../src/services/auth.js";
import { SopService } from "../src/services/sop.js";
import { toSopWorkflowConfig } from "@superpm/shared";
import config from "../../web/src/features/sop/recommended-workflow.json";

it("creates independent publishable copies of the built-in SOP without changing existing workflows", () => {
  const db = new Database(":memory:");
  try {
    migrate(db);
    new AuthService(db).ensureSeed();
    runAsUser({ userId: 1, isAdmin: true }, () => {
      const service = new SopService(db);
      const first = service.library.import(config);
      const existing = service.getWorkflow(first.id);
      const copy = service.library.import(config);
      expect(copy.id).not.toEqual(first.id);
      expect(copy.publishedVersion).toBeNull();
      expect(copy.nodeCount).toBe(15);
      const draft = copy.template.draft;
      expect(draft.nodes.filter((n) => n.branch)).toHaveLength(3);
      expect(toSopWorkflowConfig(draft)).toEqual(config);
      expect(
        service.publishWorkflow(copy.id, { expectedVersion: copy.draftVersion })
          .publishedVersion,
      ).toBeTruthy();
      expect(service.getWorkflow(first.id)).toEqual(existing);
    });
  } finally {
    db.close();
  }
});
