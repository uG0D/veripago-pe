'use client';

import { useEffect, useState, useCallback } from 'react';
import { Download, CheckCircle2, AlertTriangle, ShieldCheck, Calendar } from 'lucide-react';
import {
  apiFetch,
  formatMoneyString,
  getTodayLimaDateStr,
  type CashCloseSummaryDTO,
} from '@/lib/api';
import { AppShell, type ShellContextValue } from '@/components/AppShell';
import { EntityBadge } from '@/components/StatusBadges';

function CashCloseContent({ ctx }: { ctx: ShellContextValue }) {
  const today = getTodayLimaDateStr();
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [summary, setSummary] = useState<CashCloseSummaryDTO | null>(null);
  const [loading, setLoading] = useState(true);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<CashCloseSummaryDTO>(
        `/api/v1/cash-close/summary?from=${fromDate}&to=${toDate}`,
      );
      setSummary(data);
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary, ctx.sseVersion]);

  const exportUrl = (fmt: 'xlsx' | 'csv') =>
    `/api/v1/cash-close/export?from=${fromDate}&to=${toDate}&format=${fmt}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">Cierre de Caja Diario</h1>
          <p className="text-sm text-slate-500">
            Cuadre consolidado contra abonos bancarios reales en horario de Perú (America/Lima).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs">
            <Calendar className="h-4 w-4 text-slate-400" />
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="focus:outline-none"
            />
            <span className="text-slate-400">a</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="focus:outline-none"
            />
          </div>

          <a
            href={exportUrl('csv')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-4 w-4" />
            Exportar CSV
          </a>
          <a
            href={exportUrl('xlsx')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700"
          >
            <Download className="h-4 w-4" />
            Exportar Excel (.xlsx)
          </a>
        </div>
      </div>

      {loading || !summary ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          Calculando cierre de caja...
        </div>
      ) : (
        <>
          {/* Banner de Cuadre Bancario al Centavo */}
          <div
            className={`flex flex-col justify-between gap-3 rounded-2xl border p-5 sm:flex-row sm:items-center ${
              summary.reconciliationCheck.balanced
                ? 'border-emerald-200 bg-emerald-50'
                : 'border-amber-300 bg-amber-50'
            }`}
          >
            <div className="flex items-start gap-3">
              {summary.reconciliationCheck.balanced ? (
                <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" />
              ) : (
                <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-amber-600" />
              )}
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  {summary.reconciliationCheck.balanced
                    ? 'Caja Cuadrada al Centavo contra Banco'
                    : 'Existe una diferencia de cuadre por revisar'}
                </h2>
                <p className="mt-0.5 text-xs text-slate-600">
                  Verificado Auto ({formatMoneyString(summary.totals.autoVerifiedAmount, summary.currency)}) + Manual
                  Vinculado ({formatMoneyString(summary.totals.manualLinkedAmount, summary.currency)}) + Abonos
                  Huérfanos ({formatMoneyString(summary.totals.orphanBankMovementsAmount, summary.currency)}) ={' '}
                  <strong>
                    Total Banco ({formatMoneyString(summary.totals.totalRealBankCreditsAmount, summary.currency)})
                  </strong>
                </p>
              </div>
            </div>
            <div className="tabular-nums text-right">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Total Acreditado Real
              </div>
              <div className="text-2xl font-bold text-slate-900">
                {formatMoneyString(summary.totals.totalRealBankCreditsAmount, summary.currency)}
              </div>
            </div>
          </div>

          {/* 6 Tarjetas de Desglose */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">1. Verificado Automáticamente</div>
              <div className="tabular-nums mt-1.5 text-xl font-bold text-emerald-700">
                {formatMoneyString(summary.totals.autoVerifiedAmount, summary.currency)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">2. Aprobado Manual (Con Banco)</div>
              <div className="tabular-nums mt-1.5 text-xl font-bold text-blue-700">
                {formatMoneyString(summary.totals.manualLinkedAmount, summary.currency)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">3. Override Admin (Sin Banco)</div>
              <div className="tabular-nums mt-1.5 text-xl font-bold text-amber-700">
                {formatMoneyString(summary.totals.manualOverrideWithoutMovementAmount, summary.currency)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">4. Pendientes de Acreditación</div>
              <div className="tabular-nums mt-1.5 text-xl font-bold text-slate-700">
                {formatMoneyString(summary.totals.pendingAccreditationAmount, summary.currency)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">5. Abonos Huérfanos (Sin Pedido)</div>
              <div className="tabular-nums mt-1.5 text-xl font-bold text-amber-800">
                {formatMoneyString(summary.totals.orphanBankMovementsAmount, summary.currency)}
              </div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-emerald-800">
                <span>6. Fraude Bloqueado / Evitado</span>
                <ShieldCheck className="h-4 w-4 text-emerald-700" />
              </div>
              <div className="tabular-nums mt-1.5 text-xl font-bold text-emerald-900">
                {formatMoneyString(summary.totals.blockedFraudAmount, summary.currency)}
              </div>
              <div className="mt-0.5 text-[11px] text-emerald-700">
                {summary.totals.blockedFraudCount} intento(s) detenido(s)
              </div>
            </div>
          </div>

          {/* Desglose por Entidad */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-bold text-slate-900">Desglose por Banco / Billetera</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Entidad</th>
                    <th className="px-5 py-3">Pagos Verificados</th>
                    <th className="px-5 py-3">Total Verificado</th>
                    <th className="px-5 py-3">Abonos Huérfanos</th>
                    <th className="px-5 py-3">Total Huérfanos</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {summary.byEntity.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-8 text-center text-slate-400">
                        Sin operaciones registradas en este periodo.
                      </td>
                    </tr>
                  ) : (
                    summary.byEntity.map((row) => (
                      <tr key={row.entityCode}>
                        <td className="px-5 py-3">
                          <EntityBadge entity={row.entityCode} />
                        </td>
                        <td className="tabular-nums px-5 py-3 text-slate-700">{row.verifiedCount}</td>
                        <td className="tabular-nums px-5 py-3 font-bold text-slate-900">
                          {formatMoneyString(row.verifiedAmount, summary.currency)}
                        </td>
                        <td className="tabular-nums px-5 py-3 text-slate-700">{row.orphanCount}</td>
                        <td className="tabular-nums px-5 py-3 font-semibold text-amber-800">
                          {formatMoneyString(row.orphanAmount, summary.currency)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default function CashClosePage() {
  return <AppShell>{(ctx) => <CashCloseContent ctx={ctx} />}</AppShell>;
}
