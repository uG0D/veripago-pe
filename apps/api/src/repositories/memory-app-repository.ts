import { randomUUID } from 'node:crypto';
import {
  DEFAULT_TENANT_RECONCILIATION_CONFIG,
  InMemoryReconciliationStore,
  type AuditLogEntry,
  type BankMovementRecord,
  type CurrencyCode,
  type DispatchPolicy,
  type EntityCode,
  type EstadoMovimiento,
  type NotificationRecord,
  type OrderRecord,
  type PaymentReceiptRecord,
  type ReceivingAccountRecord,
  type ReconciliationEvaluationRecord,
  type TenantReconciliationConfig,
  type UserRole,
} from '@conciliador/core';
import type {
  AppRepository,
  CreateMovementPersistenceInput,
  CreateReceiptPersistenceInput,
  InboundEmailStatusInfo,
  PilotLeadRecord,
  SessionRecord,
  TenantRecord,
  UserRecord,
  WebhookKeyRecord,
} from './app-repository.js';

/**
 * Implementación en memoria completa de AppRepository para pruebas de integración Fastify
 * sin necesidad de red ni Docker (mismos invariantes que PostgresAppRepository).
 */
export class MemoryAppRepository implements AppRepository {
  public readonly reconciliationStore = new InMemoryReconciliationStore();

  private readonly tenants = new Map<string, TenantRecord>();
  private readonly users = new Map<string, UserRecord>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly webhookKeys = new Map<string, WebhookKeyRecord>();
  private readonly receiptStorageMeta = new Map<string, { storageKey: string; mimeType: string }>();
  private readonly orderCounters = new Map<string, number>();
  private readonly pilotLeads: PilotLeadRecord[] = [];
  private readonly inboundEmails = new Map<
    string,
    {
      id: string;
      tenantId: string;
      providerMessageId: string;
      parseStatus: string;
      forwardingVerificationData: Record<string, unknown> | null;
      receivedAtIso: string;
    }
  >();

  public async listAllTenantIds(): Promise<string[]> {
    return Array.from(this.tenants.keys());
  }

  public async pingDatabase(): Promise<{ ok: boolean; latencyMs: number }> {
    return { ok: true, latencyMs: 0 };
  }

  public async createTenantWithAdmin(input: {
    tenantName: string;
    baseCurrency: CurrencyCode;
    timezone: string;
    inboundEmailSlug: string;
    adminEmail: string;
    adminFullName: string;
    adminPasswordHash: string;
  }): Promise<{ tenant: TenantRecord; user: UserRecord }> {
    const nowIso = new Date().toISOString();
    const tenant: TenantRecord = {
      id: randomUUID(),
      name: input.tenantName,
      baseCurrency: input.baseCurrency,
      timezone: input.timezone,
      inboundEmailSlug: input.inboundEmailSlug,
      dispatchPolicy: 'STRICT',
      reconciliationConfig: { ...DEFAULT_TENANT_RECONCILIATION_CONFIG },
      createdAtIso: nowIso,
    };
    this.tenants.set(tenant.id, tenant);
    this.reconciliationStore.seedTenant(tenant.id, {
      baseCurrency: tenant.baseCurrency,
      config: tenant.reconciliationConfig,
    });

    const user: UserRecord = {
      id: randomUUID(),
      tenantId: tenant.id,
      email: input.adminEmail.toLowerCase(),
      passwordHash: input.adminPasswordHash,
      fullName: input.adminFullName,
      role: 'ADMIN',
      isActive: true,
      createdAtIso: nowIso,
    };
    this.users.set(user.id, user);
    return { tenant: structuredClone(tenant), user: structuredClone(user) };
  }

  public async findUserByEmailForLogin(email: string): Promise<UserRecord | null> {
    const target = email.trim().toLowerCase();
    for (const u of this.users.values()) {
      if (u.email.toLowerCase() === target) return structuredClone(u);
    }
    return null;
  }

