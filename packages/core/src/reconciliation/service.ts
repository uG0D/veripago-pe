import { randomUUID } from 'node:crypto';
import type { AlertCode, EntityCode } from '../schemas/domain.js';
import { formatCentsToDecimal } from '../normalizers/money.js';
import { evaluateReconciliationRules } from './engine.js';
import {
  assertMovementTransition,
  assertPaymentTransition,
  evaluateDispatchGuard,
  recalculateOrderFinancialState,
  validateHitlResolutionPermission,
} from './state-machine.js';
import {
  HitlResolveCommandSchema,
  type ActorContext,
  type BankMovementRecord,
  type CashCloseEntityBreakdown,
  type CashCloseSummary,
  type EvaluationTriggerType,
  type HitlResolveCommand,
  type OcrCorrectionPatch,
  type OrderRecord,
  type PaymentReceiptRecord,
  type ReconciliationDecision,
  type ReconciliationEvaluationRecord,
} from './types.js';
import type { ReconciliationStore, ReconciliationTx } from './store.js';

export interface EvaluateReceiptOutcome {
  receipt: PaymentReceiptRecord;
  order: OrderRecord;
  decision: ReconciliationDecision;
  evaluation: ReconciliationEvaluationRecord;
}

export interface DeferredBatchOutcome {
  evaluatedCount: number;
  verifiedCount: number;
  suspiciousCount: number;
  stillPendingCount: number;
  verifiedReceiptIds: string[];
}

export class DomainOperationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus = 400,
  ) {
    super(message);
    this.name = 'DomainOperationError';
  }
}

const FRAUD_REJECTION_REASONS = new Set([
  'COMPROBANTE_EDITADO',
  'COMPROBANTE_REUTILIZADO',
  'SIN_ABONO_EN_BANCO',
]);

/**
 * Orquestador transaccional del Motor de Conciliación, HITL, Conciliación Diferida,
 * Expiración, Despacho Seguro y Cierre de Caja (Módulos 4 y 5).
 */
export class ReconciliationService {
  constructor(private readonly store: ReconciliationStore) {}

  /**
   * Evalúa un comprobante de forma atómica bajo bloqueo por tenant (anti-doble gasto RF-405).
   */
  public async evaluateReceipt(
    tenantId: string,
    receiptId: string,
    triggerType: EvaluationTriggerType,
    options?: { now?: Date; correlationId?: string },
  ): Promise<EvaluateReceiptOutcome> {
    const now = options?.now ?? new Date();
    const correlationId = options?.correlationId ?? randomUUID();

    return this.store.withTenantLock(tenantId, async (tx) => {
      return this.evaluateReceiptInsideTx(tx, tenantId, receiptId, triggerType, now, correlationId);
    });
  }

  /**
   * Corrida de conciliación diferida FIFO tras llegada de nuevos abonos reales (RF-307 / RN-09).
   */
  public async reconcileDeferredForTenant(
    tenantId: string,
    options?: { now?: Date; correlationId?: string },
  ): Promise<DeferredBatchOutcome> {
    const now = options?.now ?? new Date();
    const correlationId = options?.correlationId ?? randomUUID();

    return this.store.withTenantLock(tenantId, async (tx) => {
      const pendingReceipts = await tx.listPendingReceiptsFifo();
      const outcome: DeferredBatchOutcome = {
        evaluatedCount: 0,
        verifiedCount: 0,
        suspiciousCount: 0,
        stillPendingCount: 0,
        verifiedReceiptIds: [],
      };

      for (const pending of pendingReceipts) {
        const res = await this.evaluateReceiptInsideTx(
          tx,
          tenantId,
          pending.id,
          'DEFERRED_MOVEMENT',
          now,
          correlationId,
        );
        outcome.evaluatedCount++;
        if (res.receipt.status === 'VERIFICADO') {
          outcome.verifiedCount++;
          outcome.verifiedReceiptIds.push(res.receipt.id);
        } else if (res.receipt.status === 'SOSPECHOSO' || res.receipt.status === 'DUPLICADO') {
          outcome.suspiciousCount++;
        } else if (res.receipt.status === 'PENDIENTE_ACREDITACION') {
          outcome.stillPendingCount++;
        }
      }

      return outcome;
    });
  }

