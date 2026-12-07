-- Reuse each note as the sole canonical row; do not copy notes into todos.
ALTER TABLE notes ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0);

-- Legacy HTTP/MCP note writes do not carry versions. Keep unified editor CAS
-- aware of those writes, while its explicit version increment remains single.
CREATE TRIGGER notes_version_after_update
AFTER UPDATE ON notes
WHEN NEW.version = OLD.version
BEGIN
  UPDATE notes SET version = OLD.version + 1 WHERE id = NEW.id;
END;