  public async getTenantById(tenantId: string): Promise<TenantRecord | null> {
    const t = this.tenants.get(tenantId);
    return t ? structuredClone(t) : null;
  }

  public async getTenantByInboundSlug(slug: string): Promise<TenantRecord | null> {
    for (const t of this.tenants.values()) {
      if (t.inboundEmailSlug === slug) return structuredClone(t);
    }
    return null;
  }

  public async updateTenantSettings(
    tenantId: string,
    patch: {
      name?: string;
      dispatchPolicy?: DispatchPolicy;
      reconciliationConfig?: Partial<TenantReconciliationConfig>;
    },
  ): Promise<TenantRecord> {
    const t = this.tenants.get(tenantId);
    if (!t) throw new Error('Tenant not found');
    if (patch.name) t.name = patch.name;
    if (patch.dispatchPolicy) {
      t.dispatchPolicy = patch.dispatchPolicy;
      t.reconciliationConfig.dispatchPolicy = patch.dispatchPolicy;
    }
    if (patch.reconciliationConfig) {
      t.reconciliationConfig = { ...t.reconciliationConfig, ...patch.reconciliationConfig };
    }
    this.reconciliationStore.updateTenantConfig(tenantId, t.reconciliationConfig);
    return structuredClone(t);
  }

  public async createSession(input: {
    tenantId: string;
    userId: string;
    tokenHash: string;
    expiresAtIso: string;
  }): Promise<SessionRecord> {
    const s: SessionRecord = {
      id: randomUUID(),
      tenantId: input.tenantId,
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAtIso: input.expiresAtIso,
      revokedAtIso: null,
    };
    this.sessions.set(s.tokenHash, s);
    return structuredClone(s);
  }

  public async findActiveSessionWithUser(tokenHash: string): Promise<{
    session: SessionRecord;
    user: UserRecord;
    tenant: TenantRecord;
  } | null> {
    const s = this.sessions.get(tokenHash);
    if (!s || s.revokedAtIso) return null;
    if (new Date(s.expiresAtIso).getTime() <= Date.now()) return null;
    const u = this.users.get(s.userId);
    const t = this.tenants.get(s.tenantId);
    if (!u || !u.isActive || !t) return null;
    return { session: structuredClone(s), user: structuredClone(u), tenant: structuredClone(t) };
  }

  public async revokeSession(tokenHash: string): Promise<void> {
    const s = this.sessions.get(tokenHash);
    if (s) s.revokedAtIso = new Date().toISOString();
  }

  public async revokeAllUserSessions(tenantId: string, userId: string): Promise<void> {
    const nowIso = new Date().toISOString();
    for (const s of this.sessions.values()) {
      if (s.tenantId === tenantId && s.userId === userId && !s.revokedAtIso) {
        s.revokedAtIso = nowIso;
      }
    }
  }

  public async listUsers(tenantId: string): Promise<UserRecord[]> {
    return Array.from(this.users.values())
      .filter((u) => u.tenantId === tenantId)
      .map((u) => structuredClone(u));
  }

  public async createUser(input: {
    tenantId: string;
    email: string;
    fullName: string;
    passwordHash: string;
    role: UserRole;
  }): Promise<UserRecord> {
    const emailLower = input.email.trim().toLowerCase();
    for (const u of this.users.values()) {
      if (u.tenantId === input.tenantId && u.email === emailLower) {
        throw new Error('EMAIL_ALREADY_EXISTS');
      }
    }
    const user: UserRecord = {
      id: randomUUID(),
      tenantId: input.tenantId,
      email: emailLower,
      fullName: input.fullName,
      passwordHash: input.passwordHash,
      role: input.role,
      isActive: true,
      createdAtIso: new Date().toISOString(),
    };
    this.users.set(user.id, user);
    return structuredClone(user);
  }

