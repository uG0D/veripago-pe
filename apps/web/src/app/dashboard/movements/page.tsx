'use client';

import { useEffect, useState, useCallback } from 'react';
import {
  FileUp,
  PlusCircle,
  Ban,
  ShieldAlert,
  CheckCircle2,
  Mail,
  RefreshCw,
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
        text: approve ? 'Movimiento liberado a DISPONIBLE y conciliación diferida ejecutada.' : 'Correo sospechoso descartado.',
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
        <h1 className="text-xl font-bold tracking-tight text-slate-900">
          Abonos Reales y Extractos Bancarios (Fuente de Verdad)
        </h1>
        <p className="text-sm text-slate-500">
          Gestiona abonos acreditados por correo bancario o extracto CSV/XLSX, resuelve abonos huérfanos y revisa cuarentena.
        </p>
      </div>

      {feedback && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button onClick={() => setFeedback(null)}>✕</button>
        </div>
      )}

      {/* Paneles superiores: Importador CSV/XLSX + Simulador Correo Bancario */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Importador CSV / XLSX (RF-306) */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-3 flex items-center gap-2">
            <FileUp className="h-5 w-5 text-blue-700" />
            <h2 className="text-sm font-bold text-slate-900">Importar Extracto Bancario (.CSV / .XLSX)</h2>
          </div>
          <p className="mb-4 text-xs text-slate-500">
            Canal de respaldo: filtra egresos automáticamente y omite duplicados que ya llegaron por correo.
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <select
              value={preset}
              onChange={(e) => setPreset(e.target.value as 'BCP' | 'INTERBANK' | 'BBVA' | 'YAPE_PLIN')}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
            >
              <option value="BCP">Plantilla BCP</option>
              <option value="INTERBANK">Plantilla Interbank</option>
              <option value="BBVA">Plantilla BBVA Perú</option>
              <option value="YAPE_PLIN">Plantilla Yape / Plin</option>
            </select>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800">
              <FileUp className="h-4 w-4" />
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
            <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50/50 p-4 text-xs">
              <div className="font-bold text-slate-900">
                Vista Previa: {preview.fileName} ({preview.fileFormat})
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-lg bg-white p-2 text-center ring-1 ring-slate-200">
                  <div className="text-base font-bold text-emerald-700">{preview.validCreditsCount}</div>
                  <div className="text-[10px] text-slate-500">Abonos nuevos</div>
                </div>
                <div className="rounded-lg bg-white p-2 text-center ring-1 ring-slate-200">
                  <div className="text-base font-bold text-slate-700">{preview.ignoredDebits}</div>
                  <div className="text-[10px] text-slate-500">Egresos ignor.</div>
                </div>
                <div className="rounded-lg bg-white p-2 text-center ring-1 ring-slate-200">
                  <div className="text-base font-bold text-amber-700">{preview.skippedDuplicates}</div>
                  <div className="text-[10px] text-slate-500">Duplicados omit.</div>
                </div>
                <div className="rounded-lg bg-white p-2 text-center ring-1 ring-slate-200">
                  <div className="text-base font-bold text-rose-700">{preview.errors.length}</div>
                  <div className="text-[10px] text-slate-500">Errores fila</div>
                </div>
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <button
                  onClick={() => setPreview(null)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  disabled={importing || preview.validCreditsCount === 0}
                  onClick={() => void handleCommitPreview()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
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
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="mb-3 flex items-center gap-2">
              <Mail className="h-5 w-5 text-indigo-700" />
              <h2 className="text-sm font-bold text-slate-900">
                Simulador de Notificación Bancaria (Pruebas Perú)
              </h2>
            </div>
            <p className="mb-3 text-xs text-slate-500">
              Prueba la llegada de un correo bancario real para disparar la conciliación diferida o probar el filtro antispoofing.
            </p>
            <form onSubmit={handleSimulateEmail} className="grid grid-cols-2 gap-2.5">
              <select
                value={simEntity}
                onChange={(e) =>
                  setSimEntity(
                    e.target.value as 'YAPE' | 'PLIN' | 'BCP' | 'INTERBANK' | 'BBVA' | 'SPOOFED',
                  )
                }
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium"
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
                className="tabular-nums rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
              />
              <input
                value={simOpCode}
                onChange={(e) => setSimOpCode(e.target.value)}
                placeholder="N° Operación (ej. IBK...)"
                className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
              />
              <input
                value={simSender}
                onChange={(e) => setSimSender(e.target.value)}
                placeholder="Nombre emisor"
                className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={simRunning}
                className="col-span-2 inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${simRunning ? 'animate-spin' : ''}`} />
                Simular Llegada de Correo y Conciliar Pendientes
              </button>
            </form>
          </div>
        )}
      </div>

      {/* Tabs y tabla de movimientos */}
      <div className="space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setStatusTab(t.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                statusTab === t.key
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
          {loading ? (
            <div className="p-8 text-center text-xs text-slate-500">Cargando movimientos...</div>
          ) : movements.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No hay movimientos reales en esta vista.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Fecha / Origen</th>
                    <th className="px-4 py-3">Entidad / Código Op.</th>
                    <th className="px-4 py-3">Emisor</th>
                    <th className="px-4 py-3">Monto Real</th>
                    <th className="px-4 py-3">Estado</th>
                    <th className="px-4 py-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {movements.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-800">{formatDateTimePeru(m.occurredAtIso)}</div>
                        <div className="text-[11px] text-slate-400">{m.sourceType}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <EntityBadge entity={m.entityCode} />
                          <span className="font-mono font-semibold text-slate-800">
                            {m.operationCodeNorm ?? 'Sin código'}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">{m.senderNameRaw ?? '—'}</td>
                      <td className="tabular-nums px-4 py-3 font-bold text-slate-900">
                        {formatMoneyCents(m.amountCents, m.currency)}
                      </td>
                      <td className="px-4 py-3">
                        <MovementStatusBadge status={m.status} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex justify-end gap-2">
                          {m.status === 'DISPONIBLE' && (
                            <button
                              onClick={() => void handleCreateOrderFromOrphan(m)}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100"
                            >
                              <PlusCircle className="h-3.5 w-3.5" />
                              Crear pedido pagado
                            </button>
                          )}
                          {m.status === 'CUARENTENA' && ctx.user.role === 'ADMIN' && (
                            <>
                              <button
                                onClick={() => void handleQuarantineAction(m, true)}
                                className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100"
                              >
                                Liberar
                              </button>
                              <button
                                onClick={() => void handleQuarantineAction(m, false)}
                                className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-100"
                              >
                                <ShieldAlert className="h-3.5 w-3.5" />
                                Descartar
                              </button>
                            </>
                          )}
                          {(m.status === 'DISPONIBLE' || m.status === 'IGNORADO') &&
                            ctx.user.role === 'ADMIN' && (
                              <button
                                onClick={() => void handleIgnoreToggle(m)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
                              >
                                <Ban className="h-3 w-3" />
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
    </div>
  );
}

export default function MovementsPage() {
  return <AppShell>{(ctx) => <MovementsContent ctx={ctx} />}</AppShell>;
}
