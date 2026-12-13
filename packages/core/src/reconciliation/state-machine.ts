import type { AlertCode, EstadoMovimiento, EstadoPago, EstadoPedido } from '../schemas/domain.js';
import type {
  ActorContext,
  DispatchPolicy,
  HitlResolveCommand,
  OrderRecord,
  PaymentReceiptRecord,
  TenantReconciliationConfig,
} from './types.js';

// =============================================================================
// Matriz de Transiciones Permitidas (ENT-01 Sección 2 — Cero Ambigüedad)
// =============================================================================

const ALLOWED_PAYMENT_TRANSITIONS: Record<EstadoPago, readonly EstadoPago[]> = {
  EN_PROCESO: ['VERIFICADO', 'PENDIENTE_ACREDITACION', 'DUPLICADO', 'SOSPECHOSO'],
  PENDIENTE_ACREDITACION: ['VERIFICADO', 'SOSPECHOSO', 'DUPLICADO', 'RECHAZADO'],
  SOSPECHOSO: ['VERIFICADO', 'PENDIENTE_ACREDITACION', 'DUPLICADO', 'RECHAZADO'],
  DUPLICADO: ['VERIFICADO', 'RECHAZADO'],
  VERIFICADO: ['SOSPECHOSO'], // Solo desvinculación manual por ADMIN
  RECHAZADO: ['EN_PROCESO'], // Solo reapertura excepcional por ADMIN
};

const ALLOWED_MOVEMENT_TRANSITIONS: Record<EstadoMovimiento, readonly EstadoMovimiento[]> = {
  CUARENTENA: ['DISPONIBLE', 'IGNORADO'],
  DISPONIBLE: ['CONCILIADO', 'CONCILIADO_MANUAL', 'IGNORADO'],
  CONCILIADO: ['DISPONIBLE'],
  CONCILIADO_MANUAL: ['DISPONIBLE'],
  IGNORADO: ['DISPONIBLE'],
};

const CRITICAL_FRAUD_ALERTS = new Set<AlertCode>([
  'DUP_HASH_EXACTO',
  'DUP_CODIGO_OPERACION',
  'DUP_IMAGEN_SIMILAR',
  'DUP_MOVIMIENTO_YA_USADO',
  'MONTO_ALTERADO_EN_CAPTURA',
]);

export function canTransitionPaymentStatus(from: EstadoPago, to: EstadoPago): boolean {
  if (from === to) return true;
  return ALLOWED_PAYMENT_TRANSITIONS[from].includes(to);
}

export function assertPaymentTransition(from: EstadoPago, to: EstadoPago): void {
  if (!canTransitionPaymentStatus(from, to)) {
    throw new Error(`Transición de EstadoPago no permitida: ${from} -> ${to}`);
  }
}

export function canTransitionMovementStatus(from: EstadoMovimiento, to: EstadoMovimiento): boolean {
  if (from === to) return true;
  return ALLOWED_MOVEMENT_TRANSITIONS[from].includes(to);
}

export function assertMovementTransition(from: EstadoMovimiento, to: EstadoMovimiento): void {
  if (!canTransitionMovementStatus(from, to)) {
    throw new Error(`Transición de EstadoMovimiento no permitida: ${from} -> ${to}`);
  }
}

/**
 * Recalcula el estado financiero del pedido a partir de todos sus comprobantes asociados.
 * Invariante Financiero (ENT-01 Sección 2.3):
 * `verifiedAmountCents` suma EXCLUSIVAMENTE comprobantes en estado `VERIFICADO`
 * (usando el monto real del movimiento vinculado cuando existe).
 */
export function recalculateOrderFinancialState(
  order: OrderRecord,
  receipts: readonly PaymentReceiptRecord[],
  movementAmountsById: ReadonlyMap<string, number>,
): { verifiedAmountCents: number; status: EstadoPedido } {
  // Si el pedido ya está despachado o cancelado, recalcula monto verificado pero conserva estado logístico final
  let verifiedAmountCents = 0;
  let hasOpenReviewAlert = false;

  for (const r of receipts) {
    if (r.status === 'VERIFICADO') {
      const accreditedCents =
        (r.matchedMovementId ? movementAmountsById.get(r.matchedMovementId) : undefined) ??
        r.extractedAmountCents ??
        0;
      verifiedAmountCents += Math.max(0, accreditedCents);
    } else if (r.status === 'SOSPECHOSO' || r.status === 'DUPLICADO') {
      hasOpenReviewAlert = true;
    }
  }

  if (order.status === 'DESPACHADO' || order.status === 'CANCELADO') {
    return { verifiedAmountCents, status: order.status };
  }

  // Prioridad 1: Cualquier comprobante abierto en SOSPECHOSO o DUPLICADO fuerza EN_REVISION (RN-15)
  if (hasOpenReviewAlert) {
    return { verifiedAmountCents, status: 'EN_REVISION' };
  }

  // Prioridad 2: Comparación de monto verificado vs esperado (soporta pagos parciales RF-407)
  if (verifiedAmountCents >= order.expectedAmountCents) {
    return { verifiedAmountCents, status: 'PAGADO' };
  }
  if (verifiedAmountCents > 0) {
    return { verifiedAmountCents, status: 'PAGO_PARCIAL' };
  }
  return { verifiedAmountCents: 0, status: 'PENDIENTE_PAGO' };
}

export interface PermissionCheckResult {
  allowed: boolean;
  code?: string;
  reason?: string;
}

/**
 * Valida segregación de funciones RBAC para acciones Human-in-the-Loop (RN-11 / RN-12 / Matriz 3.1).
 */
