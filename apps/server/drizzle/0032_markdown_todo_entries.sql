-- Independent Markdown entries; keep former note/list/document records intact.
CREATE TABLE todo_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL CHECK (user_id > 0),
  content TEXT NOT NULL,
  is_completed INTEGER NOT NULL DEFAULT 0 CHECK (is_completed IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX todo_entries_owner_updated ON todo_entries(user_id, updated_at DESC, id DESC);

-- Preserve the complete source Markdown as one entry, including whitespace-only text.
INSERT INTO todo_entries(user_id, content, is_completed, version, created_at, updated_at)
SELECT user_id, content, 0, 1, updated_at, updated_at
FROM todo_documents
WHERE content <> '';
