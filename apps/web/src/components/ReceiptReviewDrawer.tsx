'use client';

import { useEffect, useState, useCallback } from 'react';
import {
  X,
  ShieldAlert,
  CheckCircle2,
  XCircle,
  Edit3,
  Unlink,
  ZoomIn,
  ZoomOut,
  AlertTriangle,
  Copy,
} from 'lucide-react';
import {
  apiFetch,
  ApiError,
  formatDateTimePeru,
  formatMoneyCents,
  type EntityCode,
  type ReceiptDetailDTO,
} from '@/lib/api';
import { EntityBadge, PaymentStatusBadge } from './StatusBadges';

interface ReceiptReviewDrawerProps {
  receiptId: string | null;
  userRole: 'ADMIN' | 'OPERADOR';
  onClose: () => void;
  onMutated: () => void;
}

const REJECT_REASONS = [
  { value: 'COMPROBANTE_EDITADO', label: 'Comprobante editado / fraudulento' },
  { value: 'COMPROBANTE_REUTILIZADO', label: 'Comprobante reutilizado (duplicado)' },
  { value: 'SIN_ABONO_EN_BANCO', label: 'Sin abono real en el banco' },
  { value: 'ERROR_CLIENTE', label: 'Error del cliente (cuenta o monto)' },
  { value: 'IMAGEN_NO_VALIDA', label: 'Imagen ilegible o no es comprobante' },
];

