import type Database from "better-sqlite3";
import {
  defaultUserPreferences,
  userPreferencesSchema,
  userPreferencesUpdateSchema,
  type UserPreferences,
  type UserPreferencesUpdate,
} from "@superpm/shared";
import { DomainError } from "./requirements.js";

const USER_PREFERENCES_KEY = "user_preferences";

/** Stores settings shared by all Harnesses using this superPM installation. */
export class UserPreferencesService {
  constructor(private readonly db: Database.Database) {}

  get(): UserPreferences {
    const row = this.db
      .prepare("SELECT value FROM app_meta WHERE key = ?")
      .get(USER_PREFERENCES_KEY) as { value: string } | undefined;
    if (!row) return { ...defaultUserPreferences };

    try {
      return userPreferencesSchema.parse(JSON.parse(row.value));
    } catch {
      throw new DomainError(
        "WRITE_FAILED",
        "用户偏好数据无法读取，请先检查安装实例数据状态",
        500,
      );
    }
  }

  update(input: unknown): UserPreferences {
    const patch = userPreferencesUpdateSchema.parse(input);
    const updated = userPreferencesSchema.parse({ ...this.get(), ...patch });
    this.db
      .prepare(
        `INSERT INTO app_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(USER_PREFERENCES_KEY, JSON.stringify(updated));
    return updated;
  }
}
