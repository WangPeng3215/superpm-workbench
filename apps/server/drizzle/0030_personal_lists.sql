-- Personal lists are strictly private, including for administrators. No legacy notes are moved.
CREATE TABLE todo_lists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL CHECK (user_id > 0),
  title TEXT NOT NULL,
  is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);
CREATE INDEX idx_todo_lists_owner_archived_pinned ON todo_lists(user_id, is_archived, is_pinned DESC, id);

CREATE TABLE todo_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL CHECK (user_id > 0),
  list_id INTEGER REFERENCES todo_lists(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  due_date TEXT,
  is_important INTEGER NOT NULL DEFAULT 0 CHECK (is_important IN (0, 1)),
  is_completed INTEGER NOT NULL DEFAULT 0 CHECK (is_completed IN (0, 1)),
  completed_at TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  scheduled_task_id INTEGER REFERENCES daily_tasks(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_todo_items_owner_list_order ON todo_items(user_id, list_id, is_completed, sort_order, id);
CREATE INDEX idx_todo_items_owner_due ON todo_items(user_id, due_date, is_completed);
CREATE INDEX idx_todo_items_owner_important ON todo_items(user_id, is_important, is_completed);
CREATE INDEX idx_todo_items_scheduled_task ON todo_items(scheduled_task_id, user_id);

-- Cover all daily-task status transitions, including timers and system reconciliation.
CREATE TRIGGER todo_items_daily_task_updated
AFTER UPDATE OF status, deleted_at ON daily_tasks
WHEN NEW.status IS NOT OLD.status OR NEW.deleted_at IS NOT OLD.deleted_at
BEGIN
  UPDATE todo_items SET
    is_completed = CASE WHEN NEW.deleted_at IS NOT NULL THEN is_completed ELSE NEW.status = 'completed' END,
    completed_at = CASE
      WHEN NEW.deleted_at IS NOT NULL THEN completed_at
      WHEN NEW.status = 'completed' THEN COALESCE(completed_at, NEW.updated_at)
      ELSE NULL END,
    scheduled_task_id = CASE WHEN NEW.deleted_at IS NOT NULL THEN NULL ELSE scheduled_task_id END,
    version = version + 1,
    updated_at = NEW.updated_at
  WHERE scheduled_task_id = NEW.id AND user_id = NEW.user_id;
END;

CREATE TRIGGER todo_items_daily_task_deleted
BEFORE DELETE ON daily_tasks
BEGIN
  UPDATE todo_items SET scheduled_task_id = NULL, version = version + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE scheduled_task_id = OLD.id AND user_id = OLD.user_id;
END;
