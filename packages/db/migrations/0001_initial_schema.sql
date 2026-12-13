-- =============================================================================
-- ENT-02 / ENT-03: Migración Inicial PostgreSQL 16
-- Incluye: 13 tablas núcleo, restricciones anti-doble gasto, idempotencia de
-- webhooks, búsqueda pHash BIT(64), RLS Multi-Tenant y trigger append-only.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Tenants (Comercios)
CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  base_currency CHAR(3) NOT NULL DEFAULT 'PEN',
  timezone TEXT NOT NULL DEFAULT 'America/Lima',
  inbound_email_slug TEXT NOT NULL UNIQUE,
  dispatch_policy TEXT NOT NULL DEFAULT 'STRICT' CHECK (dispatch_policy IN ('STRICT', 'FLEXIBLE_AUDITED')),
  reconciliation_config JSONB NOT NULL DEFAULT '{
    "strongMatchWindowHours": 24,
    "strictMatchWindowMinutes": 15,
    "pendingExpirationHours": 24,
    "phashMaxHammingDistance": 5,
    "senderSimilarityThreshold": 0.85
  }'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Users (ADMIN / OPERADOR)
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'OPERADOR')),
  permissions_override JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_tenant_email_lower
  ON users (tenant_id, lower(email));

-- 3. Sessions (Stateful revocables)
CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  ip_address TEXT,
  user_agent TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id) ON DELETE CASCADE
);

-- 4. Receiving Accounts (Cuentas y billeteras donde cobra el comercio)
CREATE TABLE IF NOT EXISTS receiving_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity_code TEXT NOT NULL CHECK (entity_code IN ('YAPE', 'PLIN', 'BCP', 'INTERBANK', 'BBVA', 'SCOTIABANK', 'OTRO')),
  account_type TEXT NOT NULL CHECK (account_type IN ('BILLETERA', 'CUENTA_BANCARIA')),
  holder_name TEXT NOT NULL,
  holder_name_norm TEXT NOT NULL,
  holder_aliases_norm TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  account_mask TEXT,
  currency CHAR(3) NOT NULL DEFAULT 'PEN',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

-- 5. Webhook Keys (HMAC-SHA256 por comercio)
CREATE TABLE IF NOT EXISTS webhook_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key_prefix TEXT NOT NULL,
  secret_encrypted TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'default',
  is_active BOOLEAN NOT NULL DEFAULT true,
  rotated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key_prefix)
);

-- 6. Orders (Pedidos)
CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_code TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('WHATSAPP', 'INSTAGRAM', 'OTRO')),
  chat_reference TEXT,
  expected_amount NUMERIC(12, 2) NOT NULL CHECK (expected_amount > 0),
  verified_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (verified_amount >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'PEN',
  status TEXT NOT NULL DEFAULT 'PENDIENTE_PAGO'
    CHECK (status IN ('PENDIENTE_PAGO', 'PAGO_PARCIAL', 'PAGADO', 'EN_REVISION', 'DESPACHADO', 'CANCELADO')),
  dispatched_without_full_payment BOOLEAN NOT NULL DEFAULT false,
  dispatched_at TIMESTAMPTZ,
  dispatched_by UUID,
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_code)
);

-- 7. Inbound Emails (Correos bancarios crudos y veredicto antispoofing)
CREATE TABLE IF NOT EXISTS inbound_emails (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('POSTMARK', 'CLOUDFLARE', 'GENERIC')),
  provider_message_id TEXT NOT NULL UNIQUE,
  rfc_message_id TEXT,
  from_address TEXT NOT NULL,
  original_sender TEXT,
  to_address TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  auth_verdict JSONB NOT NULL,
  parse_status TEXT NOT NULL CHECK (parse_status IN (
    'PARSED', 'DEBIT_IGNORED', 'QUARANTINED', 'PENDING_PARSE', 'FORWARDING_VERIFICATION'
  )),
  parser_version TEXT,
  forwarding_verification_data JSONB,
  raw_storage_key TEXT,
  parse_error TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

