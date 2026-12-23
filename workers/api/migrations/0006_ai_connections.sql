CREATE TABLE IF NOT EXISTS ai_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  redirect_host TEXT NOT NULL,
  access TEXT NOT NULL CHECK(access IN ('read', 'edit')),
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  disconnected_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_connections_user_id ON ai_connections(user_id);

CREATE TABLE IF NOT EXISTS ai_usage (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  changes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
