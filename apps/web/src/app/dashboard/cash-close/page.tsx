'use client';

import { useEffect, useState, useCallback } from 'react';
import { Download, CheckCircle2, AlertTriangle, Calendar } from 'lucide-react';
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
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-lg font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
            Cierre de Caja Diario
          </h1>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            Cuadre consolidado contra abonos bancarios reales en horario de Perú (America/Lima).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink-primary)]">
            <Calendar className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="bg-transparent focus:outline-none"
            />
            <span className="text-[var(--ink-muted)]">→</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="bg-transparent focus:outline-none"
            />
          </div>

          <a
            href={exportUrl('csv')}
            className="vp-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium"
          >
            <Download className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
            Exportar CSV
          </a>
          <a
            href={exportUrl('xlsx')}
            className="vp-btn-primary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium"
          >
            <Download className="h-3.5 w-3.5" />
            Exportar Excel (.xlsx)
          </a>
        </div>
      </div>

      {loading || !summary ? (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-10 text-center text-xs text-[var(--ink-muted)]">
          Calculando cierre de caja...
        </div>
      ) : (
        <>
          {/* Cabecera contable de cuadre al centavo */}
          <div
            className={`flex flex-col justify-between gap-4 rounded-lg border p-5 sm:flex-row sm:items-center ${
              summary.reconciliationCheck.balanced
                ? 'border-emerald-200 bg-[var(--bg-surface)] dark:border-emerald-500/30'
                : 'border-amber-300 bg-amber-50/40 dark:border-amber-500/35 dark:bg-amber-500/10'
            }`}
          >
            <div className="flex items-start gap-3">
              {summary.reconciliationCheck.balanced ? (
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
              )}
              <div>
                <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
                  {summary.reconciliationCheck.balanced
                    ? 'Caja Cuadrada al Centavo contra Banco'
                    : 'Existe una diferencia de cuadre por revisar'}
                </h2>
                <p className="mt-1 font-mono text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                  Auto ({formatMoneyString(summary.totals.autoVerifiedAmount, summary.currency)}) +
                  Manual ({formatMoneyString(summary.totals.manualLinkedAmount, summary.currency)}) +
                  Huérfanos ({formatMoneyString(summary.totals.orphanBankMovementsAmount, summary.currency)}) ={' '}
                  <strong className="text-[var(--ink-primary)]">
                    Total Banco ({formatMoneyString(summary.totals.totalRealBankCreditsAmount, summary.currency)})
                  </strong>
                </p>
              </div>
            </div>
            <div className="tabular-nums border-t border-[var(--border)] pt-3 sm:border-l sm:border-t-0 sm:pl-6 sm:pt-0 sm:text-right">
              <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                Total Acreditado Real
              </div>
              <div className="mt-0.5 text-2xl font-semibold tracking-[-0.025em] text-[var(--ink-primary)]">
                {formatMoneyString(summary.totals.totalRealBankCreditsAmount, summary.currency)}
              </div>
            </div>
          </div>

          {/* Matriz unificada 3x2 de desglose contable */}
          <div className="grid grid-cols-1 divide-y divide-[var(--border)] overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] sm:grid-cols-2 lg:grid-cols-3">
            <div className="p-4 sm:border-r sm:border-[var(--border)]">
              <div className="text-[11px] font-medium text-[var(--ink-muted)]">
                01 · Verificado Automáticamente
              </div>
              <div className="tabular-nums mt-2 text-xl font-semibold tracking-tight text-emerald-700 dark:text-emerald-400">
                {formatMoneyString(summary.totals.autoVerifiedAmount, summary.currency)}
              </div>
            </div>
            <div className="p-4 lg:border-r lg:border-[var(--border)]">
              <div className="text-[11px] font-medium text-[var(--ink-muted)]">
                02 · Aprobado Manual (Con Banco)
              </div>
              <div className="tabular-nums mt-2 text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
                {formatMoneyString(summary.totals.manualLinkedAmount, summary.currency)}
              </div>
            </div>
            <div className="p-4 sm:border-r sm:border-[var(--border)] lg:border-r-0">
              <div className="text-[11px] font-medium text-[var(--ink-muted)]">
                03 · Override Admin (Sin Banco)
              </div>
              <div className="tabular-nums mt-2 text-xl font-semibold tracking-tight text-amber-700 dark:text-amber-400">
                {formatMoneyString(summary.totals.manualOverrideWithoutMovementAmount, summary.currency)}
              </div>
            </div>
            <div className="p-4 lg:border-r lg:border-[var(--border)]">
              <div className="text-[11px] font-medium text-[var(--ink-muted)]">
                04 · Pendientes de Acreditación
              </div>
              <div className="tabular-nums mt-2 text-xl font-semibold tracking-tight text-[var(--ink-secondary)]">
                {formatMoneyString(summary.totals.pendingAccreditationAmount, summary.currency)}
              </div>
            </div>
            <div className="p-4 sm:border-r sm:border-[var(--border)]">
              <div className="text-[11px] font-medium text-[var(--ink-muted)]">
                05 · Abonos Huérfanos (Sin Pedido)
              </div>
              <div className="tabular-nums mt-2 text-xl font-semibold tracking-tight text-amber-700 dark:text-amber-400">
                {formatMoneyString(summary.totals.orphanBankMovementsAmount, summary.currency)}
              </div>
            </div>
            <div className="p-4">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--ink-muted)]">
                <span>06 · Fraude Bloqueado / Evitado</span>
                <span className="h-1.5 w-1.5 rounded-full bg-teal-600 dark:bg-teal-400" />
              </div>
              <div className="tabular-nums mt-2 text-xl font-semibold tracking-tight text-emerald-700 dark:text-emerald-400">
                {formatMoneyString(summary.totals.blockedFraudAmount, summary.currency)}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                {summary.totals.blockedFraudCount} intento(s) detenido(s)
              </div>
            </div>
          </div>

          {/* Desglose por Entidad */}
          <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]">
            <div className="border-b border-[var(--border)] px-5 py-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                Desglose por Banco / Billetera
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-[var(--border)] text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                  <tr>
                    <th className="px-5 py-2.5">Entidad</th>
                    <th className="px-5 py-2.5 text-right">Pagos Verificados</th>
                    <th className="px-5 py-2.5 text-right">Total Verificado</th>
                    <th className="px-5 py-2.5 text-right">Abonos Huérfanos</th>
                    <th className="px-5 py-2.5 text-right">Total Huérfanos</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {summary.byEntity.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-10 text-center text-[var(--ink-muted)]">
                        Sin operaciones registradas en este periodo.
                      </td>
                    </tr>
                  ) : (
                    summary.byEntity.map((row) => (
                      <tr
                        key={row.entityCode}
                        className="transition-colors hover:bg-[var(--bg-subtle)]/70"
                      >
                        <td className="px-5 py-3">
                          <EntityBadge entity={row.entityCode} />
                        </td>
                        <td className="tabular-nums px-5 py-3 text-right text-[var(--ink-secondary)]">
                          {row.verifiedCount}
                        </td>
                        <td className="tabular-nums px-5 py-3 text-right font-semibold text-[var(--ink-primary)]">
                          {formatMoneyString(row.verifiedAmount, summary.currency)}
                        </td>
                        <td className="tabular-nums px-5 py-3 text-right text-[var(--ink-secondary)]">
                          {row.orphanCount}
                        </td>
                        <td className="tabular-nums px-5 py-3 text-right font-medium text-amber-700 dark:text-amber-400">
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
