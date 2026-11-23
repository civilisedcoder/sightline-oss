-- Sightline initial schema (tenant-ready). Applied by src/lib/store/migrate.ts.
-- Sensitive values (e.g. External IDs) are stored SecretBox-encrypted (*_enc columns).

CREATE TABLE IF NOT EXISTS scan_runs (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL DEFAULT 'default',
  scope         TEXT NOT NULL DEFAULT 'account',
  connection_id TEXT,
  account_id    TEXT,
  status        TEXT NOT NULL,
  mode          TEXT NOT NULL,
  started_at    TIMESTAMPTZ NOT NULL,
  finished_at   TIMESTAMPTZ,
  run           JSONB NOT NULL,
  -- ScanResult without findings/opportunities (those have their own tables).
  summary       JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS scan_runs_tenant_started_idx ON scan_runs (tenant_id, started_at DESC);
CREATE INDEX IF NOT EXISTS scan_runs_scope_idx ON scan_runs (tenant_id, scope, connection_id, started_at DESC);

CREATE TABLE IF NOT EXISTS findings (
  tenant_id  TEXT NOT NULL DEFAULT 'default',
  run_id     TEXT NOT NULL REFERENCES scan_runs(id) ON DELETE CASCADE,
  id         TEXT NOT NULL,
  ordinal    INTEGER NOT NULL,
  check_id   TEXT NOT NULL,
  severity   TEXT,
  pillar     TEXT,
  account_id TEXT,
  region     TEXT,
  data       JSONB NOT NULL,
  PRIMARY KEY (run_id, id)
);
CREATE INDEX IF NOT EXISTS findings_tenant_check_idx ON findings (tenant_id, check_id);

CREATE TABLE IF NOT EXISTS opportunities (
  tenant_id       TEXT NOT NULL DEFAULT 'default',
  run_id          TEXT NOT NULL REFERENCES scan_runs(id) ON DELETE CASCADE,
  id              TEXT NOT NULL,
  ordinal         INTEGER NOT NULL,
  check_id        TEXT NOT NULL,
  account_id      TEXT,
  region          TEXT,
  currency        TEXT,
  monthly_saving  NUMERIC(14, 2),
  confidence      NUMERIC(4, 3),
  status          TEXT,
  data            JSONB NOT NULL,
  PRIMARY KEY (run_id, id)
);
CREATE INDEX IF NOT EXISTS opportunities_tenant_id_idx ON opportunities (tenant_id, id);
CREATE INDEX IF NOT EXISTS opportunities_saving_idx ON opportunities (tenant_id, run_id, monthly_saving DESC);

CREATE TABLE IF NOT EXISTS connections (
  id               TEXT PRIMARY KEY,
  tenant_id        TEXT NOT NULL DEFAULT 'default',
  kind             TEXT NOT NULL DEFAULT 'account',
  role_arn         TEXT NOT NULL,
  external_id_enc  TEXT NOT NULL,
  region           TEXT NOT NULL,
  account_label    TEXT,
  account_id       TEXT,
  organization     JSONB,
  is_active        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS connections_tenant_idx ON connections (tenant_id);
