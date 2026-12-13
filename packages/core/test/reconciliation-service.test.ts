import { describe, it, expect } from 'vitest';
import {
  DomainOperationError,
  InMemoryReconciliationStore,
  ReconciliationService,
  type BankMovementRecord,
  type OrderRecord,
  type PaymentReceiptRecord,
} from '../src/index.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const ADMIN_ACTOR = { userId: 'user-admin-1', role: 'ADMIN' as const };
const OP_ACTOR = { userId: 'user-op-1', role: 'OPERADOR' as const };

function buildOrder(id: string, code: string, expectedAmountCents: number, tenantId = TENANT_A): OrderRecord {
  return {
    id,
    tenantId,
    orderCode: code,
    customerName: 'Cliente Demo',
    channel: 'WHATSAPP',
    chatReference: '+51987654321',
    expectedAmountCents,
    verifiedAmountCents: 0,
    currency: 'PEN',
    status: 'PENDIENTE_PAGO',
    dispatchedWithoutFullPayment: false,
    dispatchedAtIso: null,
    dispatchedBy: null,
    createdAtIso: '2026-12-11T15:00:00.000Z',
    updatedAtIso: '2026-12-11T15:00:00.000Z',
  };
}

function buildMovement(
  id: string,
  amountCents: number,
  opCode: string | null,
  overrides?: Partial<BankMovementRecord>,
): BankMovementRecord {
  return {
    id,
    tenantId: TENANT_A,
    sourceType: 'EMAIL',
    entityCode: 'BCP',
    operationCodeNorm: opCode,
    securityCode: null,
    amountCents,
    currency: 'PEN',
    occurredAtIso: '2026-12-11T15:05:00.000Z',
    senderNameRaw: 'Cliente Demo',
    senderNameNorm: 'CLIENTE DEMO',
    accountMask: '4821',
    dedupFingerprint: id.padEnd(64, 'f'),
    status: 'DISPONIBLE',
    createdAtIso: '2026-12-11T15:05:00.000Z',
    ...overrides,
  };
}

function buildReceipt(
  id: string,
  orderId: string,
  amountCents: number,
  opCode: string | null,
  overrides?: Partial<PaymentReceiptRecord>,
): PaymentReceiptRecord {
  return {
    id,
    tenantId: TENANT_A,
    orderId,
    sourceChannel: 'WEB_UPLOAD',
    externalMessageId: null,
    sha256Hash: id.padEnd(64, 'a'),
    perceptualHash: id.endsWith('1')
      ? '10101010'.repeat(8)
      : id.endsWith('2')
        ? '01010101'.repeat(8)
        : id.endsWith('3')
          ? '11001100'.repeat(8)
          : id.endsWith('4')
            ? '00110011'.repeat(8)
            : '11110000'.repeat(8),
    ocrStatus: 'EXTRAIDO',
    extractedAmountCents: amountCents,
    extractedCurrency: 'PEN',
    extractedOccurredAtIso: '2026-12-11T15:05:00.000Z',
    extractedEntity: 'BCP',
    extractedOpCodeNorm: opCode,
    extractedSecurityCode: null,
    extractedSenderNorm: 'CLIENTE DEMO',
    extractedRecipientNorm: 'TIENDA LIMA SAC',
    extractedAccountMask: '4821',
    ocrConfidence: {
      monto: 0.99,
      moneda: 0.99,
      fechaHora: 0.98,
      entidadOrigen: 0.99,
      codigoOperacion: 0.98,
      codigoSeguridad: 0,
      nombreEmisor: 0.95,
      nombreDestinatario: 0.96,
    },
    anomalySignals: [],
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
    createdAtIso: '2026-12-11T15:05:00.000Z',
    updatedAtIso: '2026-12-11T15:05:00.000Z',
    ...overrides,
  };
}

