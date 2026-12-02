import { DomainError } from "./domain-error.js";

export function unavailableInLite(): never {
  throw new DomainError(
    "EDITION_UNAVAILABLE",
    "SQLite Lite 仅供个人使用，不提供团队、成员、角色或多人分配",
    403,
  );
}

export function isCollaborationPath(path: string): boolean {
  return (
    /^\/api\/(?:team|admin|users|roles|permissions)(?:\/|$)/.test(path) ||
    /^\/api\/auth\/(?:register|users)(?:\/|$)/.test(path) ||
    /^\/api\/projects\/[^/]+\/(?:members|member-candidates|leads)(?:\/|$)/.test(
      path,
    )
  );
}

/** Validate nested responsibility fields before any mutation executes. */
export function assertPersonalPeople(input: unknown, ownerId: number): void {
  if (Array.isArray(input)) {
    for (const value of input) assertPersonalPeople(value, ownerId);
  } else if (
    input !== null &&
    typeof input === "object" &&
    !Buffer.isBuffer(input)
  ) {
    for (const [key, value] of Object.entries(input)) {
      if (
        (key === "userId" ||
          key.endsWith("UserId") ||
          key.endsWith("_user_id")) &&
        value !== null &&
        value !== undefined &&
        Number(value) !== ownerId
      )
        unavailableInLite();
      assertPersonalPeople(value, ownerId);
    }
  }
}