  /**
   * Job programado de expiración de pagos PENDIENTE_ACREDITACION vencidos (RF-406 / RN-09).
   */
  public async expirePendingReceipts(
    tenantId: string,
    options?: { now?: Date; correlationId?: string },
  ): Promise<{ expiredCount: number; expiredReceiptIds: string[] }> {
    const now = options?.now ?? new Date();
    const correlationId = options?.correlationId ?? randomUUID();

    return this.store.withTenantLock(tenantId, async (tx) => {
      const expired = await tx.listExpiredPendingReceipts(now.toISOString());
      const expiredReceiptIds: string[] = [];

      for (const receipt of expired) {
        const res = await this.evaluateReceiptInsideTx(
          tx,
          tenantId,
          receipt.id,
          'EXPIRATION_JOB',
          now,
          correlationId,
        );
        if (res.receipt.status === 'SOSPECHOSO') {
          expiredReceiptIds.push(res.receipt.id);
        }
      }

      return { expiredCount: expiredReceiptIds.length, expiredReceiptIds };
    });
  }

  /**
   * Resolución manual Human-in-the-Loop (HITL) con RBAC estricto y auditoría inmutable (RF-504 / RN-11 / RN-12).
   */
  public async resolveReceiptHitl(
    tenantId: string,
    receiptId: string,
    actor: ActorContext,
    rawCommand: HitlResolveCommand,
    now: Date = new Date(),
  ): Promise<{ receipt: PaymentReceiptRecord; order: OrderRecord }> {
    const command = HitlResolveCommandSchema.parse(rawCommand);
    const correlationId = actor.correlationId ?? randomUUID();

    return this.store.withTenantLock(tenantId, async (tx) => {
      const { config } = await tx.getTenantConfig();
      const receipt = await tx.getReceiptById(receiptId);
      if (!receipt) {
        throw new DomainOperationError('RECEIPT_NOT_FOUND', 'Comprobante no encontrado.', 404);
      }

      const order = await tx.getOrderById(receipt.orderId);
      if (!order) {
        throw new DomainOperationError('ORDER_NOT_FOUND', 'Pedido asociado no encontrado.', 404);
      }

      const latestEval = await tx.getLatestEvaluationForReceipt(receiptId);
      const activeAlerts: AlertCode[] = latestEval ? latestEval.alerts.map((a) => a.code) : [];

      const perm = validateHitlResolutionPermission(actor, receipt, activeAlerts, command, config);
      if (!perm.allowed) {
        throw new DomainOperationError(perm.code ?? 'FORBIDDEN', perm.reason ?? 'Acción no autorizada.', 403);
      }

      const prevReceiptStatus = receipt.status;
      const prevMatchedMovementId = receipt.matchedMovementId;
      const nowIso = now.toISOString();

      if (command.action === 'APPROVE_LINK') {
        assertPaymentTransition(receipt.status, 'VERIFICADO');
        const movement = await tx.getMovementByIdForUpdate(command.movementId);
        if (!movement) {
          throw new DomainOperationError('MOVEMENT_NOT_FOUND', 'Movimiento bancario no encontrado.', 404);
        }
        if (movement.status !== 'DISPONIBLE') {
          throw new DomainOperationError(
            'MOVEMENT_NOT_AVAILABLE',
            `El movimiento bancario no está DISPONIBLE (estado actual: ${movement.status}).`,
            409,
          );
        }
        assertMovementTransition(movement.status, 'CONCILIADO_MANUAL');
        movement.status = 'CONCILIADO_MANUAL';
        await tx.updateMovement(movement);

        receipt.status = 'VERIFICADO';
        receipt.verificationMethod = 'MANUAL_VINCULADO';
        receipt.matchedMovementId = movement.id;
        receipt.resolvedBy = actor.userId;
        receipt.resolvedAtIso = nowIso;
        receipt.resolutionReason = command.reasonCode;
        receipt.resolutionNote = command.note ?? null;
        receipt.updatedAtIso = nowIso;
        await tx.updateReceipt(receipt);
      } else if (command.action === 'MANUAL_OVERRIDE') {
        assertPaymentTransition(receipt.status, 'VERIFICADO');
        if (command.movementId) {
          const movement = await tx.getMovementByIdForUpdate(command.movementId);
          if (!movement || movement.status !== 'DISPONIBLE') {
            throw new DomainOperationError(
              'MOVEMENT_NOT_AVAILABLE',
              'El movimiento indicado para MANUAL_OVERRIDE no existe o no está DISPONIBLE.',
              409,
            );
          }
          assertMovementTransition(movement.status, 'CONCILIADO_MANUAL');
          movement.status = 'CONCILIADO_MANUAL';
          await tx.updateMovement(movement);
          receipt.matchedMovementId = movement.id;
        } else {
          receipt.matchedMovementId = null;
        }

        receipt.status = 'VERIFICADO';
        receipt.verificationMethod = 'MANUAL_OVERRIDE';
        receipt.resolvedBy = actor.userId;
        receipt.resolvedAtIso = nowIso;
        receipt.resolutionReason = command.reasonCode;
        receipt.resolutionNote = command.note;
        receipt.updatedAtIso = nowIso;
        await tx.updateReceipt(receipt);
      } else if (command.action === 'REJECT') {
        assertPaymentTransition(receipt.status, 'RECHAZADO');
        receipt.status = 'RECHAZADO';
        receipt.verificationMethod = null;
        receipt.matchedMovementId = null;
        receipt.resolvedBy = actor.userId;
        receipt.resolvedAtIso = nowIso;
        receipt.resolutionReason = command.reasonCode;
        receipt.resolutionNote = command.note ?? null;
        receipt.updatedAtIso = nowIso;
        await tx.updateReceipt(receipt);
      } else if (command.action === 'UNLINK') {
        assertPaymentTransition(receipt.status, 'SOSPECHOSO');
        if (receipt.matchedMovementId) {
          const movement = await tx.getMovementByIdForUpdate(receipt.matchedMovementId);
          if (movement && (movement.status === 'CONCILIADO' || movement.status === 'CONCILIADO_MANUAL')) {
            assertMovementTransition(movement.status, 'DISPONIBLE');
            movement.status = 'DISPONIBLE';
            await tx.updateMovement(movement);
          }
        }

        receipt.status = 'SOSPECHOSO';
        receipt.verificationMethod = null;
        receipt.matchedMovementId = null;
        receipt.resolvedBy = actor.userId;
        receipt.resolvedAtIso = nowIso;
        receipt.resolutionReason = command.reasonCode;
        receipt.resolutionNote = command.note;
        receipt.updatedAtIso = nowIso;
        await tx.updateReceipt(receipt);
      }

      const updatedOrder = await this.recalculateAndSaveOrder(tx, order, nowIso);

      await tx.insertAuditLog({
        id: randomUUID(),
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: `RECEIPT_HITL_${command.action}`,
        entityType: 'PAYMENT_RECEIPT',
        entityId: receipt.id,
        previousState: { status: prevReceiptStatus, matchedMovementId: prevMatchedMovementId },
        newState: {
          status: receipt.status,
          verificationMethod: receipt.verificationMethod,
          matchedMovementId: receipt.matchedMovementId,
          orderStatus: updatedOrder.status,
        },
        reasonCode: command.reasonCode,
        note: command.note ?? null,
        correlationId,
        createdAtIso: nowIso,
      });

      return { receipt, order: updatedOrder };
    });
  }

