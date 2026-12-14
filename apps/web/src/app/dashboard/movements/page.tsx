'use client';

import { useEffect, useState, useCallback } from 'react';
import {
  FileUp,
  PlusCircle,
  Ban,
  ShieldAlert,
  CheckCircle2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  apiFetch,
  ApiError,
  formatDateTimePeru,
  formatMoneyCents,
  type MovementDTO,
} from '@/lib/api';
import { AppShell, type ShellContextValue } from '@/components/AppShell';
import { EntityBadge, MovementStatusBadge } from '@/components/StatusBadges';

interface StatementPreviewDTO {
  previewId: string;
  previewToken?: string | null;
  fileName: string;
  fileFormat: 'CSV' | 'XLSX';
  totalRows: number;
  validCreditsCount: number;
  ignoredDebits: number;
  skippedDuplicates: number;
  errors: Array<{ rowNumber: number; reason: string }>;
}

const TABS = [
  { key: '', label: 'Todos' },
  { key: 'DISPONIBLE', label: 'Huérfanos (Sin pedido)' },
  { key: 'CONCILIADO', label: 'Conciliados' },
  { key: 'CUARENTENA', label: 'Cuarentena' },
  { key: 'IGNORADO', label: 'Ignorados' },
];

function MovementsContent({ ctx }: { ctx: ShellContextValue }) {
  const [movements, setMovements] = useState<MovementDTO[]>([]);
  const [statusTab, setStatusTab] = useState('');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Importador CSV/XLSX
  const [preset, setPreset] = useState<'BCP' | 'INTERBANK' | 'BBVA' | 'YAPE_PLIN'>('BCP');
  const [preview, setPreview] = useState<StatementPreviewDTO | null>(null);
  const [importing, setImporting] = useState(false);

  // Simulador correo bancario Perú (Admin)
  const [simEntity, setSimEntity] = useState<'YAPE' | 'PLIN' | 'BCP' | 'INTERBANK' | 'BBVA' | 'SPOOFED'>('INTERBANK');
  const [simAmount, setSimAmount] = useState('180.00');
  const [simOpCode, setSimOpCode] = useState('');
  const [simSender, setSimSender] = useState('Lucía Fernández');
  const [simRunning, setSimRunning] = useState(false);

  const loadMovements = useCallback(async () => {
    try {
      const qs = statusTab ? `?status=${statusTab}` : '';
      const res = await apiFetch<{ movements: MovementDTO[] }>(`/api/v1/movements${qs}`);
      setMovements(res.movements);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Error cargando movimientos.',
      });
    } finally {
      setLoading(false);
    }
  }, [statusTab]);

  useEffect(() => {
    void loadMovements();
  }, [loadMovements, ctx.sseVersion]);

  async function handleFilePreview(file: File) {
    setFeedback(null);
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('preset', preset);
      const data = await apiFetch<StatementPreviewDTO>('/api/v1/statements/preview', {
        method: 'POST',
        body: fd,
      });
      setPreview(data);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'No se pudo analizar el extracto.',
      });
    } finally {
      setImporting(false);
    }
  }

  async function handleCommitPreview() {
    if (!preview) return;
    setImporting(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        insertedCredits: number;
        skippedDuplicates: number;
        deferredReconciliation: { verifiedCount: number };
      }>('/api/v1/statements/commit', {
        method: 'POST',
        body: JSON.stringify({
          previewId: preview.previewId,
          previewToken: preview.previewToken ?? undefined,
        }),
      });
      setPreview(null);
      setFeedback({
        type: 'ok',
        text: `Importación completada: ${res.insertedCredits} abono(s) nuevo(s), ${res.skippedDuplicates} duplicado(s) omitido(s), ${res.deferredReconciliation.verifiedCount} pago(s) pendiente(s) verificado(s) automáticamente.`,
      });
      await loadMovements();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Error confirmando importación.',
      });
    } finally {
      setImporting(false);
    }
  }

  async function handleCreateOrderFromOrphan(m: MovementDTO) {
    const customerName = window.prompt(
      `Crear pedido PAGADO en 1 clic por ${formatMoneyCents(m.amountCents, m.currency)}. Nombre del cliente:`,
      m.senderNameRaw ?? 'Cliente WhatsApp',
    );
    if (!customerName || !customerName.trim()) return;
    try {
      const res = await apiFetch<{ order: { orderCode: string } }>(
        `/api/v1/movements/${m.id}/create-order`,
        {
          method: 'POST',
          body: JSON.stringify({ customerName: customerName.trim(), channel: 'WHATSAPP' }),
        },
      );
      setFeedback({
        type: 'ok',
        text: `Pedido ${res.order.orderCode} creado en estado PAGADO y vinculado al abono.`,
      });
      await loadMovements();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'No se pudo crear el pedido.',
      });
    }
  }

  async function handleIgnoreToggle(m: MovementDTO) {
    try {
      await apiFetch(`/api/v1/movements/${m.id}/ignore`, {
        method: 'POST',
        body: JSON.stringify({ restore: m.status === 'IGNORADO' }),
      });
      await loadMovements();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof ApiError ? err.message : 'Error.' });
    }
  }

  async function handleQuarantineAction(m: MovementDTO, approve: boolean) {
    try {
      await apiFetch(`/api/v1/movements/${m.id}/approve-quarantine`, {
        method: 'POST',
        body: JSON.stringify({ approve }),
      });
      setFeedback({
        type: 'ok',
        text: approve
          ? 'Movimiento liberado a DISPONIBLE y conciliación diferida ejecutada.'
          : 'Correo sospechoso descartado.',
      });
      await loadMovements();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof ApiError ? err.message : 'Error.' });
    }
  }

  async function handleSimulateEmail(e: React.FormEvent) {
    e.preventDefault();
    setSimRunning(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        parseStatus: string;
        deferred?: { verifiedCount: number } | null;
      }>('/api/v1/dev/simulate-email', {
        method: 'POST',
        body: JSON.stringify({
          entity: simEntity,
          amount: simAmount,
          operationCode: simOpCode || `OP${Math.floor(100000 + Math.random() * 900000)}`,
          senderName: simSender,
        }),
      });
      setFeedback({
        type: res.parseStatus === 'QUARANTINED' ? 'err' : 'ok',
        text:
          res.parseStatus === 'QUARANTINED'
            ? 'Correo spoofeado bloqueado en CUARENTENA por antispoofing (RN-10).'
            : `Correo bancario procesado (${res.parseStatus}). Pagos diferidos verificados automáticamente: ${res.deferred?.verifiedCount ?? 0}.`,
      });
      await loadMovements();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Error simulando correo.',
      });
    } finally {
      setSimRunning(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          Abonos Reales y Extractos Bancarios
        </h1>
        <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
          Fuente de verdad acreditada por correo bancario o extracto CSV/XLSX. Resuelve abonos huérfanos y revisa cuarentena.
        </p>
      </div>

      {feedback && (
        <div
          className={`flex items-center justify-between gap-3 rounded-md border px-3.5 py-2.5 text-xs ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'
              : 'border-rose-200 bg-rose-50/80 text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            onClick={() => setFeedback(null)}
            aria-label="Cerrar aviso"
            className="rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Paneles superiores: Importador CSV/XLSX + Simulador Correo Bancario */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Importador CSV / XLSX (RF-306) */}
        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-5">
          <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
            Respaldo de extractos
          </div>
          <h2 className="mt-1 text-sm font-semibold text-[var(--ink-primary)]">
            Importar Extracto Bancario (.CSV / .XLSX)
          </h2>
          <p className="mt-1 mb-4 text-xs text-[var(--ink-secondary)]">
            Filtra egresos automáticamente y omite duplicados que ya llegaron por correo.
          </p>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={preset}
              onChange={(e) => setPreset(e.target.value as 'BCP' | 'INTERBANK' | 'BBVA' | 'YAPE_PLIN')}
              className="vp-input rounded-md px-3 py-2 text-xs font-medium"
            >
              <option value="BCP">Plantilla BCP</option>
              <option value="INTERBANK">Plantilla Interbank</option>
              <option value="BBVA">Plantilla BBVA Perú</option>
              <option value="YAPE_PLIN">Plantilla Yape / Plin</option>
            </select>

            <label className="vp-btn-primary inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium">
              <FileUp className="h-3.5 w-3.5" />
              {importing ? 'Analizando...' : 'Subir CSV / Excel'}
              <input
                type="file"
                accept=".csv,.xlsx"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFilePreview(f);
                  e.target.value = '';
                }}
              />
            </label>
          </div>

          {preview && (
            <div className="mt-4 rounded-md border border-[var(--border-strong)] bg-[var(--bg-subtle)] p-4 text-xs">
              <div className="font-mono text-[11px] font-semibold text-[var(--ink-primary)]">
                Vista Previa: {preview.fileName} ({preview.fileFormat})
              </div>
              <div className="mt-2.5 grid grid-cols-2 divide-y divide-[var(--border)] overflow-hidden rounded-md border border-[var(--border)] bg-[var(--bg-surface)] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                <div className="p-2.5 text-center">
                  <div className="tabular-nums text-base font-semibold text-emerald-700 dark:text-emerald-400">
                    {preview.validCreditsCount}
                  </div>
                  <div className="text-[10px] text-[var(--ink-muted)]">Abonos nuevos</div>
                </div>
                <div className="p-2.5 text-center">
                  <div className="tabular-nums text-base font-semibold text-[var(--ink-primary)]">
                    {preview.ignoredDebits}
                  </div>
                  <div className="text-[10px] text-[var(--ink-muted)]">Egresos ignor.</div>
                </div>
                <div className="p-2.5 text-center">
                  <div className="tabular-nums text-base font-semibold text-amber-700 dark:text-amber-400">
                    {preview.skippedDuplicates}
                  </div>
                  <div className="text-[10px] text-[var(--ink-muted)]">Duplicados omit.</div>
                </div>
                <div className="p-2.5 text-center">
                  <div className="tabular-nums text-base font-semibold text-rose-700 dark:text-rose-400">
                    {preview.errors.length}
                  </div>
                  <div className="text-[10px] text-[var(--ink-muted)]">Errores fila</div>
                </div>
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <button
                  onClick={() => setPreview(null)}
                  className="vp-btn-secondary rounded-md px-3 py-1.5 text-xs font-medium"
                >
                  Cancelar
                </button>
                <button
                  disabled={importing || preview.validCreditsCount === 0}
                  onClick={() => void handleCommitPreview()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-45 dark:bg-emerald-600 dark:hover:bg-emerald-500"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Confirmar e Importar ({preview.validCreditsCount})
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Simulador de Correo Bancario Perú (Solo Admin) */}
        {ctx.user.role === 'ADMIN' && (
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-5">
            <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
              Entorno de pruebas
            </div>
            <h2 className="mt-1 text-sm font-semibold text-[var(--ink-primary)]">
              Simulador de Notificación Bancaria (Pruebas Perú)
            </h2>
            <p className="mt-1 mb-3.5 text-xs text-[var(--ink-secondary)]">
              Simula la llegada de un correo bancario real para disparar conciliación diferida o probar antispoofing.
            </p>
            <form onSubmit={handleSimulateEmail} className="grid grid-cols-2 gap-2.5">
              <select
                value={simEntity}
                onChange={(e) =>
                  setSimEntity(
                    e.target.value as 'YAPE' | 'PLIN' | 'BCP' | 'INTERBANK' | 'BBVA' | 'SPOOFED',
                  )
                }
                className="vp-input rounded-md px-2.5 py-2 text-xs font-medium"
              >
                <option value="INTERBANK">Interbank (Abono)</option>
                <option value="YAPE">Yape (Abono)</option>
                <option value="PLIN">Plin (Abono)</option>
                <option value="BCP">BCP (Abono)</option>
                <option value="BBVA">BBVA Perú (Abono)</option>
                <option value="SPOOFED">Correo Spoofeado (Falso)</option>
              </select>
              <input
                value={simAmount}
                onChange={(e) => setSimAmount(e.target.value)}
                placeholder="Monto ej. 180.00"
                className="vp-input tabular-nums rounded-md px-2.5 py-2 text-xs"
              />
              <input
                value={simOpCode}
                onChange={(e) => setSimOpCode(e.target.value)}
                placeholder="N° Operación (ej. IBK...)"
                className="vp-input rounded-md px-2.5 py-2 font-mono text-xs"
              />
              <input
                value={simSender}
                onChange={(e) => setSimSender(e.target.value)}
                placeholder="Nombre emisor"
                className="vp-input rounded-md px-2.5 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={simRunning}
                className="vp-btn-primary col-span-2 inline-flex items-center justify-center gap-2 rounded-md py-2 text-xs font-medium disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${simRunning ? 'animate-spin' : ''}`} />
                Simular Llegada de Correo y Conciliar Pendientes
              </button>
            </form>
          </div>
        )}
      </div>

      {/* Contenedor unificado de Tabs y Tabla de Movimientos */}
      <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]">
        <div className="flex flex-wrap items-center gap-1 border-b border-[var(--border)] px-4 py-3">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setStatusTab(t.key)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                statusTab === t.key
                  ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-ink)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-[var(--ink-muted)]">
            Cargando movimientos...
          </div>
        ) : movements.length === 0 ? (
          <div className="p-12 text-center text-xs text-[var(--ink-muted)]">
            No hay movimientos reales en esta vista.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-[var(--border)] text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                <tr>
                  <th className="px-4 py-2.5">Fecha / Origen</th>
                  <th className="px-4 py-2.5">Entidad / Código Op.</th>
                  <th className="px-4 py-2.5">Emisor</th>
                  <th className="px-4 py-2.5 text-right">Monto Real</th>
                  <th className="px-4 py-2.5">Estado</th>
                  <th className="px-4 py-2.5 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {movements.map((m) => (
                  <tr
                    key={m.id}
                    className="transition-colors hover:bg-[var(--bg-subtle)]/70"
                  >
                    <td className="px-4 py-3">
                      <div className="font-mono text-[11px] font-medium text-[var(--ink-primary)]">
                        {formatDateTimePeru(m.occurredAtIso)}
                      </div>
                      <div className="mt-0.5 text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">
                        {m.sourceType}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <EntityBadge entity={m.entityCode} />
                        <span className="font-mono text-xs font-medium text-[var(--ink-primary)]">
                          {m.operationCodeNorm ?? 'Sin código'}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-[var(--ink-secondary)]">
                      {m.senderNameRaw ?? '—'}
                    </td>
                    <td className="tabular-nums px-4 py-3 text-right font-semibold text-[var(--ink-primary)]">
                      {formatMoneyCents(m.amountCents, m.currency)}
                    </td>
                    <td className="px-4 py-3">
                      <MovementStatusBadge status={m.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-1.5">
                        {m.status === 'DISPONIBLE' && (
                          <button
                            onClick={() => void handleCreateOrderFromOrphan(m)}
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
                          >
                            <PlusCircle className="h-3 w-3" />
                            Crear pedido pagado
                          </button>
                        )}
                        {m.status === 'CUARENTENA' && ctx.user.role === 'ADMIN' && (
                          <>
                            <button
                              onClick={() => void handleQuarantineAction(m, true)}
                              className="rounded-md border border-amber-200 bg-amber-50/70 px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
                            >
                              Liberar
                            </button>
                            <button
                              onClick={() => void handleQuarantineAction(m, false)}
                              className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50/70 px-2.5 py-1 text-[11px] font-medium text-rose-800 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
                            >
                              <ShieldAlert className="h-3 w-3" />
                              Descartar
                            </button>
                          </>
                        )}
                        {(m.status === 'DISPONIBLE' || m.status === 'IGNORADO') &&
                          ctx.user.role === 'ADMIN' && (
                            <button
                              onClick={() => void handleIgnoreToggle(m)}
                              className="vp-btn-secondary inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium"
                            >
                              <Ban className="h-3 w-3 text-[var(--ink-muted)]" />
                              {m.status === 'IGNORADO' ? 'Reactivar' : 'Ignorar'}
                            </button>
                          )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default function MovementsPage() {
  return <AppShell>{(ctx) => <MovementsContent ctx={ctx} />}</AppShell>;
}