export function validateHitlResolutionPermission(
  actor: ActorContext,
  receipt: PaymentReceiptRecord,
  activeAlerts: readonly AlertCode[],
  command: HitlResolveCommand,
  config: TenantReconciliationConfig,
): PermissionCheckResult {
  if (command.action === 'REJECT') {
    if (receipt.status === 'VERIFICADO') {
      return {
        allowed: false,
        code: 'CANNOT_REJECT_VERIFIED',
        reason: 'Un pago VERIFICADO debe desvincularse (UNLINK) por un ADMIN antes de rechazarse.',
      };
    }
    return { allowed: true };
  }

  if (command.action === 'UNLINK') {
    if (actor.role !== 'ADMIN') {
      return {
        allowed: false,
        code: 'FORBIDDEN_ADMIN_ONLY',
        reason: 'Solo el rol ADMIN puede desvincular un pago ya VERIFICADO (RN-12).',
      };
    }
    if (receipt.status !== 'VERIFICADO') {
      return {
        allowed: false,
        code: 'INVALID_STATE_FOR_UNLINK',
        reason: `Solo se puede desvincular un pago en estado VERIFICADO (actual: ${receipt.status}).`,
      };
    }
    return { allowed: true };
  }

  if (command.action === 'MANUAL_OVERRIDE') {
    if (actor.role !== 'ADMIN') {
      return {
        allowed: false,
        code: 'FORBIDDEN_ADMIN_ONLY',
        reason: 'Solo el rol ADMIN puede aprobar por MANUAL_OVERRIDE o revertir un DUPLICADO (RN-12).',
      };
    }
    return { allowed: true };
  }

  // command.action === 'APPROVE_LINK'
  if (receipt.status === 'DUPLICADO') {
    return {
      allowed: false,
      code: 'DUPLICATE_REQUIRES_ADMIN_OVERRIDE',
      reason: 'Un comprobante DUPLICADO solo puede revertirse mediante MANUAL_OVERRIDE por un ADMIN (RN-12).',
    };
  }

  const hasCriticalAlert = activeAlerts.some((c) => CRITICAL_FRAUD_ALERTS.has(c));
  if (actor.role === 'OPERADOR') {
    if (!config.operatorCanApproveLinked) {
      return {
        allowed: false,
        code: 'FORBIDDEN_OPERATOR_APPROVAL_DISABLED',
        reason: 'La aprobación manual por operadores está deshabilitada en la configuración del comercio.',
      };
    }
    if (hasCriticalAlert) {
      return {
        allowed: false,
        code: 'FORBIDDEN_CRITICAL_ALERT_ADMIN_ONLY',
        reason: 'Solo un ADMIN puede aprobar pagos con alertas críticas de fraude (MONTO_ALTERADO / DUPLICADO).',
      };
    }
  }

  return { allowed: true };
}

export interface DispatchGuardResult {
  allowed: boolean;
  code?: string;
  reason?: string;
  flaggedWithoutFullPayment: boolean;
}

/**
 * Evalúa guardrails antifraude antes de marcar un pedido como DESPACHADO (RN-15 / ADR-06).
 */
export function evaluateDispatchGuard(params: {
  order: OrderRecord;
  receipts: readonly PaymentReceiptRecord[];
  dispatchPolicy: DispatchPolicy;
  explicitOverrideReason?: string;
}): DispatchGuardResult {
  const { order, receipts, dispatchPolicy, explicitOverrideReason } = params;

  if (order.status === 'CANCELADO') {
    return {
      allowed: false,
      code: 'ORDER_CANCELLED',
      reason: 'No se puede despachar un pedido cancelado.',
      flaggedWithoutFullPayment: false,
    };
  }

  if (order.status === 'DESPACHADO') {
    return {
      allowed: false,
      code: 'ORDER_ALREADY_DISPATCHED',
      reason: 'El pedido ya fue marcado como DESPACHADO.',
      flaggedWithoutFullPayment: false,
    };
  }

  // Bloqueo duro incondicional (RN-15): aplica SIEMPRE sin importar modo STRICT o FLEXIBLE_AUDITED
  const blockingAlerts = receipts.filter((r) => r.status === 'DUPLICADO' || r.status === 'SOSPECHOSO');
  if (blockingAlerts.length > 0 || order.status === 'EN_REVISION') {
    return {
      allowed: false,
      code: 'DISPATCH_BLOCKED_ACTIVE_ALERT',
      reason:
        'Despacho bloqueado: el pedido tiene uno o más comprobantes en estado DUPLICADO o SOSPECHOSO sin resolver (RN-15).',
      flaggedWithoutFullPayment: false,
    };
  }

  // Camino feliz: pedido completamente pagado y verificado
  if (order.status === 'PAGADO') {
    return { allowed: true, flaggedWithoutFullPayment: false };
  }

  // Pedido en PENDIENTE_PAGO o PAGO_PARCIAL (ej. comprobantes en PENDIENTE_ACREDITACION)
  if (dispatchPolicy === 'STRICT') {
    return {
      allowed: false,
      code: 'DISPATCH_BLOCKED_STRICT_POLICY',
      reason:
        'Política estricta activa: el pedido debe estar completamente PAGADO y verificado en banco antes del despacho (ADR-06).',
      flaggedWithoutFullPayment: false,
    };
  }

  // Modo FLEXIBLE_AUDITED: requiere motivo explícito para dejar traza auditada
  if (!explicitOverrideReason || explicitOverrideReason.trim().length < 3) {
    return {
      allowed: false,
      code: 'DISPATCH_OVERRIDE_REASON_REQUIRED',
      reason:
        'El pedido no está completamente pagado. En modo FLEXIBLE_AUDITED debe registrar un motivo obligatorio para despachar.',
      flaggedWithoutFullPayment: false,
    };
  }

  return {
    allowed: true,
    flaggedWithoutFullPayment: true,
  };
}