  /**
   * Corrige manualmente campos OCR mal leídos preservando historial y re-evalúa (RF-208 / RF-410).
   */
  public async applyOcrCorrectionAndReevaluate(
    tenantId: string,
    receiptId: string,
    actor: ActorContext,
    patch: OcrCorrectionPatch,
    now: Date = new Date(),
  ): Promise<EvaluateReceiptOutcome> {
    const correlationId = actor.correlationId ?? randomUUID();

    return this.store.withTenantLock(tenantId, async (tx) => {
      const receipt = await tx.getReceiptById(receiptId);
      if (!receipt) {
        throw new DomainOperationError('RECEIPT_NOT_FOUND', 'Comprobante no encontrado.', 404);
      }
      if (receipt.status === 'VERIFICADO' || receipt.status === 'RECHAZADO') {
        throw new DomainOperationError(
          'CANNOT_CORRECT_FINALIZED_RECEIPT',
          `No se pueden corregir campos OCR en un comprobante ${receipt.status}.`,
          409,
        );
      }

      const previousValues: Record<string, unknown> = {};
      const newValues: Record<string, unknown> = {};

      const applyField = <K extends Exclude<keyof OcrCorrectionPatch, 'note'>>(key: K) => {
        const nextVal = patch[key];
        if (nextVal !== undefined) {
          previousValues[key] = receipt[key];
          Object.assign(receipt, { [key]: nextVal });
          newValues[key] = nextVal;
        }
      };

      applyField('extractedAmountCents');
      applyField('extractedCurrency');
      applyField('extractedOccurredAtIso');
      applyField('extractedEntity');
      applyField('extractedOpCodeNorm');
      applyField('extractedSecurityCode');
      applyField('extractedSenderNorm');
      applyField('extractedRecipientNorm');
      applyField('extractedAccountMask');

      if (
        receipt.extractedAmountCents &&
        receipt.extractedAmountCents > 0 &&
        receipt.extractedEntity &&
        receipt.extractedOccurredAtIso
      ) {
        receipt.ocrStatus = 'EXTRAIDO';
      }

      const nowIso = now.toISOString();
      receipt.manualCorrections = [
        ...receipt.manualCorrections,
        {
          correctedAtIso: nowIso,
          actorUserId: actor.userId,
          previousValues,
          newValues,
          note: patch.note,
        },
      ];
      receipt.updatedAtIso = nowIso;
      await tx.updateReceipt(receipt);

      await tx.insertAuditLog({
        id: randomUUID(),
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: 'RECEIPT_OCR_MANUAL_CORRECTION',
        entityType: 'PAYMENT_RECEIPT',
        entityId: receipt.id,
        previousState: previousValues,
        newState: newValues,
        reasonCode: null,
        note: patch.note ?? null,
        correlationId,
        createdAtIso: nowIso,
      });

      return this.evaluateReceiptInsideTx(tx, tenantId, receipt.id, 'OCR_CORRECTION', now, correlationId);
    });
  }

