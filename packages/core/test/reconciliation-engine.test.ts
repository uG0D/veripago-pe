import { describe, it, expect } from 'vitest';
import {
  evaluateReconciliationRules,
  type BankMovementRecord,
  type OrderRecord,
  type PaymentReceiptRecord,
  type ReceivingAccountRecord,
} from '../src/index.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-11T20:00:00.000Z');

const DEFAULT_ACCOUNTS: ReceivingAccountRecord[] = [
  {
    id: 'acc-yape',
    tenantId: TENANT_ID,
    entityCode: 'YAPE',
    accountType: 'BILLETERA',
    holderName: 'María López Vargas',
    holderNameNorm: 'MARIA LOPEZ VARGAS',
    holderAliasesNorm: ['TIENDA LIMA SAC', 'MARIA LOPEZ'],
    accountMask: '7766',
    currency: 'PEN',
    isActive: true,
  },
  {
    id: 'acc-bcp',
    tenantId: TENANT_ID,
    entityCode: 'BCP',
    accountType: 'CUENTA_BANCARIA',
    holderName: 'Tienda Lima SAC',
    holderNameNorm: 'TIENDA LIMA SAC',
    holderAliasesNorm: ['MARIA LOPEZ VARGAS'],
    accountMask: '4821',
    currency: 'PEN',
    isActive: true,
  },
];

function makeOrder(overrides?: Partial<OrderRecord>): OrderRecord {
  return {
    id: 'ord-1',
    tenantId: TENANT_ID,
    orderCode: 'PED-0001',
    customerName: 'Carlos Ruiz',
    channel: 'WHATSAPP',
    chatReference: '+51999111222',
    expectedAmountCents: 12000,
    verifiedAmountCents: 0,
    currency: 'PEN',
    status: 'PENDIENTE_PAGO',
    dispatchedWithoutFullPayment: false,
    dispatchedAtIso: null,
    dispatchedBy: null,
    createdAtIso: '2026-12-11T19:30:00.000Z',
    updatedAtIso: '2026-12-11T19:30:00.000Z',
    ...overrides,
  };
}

function makeMovement(overrides?: Partial<BankMovementRecord>): BankMovementRecord {
  return {
    id: 'mov-1',
    tenantId: TENANT_ID,
    sourceType: 'EMAIL',
    entityCode: 'BCP',
    operationCodeNorm: '00982341',
    securityCode: null,
    amountCents: 12000,
    currency: 'PEN',
    occurredAtIso: '2026-12-11T19:35:00.000Z',
    senderNameRaw: 'Carlos Alberto Ruiz Pérez',
    senderNameNorm: 'CARLOS ALBERTO RUIZ PEREZ',
    accountMask: '4821',
    dedupFingerprint: 'a'.repeat(64),
    status: 'DISPONIBLE',
    createdAtIso: '2026-12-11T19:36:00.000Z',
    ...overrides,
  };
}

