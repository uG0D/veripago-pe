import { and, asc, desc, eq, gte, lte, sql } from 'drizzle-orm';
import {
  DEFAULT_TENANT_RECONCILIATION_CONFIG,
  formatCentsToDecimal,
  parseNormalizedMoney,
  type AuditLogEntry,
  type BankMovementRecord,
  type CurrencyCode,
  type EntityCode,
  type EstadoMovimiento,
  type EstadoPago,
  type EstadoPedido,
  type ManualOcrCorrectionEntry,
  type NotificationRecord,
  type OcrFieldConfidence,
  type OcrStatus,
  type OrderRecord,
  type PaymentReceiptRecord,
  type ReceivingAccountRecord,
  type ReconciliationEvaluationRecord,
  type ReconciliationStore,
  type ReconciliationTx,
  type VerificationMethod,
  type AnomalySignal,
  type EvaluationAlert,
  type RuleTraceStep,
  type EvaluationTriggerType,
  type DispatchPolicy,
} from '@conciliador/core';
import { withTenantTx, type Database } from './client.js';
import {
  auditLogs,
  bankMovements,
  notifications,
  orders,
  paymentReceipts,
  receivingAccounts,
  reconciliationEvaluations,
  tenants,
} from './schema.js';

function numericToCents(val: string | null | undefined): number {
  if (!val) return 0;
  return parseNormalizedMoney(val)?.amountCents ?? 0;
}

function mapOrderRow(row: typeof orders.$inferSelect): OrderRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    orderCode: row.orderCode,
    customerName: row.customerName,
    channel: row.channel as OrderRecord['channel'],
    chatReference: row.chatReference,
    expectedAmountCents: numericToCents(row.expectedAmount),
    verifiedAmountCents: numericToCents(row.verifiedAmount),
    currency: row.currency.trim() as CurrencyCode,
    status: row.status as EstadoPedido,
    dispatchedWithoutFullPayment: row.dispatchedWithoutFullPayment,
    dispatchedAtIso: row.dispatchedAt ? row.dispatchedAt.toISOString() : null,
    dispatchedBy: row.dispatchedBy,
    createdAtIso: row.createdAt.toISOString(),
    updatedAtIso: row.updatedAt.toISOString(),
  };
}

function mapMovementRow(row: typeof bankMovements.$inferSelect): BankMovementRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    sourceType: row.sourceType as BankMovementRecord['sourceType'],
    entityCode: row.entityCode as EntityCode,
    operationCodeNorm: row.operationCodeNorm,
    securityCode: row.securityCode,
    amountCents: numericToCents(row.amount),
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