  /**
   * Marca un pedido como DESPACHADO aplicando los guardrails RN-15 y ADR-06 (STRICT vs FLEXIBLE_AUDITED).
   */
  public async dispatchOrder(
    tenantId: string,
    orderId: string,
    actor: ActorContext,
    options?: { overrideReason?: string; now?: Date },
  ): Promise<OrderRecord> {
    const now = options?.now ?? new Date();
    const nowIso = now.toISOString();
    const correlationId = actor.correlationId ?? randomUUID();

    return this.store.withTenantLock(tenantId, async (tx) => {
      const { config } = await tx.getTenantConfig();
      const order = await tx.getOrderById(orderId);
      if (!order) {
        throw new DomainOperationError('ORDER_NOT_FOUND', 'Pedido no encontrado.', 404);
      }
      const receipts = await tx.listReceiptsByOrder(order.id);

      const guard = evaluateDispatchGuard({
        order,
        receipts,
        dispatchPolicy: config.dispatchPolicy,
        explicitOverrideReason: options?.overrideReason,
      });

      if (!guard.allowed) {
        throw new DomainOperationError(guard.code ?? 'DISPATCH_BLOCKED', guard.reason ?? 'Despacho bloqueado.', 409);
      }

      const prevStatus = order.status;
      order.status = 'DESPACHADO';
      order.dispatchedWithoutFullPayment = guard.flaggedWithoutFullPayment;
      order.dispatchedAtIso = nowIso;
      order.dispatchedBy = actor.userId;
      order.updatedAtIso = nowIso;
      await tx.updateOrder(order);

      await tx.insertAuditLog({
        id: randomUUID(),
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: guard.flaggedWithoutFullPayment ? 'ORDER_DISPATCHED_UNPAID_OVERRIDE' : 'ORDER_DISPATCHED',
        entityType: 'ORDER',
        entityId: order.id,
        previousState: { status: prevStatus, verifiedAmountCents: order.verifiedAmountCents },
        newState: {
          status: order.status,
          dispatchedWithoutFullPayment: order.dispatchedWithoutFullPayment,
        },
        reasonCode: guard.flaggedWithoutFullPayment ? 'DESPACHO_AUTORIZADO_EXCEPCION' : null,
        note: options?.overrideReason ?? null,
        correlationId,
        createdAtIso: nowIso,
      });

      return order;
    });
  }

