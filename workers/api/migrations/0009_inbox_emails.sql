-- Which emails to the receipt inbox are done. It holds no sender, subject or content.
CREATE TABLE IF NOT EXISTS inbox_emails (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  received_at TEXT NOT NULL,
  started_at TEXT,
  done_at TEXT,
  over_limit INTEGER NOT NULL DEFAULT 0 CHECK(over_limit IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_inbox_emails_user ON inbox_emails(user_id, received_at);
CREATE INDEX IF NOT EXISTS idx_inbox_emails_received ON inbox_emails(received_at);
