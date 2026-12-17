CREATE TABLE boards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '白板 1',
  board_json TEXT NOT NULL DEFAULT '{"elements":[],"camera":{"x":60,"y":40,"zoom":1}}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO boards (session_id, name, board_json, created_at, updated_at)
  SELECT id, '白板 1', board_json, created_at, updated_at FROM sessions;
--> statement-breakpoint
ALTER TABLE sessions DROP COLUMN board_json;