  /**
   * Genera el resumen consolidado del Cierre de Caja Diario con verificación de cuadre bancario
   * y KPI de fraude bloqueado (RF-409 / RF-507 / RN-14).
   */
  public async computeCashCloseSummary(
    tenantId: string,
    period: { fromIso: string; toIso: string },
  ): Promise<CashCloseSummary> {
    return this.store.withTenantLock(tenantId, async (tx) => {
      const { baseCurrency } = await tx.getTenantConfig();
      const [orders, receipts, movements] = await Promise.all([
        tx.listOrdersInPeriod(period.fromIso, period.toIso),
        tx.listReceiptsInPeriod(period.fromIso, period.toIso),
        tx.listMovementsInPeriod(period.fromIso, period.toIso),
      ]);

      const movementById = new Map<string, BankMovementRecord>(movements.map((m) => [m.id, m]));

      let autoVerifiedCents = 0;
      let manualLinkedCents = 0;
      let manualOverrideWithoutMovementCents = 0;
      let pendingAccreditationCents = 0;
      let orphanBankMovementsCents = 0;
      let totalRealBankCreditsCents = 0;
      let blockedFraudCents = 0;
      let blockedFraudCount = 0;

      const byEntityMap = new Map<EntityCode, CashCloseEntityBreakdown>();
      const getEntityBucket = (entityCode: EntityCode): CashCloseEntityBreakdown => {
        let b = byEntityMap.get(entityCode);
        if (!b) {
          b = {
            entityCode,
            verifiedCount: 0,
            verifiedAmount: '0.00',
            verifiedAmountCents: 0,
            orphanCount: 0,
            orphanAmount: '0.00',
            orphanAmountCents: 0,
          };
          byEntityMap.set(entityCode, b);
        }
        return b;
      };

      // 1. Contabilizar movimientos bancarios reales acreditados (excluye CUARENTENA e IGNORADO)
      for (const m of movements) {
        if (m.status === 'CUARENTENA' || m.status === 'IGNORADO') continue;
        if (m.currency !== baseCurrency) continue;

        totalRealBankCreditsCents += m.amountCents;

        if (m.status === 'DISPONIBLE') {
          orphanBankMovementsCents += m.amountCents;
          const bucket = getEntityBucket(m.entityCode);
          bucket.orphanCount++;
          bucket.orphanAmountCents += m.amountCents;
        }
      }

      // 2. Contabilizar comprobantes por estado y método de verificación
      for (const r of receipts) {
        const receiptCurrency = r.extractedCurrency ?? baseCurrency;
        if (receiptCurrency !== baseCurrency) continue;

        if (r.status === 'VERIFICADO') {
          const linkedMovement = r.matchedMovementId ? movementById.get(r.matchedMovementId) : undefined;
          const amountCents = linkedMovement?.amountCents ?? r.extractedAmountCents ?? 0;
          const entity = linkedMovement?.entityCode ?? r.extractedEntity ?? 'OTRO';

          if (r.verificationMethod === 'AUTO_NIVEL_A' || r.verificationMethod === 'AUTO_NIVEL_B') {
            autoVerifiedCents += amountCents;
          } else if (linkedMovement) {
            manualLinkedCents += amountCents;
          } else {
            manualOverrideWithoutMovementCents += amountCents;
          }

          const bucket = getEntityBucket(entity);
          bucket.verifiedCount++;
          bucket.verifiedAmountCents += amountCents;
        } else if (r.status === 'PENDIENTE_ACREDITACION') {
          pendingAccreditationCents += r.extractedAmountCents ?? 0;
        } else if (
          r.status === 'DUPLICADO' ||
          (r.status === 'RECHAZADO' && r.resolutionReason && FRAUD_REJECTION_REASONS.has(r.resolutionReason))
        ) {
          blockedFraudCount++;
          blockedFraudCents += r.extractedAmountCents ?? 0;
        }
      }

      const byEntity = Array.from(byEntityMap.values()).map((b) => ({
        ...b,
        verifiedAmount: formatCentsToDecimal(b.verifiedAmountCents),
        orphanAmount: formatCentsToDecimal(b.orphanAmountCents),
      }));

      const reconciledPlusOrphans = autoVerifiedCents + manualLinkedCents + orphanBankMovementsCents;
      const differenceCents = totalRealBankCreditsCents - reconciledPlusOrphans;
      const dispatchedWithoutFullPaymentCount = orders.filter((o) => o.dispatchedWithoutFullPayment).length;

      return {
        currency: baseCurrency,
        period,
        totals: {
          autoVerifiedAmount: formatCentsToDecimal(autoVerifiedCents),
          autoVerifiedAmountCents: autoVerifiedCents,
          manualLinkedAmount: formatCentsToDecimal(manualLinkedCents),
          manualLinkedAmountCents: manualLinkedCents,
          manualOverrideWithoutMovementAmount: formatCentsToDecimal(manualOverrideWithoutMovementCents),
          manualOverrideWithoutMovementAmountCents: manualOverrideWithoutMovementCents,
          pendingAccreditationAmount: formatCentsToDecimal(pendingAccreditationCents),
          pendingAccreditationAmountCents: pendingAccreditationCents,
          orphanBankMovementsAmount: formatCentsToDecimal(orphanBankMovementsCents),
          orphanBankMovementsAmountCents: orphanBankMovementsCents,
          totalRealBankCreditsAmount: formatCentsToDecimal(totalRealBankCreditsCents),
          totalRealBankCreditsAmountCents: totalRealBankCreditsCents,
          blockedFraudAmount: formatCentsToDecimal(blockedFraudCents),
          blockedFraudAmountCents: blockedFraudCents,
          blockedFraudCount,
          dispatchedWithoutFullPaymentCount,
        },
        reconciliationCheck: {
          formula: 'autoVerified + manualLinked + orphanBankMovements == totalRealBankCredits',
          balanced: differenceCents === 0,
          differenceCents,
        },
        byEntity,
      };
    });
  }

