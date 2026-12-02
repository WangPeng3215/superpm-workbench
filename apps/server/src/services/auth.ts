import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import type Database from "../db/database.js";
import { DomainError } from "./requirements.js";

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SCRYPT_KEYLEN = 64;
export const AUTH_COOKIE_NAME = "superpm_token";
export const USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,32}$/;
export const RESERVED_USERNAMES = new Set(["admin"]);

export function resolveSeedPassword(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const password = env.SUPERPM_ADMIN_PASSWORD?.trim();
  if (!password) {
    if (env.SUPERPM_MODE === "server")
      throw new Error("服务器首次启动必须配置 SUPERPM_ADMIN_PASSWORD");
    return "admin123";
  }
  if (password.length < 6)
    throw new Error("SUPERPM_ADMIN_PASSWORD 至少 6 位字符");
  return password;
}

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  /** 系统维护身份；业务内容仍按本人和项目权限授权。 */
  isAdmin: boolean;
  teamId: number;
  teamRole: "team_admin" | "member";
  mustChangePassword: boolean;
}
interface UserRow {
  id: number;
  username: string;
  display_name: string;
  password_hash: string;
  password_salt: string;
  status: string;
  is_admin: number;
  auth_version: number;
  must_change_password: number;
  team_role?: "team_admin" | "member";
}
export interface RegisterInput {
  username: string;
  displayName: string;
  password: string;
}

export class AuthService {
  private secret = "";
  constructor(private readonly db: Database.Database) {}

