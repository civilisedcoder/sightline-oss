-- Guided setup progress: one row per tenant per module (aws, llm), so each
-- module is set up and enabled independently. ExternalIds inside are SecretBox-sealed.
CREATE TABLE IF NOT EXISTS setup_state (
  tenant_id  TEXT NOT NULL,
  module_id  TEXT NOT NULL CHECK (module_id IN ('aws', 'llm')),
  state      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, module_id)
);