-- 8. Statement Imports (Lotes de extractos CSV/XLSX)
CREATE TABLE IF NOT EXISTS statement_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  receiving_account_id UUID,
  file_name TEXT NOT NULL,
  file_sha256 CHAR(64) NOT NULL,
  bank_preset TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  inserted_credits INTEGER NOT NULL DEFAULT 0,
  ignored_debits INTEGER NOT NULL DEFAULT 0,
  skipped_duplicates INTEGER NOT NULL DEFAULT 0,
  error_rows INTEGER NOT NULL DEFAULT 0,
  imported_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, receiving_account_id) REFERENCES receiving_accounts(tenant_id, id) ON DELETE SET NULL
);

-- 9. Bank Movements (Fuente de verdad de abonos reales)
CREATE TABLE IF NOT EXISTS bank_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('EMAIL', 'CSV_IMPORT')),
  inbound_email_id UUID,
  statement_import_id UUID,
  receiving_account_id UUID,
  dedup_fingerprint CHAR(64) NOT NULL,
  entity_code TEXT NOT NULL CHECK (entity_code IN ('YAPE', 'PLIN', 'BCP', 'INTERBANK', 'BBVA', 'SCOTIABANK', 'OTRO')),
  operation_code_norm TEXT,
  security_code TEXT,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  currency CHAR(3) NOT NULL DEFAULT 'PEN',
  occurred_at TIMESTAMPTZ NOT NULL,
  sender_name_raw TEXT,
  sender_name_norm TEXT,
  status TEXT NOT NULL DEFAULT 'DISPONIBLE'
    CHECK (status IN ('CUARENTENA', 'DISPONIBLE', 'CONCILIADO', 'CONCILIADO_MANUAL', 'IGNORADO')),
  raw_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, inbound_email_id) REFERENCES inbound_emails(tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, statement_import_id) REFERENCES statement_imports(tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, receiving_account_id) REFERENCES receiving_accounts(tenant_id, id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_movement_dedup_fingerprint
  ON bank_movements (tenant_id, dedup_fingerprint);

CREATE INDEX IF NOT EXISTS idx_movements_level_a
  ON bank_movements (tenant_id, status, entity_code, operation_code_norm)
  WHERE operation_code_norm IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_movements_level_b
  ON bank_movements (tenant_id, status, currency, amount, occurred_at DESC);

-- 10. Payment Receipts (Comprobantes de pago)
CREATE TABLE IF NOT EXISTS payment_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id UUID NOT NULL,
  source_channel TEXT NOT NULL CHECK (source_channel IN ('WEB_UPLOAD', 'WEBHOOK')),
  external_message_id TEXT,
  storage_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0),
  sha256_hash CHAR(64) NOT NULL,
  perceptual_hash BIT(64),
  ocr_status TEXT NOT NULL DEFAULT 'PENDIENTE'
    CHECK (ocr_status IN ('PENDIENTE', 'EXTRAIDO', 'LEGIBILIDAD_BAJA', 'NO_ES_COMPROBANTE', 'ERROR_EXTRACCION')),
  ocr_provider TEXT,
  ocr_model TEXT,
  ocr_raw_payload JSONB,
  ocr_confidence JSONB,
  extracted_amount NUMERIC(12, 2),
  extracted_currency CHAR(3),
  extracted_occurred_at TIMESTAMPTZ,
  extracted_entity TEXT,
  extracted_op_code_norm TEXT,
  extracted_security_code TEXT,
  extracted_sender_norm TEXT,
  extracted_recipient_norm TEXT,
  extracted_account_mask TEXT,
  manual_corrections JSONB NOT NULL DEFAULT '[]'::jsonb,
  anomaly_signals JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'EN_PROCESO'
    CHECK (status IN ('EN_PROCESO', 'VERIFICADO', 'PENDIENTE_ACREDITACION', 'DUPLICADO', 'SOSPECHOSO', 'RECHAZADO')),
  verification_method TEXT
    CHECK (verification_method IN ('AUTO_NIVEL_A', 'AUTO_NIVEL_B', 'MANUAL_VINCULADO', 'MANUAL_OVERRIDE')),
  matched_movement_id UUID,
  duplicate_of_receipt_id UUID,
  expires_at TIMESTAMPTZ,
  resolved_by UUID,
  resolved_at TIMESTAMPTZ,
  resolution_reason TEXT,
  resolution_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, matched_movement_id) REFERENCES bank_movements(tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, duplicate_of_receipt_id) REFERENCES payment_receipts(tenant_id, id) ON DELETE SET NULL
);

