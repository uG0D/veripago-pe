import { z } from 'zod';
import type {
  AlertCode,
  AlertSeverity,
  AnomalySignal,
  CurrencyCode,
  EntityCode,
  EstadoMovimiento,
  EstadoPago,
  EstadoPedido,
  OcrFieldConfidence,
  OcrStatus,
  VerificationMethod,
} from '../schemas/domain.js';

export const RECONCILIATION_RULES_VERSION = 'pe-antifraud-v1.0';

export type UserRole = 'ADMIN' | 'OPERADOR';
export type DispatchPolicy = 'STRICT' | 'FLEXIBLE_AUDITED';

export interface TenantReconciliationConfig {
  strongMatchWindowHours: number; // default 24
  strictMatchWindowMinutes: number; // default 15
  pendingExpirationHours: number; // default 24 (2..72)
  phashMaxHammingDistance: number; // default 5
  senderSimilarityThreshold: number; // default 0.85
  dispatchPolicy: DispatchPolicy; // default STRICT
  operatorCanApproveLinked: boolean; // default false
}

export const DEFAULT_TENANT_RECONCILIATION_CONFIG: TenantReconciliationConfig = {
  strongMatchWindowHours: 24,
  strictMatchWindowMinutes: 15,
  pendingExpirationHours: 24,
  phashMaxHammingDistance: 5,
  senderSimilarityThreshold: 0.85,
  dispatchPolicy: 'STRICT',
  operatorCanApproveLinked: false,
};

export interface ReceivingAccountRecord {
  id: string;
  tenantId: string;
  entityCode: EntityCode;
  accountType: 'BILLETERA' | 'CUENTA_BANCARIA';
  holderName: string;
  holderNameNorm: string;
  holderAliasesNorm: string[];
  accountMask: string | null;
  currency: CurrencyCode;
  isActive: boolean;
}

