-- =============================================================================
-- Migración 0003: Endurecimiento de Seguridad y Rendimiento para Supabase
-- 1. Habilita RLS también en `tenants` (ninguna tabla pública sin RLS)
-- 2. Optimiza políticas RLS con `(select current_setting(...))` (InitPlan caching)
-- 3. Fija `SET search_path = ''` en trigger append-only `prevent_audit_log_mutation`
-- 4. Agrega índices faltantes en claves foráneas (Supabase Performance Advisor)
-- 5. Revoca acceso directo Data API (`anon`/`authenticated`) en tablas backend
-- =============================================================================

-- 1. Fijar search_path inmutable en función de trigger (elimina warning security advisor)
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only and cannot be modified or deleted';
END;
$$;

-- 2. RLS en tabla raíz `tenants`
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_tenants ON public.tenants;
CREATE POLICY tenant_isolation_tenants ON public.tenants
  USING (
    id = NULLIF((SELECT current_setting('app.current_tenant_id', true)), '')::uuid
    OR (SELECT current_setting('app.auth_lookup', true)) = 'on'
  )
  WITH CHECK (
    id = NULLIF((SELECT current_setting('app.current_tenant_id', true)), '')::uuid
    OR (SELECT current_setting('app.auth_lookup', true)) = 'on'
  );

-- 3. Optimizar políticas RLS con InitPlan `(SELECT current_setting(...))`
DROP POLICY IF EXISTS tenant_isolation_users ON public.users;
CREATE POLICY tenant_isolation_users ON public.users
  USING (
    tenant_id = NULLIF((SELECT current_setting('app.current_tenant_id', true)), '')::uuid
    OR (SELECT current_setting('app.auth_lookup', true)) = 'on'
  )
  WITH CHECK (
    tenant_id = NULLIF((SELECT current_setting('app.current_tenant_id', true)), '')::uuid
    OR (SELECT current_setting('app.auth_lookup', true)) = 'on'
  );

DROP POLICY IF EXISTS tenant_isolation_sessions ON public.sessions;
CREATE POLICY tenant_isolation_sessions ON public.sessions
  USING (
    tenant_id = NULLIF((SELECT current_setting('app.current_tenant_id', true)), '')::uuid
    OR (SELECT current_setting('app.auth_lookup', true)) = 'on'
  )
  WITH CHECK (
    tenant_id = NULLIF((SELECT current_setting('app.current_tenant_id', true)), '')::uuid
    OR (SELECT current_setting('app.auth_lookup', true)) = 'on'
  );

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'receiving_accounts',
    'webhook_keys',
    'orders',
    'inbound_emails',
    'statement_imports',
    'bank_movements',
    'payment_receipts',
    'reconciliation_evaluations',
    'notifications',
    'audit_logs'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON public.%I USING (tenant_id = NULLIF((SELECT current_setting(''app.current_tenant_id'', true)), '''')::uuid) WITH CHECK (tenant_id = NULLIF((SELECT current_setting(''app.current_tenant_id'', true)), '''')::uuid)',
      tbl,
      tbl
    );
  END LOOP;
END
$$;

-- 4. Índices de cobertura para claves foráneas y consultas frecuentes del dashboard
CREATE INDEX IF NOT EXISTS idx_sessions_tenant_user ON public.sessions (tenant_id, user_id);
CREATE INDEX IF NOT EXISTS idx_receiving_accounts_tenant ON public.receiving_accounts (tenant_id, is_active);
CREATE INDEX IF NOT EXISTS idx_webhook_keys_tenant ON public.webhook_keys (tenant_id, is_active);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_created ON public.orders (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_status ON public.orders (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_inbound_emails_tenant_received ON public.inbound_emails (tenant_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_statement_imports_tenant ON public.statement_imports (tenant_id, receiving_account_id);
CREATE INDEX IF NOT EXISTS idx_bank_movements_inbound_email ON public.bank_movements (tenant_id, inbound_email_id) WHERE inbound_email_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bank_movements_statement_import ON public.bank_movements (tenant_id, statement_import_id) WHERE statement_import_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bank_movements_receiving_account ON public.bank_movements (tenant_id, receiving_account_id) WHERE receiving_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_receipts_order ON public.payment_receipts (tenant_id, order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_receipts_dup_ref ON public.payment_receipts (tenant_id, duplicate_of_receipt_id) WHERE duplicate_of_receipt_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_reconciliation_evals_receipt ON public.reconciliation_evaluations (tenant_id, receipt_id, created_at DESC);

-- 5. Revocar exposición accidental al Data API público (anon/authenticated) en Supabase
DO $$
DECLARE
  tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    FOREACH tbl IN ARRAY ARRAY[
      'tenants', 'users', 'sessions', 'receiving_accounts', 'webhook_keys',
      'orders', 'inbound_emails', 'statement_imports', 'bank_movements',
      'payment_receipts', 'reconciliation_evaluations', 'notifications', 'audit_logs'
    ]
    LOOP
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', tbl);
    END LOOP;
  END IF;
END
$$;
