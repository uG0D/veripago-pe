'use client';

import { useEffect, useState, useCallback } from 'react';
import {
  Plus,
  Search,
  ShieldAlert,
  CheckCircle2,
  Clock,
  ShieldCheck,
  Truck,
  Eye,
  Sparkles,
  Upload,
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
      {/* Encabezado */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">Bandeja Operativa de Pedidos</h1>
          <p className="text-sm text-slate-500">
            Valida comprobantes de WhatsApp e Instagram contra abonos bancarios reales antes de despachar.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {ctx.user.role === 'ADMIN' && (
            <button
              onClick={handleSeedDemo}
              disabled={seeding}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4 text-blue-600" />
              {seeding ? 'Cargando...' : 'Cargar Escenarios Demo Perú'}
            </button>
          )}
          <button
            onClick={() => setNewOrderOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-800"
          >
            <Plus className="h-4 w-4" />
            Nuevo Pedido / Pegar Voucher
          </button>
        </div>
      </div>

      {/* Mensaje operativo */}
      {actionMsg && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-xs font-medium ${
            actionMsg.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span>{actionMsg.text}</span>
          <button onClick={() => setActionMsg(null)} className="ml-4 opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Verificado Hoy</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="tabular-nums mt-2 text-2xl font-bold text-slate-900">
            {formatMoneyString(verifiedTodayTotal, ctx.tenant.baseCurrency)}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Auto: {formatMoneyString(summary?.totals.autoVerifiedAmount, ctx.tenant.baseCurrency)}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Pendiente de Acreditación</span>
            <Clock className="h-4 w-4 text-amber-600" />
          </div>
          <div className="tabular-nums mt-2 text-2xl font-bold text-slate-900">
            {formatMoneyString(summary?.totals.pendingAccreditationAmount, ctx.tenant.baseCurrency)}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">En cola de conciliación diferida</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Alertas Activas</span>
            <ShieldAlert className="h-4 w-4 text-rose-600" />
          </div>
          <div className="tabular-nums mt-2 text-2xl font-bold text-rose-700">{activeAlertsCount}</div>
          <p className="mt-1 text-[11px] text-slate-500">Requieren revisión humana lado a lado</p>
        </div>

        <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-emerald-800">Fraude Bloqueado Hoy</span>
            <ShieldCheck className="h-4 w-4 text-emerald-700" />
          </div>
          <div className="tabular-nums mt-2 text-2xl font-bold text-emerald-900">
            {formatMoneyString(summary?.totals.blockedFraudAmount, ctx.tenant.baseCurrency)}
          </div>
          <p className="mt-1 text-[11px] text-emerald-700">
            {summary?.totals.blockedFraudCount ?? 0} estafa(s) detenida(s) antes del despacho
          </p>
        </div>
      </div>

      {/* Filtros y búsqueda */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => setStatusFilter(f.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                statusFilter === f.key
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar pedido, cliente o N° op..."
            className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-xs focus:border-blue-600 focus:outline-none"
          />
        </div>
      </div>

      {/* Tabla de Pedidos y Comprobantes */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-500">Cargando pedidos...</div>
        ) : items.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-sm font-semibold text-slate-700">Aún no hay pedidos registrados</p>
            <p className="mt-1 text-xs text-slate-500">
              Crea tu primer pedido con captura (Ctrl+V) o carga los escenarios demo de Perú para explorar.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Pedido / Cliente</th>
                  <th className="px-4 py-3">Verificado / Esperado</th>
                  <th className="px-4 py-3">Comprobantes</th>
                  <th className="px-4 py-3">Estado Pedido</th>
                  <th className="px-4 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map(({ order, receipts }) => {
                  const pct = Math.min(
                    100,
                    Math.round((order.verifiedAmountCents / Math.max(1, order.expectedAmountCents)) * 100),
                  );
                  const canDispatch =
                    order.status !== 'DESPACHADO' && order.status !== 'CANCELADO';

                  return (
                    <tr key={order.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3.5 align-top">
                        <div className="font-bold text-slate-900">{order.orderCode}</div>
                        <div className="font-medium text-slate-700">{order.customerName}</div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          {order.channel} {order.chatReference ? `· ${order.chatReference}` : ''} ·{' '}
                          {formatDateTimePeru(order.createdAtIso)}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        <div className="tabular-nums font-bold text-slate-900">
                          {formatMoneyCents(order.verifiedAmountCents, order.currency)}{' '}
                          <span className="font-normal text-slate-400">
                            / {formatMoneyCents(order.expectedAmountCents, order.currency)}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-32 overflow-hidden rounded-full bg-slate-100">
                          <div
                            className={`h-full rounded-full ${
                              pct >= 100 ? 'bg-emerald-500' : pct > 0 ? 'bg-indigo-500' : 'bg-slate-300'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        {order.status === 'PAGO_PARCIAL' && (
                          <div className="mt-1 text-[11px] font-medium text-indigo-700">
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
                          <span className="text-slate-400">Sin comprobante aún</span>
                        ) : (
                          <div className="space-y-1.5">
                            {receipts.map((r) => (
                              <div
                                key={r.id}
                                className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 py-1.5"
                              >
                                <EntityBadge entity={r.extractedEntity} />
                                <PaymentStatusBadge status={r.status} />
                                <span className="tabular-nums font-semibold text-slate-800">
                                  {formatMoneyCents(r.extractedAmountCents, r.extractedCurrency ?? order.currency)}
                                </span>
                                {r.extractedOpCodeNorm && (
                                  <span className="font-mono text-[11px] text-slate-500">
                                    #{r.extractedOpCodeNorm}
                                  </span>
                                )}
                                <button
                                  onClick={() => setReviewReceiptId(r.id)}
                                  className="ml-auto inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-slate-200 hover:bg-blue-50"
                                >
                                  <Eye className="h-3 w-3" />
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
                          <div className="mt-1 text-[10px] font-semibold text-amber-700">
                            Despachado con excepción
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5 text-right align-top">
                        <div className="flex flex-col items-end gap-1.5">
                          {canDispatch && (
                            <button
                              onClick={() => void handleDispatch(order)}
                              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                                order.status === 'PAGADO'
                                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                  : order.status === 'EN_REVISION'
                                    ? 'cursor-not-allowed bg-rose-50 text-rose-400 ring-1 ring-rose-200'
                                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              <Truck className="h-3.5 w-3.5" />
                              Despachar
                            </button>
                          )}
                          {order.status !== 'DESPACHADO' && order.status !== 'CANCELADO' && (
                            <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-blue-700 hover:underline">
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
