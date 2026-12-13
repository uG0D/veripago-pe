'use client';

import type { EntityCode, EstadoMovimiento, EstadoPago, EstadoPedido } from '@/lib/api';

const PAYMENT_STYLES: Record<EstadoPago, { label: string; cls: string }> = {
  VERIFICADO: {
    label: 'Verificado',
    cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20',
  },
  PENDIENTE_ACREDITACION: {
    label: 'Pend. acreditación',
    cls: 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-600/25',
  },
  DUPLICADO: {
    label: 'Duplicado',
    cls: 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-600/25 font-semibold',
  },
  SOSPECHOSO: {
    label: 'Sospechoso',
    cls: 'bg-red-50 text-red-700 ring-1 ring-inset ring-red-600/25 font-semibold',
  },
  RECHAZADO: {
    label: 'Rechazado',
    cls: 'bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-500/20',
  },
  EN_PROCESO: {
    label: 'Analizando...',
    cls: 'bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-600/20',
  },
};

const ORDER_STYLES: Record<EstadoPedido, { label: string; cls: string }> = {
  PAGADO: {
    label: 'Pagado',
    cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20',
  },
  PAGO_PARCIAL: {
    label: 'Pago parcial',
    cls: 'bg-indigo-50 text-indigo-700 ring-1 ring-inset ring-indigo-600/20',
  },
  PENDIENTE_PAGO: {
    label: 'Pend. pago',
    cls: 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-600/20',
  },
  EN_REVISION: {
    label: 'En revisión',
    cls: 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-600/25 font-semibold',
  },
  DESPACHADO: {
    label: 'Despachado',
    cls: 'bg-slate-900 text-white',
  },
  CANCELADO: {
    label: 'Cancelado',
    cls: 'bg-slate-100 text-slate-500 line-through',
  },
};

const MOVEMENT_STYLES: Record<EstadoMovimiento, { label: string; cls: string }> = {
  DISPONIBLE: {
    label: 'Disponible (Huérfano)',
    cls: 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-600/25',
  },
  CONCILIADO: {
    label: 'Conciliado auto',
    cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20',
  },
  CONCILIADO_MANUAL: {
    label: 'Conciliado manual',
    cls: 'bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-600/20',
  },
  CUARENTENA: {
    label: 'Cuarentena (Spoofing)',
    cls: 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-600/30 font-semibold',
  },
  IGNORADO: {
    label: 'Ignorado',
    cls: 'bg-slate-100 text-slate-500 ring-1 ring-inset ring-slate-400/20',
  },
};

const ENTITY_STYLES: Record<EntityCode, string> = {
  YAPE: 'bg-purple-50 text-purple-800 border-purple-200',
  PLIN: 'bg-cyan-50 text-cyan-800 border-cyan-200',
  BCP: 'bg-blue-50 text-blue-900 border-blue-200',
  INTERBANK: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  BBVA: 'bg-sky-50 text-sky-900 border-sky-200',
  SCOTIABANK: 'bg-red-50 text-red-800 border-red-200',
  OTRO: 'bg-slate-100 text-slate-700 border-slate-200',
};

export function PaymentStatusBadge({ status }: { status: EstadoPago }) {
  const cfg = PAYMENT_STYLES[status] ?? PAYMENT_STYLES.EN_PROCESO;
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
}

export function OrderStatusBadge({ status }: { status: EstadoPedido }) {
  const cfg = ORDER_STYLES[status] ?? ORDER_STYLES.PENDIENTE_PAGO;
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
}

export function MovementStatusBadge({ status }: { status: EstadoMovimiento }) {
  const cfg = MOVEMENT_STYLES[status] ?? MOVEMENT_STYLES.DISPONIBLE;
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
}

export function EntityBadge({ entity }: { entity: EntityCode | null | undefined }) {
  const code = entity ?? 'OTRO';
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold tracking-wide ${ENTITY_STYLES[code]}`}
    >
      {code}
    </span>
  );
}
