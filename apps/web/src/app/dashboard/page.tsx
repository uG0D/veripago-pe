'use client';

import { useEffect, useState, useCallback } from 'react';
import {
  Plus,
  Search,
  Truck,
  Eye,
  Layers,
  Upload,
  X,
} from 'lucide-react';
import {
  apiFetch,
  ApiError,
  formatDateTimePeru,
  formatMoneyCents,
  formatMoneyString,
  getTodayLimaDateStr,
  type CashCloseSummaryDTO,
  type OrderDTO,
  type ReceiptDTO,
} from '@/lib/api';
import { AppShell, type ShellContextValue } from '@/components/AppShell';
import { EntityBadge, OrderStatusBadge, PaymentStatusBadge } from '@/components/StatusBadges';
import { NewOrderModal } from '@/components/NewOrderModal';
import { ReceiptReviewDrawer } from '@/components/ReceiptReviewDrawer';

interface OrderWithReceipts {
  order: OrderDTO;
  receipts: ReceiptDTO[];
}

const STATUS_FILTERS = [
  { key: '', label: 'Todos' },
  { key: 'EN_REVISION', label: 'Alertas / Revisión' },
  { key: 'PENDIENTE_PAGO', label: 'Pend. Pago' },
  { key: 'PAGO_PARCIAL', label: 'Pago Parcial' },
  { key: 'PAGADO', label: 'Pagados' },
  { key: 'DESPACHADO', label: 'Despachados' },
];

