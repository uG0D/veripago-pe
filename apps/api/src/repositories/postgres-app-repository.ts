import { randomUUID } from 'node:crypto';
import { and, desc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import {
  DEFAULT_TENANT_RECONCILIATION_CONFIG,
  formatCentsToDecimal,
  parseNormalizedMoney,
  type AnomalySignal,
  type AuditLogEntry,
  type BankMovementRecord,
  type CurrencyCode,
  type DispatchPolicy,
  type EntityCode,
  type EstadoMovimiento,
  type EstadoPago,
  type EstadoPedido,
  type EvaluationAlert,
  type EvaluationTriggerType,
  type ManualOcrCorrectionEntry,
  type NotificationRecord,
  type OcrFieldConfidence,
  type OcrStatus,
  type OrderRecord,
  type PaymentReceiptRecord,
  type ReceivingAccountRecord,
  type ReconciliationEvaluationRecord,
  type RuleTraceStep,
  type TenantReconciliationConfig,
  type UserRole,
  type VerificationMethod,
} from '@conciliador/core';
import {
  auditLogs,
  bankMovements,
  inboundEmails,
  notifications,
  orders,
  paymentReceipts,
  pilotLeads,
  PostgresReconciliationStore,
  receivingAccounts,
  reconciliationEvaluations,
  sessions,
  statementImports,
  tenants,
  users,
  webhookKeys,
  withAuthLookupTx,
  withTenantTx,
  type Database,
} from '@conciliador/db';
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

function numToCents(val: string | null | undefined): number {
  return val ? (parseNormalizedMoney(val)?.amountCents ?? 0) : 0;
}

function mapTenant(row: typeof tenants.$inferSelect): TenantRecord {
  return {
    id: row.id,
    name: row.name,
    baseCurrency: row.baseCurrency.trim() as CurrencyCode,
    timezone: row.timezone,
    inboundEmailSlug: row.inboundEmailSlug,
    dispatchPolicy: row.dispatchPolicy as DispatchPolicy,
    reconciliationConfig: {
      ...DEFAULT_TENANT_RECONCILIATION_CONFIG,
      ...row.reconciliationConfig,
      dispatchPolicy: row.dispatchPolicy as DispatchPolicy,
    },
    createdAtIso: row.createdAt.toISOString(),
  };
}

function mapUser(row: typeof users.$inferSelect): UserRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    email: row.email,
    passwordHash: row.passwordHash,
    fullName: row.fullName,
    role: row.role as UserRole,
    isActive: row.isActive,
    createdAtIso: row.createdAt.toISOString(),
  };
}

function mapOrder(row: typeof orders.$inferSelect): OrderRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    orderCode: row.orderCode,
    customerName: row.customerName,
    channel: row.channel as OrderRecord['channel'],
    chatReference: row.chatReference,
    expectedAmountCents: numToCents(row.expectedAmount),
    verifiedAmountCents: numToCents(row.verifiedAmount),
    currency: row.currency.trim() as CurrencyCode,
    status: row.status as EstadoPedido,
    dispatchedWithoutFullPayment: row.dispatchedWithoutFullPayment,
    dispatchedAtIso: row.dispatchedAt ? row.dispatchedAt.toISOString() : null,
    dispatchedBy: row.dispatchedBy,
    createdAtIso: row.createdAt.toISOString(),
    updatedAtIso: row.updatedAt.toISOString(),
  };
}

function mapMovement(row: typeof bankMovements.$inferSelect): BankMovementRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    sourceType: row.sourceType as BankMovementRecord['sourceType'],
    entityCode: row.entityCode as EntityCode,
    operationCodeNorm: row.operationCodeNorm,
    securityCode: row.securityCode,
    amountCents: numToCents(row.amount),
    currency: row.currency.trim() as CurrencyCode,
    occurredAtIso: row.occurredAt.toISOString(),
    senderNameRaw: row.senderNameRaw,
    senderNameNorm: row.senderNameNorm,
    accountMask: null,
    dedupFingerprint: row.dedupFingerprint,
    status: row.status as EstadoMovimiento,
    createdAtIso: row.createdAt.toISOString(),
  };
}