export function ReceiptReviewDrawer({
  receiptId,
  userRole,
  onClose,
  onMutated,
}: ReceiptReviewDrawerProps) {
  const [detail, setDetail] = useState<ReceiptDetailDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  // Selección HITL
  const [selectedMovementId, setSelectedMovementId] = useState<string>('');
  const [rejectReason, setRejectReason] = useState('COMPROBANTE_EDITADO');
  const [note, setNote] = useState('');
  const [acting, setActing] = useState(false);

  // Corrección manual OCR (RF-208)
  const [editingOcr, setEditingOcr] = useState(false);
  const [editAmount, setEditAmount] = useState('');
  const [editOpCode, setEditOpCode] = useState('');
  const [editEntity, setEditEntity] = useState<EntityCode>('YAPE');

  const loadDetail = useCallback(async () => {
    if (!receiptId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<ReceiptDetailDTO>(`/api/v1/receipts/${receiptId}`);
      setDetail(data);
      setSelectedMovementId(data.availableCandidateMovements[0]?.id ?? '');
      setEditAmount(
        data.receipt.extractedAmountCents !== null
          ? (data.receipt.extractedAmountCents / 100).toFixed(2)
          : '',
      );
      setEditOpCode(data.receipt.extractedOpCodeNorm ?? '');
      setEditEntity(data.receipt.extractedEntity ?? 'YAPE');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cargar el comprobante.');
    } finally {
      setLoading(false);
    }
  }, [receiptId]);

  useEffect(() => {
    setZoom(1);
    setEditingOcr(false);
    setNote('');
    void loadDetail();
  }, [loadDetail]);

  if (!receiptId) return null;

  async function runHitl(payload: Record<string, unknown>) {
    if (!receiptId) return;
    setActing(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/receipts/${receiptId}/resolve`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      await loadDetail();
      onMutated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error al ejecutar la acción.');
    } finally {
      setActing(false);
    }
  }

  async function submitOcrCorrection(e: React.FormEvent) {
    e.preventDefault();
    if (!receiptId) return;
    setActing(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/receipts/${receiptId}/ocr-correction`, {
        method: 'PATCH',
        body: JSON.stringify({
          amount: editAmount || undefined,
          operationCode: editOpCode || null,
          entityCode: editEntity,
          note: note || 'Corrección manual desde visor HITL',
        }),
      });
      setEditingOcr(false);
      await loadDetail();
      onMutated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error al corregir campos OCR.');
    } finally {
      setActing(false);
    }
  }

  const receipt = detail?.receipt;
  const alerts = detail?.latestEvaluation?.alerts ?? [];

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-5xl flex-col border-l border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-2xl">
        {/* Cabecera — el botón de cerrar permanece como primer <button> del drawer */}
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-semibold tracking-tight text-[var(--ink-primary)]">
              Visor de Auditoría Lado a Lado{' '}
              {detail ? (
                <span className="font-mono text-[var(--ink-muted)]">· {detail.order.orderCode}</span>
              ) : null}
            </h2>
            {receipt && <PaymentStatusBadge status={receipt.status} />}
          </div>
          <button
            onClick={onClose}
            aria-label="Cerrar visor"
            className="rounded-md p-1.5 text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {loading || !detail || !receipt ? (
          <div className="flex flex-1 items-center justify-center p-8 text-xs text-[var(--ink-muted)]">
            {error ? (
              <span className="text-rose-600 dark:text-rose-400">{error}</span>
            ) : (
              'Cargando evidencia...'
            )}
          </div>
        ) : (
          <div className="grid flex-1 grid-cols-1 divide-y divide-[var(--border)] overflow-y-auto lg:grid-cols-2 lg:divide-x lg:divide-y-0">
            {/* COLUMNA IZQUIERDA: Evidencia Visual + Datos OCR + Reglas */}
            <div className="space-y-4 p-5">
              {error && (
                <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                  {error}
                </div>
              )}

              {/* Alertas activas */}
              {alerts.length > 0 && (
                <div className="space-y-2">
                  {alerts.map((al, i) => (
                    <div
                      key={`${al.code}-${i}`}
                      className={`flex items-start gap-2.5 rounded-md border p-3 text-xs ${
                        al.severity === 'CRITICA'
                          ? 'border-rose-200 bg-rose-50/80 text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200'
                          : al.severity === 'ALTA'
                            ? 'border-amber-200 bg-amber-50/80 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200'
                            : 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--ink-primary)]'
                      }`}
                    >
                      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <div>
                        <div className="font-mono text-[11px] font-semibold">
                          {al.code} ({al.severity})
                        </div>
                        <p className="mt-0.5 leading-relaxed">{al.message}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Imagen con zoom */}
              <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)]">
                <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2">
                  <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                    Evidencia Original Inmutable
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => setZoom((z) => Math.max(0.75, z - 0.25))}
                      aria-label="Alejar"
                      className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </button>
                    <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                      {Math.round(zoom * 100)}%
                    </span>
                    <button
                      onClick={() => setZoom((z) => Math.min(2, z + 0.25))}
                      aria-label="Acercar"
                      className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="flex max-h-96 items-center justify-center overflow-auto p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={detail.imageUrl}
                    alt="Comprobante subido"
                    style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
                    className="max-h-80 rounded border border-[var(--border)] transition-transform"
                  />
                </div>
              </div>

              {/* Campos extraídos + Corrección manual OCR (RF-208) */}
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                    Datos Extraídos (OCR)
                  </h3>
                  {receipt.status !== 'VERIFICADO' && receipt.status !== 'RECHAZADO' && (
                    <button
                      onClick={() => setEditingOcr((v) => !v)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                    >
                      <Edit3 className="h-3 w-3" />
                      {editingOcr ? 'Cancelar' : 'Corregir OCR'}
                    </button>
                  )}
                </div>

                {editingOcr ? (
                  <form onSubmit={submitOcrCorrection} className="space-y-3">
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="text-[11px] text-[var(--ink-muted)]">Entidad</label>
                        <select
                          value={editEntity}
                          onChange={(e) => setEditEntity(e.target.value as EntityCode)}
                          className="vp-input mt-1 w-full rounded-md px-2 py-1.5 text-xs"
                        >
                          <option value="YAPE">YAPE</option>
                          <option value="PLIN">PLIN</option>
                          <option value="BCP">BCP</option>
                          <option value="INTERBANK">INTERBANK</option>
                          <option value="BBVA">BBVA</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] text-[var(--ink-muted)]">Monto</label>
                        <input
                          value={editAmount}
                          onChange={(e) => setEditAmount(e.target.value)}
                          className="vp-input tabular-nums mt-1 w-full rounded-md px-2 py-1.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-[var(--ink-muted)]">N° Operación</label>
                        <input
                          value={editOpCode}
                          onChange={(e) => setEditOpCode(e.target.value)}
                          className="vp-input mt-1 w-full rounded-md px-2 py-1.5 font-mono text-xs"
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={acting}
                      className="vp-btn-primary w-full rounded-md py-2 text-xs font-medium"
                    >
                      Guardar corrección y re-conciliar automáticamente
                    </button>
                  </form>
                ) : (
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Entidad</dt>
                      <dd className="mt-1">
                        <EntityBadge entity={receipt.extractedEntity} />
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Monto en captura</dt>
                      <dd className="tabular-nums mt-1 font-semibold text-[var(--ink-primary)]">
                        {formatMoneyCents(
                          receipt.extractedAmountCents,
                          receipt.extractedCurrency ?? 'PEN',
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Código operación</dt>
                      <dd className="mt-0.5 font-mono font-medium text-[var(--ink-primary)]">
                        {receipt.extractedOpCodeNorm ?? '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Cód. seguridad (Yape)</dt>
                      <dd className="mt-0.5 font-mono text-[var(--ink-secondary)]">
                        {receipt.extractedSecurityCode ?? '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Emisor</dt>
                      <dd className="mt-0.5 text-[var(--ink-primary)]">
                        {receipt.extractedSenderNorm ?? '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Fecha operación</dt>
                      <dd className="mt-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                        {formatDateTimePeru(receipt.extractedOccurredAtIso)}
                      </dd>
                    </div>
                  </dl>
                )}
              </div>

              {/* Traza explicable de reglas (RF-408) */}
              {detail.latestEvaluation && (
                <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-4">
                  <h3 className="mb-2.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                    Traza del Motor Antifraude ({detail.latestEvaluation.rulesVersion})
                  </h3>
                  <ul className="space-y-1.5 text-xs">
                    {detail.latestEvaluation.ruleTrace.map((step, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        {step.passed ? (
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                        )}
                        <span className="text-[var(--ink-secondary)]">
                          <strong className="font-mono text-[11px] text-[var(--ink-primary)]">
                            {step.ruleId}:
                          </strong>{' '}
                          {step.detail}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* COLUMNA DERECHA: Fuente de Verdad (Banco / Duplicado) + Acciones HITL */}
            <div className="flex flex-col justify-between space-y-5 bg-[var(--bg-canvas)] p-5">
              <div className="space-y-4">
                {/* Caso DUPLICADO: mostrar comprobante original lado a lado */}
                {detail.duplicateOriginal && (
                  <div className="rounded-lg border border-rose-300 bg-[var(--bg-surface)] p-4 dark:border-rose-500/40">
                    <div className="mb-2 flex items-center gap-2 font-mono text-[11px] font-semibold text-rose-700 dark:text-rose-400">
                      <Copy className="h-3.5 w-3.5" />
                      COLISIÓN CON COMPROBANTE ORIGINAL ({detail.duplicateOriginal.orderCode})
                    </div>
                    <p className="mb-3 text-xs text-[var(--ink-secondary)]">
                      Este comprobante ya fue usado el{' '}
                      <strong className="text-[var(--ink-primary)]">
                        {formatDateTimePeru(detail.duplicateOriginal.receipt.createdAtIso)}
                      </strong>{' '}
                      (Estado:{' '}
                      <strong className="text-[var(--ink-primary)]">
                        {detail.duplicateOriginal.receipt.status}
                      </strong>
                      ).
                    </p>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={detail.duplicateOriginal.imageUrl}
                      alt="Comprobante original"
                      className="max-h-56 rounded border border-rose-200 object-contain dark:border-rose-500/30"
                    />
                  </div>
                )}

                {/* Caso VERIFICADO: mostrar movimiento bancario vinculado */}
                {detail.matchedMovement && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-4 dark:border-emerald-500/30 dark:bg-emerald-500/10">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-emerald-800 dark:text-emerald-300">
                        Abono Bancario Real Emparejado (1:1)
                      </span>
                      <EntityBadge entity={detail.matchedMovement.entityCode} />
                    </div>
                    <div className="tabular-nums text-2xl font-semibold tracking-tight text-emerald-900 dark:text-emerald-200">
                      {formatMoneyCents(
                        detail.matchedMovement.amountCents,
                        detail.matchedMovement.currency,
                      )}
                    </div>
                    <p className="mt-1.5 text-xs text-emerald-900/80 dark:text-emerald-200/80">
                      Op:{' '}
                      <strong className="font-mono">
                        {detail.matchedMovement.operationCodeNorm ?? 'N/A'}
                      </strong>{' '}
                      · Emisor: <strong>{detail.matchedMovement.senderNameRaw ?? '—'}</strong> ·{' '}
                      {formatDateTimePeru(detail.matchedMovement.occurredAtIso)}
                    </p>
                    <p className="mt-1 font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                      Método: {receipt.verificationMethod}
                    </p>
                  </div>
                )}

                {/* Movimientos disponibles candidatos para vincular manualmente */}
                {receipt.status !== 'VERIFICADO' && receipt.status !== 'RECHAZADO' && (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-4">
                    <h3 className="mb-2.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                      Abonos Bancarios Disponibles para Vincular (
                      {detail.availableCandidateMovements.length})
                    </h3>
                    {detail.availableCandidateMovements.length === 0 ? (
                      <p className="rounded-md bg-[var(--bg-subtle)] p-3 text-xs text-[var(--ink-secondary)]">
                        Aún no hay abonos reales disponibles en el banco. Cuando llegue el correo
                        bancario o subas un extracto CSV/XLSX, los pagos pendientes se conciliarán
                        automáticamente.
                      </p>
                    ) : (
                      <div className="max-h-60 space-y-2 overflow-y-auto">
                        {detail.availableCandidateMovements.map((m) => (
                          <label
                            key={m.id}
                            className={`flex cursor-pointer items-center justify-between rounded-md border p-3 text-xs transition ${
                              selectedMovementId === m.id
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                : 'border-[var(--border)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            <div className="flex items-center gap-2.5">
                              <input
                                type="radio"
                                name="candidateMovement"
                                checked={selectedMovementId === m.id}
                                onChange={() => setSelectedMovementId(m.id)}
                                className="accent-[var(--accent)]"
                              />
                              <div>
                                <div className="flex items-center gap-1.5">
                                  <EntityBadge entity={m.entityCode} />
                                  <span className="font-mono font-semibold text-[var(--ink-primary)]">
                                    {m.operationCodeNorm ?? 'Sin código'}
                                  </span>
                                </div>
                                <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                                  {m.senderNameRaw ?? 'Emisor N/D'} ·{' '}
                                  {formatDateTimePeru(m.occurredAtIso)}
                                </div>
                              </div>
                            </div>
                            <span className="tabular-nums font-semibold text-[var(--ink-primary)]">
                              {formatMoneyCents(m.amountCents, m.currency)}
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Barra de Acciones Human-in-the-Loop (RF-504 / RN-12) */}
              <div className="space-y-3 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-4">
                <h3 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                  Resolución Auditada (HITL)
                </h3>

                <textarea
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Nota de auditoría (obligatoria para Override o Desvinculación)..."
                  className="vp-input w-full rounded-md px-3 py-2 text-xs"
                />

                {receipt.status === 'VERIFICADO' ? (
                  userRole === 'ADMIN' ? (
                    <button
                      disabled={acting || note.trim().length < 3}
                      onClick={() =>
                        void runHitl({
                          action: 'UNLINK',
                          reasonCode: 'ERROR_VINCULACION_PREVIA',
                          note: note.trim(),
                        })
                      }
                      className="flex w-full items-center justify-center gap-2 rounded-md border border-rose-300 bg-rose-50 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-45 dark:border-rose-500/35 dark:bg-rose-500/10 dark:text-rose-300"
                    >
                      <Unlink className="h-3.5 w-3.5" />
                      Desvincular pago y liberar abono bancario (Solo Admin)
                    </button>
                  ) : (
                    <p className="text-xs text-[var(--ink-muted)]">
                      Este pago ya está verificado. Solo un ADMIN puede desvincularlo.
                    </p>
                  )
                ) : receipt.status !== 'RECHAZADO' ? (
                  <div className="space-y-2.5">
                    {receipt.status !== 'DUPLICADO' && selectedMovementId && (
                      <button
                        disabled={acting}
                        onClick={() =>
                          void runHitl({
                            action: 'APPROVE_LINK',
                            movementId: selectedMovementId,
                            reasonCode: 'AMBIGUEDAD_RESUELTA_MANUAL',
                            note: note.trim() || undefined,
                          })
                        }
                        className="flex w-full items-center justify-center gap-2 rounded-md bg-emerald-700 py-2 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-45 dark:bg-emerald-600 dark:hover:bg-emerald-500"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Aprobar y vincular al abono seleccionado
                      </button>
                    )}

                    {userRole === 'ADMIN' && (
                      <button
                        disabled={acting || note.trim().length < 3}
                        onClick={() =>
                          void runHitl({
                            action: 'MANUAL_OVERRIDE',
                            movementId: selectedMovementId || null,
                            reasonCode:
                              receipt.status === 'DUPLICADO'
                                ? 'FALSO_POSITIVO_PHASH'
                                : 'VERIFICADO_EN_APP_BANCARIA',
                            note: note.trim(),
                          })
                        }
                        className="flex w-full items-center justify-center gap-2 rounded-md border border-amber-300 bg-amber-50/70 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-45 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-300"
                      >
                        Override Manual Admin (escribe motivo arriba)
                      </button>
                    )}

                    <div className="flex gap-2 pt-1">
                      <select
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        className="vp-input flex-1 rounded-md px-2.5 py-2 text-xs"
                      >
                        {REJECT_REASONS.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                      <button
                        disabled={acting}
                        onClick={() =>
                          void runHitl({
                            action: 'REJECT',
                            reasonCode: rejectReason,
                            note: note.trim() || undefined,
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-md bg-rose-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-45 dark:bg-rose-600 dark:hover:bg-rose-500"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Rechazar
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[var(--ink-muted)]">
                    Comprobante rechazado ({receipt.resolutionReason}).
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
