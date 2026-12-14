-- =============================================================================
-- Migración 0005: Captación de Leads Piloto desde Landing Pública (Go-To-Market)
-- Sin exposición al Data API público (`anon`/`authenticated`), solo backend vía
-- `withAuthLookupTx` + RLS estricto.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.pilot_leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_name TEXT NOT NULL CHECK (char_length(business_name) BETWEEN 2 AND 140),
  contact_name TEXT NOT NULL CHECK (char_length(contact_name) BETWEEN 2 AND 120),
  contact_channel TEXT NOT NULL CHECK (contact_channel IN ('WHATSAPP', 'INSTAGRAM', 'EMAIL')),
  contact_handle TEXT NOT NULL CHECK (char_length(contact_handle) BETWEEN 3 AND 160),
  daily_orders_band TEXT NOT NULL CHECK (daily_orders_band IN ('1_10', '11_30', '31_100', '100_PLUS')),
  payment_methods TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  pain_note TEXT CHECK (pain_note IS NULL OR char_length(pain_note) <= 500),
  source_utm TEXT CHECK (source_utm IS NULL OR char_length(source_utm) <= 200),
  status TEXT NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW', 'CONTACTED', 'PILOT_ACTIVE', 'CONVERTED', 'ARCHIVED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pilot_leads_status_created
  ON public.pilot_leads (status, created_at DESC);

ALTER TABLE public.pilot_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pilot_leads FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pilot_leads_backend_access ON public.pilot_leads;
CREATE POLICY pilot_leads_backend_access ON public.pilot_leads
  USING ((SELECT current_setting('app.auth_lookup', true)) = 'on')
  WITH CHECK ((SELECT current_setting('app.auth_lookup', true)) = 'on');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.pilot_leads FROM anon, authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public.pilot_leads TO app_user;
  END IF;
END
$$;
