import type Database from "better-sqlite3";
import { DomainError } from "./requirements.js";

export interface UpdateNotificationInput {
  channel: string;
  version: string;
  releasedAt: string;
  notes: string;
}

export interface UpdateNotification {
  id: number;
  channel: string;
  version: string;
  releasedAt: string;
  notes: string;
  createdAt: string;
  readAt: string | null;
}

interface NotificationRow {
  id: number;
  channel: string;
  version: string;
  released_at: string;
  notes: string;
  created_at: string;
  read_at: string | null;
}

export class NotificationService {
  constructor(private readonly db: Database.Database) {}

  recordUpdate(input: UpdateNotificationInput): UpdateNotification {
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO update_notifications (channel, version, released_at, notes, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(channel, version) DO UPDATE SET released_at = excluded.released_at, notes = excluded.notes",
      )
      .run(
        input.channel,
        input.version,
        input.releasedAt,
        input.notes,
        createdAt,
      );
    const row = this.db
      .prepare(
        "SELECT id, channel, version, released_at, notes, created_at FROM update_notifications WHERE channel = ? AND version = ?",
      )
      .get(input.channel, input.version) as Omit<NotificationRow, "read_at">;
    return this.toNotification({ ...row, read_at: null });
  }

  list(userId: number): { items: UpdateNotification[]; unreadCount: number } {
    const rows = this.db
      .prepare(
        "SELECT n.id, n.channel, n.version, n.released_at, n.notes, n.created_at, r.read_at FROM update_notifications n LEFT JOIN update_notification_reads r ON r.notification_id = n.id AND r.user_id = ? ORDER BY n.released_at DESC, n.created_at DESC, n.id DESC",
      )
      .all(userId) as NotificationRow[];
    return {
      items: rows.map((row) => this.toNotification(row)),
      unreadCount: this.unreadCount(userId),
    };
  }

  unreadCount(userId: number): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM update_notifications n WHERE NOT EXISTS (SELECT 1 FROM update_notification_reads r WHERE r.notification_id = n.id AND r.user_id = ?)",
      )
      .get(userId) as { count: number };
    return row.count;
  }

  markRead(userId: number, notificationId: number): { unreadCount: number } {
    const notification = this.db
      .prepare("SELECT id FROM update_notifications WHERE id = ?")
      .get(notificationId);
    if (!notification) throw new DomainError("NOT_FOUND", "通知不存在", 404);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO update_notification_reads (notification_id, user_id, read_at) VALUES (?, ?, ?)",
      )
      .run(notificationId, userId, new Date().toISOString());
    return { unreadCount: this.unreadCount(userId) };
  }

  markAllRead(userId: number): { unreadCount: number } {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO update_notification_reads (notification_id, user_id, read_at) SELECT id, ?, ? FROM update_notifications",
      )
      .run(userId, new Date().toISOString());
    return { unreadCount: this.unreadCount(userId) };
  }

  private toNotification(row: NotificationRow): UpdateNotification {
    return {
      id: row.id,
      channel: row.channel,
      version: row.version,
      releasedAt: row.released_at,
      notes: row.notes,
      createdAt: row.created_at,
      readAt: row.read_at,
    };
  }
}
