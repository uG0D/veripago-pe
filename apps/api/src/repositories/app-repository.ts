import type {
  AuditLogEntry,
  BankMovementRecord,
  CurrencyCode,
  DispatchPolicy,
  EntityCode,
  EstadoMovimiento,
  NotificationRecord,
  OrderRecord,
  PaymentReceiptRecord,
  ReceivingAccountRecord,
  ReconciliationEvaluationRecord,
  ReconciliationStore,
  TenantReconciliationConfig,
  UserRole,
} from '@conciliador/core';

export interface TenantRecord {
  id: string;
  name: string;
  baseCurrency: CurrencyCode;
  timezone: string;
  inboundEmailSlug: string;
  dispatchPolicy: DispatchPolicy;
  reconciliationConfig: TenantReconciliationConfig;
  createdAtIso: string;
}

export interface UserRecord {
  id: string;
  tenantId: string;
  email: string;
  passwordHash: string;
  fullName: string;
  role: UserRole;
  isActive: boolean;
  createdAtIso: string;
}

export interface SessionRecord {
  id: string;
  tenantId: string;
  userId: string;
  tokenHash: string;
  expiresAtIso: string;
  revokedAtIso: string | null;
}

export interface WebhookKeyRecord {
  id: string;
  tenantId: string;
  keyPrefix: string;
  secretEncrypted: string;
  label: string;
  isActive: boolean;
  createdAtIso: string;
}

export interface InboundEmailStatusInfo {
  lastEmailAtIso: string | null;
  totalParsedEmails: number;
  quarantinedEmails: number;
  forwardingVerification: {
    provider: string;
    confirmationCode: string | null;
    confirmationUrl: string | null;
    receivedAtIso: string;
  } | null;
}

export interface CreateReceiptPersistenceInput {
  id: string;
  tenantId: string;
  orderId: string;
  sourceChannel: 'WEB_UPLOAD' | 'WEBHOOK';
  externalMessageId: string | null;
  storageKey: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Hash: string;
  perceptualHash: string | null;
  ocrStatus: PaymentReceiptRecord['ocrStatus'];
  ocrProvider: string;
  ocrModel: string;
  ocrRawPayload: unknown;
  ocrConfidence: PaymentReceiptRecord['ocrConfidence'];
  extractedAmountCents: number | null;
  extractedCurrency: CurrencyCode | null;
  extractedOccurredAtIso: string | null;
  extractedEntity: EntityCode | null;
  extractedOpCodeNorm: string | null;
  extractedSecurityCode: string | null;
  extractedSenderNorm: string | null;
  extractedRecipientNorm: string | null;
  extractedAccountMask: string | null;
  anomalySignals: PaymentReceiptRecord['anomalySignals'];
}

export interface CreateMovementPersistenceInput {
  id: string;
  tenantId: string;
  sourceType: 'EMAIL' | 'CSV_IMPORT';
  inboundEmailId?: string | null;
  statementImportId?: string | null;
  receivingAccountId?: string | null;
  dedupFingerprint: string;
  entityCode: EntityCode;
  operationCodeNorm: string | null;
  securityCode: string | null;
  amountCents: number;
  currency: CurrencyCode;
  occurredAtIso: string;
  senderNameRaw: string | null;
  senderNameNorm: string | null;
  accountMask: string | null;
  status: EstadoMovimiento;
  rawMetadata?: Record<string, unknown>;
}

export interface PilotLeadRecord {
  id: string;
  businessName: string;
  contactName: string;
  contactChannel: 'WHATSAPP' | 'INSTAGRAM' | 'EMAIL';
  contactHandle: string;
  dailyOrdersBand: '1_10' | '11_30' | '31_100' | '100_PLUS';
  paymentMethods: string[];
  painNote: string | null;
  sourceUtm: string | null;
  status: 'NEW' | 'CONTACTED' | 'PILOT_ACTIVE' | 'CONVERTED' | 'ARCHIVED';
  createdAtIso: string;
}

