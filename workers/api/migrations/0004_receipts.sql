CREATE TABLE IF NOT EXISTS receipt_files (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_receipt_files_user_id ON receipt_files(user_id);
CREATE INDEX IF NOT EXISTS idx_receipt_files_deleted_at ON receipt_files(deleted_at);

CREATE TABLE IF NOT EXISTS scan_usage (
  scope TEXT NOT NULL,
  period TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (scope, period)
);