  public async updateUser(
    tenantId: string,
    userId: string,
    patch: { role?: UserRole; isActive?: boolean; fullName?: string },
  ): Promise<UserRecord | null> {
    const u = this.users.get(userId);
    if (!u || u.tenantId !== tenantId) return null;
    if (patch.role !== undefined) u.role = patch.role;
    if (patch.isActive !== undefined) u.isActive = patch.isActive;
    if (patch.fullName !== undefined) u.fullName = patch.fullName;
    if (patch.isActive === false) {
      await this.revokeAllUserSessions(tenantId, userId);
    }
    return structuredClone(u);
  }

  public async listReceivingAccounts(tenantId: string): Promise<ReceivingAccountRecord[]> {
    return this.reconciliationStore.withTenantLock(tenantId, (tx) => tx.listReceivingAccounts());
  }

  public async createReceivingAccount(input: {
    tenantId: string;
    entityCode: EntityCode;
    accountType: 'BILLETERA' | 'CUENTA_BANCARIA';
    holderName: string;
    holderNameNorm: string;
    holderAliasesNorm: string[];
    accountMask: string | null;
    currency: CurrencyCode;
  }): Promise<ReceivingAccountRecord> {
    const acc: ReceivingAccountRecord = {
      id: randomUUID(),
      ...input,
      isActive: true,
    };
    this.reconciliationStore.addReceivingAccount(acc);
    return structuredClone(acc);
  }

  public async toggleReceivingAccount(
    tenantId: string,
    accountId: string,
    isActive: boolean,
  ): Promise<ReceivingAccountRecord | null> {
    const list = await this.listReceivingAccounts(tenantId);
    const found = list.find((a) => a.id === accountId);
    if (!found) return null;
    found.isActive = isActive;
    return found;
  }

  public async listWebhookKeys(tenantId: string): Promise<WebhookKeyRecord[]> {
    return Array.from(this.webhookKeys.values())
      .filter((k) => k.tenantId === tenantId)
      .map((k) => structuredClone(k));
  }

  public async createWebhookKey(input: {
    tenantId: string;
    keyPrefix: string;
    secretEncrypted: string;
    label: string;
  }): Promise<WebhookKeyRecord> {
    const rec: WebhookKeyRecord = {
      id: randomUUID(),
      ...input,
      isActive: true,
      createdAtIso: new Date().toISOString(),
    };
    this.webhookKeys.set(rec.id, rec);
    return structuredClone(rec);
  }

  public async findActiveWebhookKey(tenantId: string, keyPrefix: string): Promise<WebhookKeyRecord | null> {
    for (const k of this.webhookKeys.values()) {
      if (k.tenantId === tenantId && k.keyPrefix === keyPrefix && k.isActive) {
        return structuredClone(k);
      }
    }
    return null;
  }

  public async revokeWebhookKey(tenantId: string, keyId: string): Promise<boolean> {
    const k = this.webhookKeys.get(keyId);
    if (!k || k.tenantId !== tenantId) return false;
    k.isActive = false;
    return true;
  }

