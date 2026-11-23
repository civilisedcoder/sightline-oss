-- IaC agent audit trail (docs/design/iac-agent.md §8). Append-only and
-- hash-chained; rows hold hashes of inputs and diffs, never tokens or code.
CREATE TABLE IF NOT EXISTS iac_audit (
  seq BIGSERIAL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL UNIQUE,
  at TIMESTAMPTZ NOT NULL,
  actor TEXT NOT NULL,
  repo TEXT,
  opportunity_id TEXT,
  action TEXT NOT NULL,
  result TEXT NOT NULL,
  entry JSONB NOT NULL,
  hash TEXT NOT NULL,
  prev_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS iac_audit_tenant_seq ON iac_audit (tenant_id, seq DESC);
CREATE INDEX IF NOT EXISTS iac_audit_tenant_repo ON iac_audit (tenant_id, repo, seq DESC);

CREATE OR REPLACE FUNCTION iac_audit_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'iac_audit is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS iac_audit_no_update ON iac_audit;
CREATE TRIGGER iac_audit_no_update BEFORE UPDATE OR DELETE ON iac_audit
  FOR EACH ROW EXECUTE FUNCTION iac_audit_append_only();