function mapReceiptRow(row: typeof paymentReceipts.$inferSelect): PaymentReceiptRecord {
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
    extractedAmountCents: row.extractedAmount ? numericToCents(row.extractedAmount) : null,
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
 * Repositorio PostgreSQL 16 de producción implementando:
 * - Aislamiento estricto por Row-Level Security (`withTenantTx` + `SET LOCAL app.current_tenant_id`)
 * - Bloqueo pesimista a nivel de tenant (`pg_advisory_xact_lock`) y fila (`FOR UPDATE`) contra doble gasto (RF-405)
 * - Consulta nativa SQL `bit_count(perceptual_hash # $1::bit(64)) <= $2` para duplicados perceptuales
 */
export class PostgresReconciliationStore implements ReconciliationStore {
  constructor(private readonly db: Database) {}

  public async withTenantLock<T>(tenantId: string, fn: (tx: ReconciliationTx) => Promise<T>): Promise<T> {
    return withTenantTx(this.db, tenantId, async (pgTx) => {
      // Lock consultivo transaccional por tenant para serializar conciliaciones concurrentes limpiamente
      await pgTx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}))`);

      const repo: ReconciliationTx = {
        async getTenantConfig() {
          const [tenant] = await pgTx
            .select()
            .from(tenants)
            .where(eq(tenants.id, tenantId))
            .limit(1);
          if (!tenant) throw new Error(`Tenant not found: ${tenantId}`);
          return {
            baseCurrency: tenant.baseCurrency.trim() as CurrencyCode,
            config: {
              ...DEFAULT_TENANT_RECONCILIATION_CONFIG,
              ...tenant.reconciliationConfig,
              dispatchPolicy: tenant.dispatchPolicy as DispatchPolicy,
            },
          };
        },

        async listReceivingAccounts(): Promise<ReceivingAccountRecord[]> {
          const rows = await pgTx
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
        },

        async getOrderById(orderId: string) {
          const [row] = await pgTx
            .select()
            .from(orders)
            .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
            .limit(1);
          return row ? mapOrderRow(row) : null;
        },

        async updateOrder(order: OrderRecord) {
          await pgTx
            .update(orders)
            .set({
              verifiedAmount: formatCentsToDecimal(order.verifiedAmountCents),
              status: order.status,
              dispatchedWithoutFullPayment: order.dispatchedWithoutFullPayment,
              dispatchedAt: order.dispatchedAtIso ? new Date(order.dispatchedAtIso) : null,
              dispatchedBy: order.dispatchedBy,
              updatedAt: new Date(order.updatedAtIso),
            })
            .where(and(eq(orders.tenantId, tenantId), eq(orders.id, order.id)));
        },

        async listOrdersInPeriod(fromIso: string, toIso: string) {
          const rows = await pgTx
            .select()
            .from(orders)
            .where(
              and(
                eq(orders.tenantId, tenantId),
                gte(orders.createdAt, new Date(fromIso)),
                lte(orders.createdAt, new Date(toIso)),
              ),
            );
          return rows.map(mapOrderRow);
        },

        async getReceiptById(receiptId: string) {
          const [row] = await pgTx
            .select()
            .from(paymentReceipts)
            .where(and(eq(paymentReceipts.tenantId, tenantId), eq(paymentReceipts.id, receiptId)))
            .limit(1);
          return row ? mapReceiptRow(row) : null;
        },

        async listReceiptsByOrder(orderId: string) {
          const rows = await pgTx
            .select()
            .from(paymentReceipts)
            .where(and(eq(paymentReceipts.tenantId, tenantId), eq(paymentReceipts.orderId, orderId)));
          return rows.map(mapReceiptRow);
        },

        async listPriorReceiptsForTenant() {
          const rows = await pgTx
            .select()
            .from(paymentReceipts)
            .where(eq(paymentReceipts.tenantId, tenantId))
            .orderBy(desc(paymentReceipts.createdAt))
            .limit(2000);
          return rows.map(mapReceiptRow);
        },

        async listPendingReceiptsFifo() {
          const rows = await pgTx
            .select()
            .from(paymentReceipts)
            .where(
              and(
                eq(paymentReceipts.tenantId, tenantId),
                eq(paymentReceipts.status, 'PENDIENTE_ACREDITACION'),
              ),
            )
            .orderBy(asc(paymentReceipts.createdAt));
          return rows.map(mapReceiptRow);
        },

        async listExpiredPendingReceipts(nowIso: string) {
          const rows = await pgTx
            .select()
            .from(paymentReceipts)
            .where(
              and(
                eq(paymentReceipts.tenantId, tenantId),
                eq(paymentReceipts.status, 'PENDIENTE_ACREDITACION'),
                lte(paymentReceipts.expiresAt, new Date(nowIso)),
              ),
            )
            .orderBy(asc(paymentReceipts.expiresAt));
          return rows.map(mapReceiptRow);
        },

        async listReceiptsInPeriod(fromIso: string, toIso: string) {
          const rows = await pgTx
            .select()
            .from(paymentReceipts)
            .where(
              and(
                eq(paymentReceipts.tenantId, tenantId),
                gte(paymentReceipts.createdAt, new Date(fromIso)),
                lte(paymentReceipts.createdAt, new Date(toIso)),
              ),
            );
          return rows.map(mapReceiptRow);
        },

        async updateReceipt(receipt: PaymentReceiptRecord) {
          await pgTx
            .update(paymentReceipts)
            .set({
              ocrStatus: receipt.ocrStatus,
              extractedAmount:
                receipt.extractedAmountCents !== null
                  ? formatCentsToDecimal(receipt.extractedAmountCents)
                  : null,
              extractedCurrency: receipt.extractedCurrency,
              extractedOccurredAt: receipt.extractedOccurredAtIso
                ? new Date(receipt.extractedOccurredAtIso)
                : null,
              extractedEntity: receipt.extractedEntity,
              extractedOpCodeNorm: receipt.extractedOpCodeNorm,
              extractedSecurityCode: receipt.extractedSecurityCode,
              extractedSenderNorm: receipt.extractedSenderNorm,
              extractedRecipientNorm: receipt.extractedRecipientNorm,
              extractedAccountMask: receipt.extractedAccountMask,
              manualCorrections: receipt.manualCorrections,
              status: receipt.status,
              verificationMethod: receipt.verificationMethod,
              matchedMovementId: receipt.matchedMovementId,
              duplicateOfReceiptId: receipt.duplicateOfReceiptId,
              expiresAt: receipt.expiresAtIso ? new Date(receipt.expiresAtIso) : null,
              resolvedBy: receipt.resolvedBy,
              resolvedAt: receipt.resolvedAtIso ? new Date(receipt.resolvedAtIso) : null,
              resolutionReason: receipt.resolutionReason,
              resolutionNote: receipt.resolutionNote,
              updatedAt: new Date(receipt.updatedAtIso),
            })
            .where(and(eq(paymentReceipts.tenantId, tenantId), eq(paymentReceipts.id, receipt.id)));
        },

        async getMovementByIdForUpdate(movementId: string) {
          const [row] = await pgTx
            .select()
            .from(bankMovements)
            .where(and(eq(bankMovements.tenantId, tenantId), eq(bankMovements.id, movementId)))
            .for('update')
            .limit(1);
          return row ? mapMovementRow(row) : null;
        },

        async listMovementsForTenantForUpdate() {
          const rows = await pgTx
            .select()
            .from(bankMovements)
            .where(eq(bankMovements.tenantId, tenantId))
            .for('update');
          return rows.map(mapMovementRow);
        },

        async listMovementsInPeriod(fromIso: string, toIso: string) {
          const rows = await pgTx
            .select()
            .from(bankMovements)
            .where(
              and(
                eq(bankMovements.tenantId, tenantId),
                gte(bankMovements.occurredAt, new Date(fromIso)),
                lte(bankMovements.occurredAt, new Date(toIso)),
              ),
            );
          return rows.map(mapMovementRow);
        },

        async updateMovement(movement: BankMovementRecord) {
          await pgTx
            .update(bankMovements)
            .set({
              status: movement.status,
              updatedAt: new Date(),
            })
            .where(and(eq(bankMovements.tenantId, tenantId), eq(bankMovements.id, movement.id)));
        },

        async getLatestEvaluationForReceipt(receiptId: string) {
          const [row] = await pgTx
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
          if (!row) return null;
          return {
            id: row.id,
            tenantId: row.tenantId,
            receiptId: row.receiptId,
            triggerType: row.triggerType as EvaluationTriggerType,
            rulesVersion: row.rulesVersion,
            resultingStatus: row.resultingStatus as EstadoPago,
            alerts: (row.alerts as EvaluationAlert[]) ?? [],
            candidateMovementIds: row.candidateMovementIds,
            ruleTrace: (row.ruleTrace as RuleTraceStep[]) ?? [],
            durationMs: row.durationMs,
            createdAtIso: row.createdAt.toISOString(),
          };
        },

        async insertEvaluation(evaluation: ReconciliationEvaluationRecord) {
          await pgTx.insert(reconciliationEvaluations).values({
            id: evaluation.id,
            tenantId: evaluation.tenantId,
            receiptId: evaluation.receiptId,
            triggerType: evaluation.triggerType,
            rulesVersion: evaluation.rulesVersion,
            resultingStatus: evaluation.resultingStatus,
            alerts: evaluation.alerts,
            candidateMovementIds: evaluation.candidateMovementIds,
            ruleTrace: evaluation.ruleTrace,
            durationMs: evaluation.durationMs,
            createdAt: new Date(evaluation.createdAtIso),
          });
        },

        async insertAuditLog(entry: AuditLogEntry) {
          await pgTx.insert(auditLogs).values({
            tenantId: entry.tenantId,
            actorUserId: entry.actorUserId,
            actorRole: entry.actorRole,
            action: entry.action,
            entityType: entry.entityType,
            entityId: entry.entityId,
            previousState: entry.previousState,
            newState: entry.newState,
            reasonCode: entry.reasonCode,
            note: entry.note,
            correlationId: entry.correlationId,
            createdAt: new Date(entry.createdAtIso),
          });
        },

        async insertNotification(notification: NotificationRecord) {
          await pgTx.insert(notifications).values({
            id: notification.id,
            tenantId: notification.tenantId,
            userId: notification.userId,
            type: notification.type,
            severity: notification.severity,
            title: notification.title,
            body: notification.body,
            entityType: notification.entityType,
            entityId: notification.entityId,
            readAt: notification.readAtIso ? new Date(notification.readAtIso) : null,
            createdAt: new Date(notification.createdAtIso),
          });
        },
      };

      return fn(repo);
    });
  }

  /**
   * Consulta auxiliar nativa en PostgreSQL 16 usando `bit_count(perceptual_hash # $1::bit(64))`
   * para encontrar comprobantes perceptualmente similares dentro de un comercio (RN-04).
   */
  public async findSimilarPerceptualHashes(
    tenantId: string,
    perceptualHash64: string,
    maxHammingDistance: number,
    excludeReceiptId?: string,
  ): Promise<Array<{ id: string; orderId: string; hammingDistance: number }>> {
    return withTenantTx(this.db, tenantId, async (pgTx) => {
      const result = await pgTx.execute(sql`
        SELECT id, order_id, bit_count(perceptual_hash # ${perceptualHash64}::bit(64))::int AS hamming_distance
        FROM payment_receipts
        WHERE tenant_id = ${tenantId}::uuid
          AND perceptual_hash IS NOT NULL
          AND ocr_status <> 'NO_ES_COMPROBANTE'
          ${excludeReceiptId ? sql`AND id <> ${excludeReceiptId}::uuid` : sql``}
          AND bit_count(perceptual_hash # ${perceptualHash64}::bit(64)) <= ${maxHammingDistance}
        ORDER BY hamming_distance ASC
        LIMIT 5
      `);

      return (result.rows as Array<{ id: string; order_id: string; hamming_distance: number }>).map(
        (r) => ({
          id: r.id,
          orderId: r.order_id,
          hammingDistance: Number(r.hamming_distance),
        }),
      );
    });
  }
}
