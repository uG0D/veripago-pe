'use client';

import type { EntityCode, EstadoMovimiento, EstadoPago, EstadoPedido } from '@/lib/api';

interface BadgeSpec {
  label: string;
  dot: string;
  cls: string;
}

const PAYMENT_STYLES: Record<EstadoPago, BadgeSpec> = {
  VERIFICADO: {
    label: 'Verificado',
    dot: 'bg-emerald-600 dark:bg-emerald-400',
    cls: 'border-emerald-200/80 bg-emerald-50/70 text-emerald-800 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300',
  },
  PENDIENTE_ACREDITACION: {
    label: 'Pend. acreditación',
    dot: 'bg-amber-600 dark:bg-amber-400',
    cls: 'border-amber-200/80 bg-amber-50/70 text-amber-900 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300',
  },
  DUPLICADO: {
    label: 'Duplicado',
    dot: 'bg-rose-600 dark:bg-rose-400',
    cls: 'border-rose-200/90 bg-rose-50/80 text-rose-800 font-semibold dark:border-rose-500/30 dark:bg-rose-500/12 dark:text-rose-300',
  },
  SOSPECHOSO: {
    label: 'Sospechoso',
    dot: 'bg-rose-600 dark:bg-rose-400',
    cls: 'border-rose-200/90 bg-rose-50/80 text-rose-800 font-semibold dark:border-rose-500/30 dark:bg-rose-500/12 dark:text-rose-300',
  },
  RECHAZADO: {
    label: 'Rechazado',
    dot: 'bg-[var(--ink-muted)]',
    cls: 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]',
  },
  EN_PROCESO: {
    label: 'Analizando...',
    dot: 'bg-teal-600 dark:bg-teal-400',
    cls: 'border-teal-200/80 bg-teal-50/70 text-teal-800 dark:border-teal-500/25 dark:bg-teal-500/10 dark:text-teal-300',
  },
};

const ORDER_STYLES: Record<EstadoPedido, BadgeSpec> = {
  PAGADO: {
    label: 'Pagado',
    dot: 'bg-emerald-600 dark:bg-emerald-400',
    cls: 'border-emerald-200/80 bg-emerald-50/70 text-emerald-800 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300',
  },
  PAGO_PARCIAL: {
    label: 'Pago parcial',
    dot: 'bg-teal-600 dark:bg-teal-400',
    cls: 'border-teal-200/80 bg-teal-50/70 text-teal-900 dark:border-teal-500/25 dark:bg-teal-500/10 dark:text-teal-300',
  },
  PENDIENTE_PAGO: {
    label: 'Pend. pago',
    dot: 'bg-amber-600 dark:bg-amber-400',
    cls: 'border-amber-200/80 bg-amber-50/70 text-amber-900 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300',
  },
  EN_REVISION: {
    label: 'En revisión',
    dot: 'bg-rose-600 dark:bg-rose-400',
    cls: 'border-rose-200/90 bg-rose-50/80 text-rose-800 font-semibold dark:border-rose-500/30 dark:bg-rose-500/12 dark:text-rose-300',
  },
  DESPACHADO: {
    label: 'Despachado',
    dot: 'bg-[var(--ink-primary)]',
    cls: 'border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--ink-primary)] font-medium',
  },
  CANCELADO: {
    label: 'Cancelado',
    dot: 'bg-[var(--ink-muted)]',
    cls: 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--ink-muted)] line-through',
  },
};

const MOVEMENT_STYLES: Record<EstadoMovimiento, BadgeSpec> = {
  DISPONIBLE: {
    label: 'Disponible (Huérfano)',
    dot: 'bg-amber-600 dark:bg-amber-400',
    cls: 'border-amber-200/80 bg-amber-50/70 text-amber-900 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300',
  },
  CONCILIADO: {
    label: 'Conciliado auto',
    dot: 'bg-emerald-600 dark:bg-emerald-400',
    cls: 'border-emerald-200/80 bg-emerald-50/70 text-emerald-800 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300',
  },
  CONCILIADO_MANUAL: {
    label: 'Conciliado manual',
    dot: 'bg-teal-600 dark:bg-teal-400',
    cls: 'border-teal-200/80 bg-teal-50/70 text-teal-800 dark:border-teal-500/25 dark:bg-teal-500/10 dark:text-teal-300',
  },
  CUARENTENA: {
    label: 'Cuarentena (Spoofing)',
    dot: 'bg-rose-600 dark:bg-rose-400',
    cls: 'border-rose-200/90 bg-rose-50/80 text-rose-800 font-semibold dark:border-rose-500/30 dark:bg-rose-500/12 dark:text-rose-300',
  },
  IGNORADO: {
    label: 'Ignorado',
    dot: 'bg-[var(--ink-muted)]',
    cls: 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--ink-muted)]',
  },
};

const ENTITY_DOT: Record<EntityCode, string> = {
  YAPE: 'bg-[#742284] dark:bg-[#c084fc]',
  PLIN: 'bg-[#0891b2] dark:bg-[#22d3ee]',
  BCP: 'bg-[#ea580c] dark:bg-[#fb923c]',
  INTERBANK: 'bg-[#059669] dark:bg-[#34d399]',
  BBVA: 'bg-[#1d4ed8] dark:bg-[#60a5fa]',
  SCOTIABANK: 'bg-[#dc2626] dark:bg-[#f87171]',
  OTRO: 'bg-[var(--ink-muted)]',
};

export function PaymentStatusBadge({ status }: { status: EstadoPago }) {
  const cfg = PAYMENT_STYLES[status] ?? PAYMENT_STYLES.EN_PROCESO;
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium leading-4 ${cfg.cls}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${cfg.dot}`} />
      {cfg.label}
    </span>
  );
}

export function OrderStatusBadge({ status }: { status: EstadoPedido }) {
  const cfg = ORDER_STYLES[status] ?? ORDER_STYLES.PENDIENTE_PAGO;
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium leading-4 ${cfg.cls}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${cfg.dot}`} />
      {cfg.label}
    </span>
  );
}

export function MovementStatusBadge({ status }: { status: EstadoMovimiento }) {
  const cfg = MOVEMENT_STYLES[status] ?? MOVEMENT_STYLES.DISPONIBLE;
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium leading-4 ${cfg.cls}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${cfg.dot}`} />
      {cfg.label}
    </span>
  );
}

export function EntityBadge({ entity }: { entity: EntityCode | null | undefined }) {
  const code = entity ?? 'OTRO';
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-[var(--border)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wide text-[var(--ink-primary)]">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${ENTITY_DOT[code]}`} />
      {code}
    </span>
  );
}
