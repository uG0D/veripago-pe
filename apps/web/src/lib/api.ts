export type EstadoPago =
  | 'EN_PROCESO'
  | 'VERIFICADO'
  | 'PENDIENTE_ACREDITACION'
  | 'DUPLICADO'
  | 'SOSPECHOSO'
  | 'RECHAZADO';

export type EstadoPedido =
  | 'PENDIENTE_PAGO'
  | 'PAGO_PARCIAL'
  | 'PAGADO'
  | 'EN_REVISION'
  | 'DESPACHADO'
  | 'CANCELADO';

export type EstadoMovimiento =
  | 'CUARENTENA'
  | 'DISPONIBLE'
  | 'CONCILIADO'
  | 'CONCILIADO_MANUAL'
  | 'IGNORADO';

export type EntityCode = 'YAPE' | 'PLIN' | 'BCP' | 'INTERBANK' | 'BBVA' | 'SCOTIABANK' | 'OTRO';

export interface AuthSessionUser {
  id: string;
  email: string;
  fullName: string;
  role: 'ADMIN' | 'OPERADOR';
}

export interface AuthTenant {
  id: string;
  name: string;
  baseCurrency: string;
  timezone: string;
  inboundEmailSlug: string;
  inboundEmailAddress: string;
  dispatchPolicy: 'STRICT' | 'FLEXIBLE_AUDITED';
  reconciliationConfig: {
    strongMatchWindowHours: number;
    strictMatchWindowMinutes: number;
    pendingExpirationHours: number;
    phashMaxHammingDistance: number;
    senderSimilarityThreshold: number;
    operatorCanApproveLinked?: boolean;
  };
}

export interface OrderDTO {
  id: string;
  orderCode: string;
  customerName: string;
  channel: 'WHATSAPP' | 'INSTAGRAM' | 'OTRO';
  chatReference: string | null;
  expectedAmountCents: number;
  verifiedAmountCents: number;
  currency: string;
  status: EstadoPedido;
  dispatchedWithoutFullPayment: boolean;
  dispatchedAtIso: string | null;
  createdAtIso: string;
}

export interface ReceiptDTO {
  id: string;
  orderId: string;
  sourceChannel: string;
  ocrStatus: string;
  extractedAmountCents: number | null;
  extractedCurrency: string | null;
  extractedOccurredAtIso: string | null;
  extractedEntity: EntityCode | null;
  extractedOpCodeNorm: string | null;
  extractedSecurityCode: string | null;
  extractedSenderNorm: string | null;
  extractedRecipientNorm: string | null;
  extractedAccountMask: string | null;
  ocrConfidence: Record<string, number>;
  anomalySignals: Array<{ code: string; severity: string; message: string }>;
  manualCorrections: Array<{
    correctedAtIso: string;
    previousValues: Record<string, unknown>;
    newValues: Record<string, unknown>;
    note?: string;
  }>;
  status: EstadoPago;
  verificationMethod: string | null;
  matchedMovementId: string | null;
  duplicateOfReceiptId: string | null;
  expiresAtIso: string | null;
  resolutionReason: string | null;
  resolutionNote: string | null;
  createdAtIso: string;
}

export interface MovementDTO {
  id: string;
  sourceType: 'EMAIL' | 'CSV_IMPORT';
  entityCode: EntityCode;
  operationCodeNorm: string | null;
  securityCode: string | null;
  amountCents: number;
  currency: string;
  occurredAtIso: string;
  senderNameRaw: string | null;
  senderNameNorm: string | null;
  status: EstadoMovimiento;
  createdAtIso: string;
}

export interface ReceiptDetailDTO {
  receipt: ReceiptDTO;
  imageUrl: string;
  order: OrderDTO;
  latestEvaluation: {
    rulesVersion: string;
    resultingStatus: EstadoPago;
    alerts: Array<{
      code: string;
      severity: string;
      message: string;
      evidence?: Record<string, unknown>;
    }>;
    ruleTrace: Array<{ ruleId: string; passed: boolean; detail: string }>;
    durationMs: number;
  } | null;
  matchedMovement: MovementDTO | null;
  duplicateOriginal: {
    receipt: ReceiptDTO;
    orderCode: string;
    imageUrl: string;
  } | null;
  availableCandidateMovements: MovementDTO[];
}

export interface CashCloseSummaryDTO {
  currency: string;
  period: { fromIso: string; toIso: string };
  totals: {
    autoVerifiedAmount: string;
    manualLinkedAmount: string;
    manualOverrideWithoutMovementAmount: string;
    pendingAccreditationAmount: string;
    orphanBankMovementsAmount: string;
    totalRealBankCreditsAmount: string;
    blockedFraudAmount: string;
    blockedFraudCount: number;
    dispatchedWithoutFullPaymentCount: number;
  };
  reconciliationCheck: {
    formula: string;
    balanced: boolean;
    differenceCents: number;
  };
  byEntity: Array<{
    entityCode: EntityCode;
    verifiedCount: number;
    verifiedAmount: string;
    orphanCount: number;
    orphanAmount: string;
  }>;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const isFormData = init?.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...((init?.headers as Record<string, string>) ?? {}),
  };

  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (!res.ok) {
    let code = 'HTTP_ERROR';
    let message = `Error ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: { code?: string; message?: string } };
      code = errJson.error?.code ?? code;
      message = errJson.error?.message ?? message;
    } catch {
      // ignore parse failure
    }
    throw new ApiError(res.status, code, message);
  }

  return (await res.json()) as T;
}

export function formatMoneyCents(cents: number | null | undefined, currency = 'PEN'): string {
  const sym = currency === 'USD' ? 'US$' : 'S/';
  if (cents === null || cents === undefined) return `${sym} --`;
  const val = cents / 100;
  return `${sym} ${val.toLocaleString('es-PE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatMoneyString(amount: string | null | undefined, currency = 'PEN'): string {
  const sym = currency === 'USD' ? 'US$' : 'S/';
  const num = Number(amount ?? 0);
  return `${sym} ${num.toLocaleString('es-PE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatDateTimePeru(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('es-PE', {
      timeZone: 'America/Lima',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function getTodayLimaDateStr(): string {
  const nowLima = new Date(Date.now() - 5 * 60 * 60 * 1000);
  return nowLima.toISOString().slice(0, 10);
}