export interface OrderRecord {
  id: string;
  tenantId: string;
  orderCode: string;
  customerName: string;
  channel: 'WHATSAPP' | 'INSTAGRAM' | 'OTRO';
  chatReference: string | null;
  expectedAmountCents: number;
  verifiedAmountCents: number;
  currency: CurrencyCode;
  status: EstadoPedido;
  dispatchedWithoutFullPayment: boolean;
  dispatchedAtIso: string | null;
  dispatchedBy: string | null;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface BankMovementRecord {
  id: string;
  tenantId: string;
  sourceType: 'EMAIL' | 'CSV_IMPORT';
  entityCode: EntityCode;
  operationCodeNorm: string | null;
  securityCode: string | null;
  amountCents: number;
  currency: CurrencyCode;
  occurredAtIso: string;
  senderNameRaw: string | null;
  senderNameNorm: string | null;
  accountMask: string | null;
  dedupFingerprint: string;
  status: EstadoMovimiento;
  createdAtIso: string;
}

export interface ManualOcrCorrectionEntry {
  correctedAtIso: string;
  actorUserId: string;
  previousValues: Record<string, unknown>;
  newValues: Record<string, unknown>;
  note?: string;
}

export interface PaymentReceiptRecord {
  id: string;
  tenantId: string;
  orderId: string;
  sourceChannel: 'WEB_UPLOAD' | 'WEBHOOK';
  externalMessageId: string | null;
  sha256Hash: string;
  perceptualHash: string | null;
  ocrStatus: OcrStatus;
  extractedAmountCents: number | null;
  extractedCurrency: CurrencyCode | null;
  extractedOccurredAtIso: string | null;
  extractedEntity: EntityCode | null;
  extractedOpCodeNorm: string | null;
  extractedSecurityCode: string | null;
  extractedSenderNorm: string | null;
  extractedRecipientNorm: string | null;
  extractedAccountMask: string | null;
  ocrConfidence: OcrFieldConfidence;
  anomalySignals: AnomalySignal[];
  manualCorrections: ManualOcrCorrectionEntry[];
  status: EstadoPago;
  verificationMethod: VerificationMethod | null;
  matchedMovementId: string | null;
  duplicateOfReceiptId: string | null;
  expiresAtIso: string | null;
  resolvedBy: string | null;
  resolvedAtIso: string | null;
  resolutionReason: string | null;
  resolutionNote: string | null;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface EvaluationAlert {
  code: AlertCode;
  severity: AlertSeverity;
  message: string;
  evidence?: Record<string, unknown>;
}

export interface RuleTraceStep {
  ruleId: string;
  passed: boolean;
  detail: string;
}

export type EvaluationTriggerType =
  | 'INITIAL_OCR'
  | 'DEFERRED_MOVEMENT'
  | 'OCR_CORRECTION'
  | 'EXPIRATION_JOB'
  | 'MANUAL_REEVAL';

export interface ReconciliationEvaluationRecord {
  id: string;
  tenantId: string;
  receiptId: string;
  triggerType: EvaluationTriggerType;
  rulesVersion: string;
  resultingStatus: EstadoPago;
  alerts: EvaluationAlert[];
  candidateMovementIds: string[];
  ruleTrace: RuleTraceStep[];
  durationMs: number;
  createdAtIso: string;
}

export interface ReconciliationDecision {
  rulesVersion: string;
  resultingStatus: EstadoPago;
  verificationMethod: VerificationMethod | null;
  matchedMovementId: string | null;
  duplicateOfReceiptId: string | null;
  expiresAtIso: string | null;
  alerts: EvaluationAlert[];
  candidateMovementIds: string[];
  ruleTrace: RuleTraceStep[];
}

export interface AuditLogEntry {
  id: string;
  tenantId: string;
  actorUserId: string | null;
  actorRole: UserRole | 'SISTEMA';
  action: string;
  entityType: 'PAYMENT_RECEIPT' | 'BANK_MOVEMENT' | 'ORDER' | 'TENANT';
  entityId: string;
  previousState: Record<string, unknown> | null;
  newState: Record<string, unknown> | null;
  reasonCode: string | null;
  note: string | null;
  correlationId: string;
  createdAtIso: string;
}

export interface NotificationRecord {
  id: string;
  tenantId: string;
  userId: string | null;
  type: string;
  severity: 'INFO' | 'MEDIA' | 'ALTA' | 'CRITICA';
  title: string;
  body: string;
  entityType: 'PAYMENT_RECEIPT' | 'BANK_MOVEMENT' | 'ORDER';
  entityId: string;
  readAtIso: string | null;
  createdAtIso: string;
}

export interface ActorContext {
  userId: string;
  role: UserRole;
  correlationId?: string;
}

export const ResolutionReasonCodeSchema = z.enum([
  'COMPROBANTE_EDITADO',
  'COMPROBANTE_REUTILIZADO',
  'SIN_ABONO_EN_BANCO',
  'ERROR_CLIENTE',
  'IMAGEN_NO_VALIDA',
  'AMBIGUEDAD_RESUELTA_MANUAL',
  'VERIFICADO_EN_APP_BANCARIA',
  'FALSO_POSITIVO_PHASH',
  'ERROR_VINCULACION_PREVIA',
  'DESPACHO_AUTORIZADO_EXCEPCION',
]);
export type ResolutionReasonCode = z.infer<typeof ResolutionReasonCodeSchema>;

export const HitlResolveCommandSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('APPROVE_LINK'),
    movementId: z.string().min(1),
    reasonCode: ResolutionReasonCodeSchema,
    note: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal('MANUAL_OVERRIDE'),
    movementId: z.string().min(1).nullable().optional(),
    reasonCode: ResolutionReasonCodeSchema,
    note: z.string().min(3).max(500),
  }),
  z.object({
    action: z.literal('REJECT'),
    reasonCode: ResolutionReasonCodeSchema,
    note: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal('UNLINK'),
    reasonCode: ResolutionReasonCodeSchema,
    note: z.string().min(3).max(500),
  }),
]);
export type HitlResolveCommand = z.infer<typeof HitlResolveCommandSchema>;

export interface OcrCorrectionPatch {
  extractedAmountCents?: number;
  extractedCurrency?: CurrencyCode;
  extractedOccurredAtIso?: string;
  extractedEntity?: EntityCode;
  extractedOpCodeNorm?: string | null;
  extractedSecurityCode?: string | null;
  extractedSenderNorm?: string | null;
  extractedRecipientNorm?: string | null;
  extractedAccountMask?: string | null;
  note?: string;
}

export interface CashCloseEntityBreakdown {
  entityCode: EntityCode;
  verifiedCount: number;
  verifiedAmount: string;
  verifiedAmountCents: number;
  orphanCount: number;
  orphanAmount: string;
  orphanAmountCents: number;
}

export interface CashCloseSummary {
  currency: CurrencyCode;
  period: { fromIso: string; toIso: string };
  totals: {
    autoVerifiedAmount: string;
    autoVerifiedAmountCents: number;
    manualLinkedAmount: string;
    manualLinkedAmountCents: number;
    manualOverrideWithoutMovementAmount: string;
    manualOverrideWithoutMovementAmountCents: number;
    pendingAccreditationAmount: string;
    pendingAccreditationAmountCents: number;
    orphanBankMovementsAmount: string;
    orphanBankMovementsAmountCents: number;
    totalRealBankCreditsAmount: string;
    totalRealBankCreditsAmountCents: number;
    blockedFraudAmount: string;
    blockedFraudAmountCents: number;
    blockedFraudCount: number;
    dispatchedWithoutFullPaymentCount: number;
  };
  reconciliationCheck: {
    formula: string;
    balanced: boolean;
    differenceCents: number;
  };
  byEntity: CashCloseEntityBreakdown[];
}
