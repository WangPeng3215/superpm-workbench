import {
  MCP_UNTRUSTED_CONTENT_NOTICE,
  mcpArtifactGetInput,
  mcpArtifactListInput,
  mcpRequirementGetInput,
  mcpRequirementListInput,
  mcpRequirementMemoryGetInput,
  mcpRequirementProgressGetInput,
  type McpArtifactDetailData,
  type McpArtifactDirectoryData,
  type McpMemoryData,
  type McpProgressData,
  type McpReadResult,
  type McpRequirementDetailData,
  type McpRequirementListData,
  type McpRequirementSummary,
  type Requirement,
  type SopRequirementReference,
} from "@superpm/shared";
import { z } from "zod";
import { runAsUser, type UserScope } from "../db/scope.js";
import { DomainError } from "./domain-error.js";
import { ArtifactService } from "./artifacts.js";
import { RequirementProgressService } from "./requirement-progress.js";
import { RequirementService } from "./requirements.js";

const validationMessage = "SOP 需求读取参数无效";
const safeEnumError: z.ZodErrorMap = () => ({ message: validationMessage });
const filters = mcpRequirementListInput.shape;
export const sopRequirementListInputSchema = mcpRequirementListInput
  .extend({
    type: z
      .enum(filters.type.unwrap().options, { errorMap: safeEnumError })
      .optional(),
    priority: z
      .enum(filters.priority.unwrap().options, { errorMap: safeEnumError })
      .optional(),
    status: z
      .enum(filters.status.unwrap().options, { errorMap: safeEnumError })
      .optional(),
    currentStage: z
      .enum(filters.currentStage.unwrap().options, { errorMap: safeEnumError })
      .optional(),
    sortBy: z
      .enum(filters.sortBy.removeDefault().options, { errorMap: safeEnumError })
      .default("updatedAt"),
    sortOrder: z
      .enum(filters.sortOrder.removeDefault().options, {
        errorMap: safeEnumError,
      })
      .default("desc"),
  })
  .strict(validationMessage);
export const sopRequirementGetInputSchema = mcpRequirementGetInput
  .extend({})
  .strict(validationMessage);
export const sopRequirementMemoryGetInputSchema = mcpRequirementMemoryGetInput
  .extend({})
  .strict(validationMessage);
export const sopRequirementProgressGetInputSchema =
  mcpRequirementProgressGetInput.extend({}).strict(validationMessage);
export const sopArtifactListInputSchema = mcpArtifactListInput
  .extend({})
  .strict(validationMessage);
export const sopArtifactGetInputSchema = mcpArtifactGetInput
  .extend({})
  .strict(validationMessage);

function summary(
  requirement: Requirement,
  children: Requirement[] = [],
): McpRequirementSummary {
  return {
    id: requirement.id,
    requirementNo: requirement.requirementNo,
    name: requirement.name,
    type: requirement.type,
    priority: requirement.priority,
    status: requirement.status,
    currentStage: requirement.currentStage,
    parentId: requirement.parentId,
    proposedAt: requirement.proposedAt,
    expectedAt: requirement.expectedAt,
    startedAt: requirement.startedAt,
    completedAt: requirement.completedAt,
    plannedReleaseAt: requirement.plannedReleaseAt,
    releasedAt: requirement.releasedAt,
    createdAt: requirement.createdAt,
    updatedAt: requirement.updatedAt,
    children: children.map((child) => summary(child)),
  };
}

function clipped(
  value: string,
  maxChars: number,
  field: string,
  truncatedFields: string[],
): string {
  if (value.length <= maxChars) return value;
  truncatedFields.push(field);
  return value.slice(0, maxChars);
}

const readResult = <T>(data: T): McpReadResult<T> => ({
  notice: MCP_UNTRUSTED_CONTENT_NOTICE,
  data,
});

function notFound(): DomainError {
  return new DomainError("NOT_FOUND", "需求不存在", 404);
}

function isMissingRequirement(error: unknown): boolean {
  return error instanceof DomainError && error.code === "NOT_FOUND";
}

/**
 * Read-only SOP adapter. The caller reauthorizes the current binding for each
 * operation, then all existing domain reads run as that account (including
 * its current admin flag and project membership).
 */
