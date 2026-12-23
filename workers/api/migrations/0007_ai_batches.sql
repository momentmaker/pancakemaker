-- "entries" counts what the saves of an AI added to sync_log. An undo isn't counted.
ALTER TABLE ai_usage ADD COLUMN entries INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS ai_batches (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  undone_at TEXT,
  entries INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_ai_batches_user ON ai_batches(user_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_ai_batches_created ON ai_batches(created_at);

-- A null "before" was added. A null "after" was deleted. Changes are undone from the last id.
-- "undone" is 0 while a change is in place, 1 after an undo put it back, and 2 when the undo
-- found nothing to put back, because the person or another change had already done it.
CREATE TABLE IF NOT EXISTS ai_batch_changes (
  id INTEGER PRIMARY KEY,
  batch_id TEXT NOT NULL,
  table_name TEXT NOT NULL CHECK(table_name IN ('expenses', 'categories')),
  record_id TEXT NOT NULL,
  before TEXT,
  after TEXT,
  undone INTEGER NOT NULL DEFAULT 0 CHECK(undone IN (0, 1, 2))
);

CREATE INDEX IF NOT EXISTS idx_ai_batch_changes_batch ON ai_batch_changes(batch_id, id);
CREATE INDEX IF NOT EXISTS idx_ai_batch_changes_record ON ai_batch_changes(record_id);
