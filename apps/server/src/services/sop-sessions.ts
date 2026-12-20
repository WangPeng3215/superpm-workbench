import type Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import type { SopSessionInfo } from "@superpm/shared";
import { DomainError } from "./domain-error.js";

export interface SessionColumns {
  session_key: string | null;
  last_active_at: string | null;
  request_id: string | null;
  request_key: string | null;
  expires_at: string | null;
}
export function summarySession(row: SessionColumns): SopSessionInfo {
  return {
    ...(row.session_key &&
      row.last_active_at && {
        session: {
          label: label(row.session_key),
          lastActiveAt: row.last_active_at,
        },
      }),
    ...(row.request_id &&
      row.request_key &&
      row.expires_at && {
        takeover: {
          requestId: row.request_id,
          label: label(row.request_key),
          expiresAt: row.expires_at,
        },
      }),
  };
}
type Binding = { id: number; user_id: number };
type Session = {
  run_id: number;
  session_key: string;
  binding_id: number;
  last_active_at: string;
};
type Pending = {
  run_id: number;
  session_key: string;
  binding_id: number;
  request_id: string;
  expires_at: string;
};
const label = (key: string) => "会话 " + key.slice(0, 10).toUpperCase();

// The caller holds the same IMMEDIATE transaction as the run mutation.
// Session identity is supplied by the local process, never by tool arguments.
export class SopSessions {
  private readonly key?: string;
  constructor(
    private readonly db: Database.Database,
    thread?: string,
  ) {
    if (thread?.trim())
      this.key = createHash("sha256")
        .update("superpm-sop-session:" + thread.trim())
        .digest("hex");
  }
  private identity() {
    if (!this.key)
      throw new DomainError(
        "SESSION_UNAVAILABLE",
        "当前执行环境未提供独立会话标识，请使用 Codex 会话内的本机桥接。",
        409,
      );
    return this.key;
  }
  private lookup(user: number, id: number) {
    return this.db
      .prepare("SELECT * FROM sop_run_sessions WHERE user_id=? AND run_id=?")
      .get(user, id) as Session | undefined;
  }
  private pending(user: number, id: number) {
    return this.db
      .prepare(
        "SELECT * FROM sop_session_requests WHERE user_id=? AND run_id=? AND expires_at>?",
      )
      .get(user, id, new Date().toISOString()) as Pending | undefined;
  }
  private active(user: number, key: string) {
    return this.db
      .prepare(
        `SELECT s.* FROM sop_run_sessions s
         JOIN sop_runs r ON r.id=s.run_id AND r.user_id=s.user_id
         JOIN sop_execution_grants g ON g.run_id=s.run_id AND g.user_id=s.user_id AND g.harness_binding_id=s.binding_id
         WHERE s.user_id=? AND s.session_key=? AND r.status='active'
           AND g.revoked_at IS NULL AND g.expires_at>? LIMIT 1`,
      )
      .get(user, key, new Date().toISOString()) as Session | undefined;
  }
  current(binding: Binding) {
    const key = this.identity();
    const row = this.active(binding.user_id, key);
    if (row && row.binding_id !== binding.id)
      throw new DomainError(
        "SESSION_BINDING_CHANGED",
        "当前会话的运行使用其他授权，请先申请接管。",
        409,
      );
    return { label: label(key), runId: row?.run_id };
  }
  private checkFree(user: number, key: string, id: number) {
    const current = this.active(user, key);
    if (current && current.run_id !== id)
      throw new DomainError(
        "SESSION_BUSY",
        "该会话已有运行 #" +
          current.run_id +
          "，请继续当前运行，或先暂停再切换。",
        409,
      );
  }
  bind(binding: Binding, id: number, key = this.key) {
    if (!key) return;
    this.checkFree(binding.user_id, key, id);
    this.db
      .prepare(
        "INSERT INTO sop_run_sessions(run_id,user_id,binding_id,session_key,last_active_at) VALUES(?,?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET binding_id=excluded.binding_id,session_key=excluded.session_key,last_active_at=excluded.last_active_at",
      )
      .run(id, binding.user_id, binding.id, key, new Date().toISOString());
    this.clearRequest(binding.user_id, id);
  }
  check(binding: Binding, id: number, claim = false) {
    const row = this.lookup(binding.user_id, id);
    if (!row) {
      if (claim) this.bind(binding, id);
      return;
    }
    if (row.session_key !== this.key || row.binding_id !== binding.id)
      throw new DomainError(
        "SESSION_MISMATCH",
        "运行已绑定到" +
          label(row.session_key) +
          "。请申请接管并在 superPM 运行详情中确认。",
        409,
      );
    this.db
      .prepare(
        "UPDATE sop_run_sessions SET last_active_at=? WHERE run_id=? AND user_id=?",
      )
      .run(new Date().toISOString(), id, binding.user_id);
  }
  request(binding: Binding, id: number, paused: boolean) {
    const key = this.identity();
    const user = binding.user_id;
    this.checkFree(user, key, id);
    const existing = this.lookup(user, id);
    if (
      existing?.session_key === key &&
      existing.binding_id === binding.id &&
      (paused || this.active(user, key)?.run_id === id)
    )
      throw new DomainError(
        "SESSION_ALREADY_BOUND",
        "当前会话已经绑定此运行",
        409,
      );
    const pending = this.pending(user, id);
    if (
      pending &&
      (pending.session_key !== key || pending.binding_id !== binding.id)
    )
      throw new DomainError(
        "SESSION_PENDING",
        "已有其他会话申请接管，请等待处理。",
        409,
      );
    const expiresAt =
      pending?.expires_at ?? new Date(Date.now() + 10 * 60_000).toISOString();
    if (!pending)
      this.db
        .prepare(
          "INSERT OR REPLACE INTO sop_session_requests(run_id,user_id,binding_id,session_key,request_id,expires_at) VALUES(?,?,?,?,?,?)",
        )
        .run(id, user, binding.id, key, randomUUID(), expiresAt);
    return { runId: id, label: label(key), expiresAt, status: "pending" };
  }
  clearRequest(user: number, id: number) {
    this.db
      .prepare("DELETE FROM sop_session_requests WHERE user_id=? AND run_id=?")
      .run(user, id);
  }
  decide(user: number, id: number, requestId: string, approve: boolean) {
    const req = this.pending(user, id);
    if (!req || req.request_id !== requestId)
      throw new DomainError(
        "SESSION_REQUEST_EXPIRED",
        "接管申请已失效，请刷新运行。",
        409,
      );
    this.clearRequest(user, id);
    if (!approve) return;
    this.bind({ id: req.binding_id, user_id: user }, id, req.session_key);
    return req.binding_id;
  }
  info(user: number, id: number): SopSessionInfo {
    const row = this.lookup(user, id),
      pending = this.pending(user, id);
    return {
      ...(row && {
        session: {
          label: label(row.session_key),
          lastActiveAt: row.last_active_at,
        },
      }),
      ...(pending && {
        takeover: {
          requestId: pending.request_id,
          label: label(pending.session_key),
          expiresAt: pending.expires_at,
        },
      }),
    };
  }
}
