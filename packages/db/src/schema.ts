import {
  pgTable,
  uuid,
  text,
  char,
  boolean,
  numeric,
  integer,
  bigint,
  timestamp,
  jsonb,
  customType,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/**
 * Tipo PostgreSQL nativo BIT(64) para almacenar perceptual_hash (pHash)
 * y calcular distancia de Hamming en SQL con bit_count(perceptual_hash # $1::bit(64)).
 */
const bit64 = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'bit(64)';
  },
});

export const tenants = pgTable('tenants', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  baseCurrency: char('base_currency', { length: 3 }).notNull().default('PEN'),
  timezone: text('timezone').notNull().default('America/Lima'),
  inboundEmailSlug: text('inbound_email_slug').notNull().unique(),
  dispatchPolicy: text('dispatch_policy').notNull().default('STRICT'),
  reconciliationConfig: jsonb('reconciliation_config')
    .$type<{
      strongMatchWindowHours: number;
      strictMatchWindowMinutes: number;
      pendingExpirationHours: number;
      phashMaxHammingDistance: number;
      senderSimilarityThreshold: number;
    }>()
    .notNull()
    .default({
      strongMatchWindowHours: 24,
      strictMatchWindowMinutes: 15,
      pendingExpirationHours: 24,
      phashMaxHammingDistance: 5,
      senderSimilarityThreshold: 0.85,
    }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  fullName: text('full_name').notNull(),
  role: text('role').notNull(), // ADMIN | OPERADOR
  permissionsOverride: jsonb('permissions_override').$type<Record<string, boolean>>().notNull().default({}),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable('sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull(),
  tokenHash: char('token_hash', { length: 64 }).notNull().unique(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const receivingAccounts = pgTable('receiving_accounts', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  entityCode: text('entity_code').notNull(),
  accountType: text('account_type').notNull(),
  holderName: text('holder_name').notNull(),
  holderNameNorm: text('holder_name_norm').notNull(),
  holderAliasesNorm: text('holder_aliases_norm')
    .array()
    .notNull()
    .default(sql`ARRAY[]::text[]`),
  accountMask: text('account_mask'),
  currency: char('currency', { length: 3 }).notNull().default('PEN'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const webhookKeys = pgTable('webhook_keys', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  keyPrefix: text('key_prefix').notNull(),
  secretEncrypted: text('secret_encrypted').notNull(),
  label: text('label').notNull().default('default'),
  isActive: boolean('is_active').notNull().default(true),
  rotatedAt: timestamp('rotated_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const orders = pgTable('orders', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  orderCode: text('order_code').notNull(),
  customerName: text('customer_name').notNull(),
  channel: text('channel').notNull(),
  chatReference: text('chat_reference'),
  expectedAmount: numeric('expected_amount', { precision: 12, scale: 2 }).notNull(),
  verifiedAmount: numeric('verified_amount', { precision: 12, scale: 2 }).notNull().default('0.00'),
  currency: char('currency', { length: 3 }).notNull().default('PEN'),
  status: text('status').notNull().default('PENDIENTE_PAGO'),
  dispatchedWithoutFullPayment: boolean('dispatched_without_full_payment').notNull().default(false),
  dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  dispatchedBy: uuid('dispatched_by'),
  notes: text('notes'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const inboundEmails = pgTable('inbound_emails', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  providerMessageId: text('provider_message_id').notNull().unique(),
  rfcMessageId: text('rfc_message_id'),
  fromAddress: text('from_address').notNull(),
  originalSender: text('original_sender'),
  toAddress: text('to_address').notNull(),
  subject: text('subject').notNull().default(''),
  authVerdict: jsonb('auth_verdict').notNull(),
  parseStatus: text('parse_status').notNull(),
  parserVersion: text('parser_version'),
  forwardingVerificationData: jsonb('forwarding_verification_data'),
  rawStorageKey: text('raw_storage_key'),
  parseError: text('parse_error'),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
});

export const statementImports = pgTable('statement_imports', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  receivingAccountId: uuid('receiving_account_id'),
  fileName: text('file_name').notNull(),
  fileSha256: char('file_sha256', { length: 64 }).notNull(),
  bankPreset: text('bank_preset').notNull(),
  totalRows: integer('total_rows').notNull().default(0),
  insertedCredits: integer('inserted_credits').notNull().default(0),
  ignoredDebits: integer('ignored_debits').notNull().default(0),
  skippedDuplicates: integer('skipped_duplicates').notNull().default(0),
  errorRows: integer('error_rows').notNull().default(0),
  importedBy: uuid('imported_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const bankMovements = pgTable('bank_movements', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  sourceType: text('source_type').notNull(),
  inboundEmailId: uuid('inbound_email_id'),
  statementImportId: uuid('statement_import_id'),
  receivingAccountId: uuid('receiving_account_id'),
  dedupFingerprint: char('dedup_fingerprint', { length: 64 }).notNull(),
  entityCode: text('entity_code').notNull(),
  operationCodeNorm: text('operation_code_norm'),
  securityCode: text('security_code'),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  currency: char('currency', { length: 3 }).notNull().default('PEN'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  senderNameRaw: text('sender_name_raw'),
  senderNameNorm: text('sender_name_norm'),
  status: text('status').notNull().default('DISPONIBLE'),
  rawMetadata: jsonb('raw_metadata').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const paymentReceipts = pgTable('payment_receipts', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  orderId: uuid('order_id').notNull(),
  sourceChannel: text('source_channel').notNull(),
  externalMessageId: text('external_message_id'),
  storageKey: text('storage_key').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSizeBytes: integer('file_size_bytes').notNull(),
  sha256Hash: char('sha256_hash', { length: 64 }).notNull(),
  perceptualHash: bit64('perceptual_hash'),
  ocrStatus: text('ocr_status').notNull().default('PENDIENTE'),
  ocrProvider: text('ocr_provider'),
  ocrModel: text('ocr_model'),
  ocrRawPayload: jsonb('ocr_raw_payload'),
  ocrConfidence: jsonb('ocr_confidence'),
  extractedAmount: numeric('extracted_amount', { precision: 12, scale: 2 }),
  extractedCurrency: char('extracted_currency', { length: 3 }),
  extractedOccurredAt: timestamp('extracted_occurred_at', { withTimezone: true }),
  extractedEntity: text('extracted_entity'),
  extractedOpCodeNorm: text('extracted_op_code_norm'),
  extractedSecurityCode: text('extracted_security_code'),
  extractedSenderNorm: text('extracted_sender_norm'),
  extractedRecipientNorm: text('extracted_recipient_norm'),
  extractedAccountMask: text('extracted_account_mask'),
  manualCorrections: jsonb('manual_corrections').notNull().default([]),
  anomalySignals: jsonb('anomaly_signals').notNull().default([]),
  status: text('status').notNull().default('EN_PROCESO'),
  verificationMethod: text('verification_method'),
  matchedMovementId: uuid('matched_movement_id'),
  duplicateOfReceiptId: uuid('duplicate_of_receipt_id'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  resolvedBy: uuid('resolved_by'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolutionReason: text('resolution_reason'),
  resolutionNote: text('resolution_note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const reconciliationEvaluations = pgTable('reconciliation_evaluations', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  receiptId: uuid('receipt_id').notNull(),
  triggerType: text('trigger_type').notNull(),
  rulesVersion: text('rules_version').notNull(),
  resultingStatus: text('resulting_status').notNull(),
  alerts: jsonb('alerts').notNull().default([]),
  candidateMovementIds: uuid('candidate_movement_ids')
    .array()
    .notNull()
    .default(sql`ARRAY[]::uuid[]`),
  ruleTrace: jsonb('rule_trace').notNull().default([]),
  durationMs: integer('duration_ms').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const notifications = pgTable('notifications', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  userId: uuid('user_id'),
  type: text('type').notNull(),
  severity: text('severity').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  entityType: text('entity_type'),
  entityId: uuid('entity_id'),
  readAt: timestamp('read_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const auditLogs = pgTable('audit_logs', {
  id: bigint('id', { mode: 'bigint' }).generatedAlwaysAsIdentity().primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  actorUserId: uuid('actor_user_id'),
  actorRole: text('actor_role').notNull(),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: uuid('entity_id'),
  previousState: jsonb('previous_state'),
  newState: jsonb('new_state'),
  reasonCode: text('reason_code'),
  note: text('note'),
  ipAddress: text('ip_address'),
  correlationId: text('correlation_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const pilotLeads = pgTable('pilot_leads', {
  id: uuid('id').defaultRandom().primaryKey(),
  businessName: text('business_name').notNull(),
  contactName: text('contact_name').notNull(),
  contactChannel: text('contact_channel').notNull(),
  contactHandle: text('contact_handle').notNull(),
  dailyOrdersBand: text('daily_orders_band').notNull(),
  paymentMethods: text('payment_methods')
    .array()
    .notNull()
    .default(sql`ARRAY[]::text[]`),
  painNote: text('pain_note'),
  sourceUtm: text('source_utm'),
  status: text('status').notNull().default('NEW'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