  // ===========================================================================
  // Internals (siempre ejecutados dentro de withTenantLock)
  // ===========================================================================

  private async evaluateReceiptInsideTx(
    tx: ReconciliationTx,
    tenantId: string,
    receiptId: string,
    triggerType: EvaluationTriggerType,
    now: Date,
    correlationId: string,
  ): Promise<EvaluateReceiptOutcome> {
    const startMs = Date.now();
    const { config } = await tx.getTenantConfig();

    const receipt = await tx.getReceiptById(receiptId);
    if (!receipt) {
      throw new DomainOperationError('RECEIPT_NOT_FOUND', 'Comprobante no encontrado.', 404);
    }
    const order = await tx.getOrderById(receipt.orderId);
    if (!order) {
      throw new DomainOperationError('ORDER_NOT_FOUND', 'Pedido no encontrado.', 404);
    }

    const [receivingAccounts, priorReceipts, tenantMovements] = await Promise.all([
      tx.listReceivingAccounts(),
      tx.listPriorReceiptsForTenant(),
      tx.listMovementsForTenantForUpdate(),
    ]);

    const decision = evaluateReconciliationRules({
      receipt,
      order,
      config,
      receivingAccounts,
      priorReceipts,
      tenantMovements,
      now,
    });

    const prevStatus = receipt.status;
    assertPaymentTransition(prevStatus, decision.resultingStatus);

    const nowIso = now.toISOString();

    // Si el motor aprobó el pago, bloquear el MovimientoReal 1:1 dentro de la misma transacción (RN-02)
    if (decision.resultingStatus === 'VERIFICADO') {
      if (!decision.matchedMovementId) {
        throw new Error('Invariant breach (RN-01): VERIFICADO decision without matchedMovementId');
      }
      const movement = await tx.getMovementByIdForUpdate(decision.matchedMovementId);
      if (!movement || movement.status !== 'DISPONIBLE') {
        throw new DomainOperationError(
          'MOVEMENT_CONCURRENCY_CONFLICT',
          'El movimiento bancario ya fue consumido concurrentemente.',
          409,
        );
      }
      assertMovementTransition(movement.status, 'CONCILIADO');
      movement.status = 'CONCILIADO';
      await tx.updateMovement(movement);
    }

    receipt.status = decision.resultingStatus;
    receipt.verificationMethod = decision.verificationMethod;
    receipt.matchedMovementId = decision.matchedMovementId;
    receipt.duplicateOfReceiptId = decision.duplicateOfReceiptId;
    receipt.expiresAtIso = decision.expiresAtIso;
    receipt.updatedAtIso = nowIso;
    await tx.updateReceipt(receipt);

    const evaluation: ReconciliationEvaluationRecord = {
      id: randomUUID(),
      tenantId,
      receiptId: receipt.id,
      triggerType,
      rulesVersion: decision.rulesVersion,
      resultingStatus: decision.resultingStatus,
      alerts: decision.alerts,
      candidateMovementIds: decision.candidateMovementIds,
      ruleTrace: decision.ruleTrace,
      durationMs: Math.max(0, Date.now() - startMs),
      createdAtIso: nowIso,
    };
    await tx.insertEvaluation(evaluation);

    const updatedOrder = await this.recalculateAndSaveOrder(tx, order, nowIso);

    if (prevStatus !== receipt.status || triggerType === 'INITIAL_OCR') {
      await tx.insertAuditLog({
        id: randomUUID(),
        tenantId,
        actorUserId: null,
        actorRole: 'SISTEMA',
        action: `RECEIPT_EVALUATED_${triggerType}`,
        entityType: 'PAYMENT_RECEIPT',
        entityId: receipt.id,
        previousState: { status: prevStatus },
        newState: {
          status: receipt.status,
          verificationMethod: receipt.verificationMethod,
          matchedMovementId: receipt.matchedMovementId,
          alerts: decision.alerts.map((a) => a.code),
          orderStatus: updatedOrder.status,
        },
        reasonCode: decision.alerts[0]?.code ?? null,
        note: null,
        correlationId,
        createdAtIso: nowIso,
      });
    }

    await this.emitOperationalNotifications(tx, tenantId, prevStatus, receipt, updatedOrder, decision, nowIso);

    return { receipt, order: updatedOrder, decision, evaluation };
  }