-- Invariante RN-02 / RF-405: Anti-doble gasto a nivel fisico de PostgreSQL
CREATE UNIQUE INDEX IF NOT EXISTS uq_receipt_verified_movement
  ON payment_receipts (tenant_id, matched_movement_id)
  WHERE status = 'VERIFICADO' AND matched_movement_id IS NOT NULL;

-- Idempotencia de webhook de comprobantes (RF-202)
CREATE UNIQUE INDEX IF NOT EXISTS uq_receipt_webhook_idempotency
  ON payment_receipts (tenant_id, external_message_id)
  WHERE external_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_receipts_tenant_sha256
  ON payment_receipts (tenant_id, sha256_hash);

CREATE INDEX IF NOT EXISTS idx_receipts_tenant_entity_opcode
  ON payment_receipts (tenant_id, extracted_entity, extracted_op_code_norm)
  WHERE extracted_op_code_norm IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_receipts_pending_fifo
  ON payment_receipts (tenant_id, created_at ASC)
  WHERE status = 'PENDIENTE_ACREDITACION';

CREATE INDEX IF NOT EXISTS idx_receipts_pending_expires
  ON payment_receipts (expires_at ASC)
  WHERE status = 'PENDIENTE_ACREDITACION';

-- 11. Reconciliation Evaluations (Traza explicable RF-408)
CREATE TABLE IF NOT EXISTS reconciliation_evaluations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  receipt_id UUID NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN (
    'INITIAL_OCR', 'DEFERRED_MOVEMENT', 'OCR_CORRECTION', 'EXPIRATION_JOB', 'MANUAL_REEVAL'
  )),
  rules_version TEXT NOT NULL,
  resulting_status TEXT NOT NULL,
  alerts JSONB NOT NULL DEFAULT '[]'::jsonb,
  candidate_movement_ids UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  rule_trace JSONB NOT NULL DEFAULT '[]'::jsonb,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES payment_receipts(tenant_id, id) ON DELETE CASCADE
);

-- 12. Notifications (RF-509)
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID,
  type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('INFO', 'MEDIA', 'ALTA', 'CRITICA')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  entity_type TEXT,
  entity_id UUID,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_tenant_unread
  ON notifications (tenant_id, created_at DESC)
  WHERE read_at IS NULL;

-- 13. Audit Logs (Inmutable append-only RN-13 / RF-510)
CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_user_id UUID,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  previous_state JSONB,
  new_state JSONB,
  reason_code TEXT,
  note TEXT,
  ip_address TEXT,
  correlation_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created
  ON audit_logs (tenant_id, created_at DESC);

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only and cannot be modified or deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

-- =============================================================================
-- Row-Level Security (RLS) Multi-Tenant en todas las tablas con tenant_id
-- =============================================================================
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'users',
    'sessions',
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
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON %I USING (tenant_id = current_setting(''app.current_tenant_id'', true)::uuid) WITH CHECK (tenant_id = current_setting(''app.current_tenant_id'', true)::uuid)',
      tbl,
      tbl
    );
  END LOOP;
END
$$;