  async ensureSeed(): Promise<void> {
    // Upsert also makes parallel application starts choose the same persisted secret.
    await this.db
      .prepare(
        "INSERT INTO app_meta(`key`,value) VALUES ('auth_secret',?) ON DUPLICATE KEY UPDATE `key`=`key`",
      )
      .run(randomBytes(32).toString("hex"));
    this.secret = (await this.db
      .prepare("SELECT value FROM app_meta WHERE `key`='auth_secret'")
      .get<{ value: string }>())!.value;
    const admin = await this.db
      .prepare("SELECT id FROM users WHERE username='admin'")
      .get();
    if (!admin) {
      const now = new Date().toISOString();
      try {
        await this.createUser(
          "admin",
          "管理员",
          resolveSeedPassword(),
          now,
          true,
        );
      } catch (error) {
        if (!isDuplicate(error)) throw error;
      }
    }
  }
  private async createUser(
    username: string,
    displayName: string,
    password: string,
    now: string,
    isAdmin = false,
  ) {
    const salt = randomBytes(16).toString("hex");
    const result = await this.db
      .prepare(
        "INSERT INTO users(username,display_name,password_hash,password_salt,status,is_admin,created_at,updated_at) VALUES (?,?,?,?,'active',?,?,?)",
      )
      .run(
        username,
        displayName,
        scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex"),
        salt,
        Number(isAdmin),
        now,
        now,
      );
    return result.lastInsertRowid;
  }
  private toUser(row: UserRow): AuthUser {
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      isAdmin: row.is_admin === 1,
      teamId: 1,
      teamRole: row.team_role ?? (row.is_admin === 1 ? "team_admin" : "member"),
      mustChangePassword: row.must_change_password === 1,
    };
  }
  private findByUsername(username: string) {
    return this.db
      .prepare(
        "SELECT u.*,m.role AS team_role FROM users u LEFT JOIN team_members m ON m.user_id=u.id AND m.team_id=1 WHERE u.username=?",
      )
      .get<UserRow>(username);
  }
  private findById(id: number) {
    return this.db
      .prepare(
        "SELECT u.*,m.role AS team_role FROM users u LEFT JOIN team_members m ON m.user_id=u.id AND m.team_id=1 WHERE u.id=?",
      )
      .get<UserRow>(id);
  }
  async register(
    input: RegisterInput,
  ): Promise<{ user: AuthUser; token: string }> {
    const username = input.username.trim();
    if (!USERNAME_PATTERN.test(username))
      throw new DomainError(
        "VALIDATION_ERROR",
        "账号需为 3-32 位字母、数字、下划线或中划线",
      );
    if (RESERVED_USERNAMES.has(username.toLowerCase()))
      throw new DomainError("CONFLICT", "该账号名为系统保留，请更换", 409);
    if (input.password.length < 6)
      throw new DomainError("VALIDATION_ERROR", "密码至少 6 位");
    try {
      return await this.db.transaction(async () => {
        const now = new Date().toISOString();
        const id = await this.createUser(
          username,
          input.displayName.trim() || username,
          input.password,
          now,
        );
        await this.db
          .prepare(
            "INSERT INTO team_members(team_id,user_id,role,joined_at,updated_at) VALUES (1,?,'member',?,?)",
          )
          .run(id, now, now);
        const row = (await this.findById(id))!;
        return { user: this.toUser(row), token: await this.signToken(row) };
      })();
    } catch (error) {
      if (isDuplicate(error))
        throw new DomainError("CONFLICT", "该账号已被注册", 409);
      throw error;
    }
  }
  private verifyPassword(row: UserRow, password: string) {
    const expected = Buffer.from(row.password_hash, "hex");
    const actual = scryptSync(password, row.password_salt, SCRYPT_KEYLEN);
    return (
      expected.length === actual.length && timingSafeEqual(expected, actual)
    );
  }
  async login(
    username: string,
    password: string,
  ): Promise<{ user: AuthUser; token: string }> {
    // Lock the account until session creation, so concurrent disable/reset cannot issue a fresh valid session.
    return this.db.transaction(async () => {
      const row = await this.db
        .prepare("SELECT * FROM users WHERE username=? FOR UPDATE")
        .get<UserRow>(username);
      if (!row) {
        scryptSync(password, "timing-equalize", SCRYPT_KEYLEN);
        throw new DomainError("AUTH_FAILED", "账号或密码错误", 401);
      }
      if (!this.verifyPassword(row, password))
        throw new DomainError("AUTH_FAILED", "账号或密码错误", 401);
      if (row.status !== "active")
        throw new DomainError(
          "ACCOUNT_DISABLED",
          "账号已停用，请联系管理员",
          403,
        );
      return {
        user: this.toUser((await this.findById(row.id))!),
        token: await this.signToken(row),
      };
    })();
  }
  async getUser(id: number): Promise<AuthUser> {
    const row = await this.findById(id);
    if (!row || row.status !== "active")
      throw new DomainError("UNAUTHORIZED", "登录已失效，请重新登录", 401);
    return this.toUser(row);
  }
  async changePassword(
    userId: number,
    oldPassword: string,
    newPassword: string,
  ): Promise<void> {
    if (newPassword.length < 6 || newPassword.length > 100)
      throw new DomainError("VALIDATION_ERROR", "新密码需为6-100位");
    await this.db.transaction(async () => {
      const row = await this.db
        .prepare("SELECT * FROM users WHERE id=? FOR UPDATE")
        .get<UserRow>(userId);
      if (!row || row.status !== "active")
        throw new DomainError("UNAUTHORIZED", "登录已失效，请重新登录", 401);
      if (!this.verifyPassword(row, oldPassword))
        throw new DomainError("AUTH_FAILED", "原密码不正确", 400);
      const salt = randomBytes(16).toString("hex");
      const now = new Date().toISOString();
      await this.db
        .prepare(
          "UPDATE users SET password_hash=?,password_salt=?,auth_version=auth_version+1,version=version+1,must_change_password=0,updated_at=? WHERE id=?",
        )
        .run(
          scryptSync(newPassword, salt, SCRYPT_KEYLEN).toString("hex"),
          salt,
          now,
          userId,
        );
      await this.db
        .prepare(
          "UPDATE auth_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL",
        )
        .run(now, userId);
    })();
  }
  private async signToken(row: UserRow): Promise<string> {
    const id = randomBytes(32).toString("hex");
    const expires = Date.now() + TOKEN_TTL_MS;
    await this.db
      .prepare(
        "INSERT INTO auth_sessions(id,user_id,auth_version,expires_at,created_at) VALUES (?,?,?,?,?)",
      )
      .run(
        id,
        row.id,
        row.auth_version,
        new Date(expires).toISOString(),
        new Date().toISOString(),
      );
    const payload = `${row.id}.${row.auth_version}.${id}.${expires}`;
    return `${payload}.${createHmac("sha256", this.secret).update(payload).digest("hex")}`;
  }
  private parseToken(token: string) {
    const p = token.split(".");
    if (
      p.length !== 5 ||
      !/^\d+$/.test(p[0]) ||
      !/^\d+$/.test(p[1]) ||
      !/^[a-f0-9]{64}$/.test(p[2]) ||
      !/^\d+$/.test(p[3]) ||
      !/^[a-f0-9]{64}$/.test(p[4])
    )
      return null;
    const expected = createHmac("sha256", this.secret)
      .update(p.slice(0, 4).join("."))
      .digest("hex");
    if (
      !timingSafeEqual(Buffer.from(p[4]), Buffer.from(expected)) ||
      Number(p[3]) <= Date.now()
    )
      return null;
    return { userId: Number(p[0]), version: Number(p[1]), sessionId: p[2] };
  }
  async verifyToken(token: string): Promise<number | null> {
    const parsed = this.parseToken(token);
    if (!parsed) return null;
    const row = await this.db
      .prepare(
        "SELECT s.user_id FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.user_id=? AND s.auth_version=? AND u.auth_version=s.auth_version AND u.status='active' AND s.revoked_at IS NULL AND s.expires_at>?",
      )
      .get<{ user_id: number }>(
        parsed.sessionId,
        parsed.userId,
        parsed.version,
        new Date().toISOString(),
      );
    return row?.user_id ?? null;
  }
  async revokeToken(token: string): Promise<void> {
    const parsed = this.parseToken(token);
    if (parsed)
      await this.db
        .prepare(
          "UPDATE auth_sessions SET revoked_at=? WHERE id=? AND user_id=?",
        )
        .run(new Date().toISOString(), parsed.sessionId, parsed.userId);
  }
  get tokenMaxAgeSeconds() {
    return TOKEN_TTL_MS / 1000;
  }
}
function isDuplicate(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ER_DUP_ENTRY"
  );
}
function secureCookie() {
  return process.env.SUPERPM_COOKIE_SECURE === "true" ? "; Secure" : "";
}
export function serializeAuthCookie(token: string, maxAgeSeconds: number) {
  return `${AUTH_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secureCookie()}`;
}
export function serializeClearAuthCookie() {
  return `${AUTH_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookie()}`;
}
export function parseAuthCookie(header: string | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === AUTH_COOKIE_NAME) {
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return null;
      }
    }
  }
  return null;
}