function mapReceipt(row: typeof paymentReceipts.$inferSelect): PaymentReceiptRecord {
  const defaultConf: OcrFieldConfidence = {
    monto: 0,
    moneda: 0,
    fechaHora: 0,
    entidadOrigen: 0,
    codigoOperacion: 0,
    codigoSeguridad: 0,
    nombreEmisor: 0,
    nombreDestinatario: 0,
  };
  return {
    id: row.id,
    tenantId: row.tenantId,
    orderId: row.orderId,
    sourceChannel: row.sourceChannel as PaymentReceiptRecord['sourceChannel'],
    externalMessageId: row.externalMessageId,
    sha256Hash: row.sha256Hash,
    perceptualHash: row.perceptualHash,
    ocrStatus: row.ocrStatus as OcrStatus,
    extractedAmountCents: row.extractedAmount ? numToCents(row.extractedAmount) : null,
    extractedCurrency: row.extractedCurrency ? (row.extractedCurrency.trim() as CurrencyCode) : null,
    extractedOccurredAtIso: row.extractedOccurredAt ? row.extractedOccurredAt.toISOString() : null,
    extractedEntity: (row.extractedEntity as EntityCode | null) ?? null,
    extractedOpCodeNorm: row.extractedOpCodeNorm,
    extractedSecurityCode: row.extractedSecurityCode,
    extractedSenderNorm: row.extractedSenderNorm,
    extractedRecipientNorm: row.extractedRecipientNorm,
    extractedAccountMask: row.extractedAccountMask,
    ocrConfidence: (row.ocrConfidence as OcrFieldConfidence | null) ?? defaultConf,
    anomalySignals: (row.anomalySignals as AnomalySignal[]) ?? [],
    manualCorrections: (row.manualCorrections as ManualOcrCorrectionEntry[]) ?? [],
    status: row.status as EstadoPago,
    verificationMethod: (row.verificationMethod as VerificationMethod | null) ?? null,
    matchedMovementId: row.matchedMovementId,
    duplicateOfReceiptId: row.duplicateOfReceiptId,
    expiresAtIso: row.expiresAt ? row.expiresAt.toISOString() : null,
    resolvedBy: row.resolvedBy,
    resolvedAtIso: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    resolutionReason: row.resolutionReason,
    resolutionNote: row.resolutionNote,
    createdAtIso: row.createdAt.toISOString(),
    updatedAtIso: row.updatedAt.toISOString(),
  };
}

/**
 * Repositorio de producción PostgreSQL 16 (compatible con Neon y Supabase free tier).
 * Aplica Row-Level Security (RLS) estricta mediante `withTenantTx` en toda operación de negocio.
 */
export class PostgresAppRepository implements AppRepository {
  public readonly reconciliationStore: PostgresReconciliationStore;

  constructor(private readonly db: Database) {
    this.reconciliationStore = new PostgresReconciliationStore(db);
  }

  public async listAllTenantIds(): Promise<string[]> {
    return withAuthLookupTx(this.db, async (tx) => {
      const rows = await tx.select({ id: tenants.id }).from(tenants);
      return rows.map((r) => r.id);
    });
  }

  public async pingDatabase(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      await this.db.execute(sql`SELECT 1`);
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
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
    return withAuthLookupTx(this.db, async (tx) => {
      const [tenantRow] = await tx
        .insert(tenants)
        .values({
          name: input.tenantName,
          baseCurrency: input.baseCurrency,
          timezone: input.timezone,
          inboundEmailSlug: input.inboundEmailSlug,
          dispatchPolicy: 'STRICT',
        })
        .returning();

      if (!tenantRow) throw new Error('Failed to create tenant');

      const [userRow] = await tx
        .insert(users)
        .values({
          tenantId: tenantRow.id,
          email: input.adminEmail.trim().toLowerCase(),
          fullName: input.adminFullName,
          passwordHash: input.adminPasswordHash,
          role: 'ADMIN',
          isActive: true,
        })
        .returning();

      if (!userRow) throw new Error('Failed to create admin user');

      return { tenant: mapTenant(tenantRow), user: mapUser(userRow) };
    });
  }

