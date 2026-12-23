-- One row per receipt file an AI said would follow. "id" becomes the ID of the receipt.
CREATE TABLE IF NOT EXISTS ai_expected_receipts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  expense_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  vendor TEXT,
  receipt_date TEXT,
  total INTEGER,
  currency TEXT,
  is_extra INTEGER NOT NULL DEFAULT 0 CHECK(is_extra IN (0, 1)),
  created_at TEXT NOT NULL,
  received_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_expected_receipts_batch ON ai_expected_receipts(batch_id);
CREATE INDEX IF NOT EXISTS idx_ai_expected_receipts_expense
  ON ai_expected_receipts(user_id, expense_key);
CREATE INDEX IF NOT EXISTS idx_ai_expected_receipts_created ON ai_expected_receipts(created_at);

-- SQLite can't change a CHECK, so the table is built again to let "table_name" be 'receipts'.
-- The IDs stay, because changes are undone from the last id.
CREATE TABLE ai_batch_changes_next (
  id INTEGER PRIMARY KEY,
  batch_id TEXT NOT NULL,
  table_name TEXT NOT NULL CHECK(table_name IN ('expenses', 'categories', 'receipts')),
  record_id TEXT NOT NULL,
  before TEXT,
  after TEXT,
  undone INTEGER NOT NULL DEFAULT 0 CHECK(undone IN (0, 1, 2))
);

INSERT INTO ai_batch_changes_next (id, batch_id, table_name, record_id, before, after, undone)
SELECT id, batch_id, table_name, record_id, before, after, undone FROM ai_batch_changes;

DROP TABLE ai_batch_changes;
ALTER TABLE ai_batch_changes_next RENAME TO ai_batch_changes;

CREATE INDEX IF NOT EXISTS idx_ai_batch_changes_batch ON ai_batch_changes(batch_id, id);
CREATE INDEX IF NOT EXISTS idx_ai_batch_changes_record ON ai_batch_changes(record_id);
