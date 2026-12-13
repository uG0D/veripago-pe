import type { EntityCode } from '../schemas/domain.js';
import { formatCentsToDecimal } from '../normalizers/money.js';
import { computeNameSimilarity } from '../normalizers/text.js';
import { hammingDistance64 } from '../hashing/fingerprint.js';
import {
  DEFAULT_TENANT_RECONCILIATION_CONFIG,
  RECONCILIATION_RULES_VERSION,
  type BankMovementRecord,
  type EvaluationAlert,
  type OrderRecord,
  type PaymentReceiptRecord,
  type ReceivingAccountRecord,
  type ReconciliationDecision,
  type RuleTraceStep,
  type TenantReconciliationConfig,
} from './types.js';

export interface EvaluateReceiptInput {
  receipt: PaymentReceiptRecord;
  order: OrderRecord;
  config?: Partial<TenantReconciliationConfig>;
  receivingAccounts: readonly ReceivingAccountRecord[];
  priorReceipts: readonly PaymentReceiptRecord[];
  tenantMovements: readonly BankMovementRecord[];
  now?: Date;
}

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * Compatibilidad entre entidades en Perú (ej. Yape opera sobre cuentas BCP;
 * Plin opera sobre Interbank, BBVA y Scotiabank).
 */
function areEntitiesCompatible(receiptEntity: EntityCode, movementEntity: EntityCode): boolean {
  if (receiptEntity === movementEntity) return true;
  if (receiptEntity === 'OTRO' || movementEntity === 'OTRO') return true;
  const pair = new Set<EntityCode>([receiptEntity, movementEntity]);
  if (pair.has('YAPE') && pair.has('BCP')) return true;
  if (pair.has('PLIN') && (pair.has('INTERBANK') || pair.has('BBVA') || pair.has('SCOTIABANK'))) {
    return true;
  }
  return false;
}

function matchesReceivingAccount(
  receipt: PaymentReceiptRecord,
  activeAccounts: readonly ReceivingAccountRecord[],
): boolean {
  if (activeAccounts.length === 0) return true;

  // 1. Coincidencia por últimos 4 dígitos de cuenta o teléfono
  if (receipt.extractedAccountMask) {
    const maskHit = activeAccounts.some(
      (acc) => acc.accountMask && acc.accountMask === receipt.extractedAccountMask,
    );
    if (maskHit) return true;
  }

  // 2. Coincidencia por nombre del titular o alias normalizados
  if (receipt.extractedRecipientNorm) {
    for (const acc of activeAccounts) {
      const candidates = [acc.holderNameNorm, ...acc.holderAliasesNorm].filter(Boolean);
      for (const expectedName of candidates) {
        if (
          receipt.extractedRecipientNorm === expectedName ||
          receipt.extractedRecipientNorm.includes(expectedName) ||
          expectedName.includes(receipt.extractedRecipientNorm) ||
          computeNameSimilarity(receipt.extractedRecipientNorm, expectedName) >= 0.8
        ) {
          return true;
        }
      }
    }
    return false;
  }

  return true;
}

/**
 * Motor Determinista de Conciliación y Reglas Antifraude (Módulo 4 — RF-401 a RF-408, RN-01 a RN-09).
 *
 * Evalúa estrictamente en 6 etapas secuenciales e inmutables:
 *   1. Legibilidad y validez OCR del documento
 *   2. Detección multicapa de duplicados (SHA-256, código operación, pHash)
 *   3. Validación de moneda y beneficiario / cuenta receptora
 *   4. Emparejamiento contra Fuente de Verdad (Nivel A + detección monto alterado + Nivel B con unicidad)
 *   5. Validación de sobrepago y señales auxiliares (EXIF, fecha anómala)
 *   6. Clasificación final (VERIFICADO / PENDIENTE_ACREDITACION / DUPLICADO / SOSPECHOSO)
 *
 * REGLA DE ORO (RN-01): Jamás retorna VERIFICADO sin vínculo 1:1 con un MovimientoReal DISPONIBLE.
 * REGLA ANTI-FALSO-POSITIVO (RN-11): Jamás retorna RECHAZADO de forma automática.
 */