  public async findUserByEmailForLogin(email: string): Promise<UserRecord | null> {
    return withAuthLookupTx(this.db, async (tx) => {
      const [row] = await tx
        .select()
        .from(users)
        .where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`)
        .limit(1);
      return row ? mapUser(row) : null;
    });
  }

  public async getTenantById(tenantId: string): Promise<TenantRecord | null> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const [row] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      return row ? mapTenant(row) : null;
    });
  }

  public async getTenantByInboundSlug(slug: string): Promise<TenantRecord | null> {
    return withAuthLookupTx(this.db, async (tx) => {
      const [row] = await tx
        .select()
        .from(tenants)
        .where(eq(tenants.inboundEmailSlug, slug))
        .limit(1);
      return row ? mapTenant(row) : null;
    });
  }

  public async updateTenantSettings(
    tenantId: string,
    patch: {
      name?: string;
      dispatchPolicy?: DispatchPolicy;
      reconciliationConfig?: Partial<TenantReconciliationConfig>;
    },
  ): Promise<TenantRecord> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const [currentRow] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      if (!currentRow) throw new Error('Tenant not found');
      const current = mapTenant(currentRow);

      const nextDispatch = patch.dispatchPolicy ?? current.dispatchPolicy;
      const nextConfig = {
        ...current.reconciliationConfig,
        ...patch.reconciliationConfig,
      };

      const [updated] = await tx
        .update(tenants)
        .set({
          name: patch.name ?? current.name,
          dispatchPolicy: nextDispatch,
          reconciliationConfig: {
            strongMatchWindowHours: nextConfig.strongMatchWindowHours,
            strictMatchWindowMinutes: nextConfig.strictMatchWindowMinutes,
            pendingExpirationHours: nextConfig.pendingExpirationHours,
            phashMaxHammingDistance: nextConfig.phashMaxHammingDistance,
            senderSimilarityThreshold: nextConfig.senderSimilarityThreshold,
          },
          updatedAt: new Date(),
        })
        .where(eq(tenants.id, tenantId))
        .returning();

      if (!updated) throw new Error('Failed to update tenant');
      return mapTenant(updated);
    });
  }

  public async createSession(input: {
    tenantId: string;
    userId: string;
    tokenHash: string;
    expiresAtIso: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<SessionRecord> {
    return withAuthLookupTx(this.db, async (tx) => {
      const [row] = await tx
        .insert(sessions)
        .values({
          tenantId: input.tenantId,
          userId: input.userId,
          tokenHash: input.tokenHash,
          ipAddress: input.ipAddress ?? null,
          userAgent: input.userAgent ?? null,
          expiresAt: new Date(input.expiresAtIso),
        })
        .returning();
      if (!row) throw new Error('Failed to create session');
      return {
        id: row.id,
        tenantId: row.tenantId,
        userId: row.userId,
        tokenHash: row.tokenHash,
        expiresAtIso: row.expiresAt.toISOString(),
        revokedAtIso: row.revokedAt ? row.revokedAt.toISOString() : null,
      };
    });
  }

  public async findActiveSessionWithUser(tokenHash: string): Promise<{
    session: SessionRecord;
    user: UserRecord;
    tenant: TenantRecord;
  } | null> {
    return withAuthLookupTx(this.db, async (tx) => {
      const [sessionRow] = await tx
        .select()
        .from(sessions)
        .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)))
        .limit(1);

      if (!sessionRow || sessionRow.expiresAt.getTime() <= Date.now()) return null;

      const [userRow] = await tx
        .select()
        .from(users)
        .where(and(eq(users.id, sessionRow.userId), eq(users.isActive, true)))
        .limit(1);
      if (!userRow) return null;

      const [tenantRow] = await tx
        .select()
        .from(tenants)
        .where(eq(tenants.id, sessionRow.tenantId))
        .limit(1);
      if (!tenantRow) return null;

      return {
        session: {
          id: sessionRow.id,
          tenantId: sessionRow.tenantId,
          userId: sessionRow.userId,
          tokenHash: sessionRow.tokenHash,
          expiresAtIso: sessionRow.expiresAt.toISOString(),
          revokedAtIso: null,
        },
        user: mapUser(userRow),
        tenant: mapTenant(tenantRow),
      };
    });
  }

  public async revokeSession(tokenHash: string): Promise<void> {
    await withAuthLookupTx(this.db, async (tx) => {
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(eq(sessions.tokenHash, tokenHash));
    });
  }

  public async revokeAllUserSessions(tenantId: string, userId: string): Promise<void> {
    await withTenantTx(this.db, tenantId, async (tx) => {
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.tenantId, tenantId), eq(sessions.userId, userId), isNull(sessions.revokedAt)));
    });
  }

  public async listUsers(tenantId: string): Promise<UserRecord[]> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const rows = await tx.select().from(users).where(eq(users.tenantId, tenantId));
      return rows.map(mapUser);
    });
  }

  public async createUser(input: {
    tenantId: string;
    email: string;
    fullName: string;
    passwordHash: string;
    role: UserRole;
  }): Promise<UserRecord> {
    return withTenantTx(this.db, input.tenantId, async (tx) => {
      const [row] = await tx
        .insert(users)
        .values({
          tenantId: input.tenantId,
          email: input.email.trim().toLowerCase(),
          fullName: input.fullName,
          passwordHash: input.passwordHash,
          role: input.role,
          isActive: true,
        })
        .returning();
      if (!row) throw new Error('Failed to create user');
      return mapUser(row);
    });
  }

  public async updateUser(
    tenantId: string,
    userId: string,
    patch: { role?: UserRole; isActive?: boolean; fullName?: string },
  ): Promise<UserRecord | null> {
    const updated = await withTenantTx(this.db, tenantId, async (tx) => {
      const [row] = await tx
        .update(users)
        .set({
          ...(patch.role !== undefined ? { role: patch.role } : {}),
          ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
          ...(patch.fullName !== undefined ? { fullName: patch.fullName } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
        .returning();
      return row ? mapUser(row) : null;
    });

    if (updated && patch.isActive === false) {
      await this.revokeAllUserSessions(tenantId, userId);
    }
    return updated;
  }

  public async listReceivingAccounts(tenantId: string): Promise<ReceivingAccountRecord[]> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const rows = await tx
        .select()
        .from(receivingAccounts)
        .where(eq(receivingAccounts.tenantId, tenantId));
      return rows.map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        entityCode: r.entityCode as EntityCode,
        accountType: r.accountType as ReceivingAccountRecord['accountType'],
        holderName: r.holderName,
        holderNameNorm: r.holderNameNorm,
        holderAliasesNorm: r.holderAliasesNorm,
        accountMask: r.accountMask,
        currency: r.currency.trim() as CurrencyCode,
        isActive: r.isActive,
      }));
    });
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
    return withTenantTx(this.db, input.tenantId, async (tx) => {
      const [r] = await tx
        .insert(receivingAccounts)
        .values({
          tenantId: input.tenantId,
          entityCode: input.entityCode,
          accountType: input.accountType,
          holderName: input.holderName,
          holderNameNorm: input.holderNameNorm,
          holderAliasesNorm: input.holderAliasesNorm,
          accountMask: input.accountMask,
          currency: input.currency,
          isActive: true,
        })
        .returning();
      if (!r) throw new Error('Failed to create receiving account');
      return {
        id: r.id,
        tenantId: r.tenantId,
        entityCode: r.entityCode as EntityCode,
        accountType: r.accountType as ReceivingAccountRecord['accountType'],
        holderName: r.holderName,
        holderNameNorm: r.holderNameNorm,
        holderAliasesNorm: r.holderAliasesNorm,
        accountMask: r.accountMask,
        currency: r.currency.trim() as CurrencyCode,
        isActive: r.isActive,
      };
    });
  }

  public async toggleReceivingAccount(
    tenantId: string,
    accountId: string,
    isActive: boolean,
  ): Promise<ReceivingAccountRecord | null> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const [r] = await tx
        .update(receivingAccounts)
        .set({ isActive, updatedAt: new Date() })
        .where(and(eq(receivingAccounts.tenantId, tenantId), eq(receivingAccounts.id, accountId)))
        .returning();
      if (!r) return null;
      return {
        id: r.id,
        tenantId: r.tenantId,
        entityCode: r.entityCode as EntityCode,
        accountType: r.accountType as ReceivingAccountRecord['accountType'],
        holderName: r.holderName,
        holderNameNorm: r.holderNameNorm,
        holderAliasesNorm: r.holderAliasesNorm,
        accountMask: r.accountMask,
        currency: r.currency.trim() as CurrencyCode,
        isActive: r.isActive,
      };
    });
  }

  public async listWebhookKeys(tenantId: string): Promise<WebhookKeyRecord[]> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const rows = await tx.select().from(webhookKeys).where(eq(webhookKeys.tenantId, tenantId));
      return rows.map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        keyPrefix: r.keyPrefix,
        secretEncrypted: r.secretEncrypted,
        label: r.label,
        isActive: r.isActive,
        createdAtIso: r.createdAt.toISOString(),
      }));
    });
  }

  public async createWebhookKey(input: {
    tenantId: string;
    keyPrefix: string;
    secretEncrypted: string;
    label: string;
  }): Promise<WebhookKeyRecord> {
    return withTenantTx(this.db, input.tenantId, async (tx) => {
      const [r] = await tx
        .insert(webhookKeys)
        .values({
          tenantId: input.tenantId,
          keyPrefix: input.keyPrefix,
          secretEncrypted: input.secretEncrypted,
          label: input.label,
          isActive: true,
        })
        .returning();
      if (!r) throw new Error('Failed to create webhook key');
      return {
        id: r.id,
        tenantId: r.tenantId,
        keyPrefix: r.keyPrefix,
        secretEncrypted: r.secretEncrypted,
        label: r.label,
        isActive: r.isActive,
        createdAtIso: r.createdAt.toISOString(),
      };
    });
  }

  public async findActiveWebhookKey(tenantId: string, keyPrefix: string): Promise<WebhookKeyRecord | null> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const [r] = await tx
        .select()
        .from(webhookKeys)
        .where(
          and(
            eq(webhookKeys.tenantId, tenantId),
            eq(webhookKeys.keyPrefix, keyPrefix),
            eq(webhookKeys.isActive, true),
          ),
        )
        .limit(1);
      if (!r) return null;
      return {
        id: r.id,
        tenantId: r.tenantId,
        keyPrefix: r.keyPrefix,
        secretEncrypted: r.secretEncrypted,
        label: r.label,
        isActive: r.isActive,
        createdAtIso: r.createdAt.toISOString(),
      };
    });
  }

  public async revokeWebhookKey(tenantId: string, keyId: string): Promise<boolean> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const rows = await tx
        .update(webhookKeys)
        .set({ isActive: false, revokedAt: new Date() })
        .where(and(eq(webhookKeys.tenantId, tenantId), eq(webhookKeys.id, keyId)))
        .returning({ id: webhookKeys.id });
      return rows.length > 0;
    });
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
    return withTenantTx(this.db, input.tenantId, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`order-seq:${input.tenantId}`}))`);
      const countRes = await tx.execute(
        sql`SELECT COUNT(*)::int AS cnt FROM orders WHERE tenant_id = ${input.tenantId}::uuid`,
      );
      const nextNum = Number((countRes.rows[0] as { cnt?: number } | undefined)?.cnt ?? 0) + 1;
      const orderCode = `PED-${String(nextNum).padStart(4, '0')}`;

      const [row] = await tx
        .insert(orders)
        .values({
          tenantId: input.tenantId,
          orderCode,
          customerName: input.customerName,
          channel: input.channel,
          chatReference: input.chatReference,
          expectedAmount: formatCentsToDecimal(input.expectedAmountCents),
          verifiedAmount: '0.00',
          currency: input.currency,
          status: 'PENDIENTE_PAGO',
          notes: input.notes,
          createdBy: input.createdBy,
        })
        .returning();
      if (!row) throw new Error('Failed to create order');
      return mapOrder(row);
    });
  }

  public async listOrdersWithReceipts(
    tenantId: string,
    filters?: { status?: string; channel?: string; search?: string },
  ): Promise<Array<{ order: OrderRecord; receipts: PaymentReceiptRecord[] }>> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const orderRows = await tx
        .select()
        .from(orders)
        .where(eq(orders.tenantId, tenantId))
        .orderBy(desc(orders.createdAt))
        .limit(300);
      const receiptRows = await tx
        .select()
        .from(paymentReceipts)
        .where(eq(paymentReceipts.tenantId, tenantId))
        .orderBy(desc(paymentReceipts.createdAt))
        .limit(1000);

      const byOrder = new Map<string, PaymentReceiptRecord[]>();
      for (const r of receiptRows) {
        const mapped = mapReceipt(r);
        const list = byOrder.get(mapped.orderId) ?? [];
        list.push(mapped);
        byOrder.set(mapped.orderId, list);
      }

      const searchLower = filters?.search?.trim().toLowerCase() ?? '';
      return orderRows
        .map((o) => {
          const order = mapOrder(o);
          return { order, receipts: byOrder.get(order.id) ?? [] };
        })
        .filter(({ order, receipts }) => {
          if (
            filters?.status &&
            order.status !== filters.status &&
            !receipts.some((r) => r.status === filters.status)
          ) {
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
    });
  }

  public async getOrderWithReceipts(
    tenantId: string,
    orderId: string,
  ): Promise<{ order: OrderRecord; receipts: PaymentReceiptRecord[] } | null> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const [o] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
        .limit(1);
      if (!o) return null;
      const rRows = await tx
        .select()
        .from(paymentReceipts)
        .where(and(eq(paymentReceipts.tenantId, tenantId), eq(paymentReceipts.orderId, orderId)));
      return { order: mapOrder(o), receipts: rRows.map(mapReceipt) };
    });
  }

  public async cancelOrder(tenantId: string, orderId: string): Promise<OrderRecord | null> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const [o] = await tx
        .update(orders)
        .set({ status: 'CANCELADO', updatedAt: new Date() })
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
        .returning();
      return o ? mapOrder(o) : null;
    });
  }

  public async createReceipt(
    input: CreateReceiptPersistenceInput,
  ): Promise<{ created: boolean; receipt: PaymentReceiptRecord; storageKey: string; mimeType: string }> {
    return withTenantTx(this.db, input.tenantId, async (tx) => {
      if (input.externalMessageId) {
        const [existing] = await tx
          .select()
          .from(paymentReceipts)
          .where(
            and(
              eq(paymentReceipts.tenantId, input.tenantId),
              eq(paymentReceipts.externalMessageId, input.externalMessageId),
            ),
          )
          .limit(1);
        if (existing) {
          return {
            created: false,
            receipt: mapReceipt(existing),
            storageKey: existing.storageKey,
            mimeType: existing.mimeType,
          };
        }
      }

      const [row] = await tx
        .insert(paymentReceipts)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          orderId: input.orderId,
          sourceChannel: input.sourceChannel,
          externalMessageId: input.externalMessageId,
          storageKey: input.storageKey,
          mimeType: input.mimeType,
          fileSizeBytes: input.fileSizeBytes,
          sha256Hash: input.sha256Hash,
          perceptualHash: input.perceptualHash,
          ocrStatus: input.ocrStatus,
          ocrProvider: input.ocrProvider,
          ocrModel: input.ocrModel,
          ocrRawPayload: input.ocrRawPayload,
          ocrConfidence: input.ocrConfidence,
          extractedAmount:
            input.extractedAmountCents !== null ? formatCentsToDecimal(input.extractedAmountCents) : null,
          extractedCurrency: input.extractedCurrency,
          extractedOccurredAt: input.extractedOccurredAtIso ? new Date(input.extractedOccurredAtIso) : null,
          extractedEntity: input.extractedEntity,
          extractedOpCodeNorm: input.extractedOpCodeNorm,
          extractedSecurityCode: input.extractedSecurityCode,
          extractedSenderNorm: input.extractedSenderNorm,
          extractedRecipientNorm: input.extractedRecipientNorm,
          extractedAccountMask: input.extractedAccountMask,
          anomalySignals: input.anomalySignals,
          status: 'EN_PROCESO',
        })
        .returning();

      if (!row) throw new Error('Failed to create receipt');
      return {
        created: true,
        receipt: mapReceipt(row),
        storageKey: row.storageKey,
        mimeType: row.mimeType,
      };
    });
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
    return withTenantTx(this.db, tenantId, async (tx) => {
      const [recRow] = await tx
        .select()
        .from(paymentReceipts)
        .where(and(eq(paymentReceipts.tenantId, tenantId), eq(paymentReceipts.id, receiptId)))
        .limit(1);
      if (!recRow) return null;

      const [orderRow] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, recRow.orderId)))
        .limit(1);
      if (!orderRow) return null;

      const [evalRow] = await tx
        .select()
        .from(reconciliationEvaluations)
        .where(
          and(
            eq(reconciliationEvaluations.tenantId, tenantId),
            eq(reconciliationEvaluations.receiptId, receiptId),
          ),
        )
        .orderBy(desc(reconciliationEvaluations.createdAt))
        .limit(1);

      let matchedMovement: BankMovementRecord | null = null;
      if (recRow.matchedMovementId) {
        const [mRow] = await tx
          .select()
          .from(bankMovements)
          .where(and(eq(bankMovements.tenantId, tenantId), eq(bankMovements.id, recRow.matchedMovementId)))
          .limit(1);
        if (mRow) matchedMovement = mapMovement(mRow);
      }

      let duplicateOriginal: { receipt: PaymentReceiptRecord; orderCode: string } | null = null;
      if (recRow.duplicateOfReceiptId) {
        const [origRec] = await tx
          .select()
          .from(paymentReceipts)
          .where(and(eq(paymentReceipts.tenantId, tenantId), eq(paymentReceipts.id, recRow.duplicateOfReceiptId)))
          .limit(1);
        if (origRec) {
          const [origOrder] = await tx
            .select()
            .from(orders)
            .where(and(eq(orders.tenantId, tenantId), eq(orders.id, origRec.orderId)))
            .limit(1);
          duplicateOriginal = {
            receipt: mapReceipt(origRec),
            orderCode: origOrder?.orderCode ?? origRec.orderId,
          };
        }
      }

      const availRows = await tx
        .select()
        .from(bankMovements)
        .where(and(eq(bankMovements.tenantId, tenantId), eq(bankMovements.status, 'DISPONIBLE')))
        .orderBy(desc(bankMovements.occurredAt))
        .limit(20);

      return {
        receipt: mapReceipt(recRow),
        storageKey: recRow.storageKey,
        mimeType: recRow.mimeType,
        order: mapOrder(orderRow),
        latestEvaluation: evalRow
          ? {
              id: evalRow.id,
              tenantId: evalRow.tenantId,
              receiptId: evalRow.receiptId,
              triggerType: evalRow.triggerType as EvaluationTriggerType,
              rulesVersion: evalRow.rulesVersion,
              resultingStatus: evalRow.resultingStatus as EstadoPago,
              alerts: (evalRow.alerts as EvaluationAlert[]) ?? [],
              candidateMovementIds: evalRow.candidateMovementIds,
              ruleTrace: (evalRow.ruleTrace as RuleTraceStep[]) ?? [],
              durationMs: evalRow.durationMs,
              createdAtIso: evalRow.createdAt.toISOString(),
            }
          : null,
        matchedMovement,
        duplicateOriginal,
        availableCandidateMovements: availRows.map(mapMovement),
      };
    });
  }

  public async getReceiptStorageMeta(
    tenantId: string,
    receiptId: string,
  ): Promise<{ storageKey: string; mimeType: string } | null> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const [row] = await tx
        .select({ storageKey: paymentReceipts.storageKey, mimeType: paymentReceipts.mimeType })
        .from(paymentReceipts)
        .where(and(eq(paymentReceipts.tenantId, tenantId), eq(paymentReceipts.id, receiptId)))
        .limit(1);
      return row ?? null;
    });
  }

  public async listMovements(
    tenantId: string,
    filters?: { status?: string; entityCode?: string; search?: string },
  ): Promise<BankMovementRecord[]> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const rows = await tx
        .select()
        .from(bankMovements)
        .where(eq(bankMovements.tenantId, tenantId))
        .orderBy(desc(bankMovements.occurredAt))
        .limit(500);
      const searchLower = filters?.search?.trim().toLowerCase() ?? '';
      return rows.map(mapMovement).filter((m) => {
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
    });
  }

  public async insertMovementIdempotent(
    input: CreateMovementPersistenceInput,
  ): Promise<{ inserted: boolean; movement: BankMovementRecord | null }> {
    return withTenantTx(this.db, input.tenantId, async (tx) => {
      const rows = await tx
        .insert(bankMovements)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          sourceType: input.sourceType,
          inboundEmailId: input.inboundEmailId ?? null,
          statementImportId: input.statementImportId ?? null,
          receivingAccountId: input.receivingAccountId ?? null,
          dedupFingerprint: input.dedupFingerprint,
          entityCode: input.entityCode,
          operationCodeNorm: input.operationCodeNorm,
          securityCode: input.securityCode,
          amount: formatCentsToDecimal(input.amountCents),
          currency: input.currency,
          occurredAt: new Date(input.occurredAtIso),
          senderNameRaw: input.senderNameRaw,
          senderNameNorm: input.senderNameNorm,
          status: input.status,
          rawMetadata: input.rawMetadata ?? {},
        })
        .onConflictDoNothing()
        .returning();

      const insertedRow = rows[0];
      return { inserted: Boolean(insertedRow), movement: insertedRow ? mapMovement(insertedRow) : null };
    });
  }

  public async listMovementFingerprints(tenantId: string): Promise<Set<string>> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const rows = await tx
        .select({ fp: bankMovements.dedupFingerprint })
        .from(bankMovements)
        .where(eq(bankMovements.tenantId, tenantId));
      return new Set(rows.map((r) => r.fp));
    });
  }

  public async updateMovementStatus(
    tenantId: string,
    movementId: string,
    nextStatus: EstadoMovimiento,
  ): Promise<BankMovementRecord | null> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const [row] = await tx
        .update(bankMovements)
        .set({ status: nextStatus, updatedAt: new Date() })
        .where(and(eq(bankMovements.tenantId, tenantId), eq(bankMovements.id, movementId)))
        .returning();
      return row ? mapMovement(row) : null;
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
    return withTenantTx(this.db, tenantId, async (tx) => {
      const [mov] = await tx
        .select()
        .from(bankMovements)
        .where(and(eq(bankMovements.tenantId, tenantId), eq(bankMovements.id, movementId)))
        .for('update')
        .limit(1);
      if (!mov || mov.status !== 'DISPONIBLE') return null;

      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`order-seq:${tenantId}`}))`);
      const countRes = await tx.execute(
        sql`SELECT COUNT(*)::int AS cnt FROM orders WHERE tenant_id = ${tenantId}::uuid`,
      );
      const nextNum = Number((countRes.rows[0] as { cnt?: number } | undefined)?.cnt ?? 0) + 1;
      const orderCode = `PED-${String(nextNum).padStart(4, '0')}`;

      const [orderRow] = await tx
        .insert(orders)
        .values({
          tenantId,
          orderCode,
          customerName: input.customerName,
          channel: input.channel,
          expectedAmount: mov.amount,
          verifiedAmount: mov.amount,
          currency: mov.currency,
          status: 'PAGADO',
          notes: input.notes,
          createdBy: input.actorUserId,
        })
        .returning();

      const [updatedMov] = await tx
        .update(bankMovements)
        .set({ status: 'CONCILIADO_MANUAL', updatedAt: new Date() })
        .where(and(eq(bankMovements.tenantId, tenantId), eq(bankMovements.id, movementId)))
        .returning();

      if (!orderRow || !updatedMov) return null;
      return { order: mapOrder(orderRow), movement: mapMovement(updatedMov) };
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
    return withTenantTx(this.db, input.tenantId, async (tx) => {
      const rows = await tx
        .insert(inboundEmails)
        .values({
          tenantId: input.tenantId,
          provider: input.provider,
          providerMessageId: input.providerMessageId,
          rfcMessageId: input.rfcMessageId,
          fromAddress: input.fromAddress,
          originalSender: input.originalSender,
          toAddress: input.toAddress,
          subject: input.subject,
          authVerdict: input.authVerdict,
          parseStatus: input.parseStatus,
          parserVersion: input.parserVersion,
          forwardingVerificationData: input.forwardingVerificationData,
          parseError: input.parseError,
        })
        .onConflictDoNothing()
        .returning({ id: inboundEmails.id });

      if (rows[0]) return { inserted: true, id: rows[0].id };
      const [existing] = await tx
        .select({ id: inboundEmails.id })
        .from(inboundEmails)
        .where(eq(inboundEmails.providerMessageId, input.providerMessageId))
        .limit(1);
      return { inserted: false, id: existing?.id ?? randomUUID() };
    });
  }

  public async getInboundEmailStatus(tenantId: string): Promise<InboundEmailStatusInfo> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const rows = await tx
        .select()
        .from(inboundEmails)
        .where(eq(inboundEmails.tenantId, tenantId))
        .orderBy(desc(inboundEmails.receivedAt))
        .limit(200);

      const latestFwd = rows.find((r) => r.parseStatus === 'FORWARDING_VERIFICATION');
      const fwdData = (latestFwd?.forwardingVerificationData as Record<string, unknown> | null) ?? null;

      return {
        lastEmailAtIso: rows[0]?.receivedAt.toISOString() ?? null,
        totalParsedEmails: rows.filter((r) => r.parseStatus === 'PARSED').length,
        quarantinedEmails: rows.filter((r) => r.parseStatus === 'QUARANTINED').length,
        forwardingVerification:
          latestFwd && fwdData
            ? {
                provider: String(fwdData.provider ?? 'GMAIL'),
                confirmationCode: (fwdData.confirmationCode as string | null) ?? null,
                confirmationUrl: (fwdData.confirmationUrl as string | null) ?? null,
                receivedAtIso: latestFwd.receivedAt.toISOString(),
              }
            : null,
      };
    });
  }

  public async recordStatementImport(input: {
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
  }): Promise<string> {
    return withTenantTx(this.db, input.tenantId, async (tx) => {
      const [row] = await tx
        .insert(statementImports)
        .values({
          tenantId: input.tenantId,
          receivingAccountId: input.receivingAccountId,
          fileName: input.fileName,
          fileSha256: input.fileSha256,
          bankPreset: input.bankPreset,
          totalRows: input.totalRows,
          insertedCredits: input.insertedCredits,
          ignoredDebits: input.ignoredDebits,
          skippedDuplicates: input.skippedDuplicates,
          errorRows: input.errorRows,
          importedBy: input.importedBy,
        })
        .returning({ id: statementImports.id });
      return row?.id ?? randomUUID();
    });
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
    return withTenantTx(this.db, tenantId, async (tx) => {
      const fromDate = new Date(fromIso);
      const toDate = new Date(toIso);
      const oRows = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.tenantId, tenantId), gte(orders.createdAt, fromDate), lte(orders.createdAt, toDate)));
      const rRows = await tx
        .select()
        .from(paymentReceipts)
        .where(
          and(
            eq(paymentReceipts.tenantId, tenantId),
            gte(paymentReceipts.createdAt, fromDate),
            lte(paymentReceipts.createdAt, toDate),
          ),
        );
      const mRows = await tx
        .select()
        .from(bankMovements)
        .where(
          and(
            eq(bankMovements.tenantId, tenantId),
            gte(bankMovements.occurredAt, fromDate),
            lte(bankMovements.occurredAt, toDate),
          ),
        );
      return {
        orders: oRows.map(mapOrder),
        receipts: rRows.map(mapReceipt),
        movements: mRows.map(mapMovement),
      };
    });
  }

  public async listNotifications(tenantId: string): Promise<NotificationRecord[]> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const rows = await tx
        .select()
        .from(notifications)
        .where(eq(notifications.tenantId, tenantId))
        .orderBy(desc(notifications.createdAt))
        .limit(50);
      return rows.map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        userId: r.userId,
        type: r.type,
        severity: r.severity as NotificationRecord['severity'],
        title: r.title,
        body: r.body,
        entityType: (r.entityType ?? 'PAYMENT_RECEIPT') as NotificationRecord['entityType'],
        entityId: r.entityId ?? '',
        readAtIso: r.readAt ? r.readAt.toISOString() : null,
        createdAtIso: r.createdAt.toISOString(),
      }));
    });
  }

  public async markNotificationRead(tenantId: string, notificationId: string): Promise<boolean> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const rows = await tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(and(eq(notifications.tenantId, tenantId), eq(notifications.id, notificationId)))
        .returning({ id: notifications.id });
      return rows.length > 0;
    });
  }

  public async listAuditLogs(tenantId: string, limit = 100): Promise<AuditLogEntry[]> {
    return withTenantTx(this.db, tenantId, async (tx) => {
      const rows = await tx
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.tenantId, tenantId))
        .orderBy(desc(auditLogs.createdAt))
        .limit(limit);
      return rows.map((r) => ({
        id: String(r.id),
        tenantId: r.tenantId,
        actorUserId: r.actorUserId,
        actorRole: r.actorRole as AuditLogEntry['actorRole'],
        action: r.action,
        entityType: r.entityType as AuditLogEntry['entityType'],
        entityId: r.entityId ?? '',
        previousState: (r.previousState as Record<string, unknown> | null) ?? null,
        newState: (r.newState as Record<string, unknown> | null) ?? null,
        reasonCode: r.reasonCode,
        note: r.note,
        correlationId: r.correlationId,
        createdAtIso: r.createdAt.toISOString(),
      }));
    });
  }

  public async appendAuditLog(entry: Omit<AuditLogEntry, 'id' | 'createdAtIso'>): Promise<void> {
    await withTenantTx(this.db, entry.tenantId, async (tx) => {
      await tx.insert(auditLogs).values({
        tenantId: entry.tenantId,
        actorUserId: entry.actorUserId,
        actorRole: entry.actorRole,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId || null,
        previousState: entry.previousState,
        newState: entry.newState,
        reasonCode: entry.reasonCode,
        note: entry.note,
        correlationId: entry.correlationId,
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
    return withAuthLookupTx(this.db, async (tx) => {
      const [inserted] = await tx
        .insert(pilotLeads)
        .values({
          businessName: input.businessName,
          contactName: input.contactName,
          contactChannel: input.contactChannel,
          contactHandle: input.contactHandle,
          dailyOrdersBand: input.dailyOrdersBand,
          paymentMethods: input.paymentMethods,
          painNote: input.painNote,
          sourceUtm: input.sourceUtm,
          status: 'NEW',
        })
        .returning();

      if (!inserted) {
        throw new Error('Failed to persist pilot lead');
      }

      return {
        id: inserted.id,
        businessName: inserted.businessName,
        contactName: inserted.contactName,
        contactChannel: inserted.contactChannel as PilotLeadRecord['contactChannel'],
        contactHandle: inserted.contactHandle,
        dailyOrdersBand: inserted.dailyOrdersBand as PilotLeadRecord['dailyOrdersBand'],
        paymentMethods: inserted.paymentMethods,
        painNote: inserted.painNote,
        sourceUtm: inserted.sourceUtm,
        status: inserted.status as PilotLeadRecord['status'],
        createdAtIso: inserted.createdAt.toISOString(),
      };
    });
  }
}
