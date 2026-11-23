-- Fixed-window request counters shared by every app instance (public API keys).
CREATE TABLE IF NOT EXISTS rate_limits (
  tenant_id TEXT NOT NULL,
  key TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, key, window_start)
);
CREATE INDEX IF NOT EXISTS rate_limits_window ON rate_limits (window_start);