export interface AppRepository {
  readonly reconciliationStore: ReconciliationStore;

  // Auth & Tenant
  listAllTenantIds(): Promise<string[]>;
  pingDatabase(): Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  createTenantWithAdmin(input: {
    tenantName: string;
    baseCurrency: CurrencyCode;
    timezone: string;
    inboundEmailSlug: string;
    adminEmail: string;
    adminFullName: string;
    adminPasswordHash: string;
  }): Promise<{ tenant: TenantRecord; user: UserRecord }>;
  findUserByEmailForLogin(email: string): Promise<UserRecord | null>;
  getTenantById(tenantId: string): Promise<TenantRecord | null>;
  getTenantByInboundSlug(slug: string): Promise<TenantRecord | null>;
  updateTenantSettings(
    tenantId: string,
    patch: {
      name?: string;
      dispatchPolicy?: DispatchPolicy;
      reconciliationConfig?: Partial<TenantReconciliationConfig>;
    },
  ): Promise<TenantRecord>;

  // Sessions
  createSession(input: {
    tenantId: string;
    userId: string;
    tokenHash: string;
    expiresAtIso: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<SessionRecord>;
  findActiveSessionWithUser(tokenHash: string): Promise<{
    session: SessionRecord;
    user: UserRecord;
    tenant: TenantRecord;
  } | null>;
  revokeSession(tokenHash: string): Promise<void>;
  revokeAllUserSessions(tenantId: string, userId: string): Promise<void>;

  // Users (RBAC)
  listUsers(tenantId: string): Promise<UserRecord[]>;
  createUser(input: {
    tenantId: string;
    email: string;
    fullName: string;
    passwordHash: string;
    role: UserRole;
  }): Promise<UserRecord>;
  updateUser(
    tenantId: string,
    userId: string,
    patch: { role?: UserRole; isActive?: boolean; fullName?: string },
  ): Promise<UserRecord | null>;

  // Receiving Accounts
  listReceivingAccounts(tenantId: string): Promise<ReceivingAccountRecord[]>;
  createReceivingAccount(input: {
    tenantId: string;
    entityCode: EntityCode;
    accountType: 'BILLETERA' | 'CUENTA_BANCARIA';
    holderName: string;
    holderNameNorm: string;
    holderAliasesNorm: string[];
    accountMask: string | null;
    currency: CurrencyCode;
  }): Promise<ReceivingAccountRecord>;
  toggleReceivingAccount(
    tenantId: string,
    accountId: string,
    isActive: boolean,
  ): Promise<ReceivingAccountRecord | null>;

  // Webhook Keys
  listWebhookKeys(tenantId: string): Promise<WebhookKeyRecord[]>;
  createWebhookKey(input: {
    tenantId: string;
    keyPrefix: string;
    secretEncrypted: string;
    label: string;
  }): Promise<WebhookKeyRecord>;
  findActiveWebhookKey(tenantId: string, keyPrefix: string): Promise<WebhookKeyRecord | null>;
  revokeWebhookKey(tenantId: string, keyId: string): Promise<boolean>;

  // Orders & Receipts
  createOrder(input: {
    tenantId: string;
    customerName: string;
    channel: 'WHATSAPP' | 'INSTAGRAM' | 'OTRO';
    chatReference: string | null;
    expectedAmountCents: number;
    currency: CurrencyCode;
    notes: string | null;
    createdBy: string | null;
  }): Promise<OrderRecord>;
  listOrdersWithReceipts(
    tenantId: string,
    filters?: { status?: string; channel?: string; search?: string },
  ): Promise<Array<{ order: OrderRecord; receipts: PaymentReceiptRecord[] }>>;
  getOrderWithReceipts(
    tenantId: string,
    orderId: string,
  ): Promise<{ order: OrderRecord; receipts: PaymentReceiptRecord[] } | null>;
  cancelOrder(tenantId: string, orderId: string): Promise<OrderRecord | null>;

  createReceipt(
    input: CreateReceiptPersistenceInput,
  ): Promise<{ created: boolean; receipt: PaymentReceiptRecord; storageKey: string; mimeType: string }>;
  getReceiptFullDetail(tenantId: string, receiptId: string): Promise<{
    receipt: PaymentReceiptRecord;
    storageKey: string;
    mimeType: string;
    order: OrderRecord;
    latestEvaluation: ReconciliationEvaluationRecord | null;
    matchedMovement: BankMovementRecord | null;
    duplicateOriginal: { receipt: PaymentReceiptRecord; orderCode: string } | null;
    availableCandidateMovements: BankMovementRecord[];
  } | null>;
  getReceiptStorageMeta(
    tenantId: string,
    receiptId: string,
  ): Promise<{ storageKey: string; mimeType: string } | null>;

  // Movements, Inbound Emails & Statement Imports
  listMovements(
    tenantId: string,
    filters?: { status?: string; entityCode?: string; search?: string },
  ): Promise<BankMovementRecord[]>;
  insertMovementIdempotent(
    input: CreateMovementPersistenceInput,
  ): Promise<{ inserted: boolean; movement: BankMovementRecord | null }>;
  listMovementFingerprints(tenantId: string): Promise<Set<string>>;
  updateMovementStatus(
    tenantId: string,
    movementId: string,
    nextStatus: EstadoMovimiento,
  ): Promise<BankMovementRecord | null>;
  createOrderFromOrphanMovement(
    tenantId: string,
    movementId: string,
    input: { customerName: string; channel: 'WHATSAPP' | 'INSTAGRAM' | 'OTRO'; notes: string | null; actorUserId: string },
  ): Promise<{ order: OrderRecord; movement: BankMovementRecord } | null>;

  recordInboundEmail(input: {
    tenantId: string;
    provider: 'POSTMARK' | 'CLOUDFLARE' | 'GMAIL_SCRIPT' | 'GENERIC';
    providerMessageId: string;
    rfcMessageId: string | null;
    fromAddress: string;
    originalSender: string | null;
    toAddress: string;
    subject: string;
    authVerdict: Record<string, unknown>;
    parseStatus: string;
    parserVersion: string | null;
    forwardingVerificationData: Record<string, unknown> | null;
    parseError: string | null;
  }): Promise<{ inserted: boolean; id: string }>;
  getInboundEmailStatus(tenantId: string): Promise<InboundEmailStatusInfo>;

  recordStatementImport(input: {
    tenantId: string;
    receivingAccountId: string | null;
    fileName: string;
    fileSha256: string;
    bankPreset: string;
    totalRows: number;
    insertedCredits: number;
    ignoredDebits: number;
    skippedDuplicates: number;
    errorRows: number;
    importedBy: string | null;
  }): Promise<string>;

  // Cash Close details, Notifications & Audit
  getCashCloseEntities(
    tenantId: string,
    fromIso: string,
    toIso: string,
  ): Promise<{
    orders: OrderRecord[];
    receipts: PaymentReceiptRecord[];
    movements: BankMovementRecord[];
  }>;
  listNotifications(tenantId: string): Promise<NotificationRecord[]>;
  markNotificationRead(tenantId: string, notificationId: string): Promise<boolean>;
  listAuditLogs(tenantId: string, limit?: number): Promise<AuditLogEntry[]>;
  appendAuditLog(entry: Omit<AuditLogEntry, 'id' | 'createdAtIso'>): Promise<void>;

  // Captación pública de leads piloto (Landing Page)
  createPilotLead(input: {
    businessName: string;
    contactName: string;
    contactChannel: 'WHATSAPP' | 'INSTAGRAM' | 'EMAIL';
    contactHandle: string;
    dailyOrdersBand: '1_10' | '11_30' | '31_100' | '100_PLUS';
    paymentMethods: string[];
    painNote: string | null;
    sourceUtm: string | null;
  }): Promise<PilotLeadRecord>;
}
