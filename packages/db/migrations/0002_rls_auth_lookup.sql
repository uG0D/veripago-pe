-- =============================================================================
-- Migración 0002: Soporte RLS seguro para flujos de autenticación (Neon/Supabase)
-- Permite consultar `users` y `sessions` durante login/verificación de cookie
-- únicamente cuando la transacción activa explícitamente `app.auth_lookup = 'on'`.
-- Todas las consultas de negocio siguen estrictamente aisladas por tenant_id.
-- =============================================================================

DROP POLICY IF EXISTS tenant_isolation_users ON users;
CREATE POLICY tenant_isolation_users ON users
  USING (
    tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR current_setting('app.auth_lookup', true) = 'on'
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR current_setting('app.auth_lookup', true) = 'on'
  );

DROP POLICY IF EXISTS tenant_isolation_sessions ON sessions;
CREATE POLICY tenant_isolation_sessions ON sessions
  USING (
    tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR current_setting('app.auth_lookup', true) = 'on'
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR current_setting('app.auth_lookup', true) = 'on'
  );

-- También hacer seguro el cast de current_setting vacío en el resto de tablas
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
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON %I USING (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)',
      tbl,
      tbl
    );
  END LOOP;
END
$$;