export class SopRequirementService {
  constructor(
    private readonly requirements: RequirementService,
    private readonly artifacts: ArtifactService,
    private readonly progress: RequirementProgressService,
    private readonly authorize: (token: string) => UserScope,
  ) {}

  referenceForHarness(
    token: string,
    requirementId: number,
  ): SopRequirementReference {
    return this.withRequirement(token, requirementId, (requirement) => ({
      id: requirement.id,
      requirementNo: requirement.requirementNo,
      name: requirement.name,
    }));
  }

  listForHarness(
    token: string,
    input: unknown,
  ): McpReadResult<McpRequirementListData> {
    const parsed = sopRequirementListInputSchema.parse(input ?? {});
    return this.withScope(token, () => {
      const result = this.requirements.list(parsed);
      return readResult({
        ...result,
        items: result.items.map((item) => summary(item, item.children)),
      });
    });
  }

  getForHarness(
    token: string,
    input: unknown,
  ): McpReadResult<McpRequirementDetailData> {
    const parsed = sopRequirementGetInputSchema.parse(input);
    return this.withRequirement(token, parsed.id, (requirement) => {
      const relations = this.requirements.relations(parsed.id);
      const truncatedFields: string[] = [];
      return readResult({
        requirement: {
          ...summary(requirement),
          description: clipped(
            requirement.description,
            parsed.maxChars,
            "description",
            truncatedFields,
          ),
          descriptionHtml: clipped(
            requirement.descriptionHtml,
            parsed.maxChars,
            "descriptionHtml",
            truncatedFields,
          ),
        },
        relations: {
          parent: relations.parent ? summary(relations.parent) : null,
          children: relations.children.map((child) => summary(child)),
        },
        maxChars: parsed.maxChars,
        truncated: truncatedFields.length > 0,
        truncatedFields,
      });
    });
  }

  readMemoryForHarness(
    token: string,
    input: unknown,
  ): McpReadResult<McpMemoryData> {
    const parsed = sopRequirementMemoryGetInputSchema.parse(input);
    return this.withRequirement(token, parsed.requirementId, () =>
      readResult(
        this.artifacts.readMemory(parsed.requirementId, parsed.maxChars),
      ),
    );
  }

  progressForHarness(
    token: string,
    input: unknown,
  ): McpReadResult<McpProgressData> {
    const parsed = sopRequirementProgressGetInputSchema.parse(input);
    return this.withRequirement(token, parsed.requirementId, () => {
      const snapshot = this.progress.get(parsed.requirementId);
      return readResult({
        ...snapshot,
        requirement: summary(snapshot.requirement),
      });
    });
  }

  listArtifactsForHarness(
    token: string,
    input: unknown,
  ): McpReadResult<McpArtifactDirectoryData> {
    const parsed = sopArtifactListInputSchema.parse(input);
    return this.withRequirement(token, parsed.requirementId, () => {
      const directory = this.artifacts.listNodes(
        parsed.requirementId,
        parsed.parentId,
        parsed.q,
        { sync: false, limit: parsed.limit },
      );
      return readResult({
        ...directory,
        total: directory.total ?? {
          folders: directory.folders.length,
          files: directory.files.length,
          links: directory.links.length,
        },
        truncated: directory.truncated ?? false,
        limit: parsed.limit,
      });
    });
  }

  readArtifactForHarness(
    token: string,
    input: unknown,
  ): McpReadResult<McpArtifactDetailData> {
    const parsed = sopArtifactGetInputSchema.parse(input);
    return this.withRequirement(token, parsed.requirementId, () =>
      readResult(
        this.artifacts.readArtifact(
          parsed.requirementId,
          parsed.nodeId,
          parsed.maxChars,
        ),
      ),
    );
  }

  private withScope<T>(token: string, action: () => T): T {
    const scope = this.authorize(token);
    return runAsUser(scope, action);
  }

  private withRequirement<T>(
    token: string,
    requirementId: number,
    action: (requirement: Requirement) => T,
  ): T {
    return this.withScope(token, () => {
      let requirement: Requirement;
      try {
        requirement = this.requirements.get(requirementId);
      } catch (error) {
        if (isMissingRequirement(error)) throw notFound();
        throw error;
      }
      return action(requirement);
    });
  }
}