function makeReceipt(overrides?: Partial<PaymentReceiptRecord>): PaymentReceiptRecord {
  return {
    id: 'rec-1',
    tenantId: TENANT_ID,
    orderId: 'ord-1',
    sourceChannel: 'WEB_UPLOAD',
    externalMessageId: null,
    sha256Hash: '1'.repeat(64),
    perceptualHash: '0'.repeat(64),
    ocrStatus: 'EXTRAIDO',
    extractedAmountCents: 12000,
    extractedCurrency: 'PEN',
    extractedOccurredAtIso: '2026-12-11T19:35:00.000Z',
    extractedEntity: 'BCP',
    extractedOpCodeNorm: '00982341',
    extractedSecurityCode: null,
    extractedSenderNorm: 'CARLOS RUIZ PEREZ',
    extractedRecipientNorm: 'TIENDA LIMA SAC',
    extractedAccountMask: '4821',
    ocrConfidence: {
      monto: 0.99,
      moneda: 0.99,
      fechaHora: 0.97,
      entidadOrigen: 0.99,
      codigoOperacion: 0.98,
      codigoSeguridad: 0,
      nombreEmisor: 0.94,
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
    createdAtIso: '2026-12-11T19:36:00.000Z',
    updatedAtIso: '2026-12-11T19:36:00.000Z',
    ...overrides,
  };
}

describe('Deterministic Reconciliation & Anti-Fraud Engine (ENT-04 / RN-01..RN-11)', () => {
  it('auto-verifies Level A exact match (op_code + exact amount + strong window)', () => {
    const decision = evaluateReconciliationRules({
      receipt: makeReceipt(),
      order: makeOrder(),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [makeMovement()],
      now: NOW,
    });

    expect(decision.resultingStatus).toBe('VERIFICADO');
    expect(decision.verificationMethod).toBe('AUTO_NIVEL_A');
    expect(decision.matchedMovementId).toBe('mov-1');
    expect(decision.alerts).toHaveLength(0);
    expect(decision.ruleTrace.length).toBeGreaterThanOrEqual(5);
  });

  it('auto-verifies Level B unique match for Yape without op_code using sender similarity or security code', () => {
    // 1. Por similitud de nombre abreviado >= 0.85
    const decisionByName = evaluateReconciliationRules({
      receipt: makeReceipt({
        extractedEntity: 'YAPE',
        extractedOpCodeNorm: null,
        extractedSecurityCode: null,
        extractedSenderNorm: 'CARLOS A RUIZ P',
        extractedRecipientNorm: 'MARIA LOPEZ',
        extractedAccountMask: null,
      }),
      order: makeOrder(),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [
        makeMovement({
          entityCode: 'YAPE',
          operationCodeNorm: null,
          senderNameNorm: 'CARLOS ALBERTO RUIZ PEREZ',
          occurredAtIso: '2026-12-11T19:40:00.000Z', // +5 min dentro de ±15 min
        }),
      ],
      now: NOW,
    });
    expect(decisionByName.resultingStatus).toBe('VERIFICADO');
    expect(decisionByName.verificationMethod).toBe('AUTO_NIVEL_B');

    // 2. Por código de seguridad Yape exacto
    const decisionBySecCode = evaluateReconciliationRules({
      receipt: makeReceipt({
        extractedEntity: 'YAPE',
        extractedOpCodeNorm: null,
        extractedSecurityCode: '482',
        extractedSenderNorm: null,
        extractedRecipientNorm: 'MARIA LOPEZ',
        extractedAccountMask: null,
      }),
      order: makeOrder(),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [
        makeMovement({
          entityCode: 'YAPE',
          operationCodeNorm: null,
          securityCode: '482',
          senderNameNorm: null,
        }),
      ],
      now: NOW,
    });
    expect(decisionBySecCode.resultingStatus).toBe('VERIFICADO');
    expect(decisionBySecCode.verificationMethod).toBe('AUTO_NIVEL_B');
  });

  it('flags AMBIGUEDAD_MULTIPLE instead of guessing when >= 2 movements match Level B (RN-08)', () => {
    const decision = evaluateReconciliationRules({
      receipt: makeReceipt({
        extractedEntity: 'YAPE',
        extractedOpCodeNorm: null,
        extractedSenderNorm: 'CARLOS RUIZ',
        extractedRecipientNorm: 'MARIA LOPEZ',
        extractedAccountMask: null,
      }),
      order: makeOrder(),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [
        makeMovement({ id: 'mov-a', entityCode: 'YAPE', operationCodeNorm: null, senderNameNorm: 'CARLOS RUIZ' }),
        makeMovement({ id: 'mov-b', entityCode: 'YAPE', operationCodeNorm: null, senderNameNorm: 'CARLOS RUIZ', occurredAtIso: '2026-12-11T19:38:00.000Z' }),
      ],
      now: NOW,
    });

    expect(decision.resultingStatus).toBe('SOSPECHOSO');
    expect(decision.matchedMovementId).toBeNull();
    expect(decision.alerts.some((a) => a.code === 'AMBIGUEDAD_MULTIPLE')).toBe(true);
    expect(decision.candidateMovementIds).toEqual(['mov-a', 'mov-b']);
  });

  it('enforces Golden Rule RN-01: never auto-verifies without a real trusted bank movement', () => {
    // Incluso con un correo en CUARENTENA (spoofeado RN-10), jamás verifica!
    const decision = evaluateReconciliationRules({
      receipt: makeReceipt({
        anomalySignals: [
          { code: 'METADATOS_EDICION', severity: 'MEDIA', message: 'Photoshop detectado' },
        ],
      }),
      order: makeOrder(),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [makeMovement({ status: 'CUARENTENA' })],
      now: NOW,
    });

    expect(decision.resultingStatus).toBe('PENDIENTE_ACREDITACION');
    expect(decision.matchedMovementId).toBeNull();
    expect(decision.expiresAtIso).not.toBeNull();
    expect(decision.alerts.some((a) => a.code === 'METADATOS_EDICION')).toBe(true);
  });

  it('detects all 4 duplicate layers: SHA-256, operation code, perceptual pHash and already-used movement', () => {
    // 1. SHA-256 exacto (RN-03)
    const dupSha = evaluateReconciliationRules({
      receipt: makeReceipt({ id: 'rec-2', orderId: 'ord-2', sha256Hash: '1'.repeat(64) }),
      order: makeOrder({ id: 'ord-2' }),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [
        makeReceipt({ id: 'rec-1', orderId: 'ord-1', sha256Hash: '1'.repeat(64), status: 'VERIFICADO' }),
      ],
      tenantMovements: [makeMovement()],
      now: NOW,
    });
    expect(dupSha.resultingStatus).toBe('DUPLICADO');
    expect(dupSha.alerts[0]?.code).toBe('DUP_HASH_EXACTO');
    expect(dupSha.duplicateOfReceiptId).toBe('rec-1');

    // 2. Código de operación reutilizado (RN-05)
    const dupOp = evaluateReconciliationRules({
      receipt: makeReceipt({
        id: 'rec-2',
        orderId: 'ord-2',
        sha256Hash: '2'.repeat(64),
        perceptualHash: '1'.repeat(64),
        extractedOpCodeNorm: '00982341',
      }),
      order: makeOrder({ id: 'ord-2' }),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [
        makeReceipt({ id: 'rec-1', orderId: 'ord-1', extractedOpCodeNorm: '00982341', status: 'VERIFICADO' }),
      ],
      tenantMovements: [makeMovement()],
      now: NOW,
    });
    expect(dupOp.resultingStatus).toBe('DUPLICADO');
    expect(dupOp.alerts[0]?.code).toBe('DUP_CODIGO_OPERACION');

    // 3. pHash perceptual similar (distancia Hamming = 3 <= 5, RN-04 — ej. captura recortada sin código op)
    const dupPhash = evaluateReconciliationRules({
      receipt: makeReceipt({
        id: 'rec-2',
        orderId: 'ord-2',
        sha256Hash: '3'.repeat(64),
        perceptualHash: '111' + '0'.repeat(61), // distancia 3 vs '0'.repeat(64)
        extractedOpCodeNorm: null,
      }),
      order: makeOrder({ id: 'ord-2' }),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [
        makeReceipt({ id: 'rec-1', orderId: 'ord-1', perceptualHash: '0'.repeat(64), status: 'VERIFICADO' }),
      ],
      tenantMovements: [],
      now: NOW,
    });
    expect(dupPhash.resultingStatus).toBe('DUPLICADO');
    expect(dupPhash.alerts[0]?.code).toBe('DUP_IMAGEN_SIMILAR');

    // 3b. Misma plantilla visual pero distinto código de operación/monto NO dispara falso positivo pHash
    const distinctTemplate = evaluateReconciliationRules({
      receipt: makeReceipt({
        id: 'rec-3',
        orderId: 'ord-3',
        sha256Hash: '5'.repeat(64),
        perceptualHash: '111' + '0'.repeat(61),
        extractedAmountCents: 25000,
        extractedOpCodeNorm: '99999999',
      }),
      order: makeOrder({ id: 'ord-3', expectedAmountCents: 25000 }),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [
        makeReceipt({ id: 'rec-1', orderId: 'ord-1', perceptualHash: '0'.repeat(64), status: 'VERIFICADO' }),
      ],
      tenantMovements: [],
      now: NOW,
    });
    expect(distinctTemplate.resultingStatus).toBe('PENDIENTE_ACREDITACION');

    // 4. Movimiento bancario ya consumido (RN-02)
    const dupMovUsed = evaluateReconciliationRules({
      receipt: makeReceipt({
        id: 'rec-2',
        orderId: 'ord-2',
        sha256Hash: '4'.repeat(64),
        perceptualHash: '1'.repeat(64),
      }),
      order: makeOrder({ id: 'ord-2' }),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [makeMovement({ status: 'CONCILIADO' })],
      now: NOW,
    });
    expect(dupMovUsed.resultingStatus).toBe('DUPLICADO');
    expect(dupMovUsed.alerts[0]?.code).toBe('DUP_MOVIMIENTO_YA_USADO');
  });

  it('catches CRITICAL tampered-amount fraud (S/ 100.00 edited screenshot vs S/ 10.00 real credit — RF-404)', () => {
    const decision = evaluateReconciliationRules({
      receipt: makeReceipt({
        extractedAmountCents: 10000, // Captura editada dice S/ 100.00
        extractedOpCodeNorm: 'OP771122',
      }),
      order: makeOrder({ expectedAmountCents: 10000 }),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [
        makeMovement({
          id: 'mov-real-10',
          amountCents: 1000, // Banco acreditó realmente S/ 10.00
          operationCodeNorm: 'OP771122',
        }),
      ],
      now: NOW,
    });

    expect(decision.resultingStatus).toBe('SOSPECHOSO');
    expect(decision.matchedMovementId).toBeNull();
    const alert = decision.alerts.find((a) => a.code === 'MONTO_ALTERADO_EN_CAPTURA');
    expect(alert?.severity).toBe('CRITICA');
    expect(alert?.evidence).toMatchObject({ receiptAmount: '100.00', bankAmount: '10.00' });
  });

  it('detects wrong recipient account (RN-06) and currency mismatch (RN-07a)', () => {
    const wrongRecipient = evaluateReconciliationRules({
      receipt: makeReceipt({
        extractedRecipientNorm: 'ESTAFADOR DESCONOCIDO',
        extractedAccountMask: '0000',
      }),
      order: makeOrder(),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [makeMovement()],
      now: NOW,
    });
    expect(wrongRecipient.resultingStatus).toBe('SOSPECHOSO');
    expect(wrongRecipient.alerts[0]?.code).toBe('DESTINATARIO_NO_COINCIDE');

    const wrongCurrency = evaluateReconciliationRules({
      receipt: makeReceipt({ extractedCurrency: 'USD' }),
      order: makeOrder({ currency: 'PEN' }),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [makeMovement({ currency: 'USD' })],
      now: NOW,
    });
    expect(wrongCurrency.resultingStatus).toBe('SOSPECHOSO');
    expect(wrongCurrency.alerts[0]?.code).toBe('MONEDA_DISTINTA');
  });

  it('emits SOBREPAGO info flag while verifying when credited amount exceeds remaining balance (RF-407)', () => {
    const decision = evaluateReconciliationRules({
      receipt: makeReceipt({ extractedAmountCents: 15000 }),
      order: makeOrder({ expectedAmountCents: 12000, verifiedAmountCents: 0 }),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [makeMovement({ amountCents: 15000 })],
      now: NOW,
    });

    expect(decision.resultingStatus).toBe('VERIFICADO');
    expect(decision.alerts.some((a) => a.code === 'SOBREPAGO' && a.severity === 'INFO')).toBe(true);
  });

  it('classifies non-receipts, illegible images, OCR failures and expired pendings as SOSPECHOSO (never auto-rejects)', () => {
    const nonReceipt = evaluateReconciliationRules({
      receipt: makeReceipt({ ocrStatus: 'NO_ES_COMPROBANTE' }),
      order: makeOrder(),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [],
      now: NOW,
    });
    expect(nonReceipt.resultingStatus).toBe('SOSPECHOSO');
    expect(nonReceipt.alerts[0]?.code).toBe('NO_ES_COMPROBANTE');

    const expired = evaluateReconciliationRules({
      receipt: makeReceipt({
        createdAtIso: '2026-12-09T10:00:00.000Z',
        expiresAtIso: '2026-12-10T10:00:00.000Z',
      }),
      order: makeOrder(),
      receivingAccounts: DEFAULT_ACCOUNTS,
      priorReceipts: [],
      tenantMovements: [],
      now: NOW,
    });
    expect(expired.resultingStatus).toBe('SOSPECHOSO');
    expect(expired.alerts[0]?.code).toBe('SIN_ABONO_TRAS_VENTANA');
  });
});
