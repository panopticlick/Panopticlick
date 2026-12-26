-- Which analysis service record belongs to an opted-in session, so deleting the session can delete it too.
CREATE TABLE IF NOT EXISTS core_refs (
  session_id TEXT PRIMARY KEY,
  ref TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
