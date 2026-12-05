CREATE TABLE update_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  version TEXT NOT NULL,
  released_at TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (channel, version)
);
CREATE INDEX update_notifications_release_idx ON update_notifications(released_at DESC, id DESC);
CREATE TABLE update_notification_reads (
  notification_id INTEGER NOT NULL REFERENCES update_notifications(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL,
  PRIMARY KEY (notification_id, user_id)
);
CREATE INDEX update_notification_reads_user_idx ON update_notification_reads(user_id, notification_id);