  public async createOrder(input: {
    tenantId: string;
    customerName: string;
    channel: 'WHATSAPP' | 'INSTAGRAM' | 'OTRO';
    chatReference: string | null;
    expectedAmountCents: number;
    currency: CurrencyCode;
    notes: string | null;
    createdBy: string | null;
  }): Promise<OrderRecord> {
    const seq = (this.orderCounters.get(input.tenantId) ?? 0) + 1;
    this.orderCounters.set(input.tenantId, seq);
    const nowIso = new Date().toISOString();
    const order: OrderRecord = {
      id: randomUUID(),
      tenantId: input.tenantId,
      orderCode: `PED-${String(seq).padStart(4, '0')}`,
      customerName: input.customerName,
      channel: input.channel,
      chatReference: input.chatReference,
      expectedAmountCents: input.expectedAmountCents,
      verifiedAmountCents: 0,
      currency: input.currency,
      status: 'PENDIENTE_PAGO',
      dispatchedWithoutFullPayment: false,
      dispatchedAtIso: null,
      dispatchedBy: null,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    this.reconciliationStore.addOrder(order);
    return structuredClone(order);
  }

  public async listOrdersWithReceipts(
    tenantId: string,
    filters?: { status?: string; channel?: string; search?: string },
  ): Promise<Array<{ order: OrderRecord; receipts: PaymentReceiptRecord[] }>> {
    const snap = this.reconciliationStore.getSnapshot(tenantId);
    const receiptsByOrder = new Map<string, PaymentReceiptRecord[]>();
    for (const r of snap.receipts) {
      const arr = receiptsByOrder.get(r.orderId) ?? [];
      arr.push(r);
      receiptsByOrder.set(r.orderId, arr);
    }

    const searchLower = filters?.search?.trim().toLowerCase() ?? '';
    return snap.orders
      .sort((a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime())
      .map((order) => ({ order, receipts: receiptsByOrder.get(order.id) ?? [] }))
      .filter(({ order, receipts }) => {
        if (filters?.status && order.status !== filters.status && !receipts.some((r) => r.status === filters.status)) {
          return false;
        }
        if (filters?.channel && order.channel !== filters.channel) return false;
        if (searchLower) {
          const hit =
            order.orderCode.toLowerCase().includes(searchLower) ||
            order.customerName.toLowerCase().includes(searchLower) ||
            (order.chatReference ?? '').toLowerCase().includes(searchLower) ||
            receipts.some((r) => (r.extractedOpCodeNorm ?? '').toLowerCase().includes(searchLower));
          if (!hit) return false;
        }
        return true;
      });
  }

  public async getOrderWithReceipts(
    tenantId: string,
    orderId: string,
  ): Promise<{ order: OrderRecord; receipts: PaymentReceiptRecord[] } | null> {
    const snap = this.reconciliationStore.getSnapshot(tenantId);
    const order = snap.orders.find((o) => o.id === orderId);
    if (!order) return null;
    return { order, receipts: snap.receipts.filter((r) => r.orderId === orderId) };
  }

  public async cancelOrder(tenantId: string, orderId: string): Promise<OrderRecord | null> {
    return this.reconciliationStore.withTenantLock(tenantId, async (tx) => {
      const order = await tx.getOrderById(orderId);
      if (!order) return null;
      order.status = 'CANCELADO';
      order.updatedAtIso = new Date().toISOString();
      await tx.updateOrder(order);
      return order;
    });
  }

  public async createReceipt(
    input: CreateReceiptPersistenceInput,
  ): Promise<{ created: boolean; receipt: PaymentReceiptRecord; storageKey: string; mimeType: string }> {
    const nowIso = new Date().toISOString();
    const record: PaymentReceiptRecord = {
      id: input.id,
      tenantId: input.tenantId,
      orderId: input.orderId,
      sourceChannel: input.sourceChannel,
      externalMessageId: input.externalMessageId,
      sha256Hash: input.sha256Hash,
      perceptualHash: input.perceptualHash,
      ocrStatus: input.ocrStatus,
      extractedAmountCents: input.extractedAmountCents,
      extractedCurrency: input.extractedCurrency,
      extractedOccurredAtIso: input.extractedOccurredAtIso,
      extractedEntity: input.extractedEntity,
      extractedOpCodeNorm: input.extractedOpCodeNorm,
      extractedSecurityCode: input.extractedSecurityCode,
      extractedSenderNorm: input.extractedSenderNorm,
      extractedRecipientNorm: input.extractedRecipientNorm,
      extractedAccountMask: input.extractedAccountMask,
      ocrConfidence: input.ocrConfidence,
      anomalySignals: input.anomalySignals,
      manualCorrections: [],
      status: 'EN_PROCESO',
      verificationMethod: null,
      matchedMovementId: null,
      duplicateOfReceiptId: null,
      expiresAtIso: null,
      resolvedBy: null,
      resolvedAtIso: null,
      resolutionReason: null,
      resolutionNote: null,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    const res = this.reconciliationStore.addReceipt(record);
    if (!res.inserted && res.existingId) {
      const existing = this.reconciliationStore
        .getSnapshot(input.tenantId)
        .receipts.find((r) => r.id === res.existingId)!;
      const meta = this.receiptStorageMeta.get(existing.id) ?? {
        storageKey: input.storageKey,
        mimeType: input.mimeType,
      };
      return { created: false, receipt: existing, ...meta };
    }

    this.receiptStorageMeta.set(record.id, {
      storageKey: input.storageKey,
      mimeType: input.mimeType,
    });
    return { created: true, receipt: record, storageKey: input.storageKey, mimeType: input.mimeType };
  }

  public async getReceiptFullDetail(tenantId: string, receiptId: string): Promise<{
    receipt: PaymentReceiptRecord;
    storageKey: string;
    mimeType: string;
    order: OrderRecord;
    latestEvaluation: ReconciliationEvaluationRecord | null;
    matchedMovement: BankMovementRecord | null;
    duplicateOriginal: { receipt: PaymentReceiptRecord; orderCode: string } | null;
    availableCandidateMovements: BankMovementRecord[];
  } | null> {
    const snap = this.reconciliationStore.getSnapshot(tenantId);
    const receipt = snap.receipts.find((r) => r.id === receiptId);
    if (!receipt) return null;
    const order = snap.orders.find((o) => o.id === receipt.orderId);
    if (!order) return null;
    const meta = this.receiptStorageMeta.get(receiptId) ?? { storageKey: '', mimeType: 'image/png' };
    const evals = snap.evaluations.filter((e) => e.receiptId === receiptId);
    const latestEvaluation = evals[evals.length - 1] ?? null;
    const matchedMovement = receipt.matchedMovementId
      ? snap.movements.find((m) => m.id === receipt.matchedMovementId) ?? null
      : null;

    let duplicateOriginal: { receipt: PaymentReceiptRecord; orderCode: string } | null = null;
    if (receipt.duplicateOfReceiptId) {
      const orig = snap.receipts.find((r) => r.id === receipt.duplicateOfReceiptId);
      if (orig) {
        const origOrd = snap.orders.find((o) => o.id === orig.orderId);
        duplicateOriginal = { receipt: orig, orderCode: origOrd?.orderCode ?? orig.orderId };
      }
    }

    const availableCandidateMovements = snap.movements
      .filter((m) => m.status === 'DISPONIBLE')
      .sort((a, b) => new Date(b.occurredAtIso).getTime() - new Date(a.occurredAtIso).getTime())
      .slice(0, 20);

    return {
      receipt,
      storageKey: meta.storageKey,
      mimeType: meta.mimeType,
      order,
      latestEvaluation,
      matchedMovement,
      duplicateOriginal,
      availableCandidateMovements,
    };
  }

  public async getReceiptStorageMeta(
    tenantId: string,
    receiptId: string,
  ): Promise<{ storageKey: string; mimeType: string } | null> {
    const snap = this.reconciliationStore.getSnapshot(tenantId);
    if (!snap.receipts.some((r) => r.id === receiptId)) return null;
    return this.receiptStorageMeta.get(receiptId) ?? null;
  }

  public async listMovements(
    tenantId: string,
    filters?: { status?: string; entityCode?: string; search?: string },
  ): Promise<BankMovementRecord[]> {
    const snap = this.reconciliationStore.getSnapshot(tenantId);
    const searchLower = filters?.search?.trim().toLowerCase() ?? '';
    return snap.movements
      .sort((a, b) => new Date(b.occurredAtIso).getTime() - new Date(a.occurredAtIso).getTime())
      .filter((m) => {
        if (filters?.status && m.status !== filters.status) return false;
        if (filters?.entityCode && m.entityCode !== filters.entityCode) return false;
        if (searchLower) {
          const hit =
            (m.operationCodeNorm ?? '').toLowerCase().includes(searchLower) ||
            (m.senderNameRaw ?? '').toLowerCase().includes(searchLower);
          if (!hit) return false;
        }
        return true;
      });
  }

  public async insertMovementIdempotent(
    input: CreateMovementPersistenceInput,
  ): Promise<{ inserted: boolean; movement: BankMovementRecord | null }> {
    const before = this.reconciliationStore.getSnapshot(input.tenantId).movements.length;
    const mov: BankMovementRecord = {
      id: input.id,
      tenantId: input.tenantId,
      sourceType: input.sourceType,
      entityCode: input.entityCode,
      operationCodeNorm: input.operationCodeNorm,
      securityCode: input.securityCode,
      amountCents: input.amountCents,
      currency: input.currency,
      occurredAtIso: input.occurredAtIso,
      senderNameRaw: input.senderNameRaw,
      senderNameNorm: input.senderNameNorm,
      accountMask: input.accountMask,
      dedupFingerprint: input.dedupFingerprint,
      status: input.status,
      createdAtIso: new Date().toISOString(),
    };
    this.reconciliationStore.addMovement(mov);
    const after = this.reconciliationStore.getSnapshot(input.tenantId).movements.length;
    return { inserted: after > before, movement: after > before ? mov : null };
  }

  public async listMovementFingerprints(tenantId: string): Promise<Set<string>> {
    const snap = this.reconciliationStore.getSnapshot(tenantId);
    return new Set(snap.movements.map((m) => m.dedupFingerprint));
  }

  public async updateMovementStatus(
    tenantId: string,
    movementId: string,
    nextStatus: EstadoMovimiento,
  ): Promise<BankMovementRecord | null> {
    return this.reconciliationStore.withTenantLock(tenantId, async (tx) => {
      const m = await tx.getMovementByIdForUpdate(movementId);
      if (!m) return null;
      m.status = nextStatus;
      await tx.updateMovement(m);
      return m;
    });
  }

  public async createOrderFromOrphanMovement(
    tenantId: string,
    movementId: string,
    input: {
      customerName: string;
      channel: 'WHATSAPP' | 'INSTAGRAM' | 'OTRO';
      notes: string | null;
      actorUserId: string;
    },
  ): Promise<{ order: OrderRecord; movement: BankMovementRecord } | null> {
    return this.reconciliationStore.withTenantLock(tenantId, async (tx) => {
      const mov = await tx.getMovementByIdForUpdate(movementId);
      if (!mov || mov.status !== 'DISPONIBLE') return null;

      const seq = (this.orderCounters.get(tenantId) ?? 0) + 1;
      this.orderCounters.set(tenantId, seq);
      const nowIso = new Date().toISOString();
      const order: OrderRecord = {
        id: randomUUID(),
        tenantId,
        orderCode: `PED-${String(seq).padStart(4, '0')}`,
        customerName: input.customerName,
        channel: input.channel,
        chatReference: null,
        expectedAmountCents: mov.amountCents,
        verifiedAmountCents: mov.amountCents,
        currency: mov.currency,
        status: 'PAGADO',
        dispatchedWithoutFullPayment: false,
        dispatchedAtIso: null,
        dispatchedBy: null,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      };
      mov.status = 'CONCILIADO_MANUAL';
      await tx.updateMovement(mov);
      await tx.updateOrder(order);
      return { order, movement: mov };
    });
  }

  public async recordInboundEmail(input: {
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
  }): Promise<{ inserted: boolean; id: string }> {
    const existing = this.inboundEmails.get(input.providerMessageId);
    if (existing) return { inserted: false, id: existing.id };
    const id = randomUUID();
    this.inboundEmails.set(input.providerMessageId, {
      id,
      tenantId: input.tenantId,
      providerMessageId: input.providerMessageId,
      parseStatus: input.parseStatus,
      forwardingVerificationData: input.forwardingVerificationData,
      receivedAtIso: new Date().toISOString(),
    });
    return { inserted: true, id };
  }

  public async getInboundEmailStatus(tenantId: string): Promise<InboundEmailStatusInfo> {
    const emails = Array.from(this.inboundEmails.values())
      .filter((e) => e.tenantId === tenantId)
      .sort((a, b) => new Date(b.receivedAtIso).getTime() - new Date(a.receivedAtIso).getTime());

    const latestFwd = emails.find((e) => e.parseStatus === 'FORWARDING_VERIFICATION');
    return {
      lastEmailAtIso: emails[0]?.receivedAtIso ?? null,
      totalParsedEmails: emails.filter((e) => e.parseStatus === 'PARSED').length,
      quarantinedEmails: emails.filter((e) => e.parseStatus === 'QUARANTINED').length,
      forwardingVerification: latestFwd?.forwardingVerificationData
        ? {
            provider: String(latestFwd.forwardingVerificationData.provider ?? 'GMAIL'),
            confirmationCode: (latestFwd.forwardingVerificationData.confirmationCode as string | null) ?? null,
            confirmationUrl: (latestFwd.forwardingVerificationData.confirmationUrl as string | null) ?? null,
            receivedAtIso: latestFwd.receivedAtIso,
          }
        : null,
    };
  }

  public async recordStatementImport(): Promise<string> {
    return randomUUID();
  }

  public async getCashCloseEntities(
    tenantId: string,
    fromIso: string,
    toIso: string,
  ): Promise<{
    orders: OrderRecord[];
    receipts: PaymentReceiptRecord[];
    movements: BankMovementRecord[];
  }> {
    return this.reconciliationStore.withTenantLock(tenantId, async (tx) => {
      const [orders, receipts, movements] = await Promise.all([
        tx.listOrdersInPeriod(fromIso, toIso),
        tx.listReceiptsInPeriod(fromIso, toIso),
        tx.listMovementsInPeriod(fromIso, toIso),
      ]);
      return { orders, receipts, movements };
    });
  }

  public async listNotifications(tenantId: string): Promise<NotificationRecord[]> {
    return this.reconciliationStore
      .getSnapshot(tenantId)
      .notifications.sort(
        (a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime(),
      );
  }

  public async markNotificationRead(): Promise<boolean> {
    return true;
  }

  public async listAuditLogs(tenantId: string, limit = 100): Promise<AuditLogEntry[]> {
    return this.reconciliationStore
      .getSnapshot(tenantId)
      .auditLogs.sort((a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime())
      .slice(0, limit);
  }

  public async appendAuditLog(entry: Omit<AuditLogEntry, 'id' | 'createdAtIso'>): Promise<void> {
    await this.reconciliationStore.withTenantLock(entry.tenantId, async (tx) => {
      await tx.insertAuditLog({
        ...entry,
        id: randomUUID(),
        createdAtIso: new Date().toISOString(),
      });
    });
  }

  public async createPilotLead(input: {
    businessName: string;
    contactName: string;
    contactChannel: 'WHATSAPP' | 'INSTAGRAM' | 'EMAIL';
    contactHandle: string;
    dailyOrdersBand: '1_10' | '11_30' | '31_100' | '100_PLUS';
    paymentMethods: string[];
    painNote: string | null;
    sourceUtm: string | null;
  }): Promise<PilotLeadRecord> {
    const record: PilotLeadRecord = {
      id: randomUUID(),
      businessName: input.businessName,
      contactName: input.contactName,
      contactChannel: input.contactChannel,
      contactHandle: input.contactHandle,
      dailyOrdersBand: input.dailyOrdersBand,
      paymentMethods: [...input.paymentMethods],
      painNote: input.painNote,
      sourceUtm: input.sourceUtm,
      status: 'NEW',
      createdAtIso: new Date().toISOString(),
    };
    this.pilotLeads.push(record);
    return structuredClone(record);
  }
}