export function evaluateReconciliationRules(input: EvaluateReceiptInput): ReconciliationDecision {
  const { receipt, order, receivingAccounts, priorReceipts, tenantMovements } = input;
  const now = input.now ?? new Date();
  const config: TenantReconciliationConfig = {
    ...DEFAULT_TENANT_RECONCILIATION_CONFIG,
    ...input.config,
  };

  const ruleTrace: RuleTraceStep[] = [];
  const alerts: EvaluationAlert[] = [];

  // Preservar señales auxiliares no-bloqueantes detectadas en ingesta (EXIF / FECHA_ANOMALA)
  for (const sig of receipt.anomalySignals) {
    if (sig.code === 'METADATOS_EDICION' || sig.code === 'FECHA_ANOMALA') {
      alerts.push({
        code: sig.code,
        severity: sig.severity,
        message: sig.message,
        evidence: sig.evidence,
      });
    }
  }

  // ===========================================================================
  // ETAPA 1: Legibilidad y Validez del Comprobante (RF-401.1)
  // ===========================================================================
  if (receipt.ocrStatus === 'NO_ES_COMPROBANTE') {
    ruleTrace.push({
      ruleId: 'RF-401.1-VALIDITY',
      passed: false,
      detail: 'La imagen fue clasificada como NO_ES_COMPROBANTE por el motor de visión.',
    });
    alerts.push({
      code: 'NO_ES_COMPROBANTE',
      severity: 'BAJA',
      message: 'La imagen subida no parece ser un comprobante de pago.',
    });
    return {
      rulesVersion: RECONCILIATION_RULES_VERSION,
      resultingStatus: 'SOSPECHOSO',
      verificationMethod: null,
      matchedMovementId: null,
      duplicateOfReceiptId: null,
      expiresAtIso: null,
      alerts,
      candidateMovementIds: [],
      ruleTrace,
    };
  }

  if (receipt.ocrStatus === 'ERROR_EXTRACCION') {
    ruleTrace.push({
      ruleId: 'RF-401.1-VALIDITY',
      passed: false,
      detail: 'Falló la extracción OCR del comprobante (ERROR_EXTRACCION).',
    });
    alerts.push({
      code: 'ERROR_EXTRACCION',
      severity: 'ALTA',
      message: 'Error temporal del servicio OCR. Reprocese el comprobante o revise manualmente.',
    });
    return {
      rulesVersion: RECONCILIATION_RULES_VERSION,
      resultingStatus: 'SOSPECHOSO',
      verificationMethod: null,
      matchedMovementId: null,
      duplicateOfReceiptId: null,
      expiresAtIso: null,
      alerts,
      candidateMovementIds: [],
      ruleTrace,
    };
  }

  const hasCriticalFields = Boolean(
    receipt.ocrStatus === 'EXTRAIDO' &&
      receipt.extractedAmountCents !== null &&
      receipt.extractedAmountCents > 0 &&
      receipt.extractedEntity !== null &&
      receipt.extractedOccurredAtIso !== null,
  );

  if (!hasCriticalFields) {
    ruleTrace.push({
      ruleId: 'RF-401.1-VALIDITY',
      passed: false,
      detail: 'Campos críticos incompletos o legibilidad insuficiente.',
    });
    alerts.push({
      code: 'COMPROBANTE_ILEGIBLE',
      severity: 'MEDIA',
      message: 'No fue posible extraer con certeza monto, entidad financiera o fecha del comprobante.',
    });
    return {
      rulesVersion: RECONCILIATION_RULES_VERSION,
      resultingStatus: 'SOSPECHOSO',
      verificationMethod: null,
      matchedMovementId: null,
      duplicateOfReceiptId: null,
      expiresAtIso: null,
      alerts,
      candidateMovementIds: [],
      ruleTrace,
    };
  }

  ruleTrace.push({
    ruleId: 'RF-401.1-VALIDITY',
    passed: true,
    detail: 'Comprobante legible con campos críticos presentes.',
  });

  // ===========================================================================
  // ETAPA 2: Detección Multicapa de Duplicados (RN-03, RN-04, RN-05 / RF-402)
  // ===========================================================================
  const otherReceipts = priorReceipts.filter(
    (other) =>
      other.id !== receipt.id &&
      // Ignorar comprobantes aún en EN_PROCESO para evitar bloqueo mutuo en evaluaciones concurrentes (RF-405)
      other.status !== 'EN_PROCESO' &&
      other.ocrStatus !== 'NO_ES_COMPROBANTE' &&
      // No marcar como fraude el mismo mensaje técnico reintentado por webhook
      !(
        receipt.externalMessageId &&
        other.externalMessageId &&
        receipt.externalMessageId === other.externalMessageId
      ),
  );

  // Capa 2a: Duplicado exacto por SHA-256 (RN-03)
  const shaMatch = otherReceipts.find((other) => other.sha256Hash === receipt.sha256Hash);
  if (shaMatch) {
    ruleTrace.push({
      ruleId: 'RN-03-DUP-SHA256',
      passed: false,
      detail: `Coincidencia exacta SHA-256 con comprobante ${shaMatch.id} (pedido ${shaMatch.orderId}).`,
    });
    alerts.push({
      code: 'DUP_HASH_EXACTO',
      severity: 'CRITICA',
      message: 'Este archivo de comprobante ya fue enviado anteriormente en otro pedido.',
      evidence: { originalReceiptId: shaMatch.id, originalOrderId: shaMatch.orderId },
    });
    return {
      rulesVersion: RECONCILIATION_RULES_VERSION,
      resultingStatus: 'DUPLICADO',
      verificationMethod: null,
      matchedMovementId: null,
      duplicateOfReceiptId: shaMatch.id,
      expiresAtIso: null,
      alerts,
      candidateMovementIds: [],
      ruleTrace,
    };
  }
  ruleTrace.push({ ruleId: 'RN-03-DUP-SHA256', passed: true, detail: 'Sin duplicado exacto SHA-256.' });

  // Capa 2b: Duplicado por código de operación (RN-05)
  const receiptTimeMs = new Date(receipt.extractedOccurredAtIso!).getTime();
  if (receipt.extractedOpCodeNorm) {
    const opCodeMatch = otherReceipts.find((other) => {
      if (!other.extractedOpCodeNorm || !other.extractedEntity) return false;
      if (other.extractedOpCodeNorm !== receipt.extractedOpCodeNorm) return false;
      if (!areEntitiesCompatible(receipt.extractedEntity!, other.extractedEntity)) return false;
      const otherTimeMs = other.extractedOccurredAtIso
        ? new Date(other.extractedOccurredAtIso).getTime()
        : new Date(other.createdAtIso).getTime();
      return Math.abs(receiptTimeMs - otherTimeMs) <= NINETY_DAYS_MS;
    });

    if (opCodeMatch) {
      ruleTrace.push({
        ruleId: 'RN-05-DUP-OPCODE',
        passed: false,
        detail: `Código de operación ${receipt.extractedOpCodeNorm} ya registrado en comprobante ${opCodeMatch.id}.`,
      });
      alerts.push({
        code: 'DUP_CODIGO_OPERACION',
        severity: 'CRITICA',
        message: `El código de operación ${receipt.extractedOpCodeNorm} ya fue utilizado en otro comprobante.`,
        evidence: {
          operationCode: receipt.extractedOpCodeNorm,
          originalReceiptId: opCodeMatch.id,
          originalOrderId: opCodeMatch.orderId,
        },
      });
      return {
        rulesVersion: RECONCILIATION_RULES_VERSION,
        resultingStatus: 'DUPLICADO',
        verificationMethod: null,
        matchedMovementId: null,
        duplicateOfReceiptId: opCodeMatch.id,
        expiresAtIso: null,
        alerts,
        candidateMovementIds: [],
        ruleTrace,
      };
    }
  }
  ruleTrace.push({ ruleId: 'RN-05-DUP-OPCODE', passed: true, detail: 'Sin duplicado por código de operación.' });

  // Capa 2c: Duplicado perceptual pHash (RN-04 — capturas recomprimidas/recortadas por WhatsApp)
  // Exige misma entidad y mismo monto (si ambos son conocidos) y que no tengan dos códigos de operación
  // distintos, evitando falsos positivos entre dos comprobantes legítimos de la misma plantilla bancaria.
  if (receipt.perceptualHash && receipt.perceptualHash.length === 64) {
    let closestMatch: { other: PaymentReceiptRecord; distance: number } | null = null;
    for (const other of otherReceipts) {
      if (!other.perceptualHash || other.perceptualHash.length !== 64) continue;
      if (
        receipt.extractedEntity &&
        other.extractedEntity &&
        !areEntitiesCompatible(receipt.extractedEntity, other.extractedEntity)
      ) {
        continue;
      }
      if (
        receipt.extractedAmountCents !== null &&
        other.extractedAmountCents !== null &&
        receipt.extractedAmountCents !== other.extractedAmountCents
      ) {
        continue;
      }
      if (
        receipt.extractedOpCodeNorm &&
        other.extractedOpCodeNorm &&
        receipt.extractedOpCodeNorm !== other.extractedOpCodeNorm
      ) {
        continue;
      }
      const dist = hammingDistance64(receipt.perceptualHash, other.perceptualHash);
      if (dist <= config.phashMaxHammingDistance) {
        if (!closestMatch || dist < closestMatch.distance) {
          closestMatch = { other, distance: dist };
        }
      }
    }

    if (closestMatch) {
      ruleTrace.push({
        ruleId: 'RN-04-DUP-PHASH',
        passed: false,
        detail: `Imagen perceptualmente similar a comprobante ${closestMatch.other.id} (Hamming=${closestMatch.distance} <= ${config.phashMaxHammingDistance}).`,
      });
      alerts.push({
        code: 'DUP_IMAGEN_SIMILAR',
        severity: 'ALTA',
        message: 'La imagen es visualmente casi idéntica a un comprobante enviado previamente (posible reenvío/recorte).',
        evidence: {
          hammingDistance: closestMatch.distance,
          threshold: config.phashMaxHammingDistance,
          originalReceiptId: closestMatch.other.id,
          originalOrderId: closestMatch.other.orderId,
        },
      });
      return {
        rulesVersion: RECONCILIATION_RULES_VERSION,
        resultingStatus: 'DUPLICADO',
        verificationMethod: null,
        matchedMovementId: null,
        duplicateOfReceiptId: closestMatch.other.id,
        expiresAtIso: null,
        alerts,
        candidateMovementIds: [],
        ruleTrace,
      };
    }
  }
  ruleTrace.push({ ruleId: 'RN-04-DUP-PHASH', passed: true, detail: 'Sin duplicado perceptual pHash.' });

  // ===========================================================================
  // ETAPA 3: Validación de Moneda (RN-07a) y Cuenta Receptora (RN-06)
  // ===========================================================================
  const receiptCurrency = receipt.extractedCurrency ?? order.currency;
  if (receiptCurrency !== order.currency) {
    ruleTrace.push({
      ruleId: 'RN-07A-CURRENCY',
      passed: false,
      detail: `Moneda del comprobante (${receiptCurrency}) difiere de la moneda del pedido (${order.currency}).`,
    });
    alerts.push({
      code: 'MONEDA_DISTINTA',
      severity: 'ALTA',
      message: `El comprobante está en ${receiptCurrency} pero el pedido espera ${order.currency}.`,
      evidence: { receiptCurrency, orderCurrency: order.currency },
    });
    return {
      rulesVersion: RECONCILIATION_RULES_VERSION,
      resultingStatus: 'SOSPECHOSO',
      verificationMethod: null,
      matchedMovementId: null,
      duplicateOfReceiptId: null,
      expiresAtIso: null,
      alerts,
      candidateMovementIds: [],
      ruleTrace,
    };
  }
  ruleTrace.push({ ruleId: 'RN-07A-CURRENCY', passed: true, detail: `Moneda consistente (${receiptCurrency}).` });

  const activeReceivingAccounts = receivingAccounts.filter((acc) => acc.isActive);
  const shouldCheckRecipient =
    activeReceivingAccounts.length > 0 &&
    ((receipt.extractedRecipientNorm !== null && receipt.ocrConfidence.nombreDestinatario >= 0.75) ||
      receipt.extractedAccountMask !== null);

  if (shouldCheckRecipient && !matchesReceivingAccount(receipt, activeReceivingAccounts)) {
    ruleTrace.push({
      ruleId: 'RN-06-RECIPIENT',
      passed: false,
      detail: `Destinatario "${receipt.extractedRecipientNorm ?? receipt.extractedAccountMask}" no coincide con cuentas activas del comercio.`,
    });
    alerts.push({
      code: 'DESTINATARIO_NO_COINCIDE',
      severity: 'ALTA',
      message: 'El destinatario o cuenta destino del comprobante no coincide con las cuentas configuradas del comercio.',
      evidence: {
        extractedRecipient: receipt.extractedRecipientNorm,
        extractedAccountMask: receipt.extractedAccountMask,
      },
    });
    return {
      rulesVersion: RECONCILIATION_RULES_VERSION,
      resultingStatus: 'SOSPECHOSO',
      verificationMethod: null,
      matchedMovementId: null,
      duplicateOfReceiptId: null,
      expiresAtIso: null,
      alerts,
      candidateMovementIds: [],
      ruleTrace,
    };
  }
  ruleTrace.push({ ruleId: 'RN-06-RECIPIENT', passed: true, detail: 'Destinatario/cuenta receptora validada.' });

  // ===========================================================================
  // ETAPA 4: Cruce contra Fuente de Verdad (MovimientosReales — RN-01, RN-02, RN-07b, RN-08)
  // ===========================================================================
  // Nunca considerar movimientos en CUARENTENA ni IGNORADO (RN-10)
  const trustedMovements = tenantMovements.filter(
    (m) => m.status !== 'CUARENTENA' && m.status !== 'IGNORADO',
  );

  const strongWindowMs = config.strongMatchWindowHours * 60 * 60 * 1000;
  const strictWindowMs = config.strictMatchWindowMinutes * 60 * 1000;
  const receiptAmountCents = receipt.extractedAmountCents!;

  // 4A. Nivel A — Búsqueda por Código de Operación
  if (receipt.extractedOpCodeNorm) {
    const opMatches = trustedMovements.filter((m) => {
      if (!m.operationCodeNorm) return false;
      if (m.operationCodeNorm !== receipt.extractedOpCodeNorm) return false;
      if (m.currency !== receiptCurrency) return false;
      if (!areEntitiesCompatible(receipt.extractedEntity!, m.entityCode)) return false;
      const diffMs = Math.abs(new Date(m.occurredAtIso).getTime() - receiptTimeMs);
      return diffMs <= strongWindowMs;
    });

    // Detección de FRAUDE CRÍTICO: mismo código de operación pero MONTO ALTERADO EN CAPTURA (RF-404 / RN-07b)
    const tamperedMatch = opMatches.find((m) => m.amountCents !== receiptAmountCents);
    if (tamperedMatch) {
      const receiptAmtStr = formatCentsToDecimal(receiptAmountCents);
      const bankAmtStr = formatCentsToDecimal(tamperedMatch.amountCents);
      ruleTrace.push({
        ruleId: 'RN-07B-TAMPERED-AMOUNT',
        passed: false,
        detail: `Fraude de monto alterado: captura muestra ${receiptCurrency} ${receiptAmtStr}, banco acreditó ${tamperedMatch.currency} ${bankAmtStr} (op=${tamperedMatch.operationCodeNorm}).`,
      });
      alerts.push({
        code: 'MONTO_ALTERADO_EN_CAPTURA',
        severity: 'CRITICA',
        message: `Posible comprobante editado: la captura indica ${receiptCurrency} ${receiptAmtStr}, pero el banco acreditó ${tamperedMatch.currency} ${bankAmtStr} para la operación ${tamperedMatch.operationCodeNorm}.`,
        evidence: {
          movementId: tamperedMatch.id,
          operationCode: tamperedMatch.operationCodeNorm,
          receiptAmount: receiptAmtStr,
          bankAmount: bankAmtStr,
        },
      });
      return {
        rulesVersion: RECONCILIATION_RULES_VERSION,
        resultingStatus: 'SOSPECHOSO',
        verificationMethod: null,
        matchedMovementId: null,
        duplicateOfReceiptId: null,
        expiresAtIso: null,
        alerts,
        candidateMovementIds: [tamperedMatch.id],
        ruleTrace,
      };
    }

    // Coincidencia exacta de monto + código de operación
    const exactOpMatches = opMatches.filter((m) => m.amountCents === receiptAmountCents);
    const availableExact = exactOpMatches.filter((m) => m.status === 'DISPONIBLE');

    if (availableExact.length === 1) {
      const matched = availableExact[0]!;
      ruleTrace.push({
        ruleId: 'RN-08-MATCH-LEVEL-A',
        passed: true,
        detail: `Conciliación exacta Nivel A con movimiento ${matched.id} (op=${matched.operationCodeNorm}).`,
      });
      appendOverpaymentSignalIfNeeded(alerts, order, matched.amountCents);
      return {
        rulesVersion: RECONCILIATION_RULES_VERSION,
        resultingStatus: 'VERIFICADO',
        verificationMethod: 'AUTO_NIVEL_A',
        matchedMovementId: matched.id,
        duplicateOfReceiptId: null,
        expiresAtIso: null,
        alerts,
        candidateMovementIds: [matched.id],
        ruleTrace,
      };
    }

    if (availableExact.length > 1) {
      ruleTrace.push({
        ruleId: 'RN-08-MATCH-LEVEL-A',
        passed: false,
        detail: `Múltiples movimientos disponibles (${availableExact.length}) coinciden con el mismo código y monto.`,
      });
      alerts.push({
        code: 'AMBIGUEDAD_MULTIPLE',
        severity: 'MEDIA',
        message: 'Existen múltiples abonos disponibles idénticos para esta operación. Seleccione el movimiento manualmente.',
        evidence: { candidateCount: availableExact.length },
      });
      return {
        rulesVersion: RECONCILIATION_RULES_VERSION,
        resultingStatus: 'SOSPECHOSO',
        verificationMethod: null,
        matchedMovementId: null,
        duplicateOfReceiptId: null,
        expiresAtIso: null,
        alerts,
        candidateMovementIds: availableExact.map((m) => m.id),
        ruleTrace,
      };
    }

    // Si existe coincidencia exacta pero el movimiento YA FUE CONSUMIDO por otro pago (RN-02)
    const alreadyConsumed = exactOpMatches.find(
      (m) => m.status === 'CONCILIADO' || m.status === 'CONCILIADO_MANUAL',
    );
    if (alreadyConsumed) {
      ruleTrace.push({
        ruleId: 'RN-02-MOVEMENT-EXCLUSIVITY',
        passed: false,
        detail: `El movimiento real ${alreadyConsumed.id} ya fue consumido por otro pago verificado.`,
      });
      alerts.push({
        code: 'DUP_MOVIMIENTO_YA_USADO',
        severity: 'CRITICA',
        message: 'El abono bancario correspondiente a este comprobante ya fue utilizado para verificar otro pedido.',
        evidence: { movementId: alreadyConsumed.id },
      });
      return {
        rulesVersion: RECONCILIATION_RULES_VERSION,
        resultingStatus: 'DUPLICADO',
        verificationMethod: null,
        matchedMovementId: null,
        duplicateOfReceiptId: null,
        expiresAtIso: null,
        alerts,
        candidateMovementIds: [alreadyConsumed.id],
        ruleTrace,
      };
    }
  }

  // 4B. Nivel B — Búsqueda sin código de operación comparable (ej. Yape: monto + emisor/cod_seg + ventana estricta + unicidad)
  const levelBBaseCandidates = trustedMovements.filter((m) => {
    if (m.status !== 'DISPONIBLE') return false;
    if (m.currency !== receiptCurrency) return false;
    if (m.amountCents !== receiptAmountCents) return false;
    if (!areEntitiesCompatible(receipt.extractedEntity!, m.entityCode)) return false;
    // Si ambos tienen código de operación y son distintos, no pueden emparejarse por Nivel B
    if (receipt.extractedOpCodeNorm && m.operationCodeNorm && receipt.extractedOpCodeNorm !== m.operationCodeNorm) {
      return false;
    }
    const diffMs = Math.abs(new Date(m.occurredAtIso).getTime() - receiptTimeMs);
    return diffMs <= strictWindowMs;
  });

  if (levelBBaseCandidates.length > 0) {
    const strongLevelBCandidates = levelBBaseCandidates.filter((m) => {
      // Señal fuerte 1: Código de seguridad Yape idéntico
      if (receipt.extractedSecurityCode && m.securityCode) {
        return receipt.extractedSecurityCode === m.securityCode;
      }
      // Señal fuerte 2: Similitud de nombre de emisor >= umbral (default 0.85)
      if (receipt.extractedSenderNorm && m.senderNameNorm) {
        return (
          computeNameSimilarity(receipt.extractedSenderNorm, m.senderNameNorm) >=
          config.senderSimilarityThreshold
        );
      }
      return false;
    });

    if (strongLevelBCandidates.length === 1) {
      const matched = strongLevelBCandidates[0]!;
      ruleTrace.push({
        ruleId: 'RN-08-MATCH-LEVEL-B',
        passed: true,
        detail: `Conciliación única Nivel B con movimiento ${matched.id} (monto exacto + emisor/código seguridad + ventana ±${config.strictMatchWindowMinutes}m).`,
      });
      appendOverpaymentSignalIfNeeded(alerts, order, matched.amountCents);
      return {
        rulesVersion: RECONCILIATION_RULES_VERSION,
        resultingStatus: 'VERIFICADO',
        verificationMethod: 'AUTO_NIVEL_B',
        matchedMovementId: matched.id,
        duplicateOfReceiptId: null,
        expiresAtIso: null,
        alerts,
        candidateMovementIds: [matched.id],
        ruleTrace,
      };
    }

    if (strongLevelBCandidates.length >= 2) {
      ruleTrace.push({
        ruleId: 'RN-08-MATCH-LEVEL-B-UNIQUENESS',
        passed: false,
        detail: `Ambigüedad Nivel B: ${strongLevelBCandidates.length} abonos disponibles cumplen el criterio en la ventana estricta.`,
      });
      alerts.push({
        code: 'AMBIGUEDAD_MULTIPLE',
        severity: 'MEDIA',
        message: `Se encontraron ${strongLevelBCandidates.length} abonos disponibles por el mismo monto dentro de la ventana de tiempo. Seleccione manualmente el abono correcto.`,
        evidence: { candidateCount: strongLevelBCandidates.length },
      });
      return {
        rulesVersion: RECONCILIATION_RULES_VERSION,
        resultingStatus: 'SOSPECHOSO',
        verificationMethod: null,
        matchedMovementId: null,
        duplicateOfReceiptId: null,
        expiresAtIso: null,
        alerts,
        candidateMovementIds: strongLevelBCandidates.map((m) => m.id),
        ruleTrace,
      };
    }

    // Si había >= 2 abonos del mismo monto en la ventana pero sin nombre/código que los distinga -> ambigüedad
    if (levelBBaseCandidates.length >= 2 && !receipt.extractedSenderNorm && !receipt.extractedSecurityCode) {
      ruleTrace.push({
        ruleId: 'RN-08-MATCH-LEVEL-B-UNIQUENESS',
        passed: false,
        detail: `Ambigüedad: ${levelBBaseCandidates.length} abonos del mismo monto sin datos suficientes de emisor para desambiguar.`,
      });
      alerts.push({
        code: 'AMBIGUEDAD_MULTIPLE',
        severity: 'MEDIA',
        message: 'Hay varios abonos del mismo monto en la ventana reciente y el comprobante no tiene datos suficientes para desambiguarlos automáticamente.',
        evidence: { candidateCount: levelBBaseCandidates.length },
      });
      return {
        rulesVersion: RECONCILIATION_RULES_VERSION,
        resultingStatus: 'SOSPECHOSO',
        verificationMethod: null,
        matchedMovementId: null,
        duplicateOfReceiptId: null,
        expiresAtIso: null,
        alerts,
        candidateMovementIds: levelBBaseCandidates.map((m) => m.id),
        ruleTrace,
      };
    }
  }

  // ===========================================================================
  // ETAPA 5 & 6: Sin Abono Real Aún -> PENDIENTE_ACREDITACION o Expirado (RN-01 / RN-09)
  // ===========================================================================
  const baseExpiresAtMs = receipt.expiresAtIso
    ? new Date(receipt.expiresAtIso).getTime()
    : new Date(receipt.createdAtIso).getTime() + config.pendingExpirationHours * 60 * 60 * 1000;
  const expiresAtIso = new Date(baseExpiresAtMs).toISOString();

  // Sugerir posibles movimientos disponibles de monto cercano para ayudar al revisor HITL
  const suggestedCandidates = trustedMovements
    .filter(
      (m) =>
        m.status === 'DISPONIBLE' &&
        m.currency === receiptCurrency &&
        Math.abs(new Date(m.occurredAtIso).getTime() - receiptTimeMs) <= strongWindowMs &&
        (m.amountCents === receiptAmountCents ||
          (receipt.extractedSenderNorm &&
            m.senderNameNorm &&
            computeNameSimilarity(receipt.extractedSenderNorm, m.senderNameNorm) >= 0.8)),
    )
    .slice(0, 5)
    .map((m) => m.id);

  if (now.getTime() >= baseExpiresAtMs) {
    ruleTrace.push({
      ruleId: 'RN-09-PENDING-EXPIRED',
      passed: false,
      detail: `Ventana de espera (${config.pendingExpirationHours}h) expirada sin recibir abono real acreditado.`,
    });
    alerts.push({
      code: 'SIN_ABONO_TRAS_VENTANA',
      severity: 'ALTA',
      message: `Han transcurrido más de ${config.pendingExpirationHours} horas sin registrarse un abono bancario coincidente.`,
      evidence: { expiresAtIso },
    });
    return {
      rulesVersion: RECONCILIATION_RULES_VERSION,
      resultingStatus: 'SOSPECHOSO',
      verificationMethod: null,
      matchedMovementId: null,
      duplicateOfReceiptId: null,
      expiresAtIso,
      alerts,
      candidateMovementIds: suggestedCandidates,
      ruleTrace,
    };
  }

  ruleTrace.push({
    ruleId: 'RN-01-AWAITING-REAL-CREDIT',
    passed: true,
    detail: `Comprobante sin duplicados ni anomalías bloqueantes, en espera de abono bancario real hasta ${expiresAtIso}.`,
  });

  return {
    rulesVersion: RECONCILIATION_RULES_VERSION,
    resultingStatus: 'PENDIENTE_ACREDITACION',
    verificationMethod: null,
    matchedMovementId: null,
    duplicateOfReceiptId: null,
    expiresAtIso,
    alerts,
    candidateMovementIds: suggestedCandidates,
    ruleTrace,
  };
}

function appendOverpaymentSignalIfNeeded(
  alerts: EvaluationAlert[],
  order: OrderRecord,
  newlyAccreditedCents: number,
): void {
  const remainingCents = Math.max(0, order.expectedAmountCents - order.verifiedAmountCents);
  if (newlyAccreditedCents > remainingCents) {
    const excessCents = newlyAccreditedCents - remainingCents;
    alerts.push({
      code: 'SOBREPAGO',
      severity: 'INFO',
      message: `El monto acreditado supera el saldo pendiente del pedido en ${order.currency} ${formatCentsToDecimal(excessCents)}.`,
      evidence: {
        expectedAmount: formatCentsToDecimal(order.expectedAmountCents),
        previouslyVerified: formatCentsToDecimal(order.verifiedAmountCents),
        newlyAccredited: formatCentsToDecimal(newlyAccreditedCents),
        excessAmount: formatCentsToDecimal(excessCents),
      },
    });
  }
}
