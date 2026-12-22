CREATE INDEX IF NOT EXISTS idx_sync_log_user_cursor
  ON sync_log(user_id, server_timestamp, id);