describe('ReconciliationService: E2E Scenarios, Concurrency, HITL, Dispatch & Cash Close (ENT-04)', () => {
  it('handles partial/split payments (CU-06): PENDIENTE_PAGO -> PAGO_PARCIAL -> PAGADO', async () => {
    const store = new InMemoryReconciliationStore();
    store.seedTenant(TENANT_A);
    const service = new ReconciliationService(store);

    // Pedido S/ 600.00 pagado en 2 partes: Yape S/ 500 + Plin S/ 100
    store.addOrder(buildOrder('ord-split', 'PED-0155', 60000));
    store.addMovement(buildMovement('mov-yape', 50000, 'YAPE001', { entityCode: 'YAPE' }));
    store.addMovement(buildMovement('mov-plin', 10000, 'PLIN002', { entityCode: 'PLIN' }));

    store.addReceipt(buildReceipt('rec-1', 'ord-split', 50000, 'YAPE001', { extractedEntity: 'YAPE' }));
    const step1 = await service.evaluateReceipt(TENANT_A, 'rec-1', 'INITIAL_OCR', {
      now: new Date('2026-12-11T15:06:00.000Z'),
    });
    expect(step1.receipt.status).toBe('VERIFICADO');
    expect(step1.order.status).toBe('PAGO_PARCIAL');
    expect(step1.order.verifiedAmountCents).toBe(50000);

    // En modo STRICT (default) no debe permitir despachar aún con PAGO_PARCIAL
    await expect(service.dispatchOrder(TENANT_A, 'ord-split', OP_ACTOR)).rejects.toMatchObject({
      code: 'DISPATCH_BLOCKED_STRICT_POLICY',
    });

    // Segundo abono completa los S/ 600.00
    store.addReceipt(buildReceipt('rec-2', 'ord-split', 10000, 'PLIN002', { extractedEntity: 'PLIN' }));
    const step2 = await service.evaluateReceipt(TENANT_A, 'rec-2', 'INITIAL_OCR', {
      now: new Date('2026-12-11T15:10:00.000Z'),
    });
    expect(step2.receipt.status).toBe('VERIFICADO');
    expect(step2.order.status).toBe('PAGADO');
    expect(step2.order.verifiedAmountCents).toBe(60000);

    // Ahora sí permite despachar limpiamente
    const dispatched = await service.dispatchOrder(TENANT_A, 'ord-split', OP_ACTOR);
    expect(dispatched.status).toBe('DESPACHADO');
    expect(dispatched.dispatchedWithoutFullPayment).toBe(false);
  });

  it('reconciles deferred payments in FIFO order when bank email arrives later, and expires stale ones (CU-05 / RF-406)', async () => {
    const store = new InMemoryReconciliationStore();
    store.seedTenant(TENANT_A, { config: { pendingExpirationHours: 24 } });
    const service = new ReconciliationService(store);

    store.addOrder(buildOrder('ord-def-1', 'PED-0140', 15000));
    store.addOrder(buildOrder('ord-def-2', 'PED-0141', 20000));
    store.addReceipt(
      buildReceipt('rec-1', 'ord-def-1', 15000, 'INT-5544', {
        createdAtIso: '2026-12-11T15:00:00.000Z',
      }),
    );
    store.addReceipt(
      buildReceipt('rec-2', 'ord-def-2', 20000, 'INT-9999', {
        createdAtIso: '2026-12-11T15:01:00.000Z',
      }),
    );

    const t0 = new Date('2026-12-11T15:02:00.000Z');
    const r1 = await service.evaluateReceipt(TENANT_A, 'rec-1', 'INITIAL_OCR', { now: t0 });
    const r2 = await service.evaluateReceipt(TENANT_A, 'rec-2', 'INITIAL_OCR', { now: t0 });
    expect(r1.receipt.status).toBe('PENDIENTE_ACREDITACION');
    expect(r2.receipt.status).toBe('PENDIENTE_ACREDITACION');

    // 25 minutos después llega el correo bancario para rec-1
    store.addMovement(buildMovement('mov-delayed', 15000, 'INT-5544'));
    const deferred = await service.reconcileDeferredForTenant(TENANT_A, {
      now: new Date('2026-12-11T15:27:00.000Z'),
    });
    expect(deferred.verifiedCount).toBe(1);
    expect(deferred.verifiedReceiptIds).toEqual(['rec-1']);
    expect(deferred.stillPendingCount).toBe(1);

    const snapAfterDeferred = store.getSnapshot(TENANT_A);
    expect(snapAfterDeferred.notifications.some((n) => n.type === 'DEFERRED_PAYMENT_VERIFIED')).toBe(true);

    // 25 horas después expira rec-2 sin abono real -> SOSPECHOSO (SIN_ABONO_TRAS_VENTANA)
    const expRes = await service.expirePendingReceipts(TENANT_A, {
      now: new Date('2026-12-12T16:30:00.000Z'),
    });
    expect(expRes.expiredCount).toBe(1);
    expect(expRes.expiredReceiptIds).toEqual(['rec-2']);
    const snapExpired = store.getSnapshot(TENANT_A);
    expect(snapExpired.receipts.find((r) => r.id === 'rec-2')?.status).toBe('SOSPECHOSO');
  });

  it('prevents double-spend under 5 concurrent evaluations targeting the exact same bank movement (RF-405)', async () => {
    const store = new InMemoryReconciliationStore();
    store.seedTenant(TENANT_A);
    const service = new ReconciliationService(store);

    store.addMovement(buildMovement('mov-race', 18000, 'OPRACE001'));

    for (let i = 1; i <= 5; i++) {
      store.addOrder(buildOrder(`ord-r-${i}`, `PED-R${i}`, 18000));
      store.addReceipt(
        buildReceipt(`rec-r-${i}`, `ord-r-${i}`, 18000, 'OPRACE001', {
          sha256Hash: `race-hash-${i}`.padEnd(64, '0'),
          perceptualHash: i.toString(2).padStart(8, '0').repeat(8),
        }),
      );
    }

    const now = new Date('2026-12-11T15:10:00.000Z');
    const outcomes = await Promise.all(
      [1, 2, 3, 4, 5].map((i) => service.evaluateReceipt(TENANT_A, `rec-r-${i}`, 'INITIAL_OCR', { now })),
    );

    const verified = outcomes.filter((o) => o.receipt.status === 'VERIFICADO');
    const duplicates = outcomes.filter((o) => o.receipt.status === 'DUPLICADO');

    expect(verified).toHaveLength(1);
    expect(duplicates).toHaveLength(4);
    expect(store.getSnapshot(TENANT_A).movements[0]?.status).toBe('CONCILIADO');
  });

  it('enforces HITL RBAC segregation, OCR manual correction re-evaluation, UNLINK, and dispatch hard-block (RN-11/12/15)', async () => {
    const store = new InMemoryReconciliationStore();
    store.seedTenant(TENANT_A, { config: { dispatchPolicy: 'FLEXIBLE_AUDITED' } });
    const service = new ReconciliationService(store);

    // 1. Caso de dígito mal leído por OCR -> corrección manual -> auto-concilia (RF-208)
    store.addOrder(buildOrder('ord-ocr', 'PED-OCR1', 9000));
    store.addMovement(buildMovement('mov-ocr', 9000, '00445566'));
    store.addReceipt(buildReceipt('rec-1', 'ord-ocr', 9000, '00445569')); // último dígito mal leído

    const initial = await service.evaluateReceipt(TENANT_A, 'rec-1', 'INITIAL_OCR', {
      now: new Date('2026-12-11T15:10:00.000Z'),
    });
    expect(initial.receipt.status).toBe('PENDIENTE_ACREDITACION');

    // En FLEXIBLE_AUDITED sin motivo se rechaza; con motivo permite despachar etiquetado
    await expect(service.dispatchOrder(TENANT_A, 'ord-ocr', OP_ACTOR)).rejects.toMatchObject({
      code: 'DISPATCH_OVERRIDE_REASON_REQUIRED',
    });

    const corrected = await service.applyOcrCorrectionAndReevaluate(
      TENANT_A,
      'rec-1',
      OP_ACTOR,
      { extractedOpCodeNorm: '00445566', note: 'Último dígito era 6, no 9' },
      new Date('2026-12-11T15:12:00.000Z'),
    );
    expect(corrected.receipt.status).toBe('VERIFICADO');
    expect(corrected.receipt.manualCorrections).toHaveLength(1);
    expect(corrected.order.status).toBe('PAGADO');

    // 2. OPERADOR no puede hacer UNLINK ni MANUAL_OVERRIDE (RN-12)
    await expect(
      service.resolveReceiptHitl(TENANT_A, 'rec-1', OP_ACTOR, {
        action: 'UNLINK',
        reasonCode: 'ERROR_VINCULACION_PREVIA',
        note: 'Intento no autorizado',
      }),
    ).rejects.toThrow(DomainOperationError);

    // ADMIN sí puede hacer UNLINK -> libera movimiento a DISPONIBLE y pedido vuelve a EN_REVISION
    const unlinked = await service.resolveReceiptHitl(TENANT_A, 'rec-1', ADMIN_ACTOR, {
      action: 'UNLINK',
      reasonCode: 'ERROR_VINCULACION_PREVIA',
      note: 'Se asoció al pedido incorrecto',
    });
    expect(unlinked.receipt.status).toBe('SOSPECHOSO');
    expect(unlinked.order.status).toBe('EN_REVISION');
    expect(unlinked.order.verifiedAmountCents).toBe(0);
    expect(store.getSnapshot(TENANT_A).movements.find((m) => m.id === 'mov-ocr')?.status).toBe('DISPONIBLE');

    // Incluso en modo FLEXIBLE_AUDITED, alerta SOSPECHOSO activa produce BLOQUEO DURO de despacho (RN-15)
    await expect(
      service.dispatchOrder(TENANT_A, 'ord-ocr', ADMIN_ACTOR, {
        overrideReason: 'Cliente conocido',
      }),
    ).rejects.toMatchObject({ code: 'DISPATCH_BLOCKED_ACTIVE_ALERT' });

    // ADMIN resuelve con APPROVE_LINK -> vuelve a VERIFICADO (MANUAL_VINCULADO)
    const relinked = await service.resolveReceiptHitl(TENANT_A, 'rec-1', ADMIN_ACTOR, {
      action: 'APPROVE_LINK',
      movementId: 'mov-ocr',
      reasonCode: 'AMBIGUEDAD_RESUELTA_MANUAL',
      note: 'Verificado correctamente',
    });
    expect(relinked.receipt.status).toBe('VERIFICADO');
    expect(relinked.receipt.verificationMethod).toBe('MANUAL_VINCULADO');
    expect(relinked.order.status).toBe('PAGADO');
  });

  it('computes balanced Cash Close Summary and exact Blocked Fraud KPI (RF-409 / RF-507)', async () => {
    const store = new InMemoryReconciliationStore();
    store.seedTenant(TENANT_A);
    const service = new ReconciliationService(store);

    const now = new Date('2026-12-11T15:10:00.000Z');

    // 1. Auto-verificado: S/ 200.00 (Yape)
    store.addOrder(buildOrder('ord-1', 'PED-1', 20000));
    store.addMovement(buildMovement('mov-1', 20000, 'OP1', { entityCode: 'YAPE' }));
    store.addReceipt(buildReceipt('rec-1', 'ord-1', 20000, 'OP1', { extractedEntity: 'YAPE' }));
    await service.evaluateReceipt(TENANT_A, 'rec-1', 'INITIAL_OCR', { now });

    // 2. Aprobado manual vinculado: S/ 150.00 (BCP)
    store.addOrder(buildOrder('ord-2', 'PED-2', 15000));
    store.addMovement(buildMovement('mov-2', 15000, 'OP2', { entityCode: 'BCP' }));
    store.addReceipt(buildReceipt('rec-2', 'ord-2', 15000, 'OP2-MAL', { extractedEntity: 'BCP' }));
    await service.evaluateReceipt(TENANT_A, 'rec-2', 'INITIAL_OCR', { now });
    await service.resolveReceiptHitl(TENANT_A, 'rec-2', ADMIN_ACTOR, {
      action: 'APPROVE_LINK',
      movementId: 'mov-2',
      reasonCode: 'AMBIGUEDAD_RESUELTA_MANUAL',
    }, now);

    // 3. Abono bancario huérfano DISPONIBLE (sin pedido): S/ 80.00 (Plin)
    store.addMovement(buildMovement('mov-orphan', 8000, 'OP3', { entityCode: 'PLIN' }));

    // 4. Override manual sin movimiento bancario: S/ 50.00
    store.addOrder(buildOrder('ord-3', 'PED-3', 5000));
    store.addReceipt(buildReceipt('rec-3', 'ord-3', 5000, 'OP-NO-BANK', { extractedEntity: 'YAPE' }));
    await service.evaluateReceipt(TENANT_A, 'rec-3', 'INITIAL_OCR', { now });
    await service.resolveReceiptHitl(TENANT_A, 'rec-3', ADMIN_ACTOR, {
      action: 'MANUAL_OVERRIDE',
      reasonCode: 'VERIFICADO_EN_APP_BANCARIA',
      note: 'Verificado directamente en app Yape del dueño',
    }, now);

    // 5. Intento de fraude duplicado bloqueado: S/ 200.00
    store.addOrder(buildOrder('ord-4', 'PED-4', 20000));
    store.addReceipt(buildReceipt('rec-4', 'ord-4', 20000, 'OP1', { extractedEntity: 'YAPE' }));
    const dup = await service.evaluateReceipt(TENANT_A, 'rec-4', 'INITIAL_OCR', { now });
    expect(dup.receipt.status).toBe('DUPLICADO');

    // 6. Comprobante editado rechazado por fraude: S/ 350.00
    store.addOrder(buildOrder('ord-5', 'PED-5', 35000));
    store.addReceipt(buildReceipt('rec-5', 'ord-5', 35000, 'OP-FAKE', { extractedEntity: 'BCP' }));
    await service.evaluateReceipt(TENANT_A, 'rec-5', 'INITIAL_OCR', { now });
    await service.resolveReceiptHitl(TENANT_A, 'rec-5', OP_ACTOR, {
      action: 'REJECT',
      reasonCode: 'COMPROBANTE_EDITADO',
      note: 'Captura falsa',
    }, now);

    const summary = await service.computeCashCloseSummary(TENANT_A, {
      fromIso: '2026-12-11T00:00:00.000Z',
      toIso: '2026-12-11T23:59:59.999Z',
    });

    expect(summary.totals.autoVerifiedAmount).toBe('200.00');
    expect(summary.totals.manualLinkedAmount).toBe('150.00');
    expect(summary.totals.manualOverrideWithoutMovementAmount).toBe('50.00');
    expect(summary.totals.orphanBankMovementsAmount).toBe('80.00');
    expect(summary.totals.totalRealBankCreditsAmount).toBe('430.00');
    expect(summary.totals.blockedFraudAmount).toBe('550.00'); // 200 dup + 350 edited
    expect(summary.totals.blockedFraudCount).toBe(2);
    // Invariante de cuadre bancario al centavo: 200 + 150 + 80 == 430
    expect(summary.reconciliationCheck.balanced).toBe(true);
    expect(summary.reconciliationCheck.differenceCents).toBe(0);
  });

  it('guarantees strict multi-tenant isolation between Tenant A and Tenant B (RF-103)', async () => {
    const store = new InMemoryReconciliationStore();
    store.seedTenant(TENANT_A);
    store.seedTenant(TENANT_B);
    const service = new ReconciliationService(store);

    // Tenant A tiene el abono OP-SHARED-1 y un comprobante con SHA-256 X
    store.addOrder(buildOrder('ord-a', 'PED-A1', 10000, TENANT_A));
    store.addMovement(buildMovement('mov-a', 10000, 'OPSHARED1', { tenantId: TENANT_A }));
    store.addReceipt(buildReceipt('rec-a', 'ord-a', 10000, 'OPSHARED1', { tenantId: TENANT_A, sha256Hash: 'x'.repeat(64) }));
    await service.evaluateReceipt(TENANT_A, 'rec-a', 'INITIAL_OCR');

    // Tenant B envía un comprobante con el mismo opCode y SHA-256:
    // NO debe ver el movimiento de Tenant A ni marcar duplicado cruzado con Tenant A
    store.addOrder(buildOrder('ord-b', 'PED-B1', 10000, TENANT_B));
    store.addReceipt(buildReceipt('rec-b', 'ord-b', 10000, 'OPSHARED1', { tenantId: TENANT_B, sha256Hash: 'x'.repeat(64) }));
    const resB = await service.evaluateReceipt(TENANT_B, 'rec-b', 'INITIAL_OCR', {
      now: new Date('2026-12-11T15:10:00.000Z'),
    });

    expect(resB.receipt.status).toBe('PENDIENTE_ACREDITACION');
    expect(resB.receipt.matchedMovementId).toBeNull();
    expect(resB.receipt.duplicateOfReceiptId).toBeNull();
  });
});