function OrdersInboxContent({ ctx }: { ctx: ShellContextValue }) {
  const [items, setItems] = useState<OrderWithReceipts[]>([]);
  const [summary, setSummary] = useState<CashCloseSummaryDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [reviewReceiptId, setReviewReceiptId] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [seeding, setSeeding] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      const today = getTodayLimaDateStr();

      const [ordersRes, summaryRes] = await Promise.all([
        apiFetch<{ items: OrderWithReceipts[] }>(`/api/v1/orders?${qs.toString()}`),
        apiFetch<CashCloseSummaryDTO>(`/api/v1/cash-close/summary?from=${today}&to=${today}`),
      ]);
      setItems(ordersRes.items);
      setSummary(summaryRes);
    } catch (err) {
      setActionMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Error cargando pedidos.',
      });
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  useEffect(() => {
    void loadData();
  }, [loadData, ctx.sseVersion]);

  async function handleDispatch(order: OrderDTO) {
    setActionMsg(null);
    try {
      await apiFetch(`/api/v1/orders/${order.id}/dispatch`, { method: 'POST', body: JSON.stringify({}) });
      setActionMsg({ type: 'ok', text: `Pedido ${order.orderCode} marcado como DESPACHADO.` });
      await loadData();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'DISPATCH_OVERRIDE_REASON_REQUIRED') {
        const reason = window.prompt(
          'Política FLEXIBLE activa: este pedido aún no está pagado al 100%. Ingrese motivo obligatorio de auditoría para despachar:',
        );
        if (reason && reason.trim().length >= 3) {
          try {
            await apiFetch(`/api/v1/orders/${order.id}/dispatch`, {
              method: 'POST',
              body: JSON.stringify({ overrideReason: reason.trim() }),
            });
            setActionMsg({
              type: 'ok',
              text: `Pedido ${order.orderCode} despachado con excepción auditada.`,
            });
            await loadData();
            return;
          } catch (innerErr) {
            setActionMsg({
              type: 'err',
              text: innerErr instanceof ApiError ? innerErr.message : 'Error al despachar.',
            });
            return;
          }
        }
      }
      setActionMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'No se pudo despachar el pedido.',
      });
    }
  }

  async function handleAttachExtraReceipt(orderId: string, file: File) {
    setActionMsg(null);
    try {
      const fd = new FormData();
      fd.append('receipt', file);
      await apiFetch(`/api/v1/orders/${orderId}/receipts`, { method: 'POST', body: fd });
      setActionMsg({ type: 'ok', text: 'Nuevo comprobante procesado y evaluado.' });
      await loadData();
    } catch (err) {
      setActionMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Error al subir comprobante adicional.',
      });
    }
  }

  async function handleSeedDemo() {
    setSeeding(true);
    setActionMsg(null);
    try {
      const res = await apiFetch<{ summary: string; pendingOperationCodeHint: string }>(
        '/api/v1/dev/seed-demo',
        { method: 'POST' },
      );
      setActionMsg({
        type: 'ok',
        text: `${res.summary} (Tip: en Abonos y Extractos puedes simular el correo Interbank con código ${res.pendingOperationCodeHint} para ver la conciliación diferida en vivo).`,
      });
      await loadData();
    } catch (err) {
      setActionMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'No se pudo cargar la demo.',
      });
    } finally {
      setSeeding(false);
    }
  }

  const activeAlertsCount = items.filter(
    (x) =>
      x.order.status === 'EN_REVISION' ||
      x.receipts.some((r) => r.status === 'DUPLICADO' || r.status === 'SOSPECHOSO'),
  ).length;

  const verifiedTodayTotal = summary
    ? (
        Number(summary.totals.autoVerifiedAmount) +
        Number(summary.totals.manualLinkedAmount) +
        Number(summary.totals.manualOverrideWithoutMovementAmount)
      ).toFixed(2)
    : '0.00';

  return (
    <div className="space-y-6">
      {/* Encabezado compacto */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-lg font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
            Bandeja Operativa de Pedidos
          </h1>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            Valida comprobantes de WhatsApp e Instagram contra abonos bancarios reales antes de despachar.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {ctx.user.role === 'ADMIN' && (
            <button
              onClick={handleSeedDemo}
              disabled={seeding}
              className="vp-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-50"
            >
              <Layers className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
              {seeding ? 'Cargando...' : 'Cargar Escenarios Demo Perú'}
            </button>
          )}
          <button
            onClick={() => setNewOrderOpen(true)}
            className="vp-btn-primary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            Nuevo Pedido / Pegar Voucher
          </button>
        </div>
      </div>

      {/* Mensaje operativo */}
      {actionMsg && (
        <div
          className={`flex items-center justify-between gap-3 rounded-md border px-3.5 py-2.5 text-xs ${
            actionMsg.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'
              : 'border-rose-200 bg-rose-50/80 text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200'
          }`}
        >
          <span>{actionMsg.text}</span>
          <button
            onClick={() => setActionMsg(null)}
            aria-label="Cerrar aviso"
            className="rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Banda única de métricas financieras (estilo Stripe / Mercury) */}
      <div className="grid grid-cols-1 divide-y divide-[var(--border)] overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] sm:grid-cols-2 sm:divide-x sm:divide-y-0 xl:grid-cols-4">
        <div className="p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[var(--ink-muted)]">Verificado Hoy</span>
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          </div>
          <div className="tabular-nums mt-2 text-2xl font-semibold tracking-[-0.025em] text-[var(--ink-primary)]">
            {formatMoneyString(verifiedTodayTotal, ctx.tenant.baseCurrency)}
          </div>
          <p className="mt-1 font-mono text-[11px] text-[var(--ink-muted)]">
            Auto {formatMoneyString(summary?.totals.autoVerifiedAmount, ctx.tenant.baseCurrency)}
          </p>
        </div>

        <div className="p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[var(--ink-muted)]">
              Pendiente de Acreditación
            </span>
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
          </div>
          <div className="tabular-nums mt-2 text-2xl font-semibold tracking-[-0.025em] text-[var(--ink-primary)]">
            {formatMoneyString(summary?.totals.pendingAccreditationAmount, ctx.tenant.baseCurrency)}
          </div>
          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">En cola de conciliación diferida</p>
        </div>

        <div className="border-t border-[var(--border)] p-4 sm:border-t xl:border-t-0">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[var(--ink-muted)]">Alertas Activas</span>
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                activeAlertsCount > 0 ? 'bg-rose-500' : 'bg-[var(--border-strong)]'
              }`}
            />
          </div>
          <div
            className={`tabular-nums mt-2 text-2xl font-semibold tracking-[-0.025em] ${
              activeAlertsCount > 0
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-[var(--ink-primary)]'
            }`}
          >
            {activeAlertsCount}
          </div>
          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">Revisión humana lado a lado</p>
        </div>

        <div className="border-t border-[var(--border)] p-4 sm:border-t xl:border-t-0">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[var(--ink-muted)]">
              Fraude Bloqueado Hoy
            </span>
            <span className="h-1.5 w-1.5 rounded-full bg-teal-600 dark:bg-teal-400" />
          </div>
          <div className="tabular-nums mt-2 text-2xl font-semibold tracking-[-0.025em] text-emerald-700 dark:text-emerald-400">
            {formatMoneyString(summary?.totals.blockedFraudAmount, ctx.tenant.baseCurrency)}
          </div>
          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
            {summary?.totals.blockedFraudCount ?? 0} intento(s) detenido(s) antes de despachar
          </p>
        </div>
      </div>

      {/* Contenedor unificado: Filtros + Libro de Pedidos */}
      <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]">
        {/* Toolbar de filtros integrada */}
        <div className="flex flex-col gap-3 border-b border-[var(--border)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-1">
            {STATUS_FILTERS.map((f) => {
              const active = statusFilter === f.key;
              return (
                <button
                  key={f.key}
                  onClick={() => setStatusFilter(f.key)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-ink)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {f.label}
                </button>
              );
            })}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--ink-muted)]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar pedido, cliente o N° op..."
              className="vp-input w-full rounded-md py-1.5 pl-8 pr-3 text-xs"
            />
          </div>
        </div>

        {/* Tabla de Pedidos */}
        {loading ? (
          <div className="p-10 text-center text-xs text-[var(--ink-muted)]">Cargando pedidos...</div>
        ) : items.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-medium text-[var(--ink-primary)]">
              Aún no hay pedidos registrados
            </p>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">
              Registra un pedido con captura (Ctrl+V) o carga los escenarios demo de Perú para explorar.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-[var(--border)] text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                <tr>
                  <th className="px-4 py-2.5">Pedido / Cliente</th>
                  <th className="px-4 py-2.5">Verificado / Esperado</th>
                  <th className="px-4 py-2.5">Comprobantes</th>
                  <th className="px-4 py-2.5">Estado Pedido</th>
                  <th className="px-4 py-2.5 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {items.map(({ order, receipts }) => {
                  const pct = Math.min(
                    100,
                    Math.round((order.verifiedAmountCents / Math.max(1, order.expectedAmountCents)) * 100),
                  );
                  const canDispatch =
                    order.status !== 'DESPACHADO' && order.status !== 'CANCELADO';

                  return (
                    <tr
                      key={order.id}
                      className="transition-colors hover:bg-[var(--bg-subtle)]/70"
                    >
                      <td className="px-4 py-3.5 align-top">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] font-semibold text-[var(--ink-primary)]">
                            {order.orderCode}
                          </span>
                          <span className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">
                            {order.channel}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[13px] font-medium text-[var(--ink-primary)]">
                          {order.customerName}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                          {order.chatReference ? `${order.chatReference} · ` : ''}
                          {formatDateTimePeru(order.createdAtIso)}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        <div className="tabular-nums text-[13px] font-semibold text-[var(--ink-primary)]">
                          {formatMoneyCents(order.verifiedAmountCents, order.currency)}{' '}
                          <span className="text-xs font-normal text-[var(--ink-muted)]">
                            / {formatMoneyCents(order.expectedAmountCents, order.currency)}
                          </span>
                        </div>
                        <div className="mt-2 h-1 w-28 overflow-hidden rounded-full bg-[var(--border)]">
                          <div
                            className={`h-full rounded-full ${
                              pct >= 100
                                ? 'bg-emerald-600 dark:bg-emerald-400'
                                : pct > 0
                                  ? 'bg-teal-600 dark:bg-teal-400'
                                  : 'bg-transparent'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        {order.status === 'PAGO_PARCIAL' && (
                          <div className="mt-1 font-mono text-[10px] font-medium text-teal-700 dark:text-teal-400">
                            Falta{' '}
                            {formatMoneyCents(
                              Math.max(0, order.expectedAmountCents - order.verifiedAmountCents),
                              order.currency,
                            )}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        {receipts.length === 0 ? (
                          <span className="text-[11px] text-[var(--ink-muted)]">
                            Sin comprobante aún
                          </span>
                        ) : (
                          <div className="space-y-1.5">
                            {receipts.map((r) => (
                              <div
                                key={r.id}
                                className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                              >
                                <EntityBadge entity={r.extractedEntity} />
                                <PaymentStatusBadge status={r.status} />
                                <span className="tabular-nums font-semibold text-[var(--ink-primary)]">
                                  {formatMoneyCents(
                                    r.extractedAmountCents,
                                    r.extractedCurrency ?? order.currency,
                                  )}
                                </span>
                                {r.extractedOpCodeNorm && (
                                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                                    #{r.extractedOpCodeNorm}
                                  </span>
                                )}
                                <button
                                  onClick={() => setReviewReceiptId(r.id)}
                                  className="vp-btn-secondary ml-auto inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium"
                                >
                                  <Eye className="h-3 w-3 text-[var(--ink-muted)]" />
                                  Revisar
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        <OrderStatusBadge status={order.status} />
                        {order.dispatchedWithoutFullPayment && (
                          <div className="mt-1 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                            Despachado con excepción
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5 text-right align-top">
                        <div className="flex flex-col items-end gap-1.5">
                          {canDispatch && (
                            <button
                              onClick={() => void handleDispatch(order)}
                              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                                order.status === 'PAGADO'
                                  ? 'bg-emerald-700 text-white hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500'
                                  : order.status === 'EN_REVISION'
                                    ? 'cursor-not-allowed border border-rose-200 bg-rose-50/60 text-rose-500 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400'
                                    : 'vp-btn-secondary'
                              }`}
                            >
                              <Truck className="h-3.5 w-3.5" />
                              Despachar
                            </button>
                          )}
                          {order.status !== 'DESPACHADO' && order.status !== 'CANCELADO' && (
                            <label className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline">
                              <Upload className="h-3 w-3" />
                              + Adjuntar pago
                              <input
                                type="file"
                                accept="image/jpeg,image/png,image/webp,application/pdf"
                                className="hidden"
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  if (f) void handleAttachExtraReceipt(order.id, f);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <NewOrderModal
        open={newOrderOpen}
        geminiEnabled={ctx.geminiEnabled}
        defaultCurrency={ctx.tenant.baseCurrency}
        onClose={() => setNewOrderOpen(false)}
        onCreated={() => void loadData()}
      />

      <ReceiptReviewDrawer
        receiptId={reviewReceiptId}
        userRole={ctx.user.role}
        onClose={() => setReviewReceiptId(null)}
        onMutated={() => void loadData()}
      />
    </div>
  );
}

export default function DashboardPage() {
  return <AppShell>{(ctx) => <OrdersInboxContent ctx={ctx} />}</AppShell>;
}