  private async recalculateAndSaveOrder(
    tx: ReconciliationTx,
    order: OrderRecord,
    nowIso: string,
  ): Promise<OrderRecord> {
    const orderReceipts = await tx.listReceiptsByOrder(order.id);
    const allMovements = await tx.listMovementsForTenantForUpdate();
    const movementAmounts = new Map<string, number>(allMovements.map((m) => [m.id, m.amountCents]));

    const next = recalculateOrderFinancialState(order, orderReceipts, movementAmounts);
    order.verifiedAmountCents = next.verifiedAmountCents;
    order.status = next.status;
    order.updatedAtIso = nowIso;
    await tx.updateOrder(order);
    return order;
  }

  private async emitOperationalNotifications(
    tx: ReconciliationTx,
    tenantId: string,
    prevStatus: string,
    receipt: PaymentReceiptRecord,
    order: OrderRecord,
    decision: ReconciliationDecision,
    nowIso: string,
  ): Promise<void> {
    if (receipt.status === 'DUPLICADO') {
      await tx.insertNotification({
        id: randomUUID(),
        tenantId,
        userId: null,
        type: 'FRAUD_DUPLICATE_BLOCKED',
        severity: 'CRITICA',
        title: `Comprobante duplicado bloqueado (${order.orderCode})`,
        body: decision.alerts[0]?.message ?? 'Se detectó reutilización de comprobante.',
        entityType: 'PAYMENT_RECEIPT',
        entityId: receipt.id,
        readAtIso: null,
        createdAtIso: nowIso,
      });
      return;
    }

    const tampered = decision.alerts.find((a) => a.code === 'MONTO_ALTERADO_EN_CAPTURA');
    if (tampered) {
      await tx.insertNotification({
        id: randomUUID(),
        tenantId,
        userId: null,
        type: 'FRAUD_AMOUNT_TAMPERED',
        severity: 'CRITICA',
        title: `Alerta crítica de monto alterado (${order.orderCode})`,
        body: tampered.message,
        entityType: 'PAYMENT_RECEIPT',
        entityId: receipt.id,
        readAtIso: null,
        createdAtIso: nowIso,
      });
      return;
    }

    if (prevStatus === 'PENDIENTE_ACREDITACION' && receipt.status === 'VERIFICADO') {
      await tx.insertNotification({
        id: randomUUID(),
        tenantId,
        userId: null,
        type: 'DEFERRED_PAYMENT_VERIFIED',
        severity: 'INFO',
        title: `Pago acreditado automáticamente (${order.orderCode})`,
        body:
          order.status === 'PAGADO'
            ? `El pedido ${order.orderCode} quedó PAGADO y listo para despacho.`
            : `Abono parcial verificado para ${order.orderCode}.`,
        entityType: 'ORDER',
        entityId: order.id,
        readAtIso: null,
        createdAtIso: nowIso,
      });
      return;
    }

    const expired = decision.alerts.find((a) => a.code === 'SIN_ABONO_TRAS_VENTANA');
    if (expired) {
      await tx.insertNotification({
        id: randomUUID(),
        tenantId,
        userId: null,
        type: 'PENDING_EXPIRED',
        severity: 'ALTA',
        title: `Pago sin abono bancario tras ventana (${order.orderCode})`,
        body: expired.message,
        entityType: 'PAYMENT_RECEIPT',
        entityId: receipt.id,
        readAtIso: null,
        createdAtIso: nowIso,
      });
    }
  }
}
