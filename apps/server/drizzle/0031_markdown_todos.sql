-- One private Markdown document per user; previous list/item and note data stays untouched.
CREATE TABLE todo_documents (
  user_id INTEGER PRIMARY KEY CHECK (user_id > 0),
  content TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL CHECK (version > 0),
  updated_at TEXT NOT NULL
);
