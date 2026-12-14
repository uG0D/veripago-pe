'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Lock,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { apiFetch, ApiError } from '@/lib/api';

type DemoScenarioId = 'verified' | 'tampered' | 'duplicate';

interface DemoScenario {
  id: DemoScenarioId;
  tabLabel: string;
  orderCode: string;
  customer: string;
  channel: string;
  entity: string;
  entityDot: string;
  opCode: string;
  voucherAmount: string;
  bankAmount: string;
  bankSource: string;
  verdictLabel: string;
  verdictTone: 'emerald' | 'rose';
  dispatchLabel: string;
  explanation: string;
  checks: Array<{ label: string; pass: boolean; detail: string }>;
}

const DEMO_SCENARIOS: DemoScenario[] = [
  {
    id: 'verified',
    tabLabel: 'Pago real',
    orderCode: 'PED-1042',
    customer: 'Camila Mendoza · Miraflores',
    channel: 'WhatsApp',
    entity: 'YAPE',
    entityDot: 'bg-[#742284] dark:bg-[#c084fc]',
    opCode: '#84729103',
    voucherAmount: 'S/ 145.50',
    bankAmount: 'S/ 145.50',
    bankSource: 'Abono real conciliado 1:1',
    verdictLabel: 'Verificado',
    verdictTone: 'emerald',
    dispatchLabel: 'Despacho habilitado',
    explanation:
      'El monto, código de operación y ventana de tiempo coinciden exactamente con el ingreso acreditado en la cuenta del comercio.',
    checks: [
      { label: 'Huella SHA-256 / pHash única', pass: true, detail: 'Sin reutilización previa' },
      { label: 'Cruce exacto contra abono real', pass: true, detail: 'S/ 145.50 = S/ 145.50' },
      { label: 'Regla RN-15 (despacho)', pass: true, detail: 'Autorizado automáticamente' },
    ],
  },
  {
    id: 'tampered',
    tabLabel: 'Monto editado',
    orderCode: 'PED-1043',
    customer: 'Marco Silva · San Miguel',
    channel: 'Instagram',
    entity: 'BCP',
    entityDot: 'bg-[#ea580c] dark:bg-[#fb923c]',
    opCode: '#00918421',
    voucherAmount: 'S/ 250.00',
    bankAmount: 'S/ 25.00',
    bankSource: 'Correo real BCP · Alerta de abono',
    verdictLabel: 'Sospechoso',
    verdictTone: 'rose',
    dispatchLabel: 'Despacho bloqueado (RN-15)',
    explanation:
      'La captura enviada dice S/ 250.00, pero el correo bancario real del mismo N° de operación confirma solo S/ 25.00 (cero agregado en edición).',
    checks: [
      { label: 'Integridad de monto vs banco', pass: false, detail: 'Diferencia de S/ 225.00' },
      { label: 'Bloqueo de despacho preventivo', pass: false, detail: 'Requiere revisión de Admin' },
      { label: 'Auditoría lado a lado', pass: true, detail: 'Captura y abono real enlazados' },
    ],
  },
  {
    id: 'duplicate',
    tabLabel: 'Captura reusada',
    orderCode: 'PED-1044',
    customer: 'Diego Torres · Surco',
    channel: 'WhatsApp',
    entity: 'PLIN',
    entityDot: 'bg-[#0891b2] dark:bg-[#22d3ee]',
    opCode: '#44120981',
    voucherAmount: 'S/ 95.00',
    bankAmount: 'Ya usado en PED-1038',
    bankSource: 'Colisión por código + pHash',
    verdictLabel: 'Duplicado',
    verdictTone: 'rose',
    dispatchLabel: 'Despacho bloqueado (RN-15)',
    explanation:
      'El comprador recortó una captura ya pagada hace 2 días. VeriPago detecta la colisión por código de operación y huella perceptual en milisegundos.',
    checks: [
      { label: 'Código de operación único', pass: false, detail: 'Usado en PED-1038' },
      { label: 'Bloqueo 1:1 en PostgreSQL', pass: false, detail: 'Impide doble acreditación' },
      { label: 'Evidencia en bitácora inmutable', pass: true, detail: 'Registrado para reclamo' },
    ],
  },
];

export function InteractiveFraudSimulator() {
  const [activeId, setActiveId] = useState<DemoScenarioId>('tampered');
  const scenario = DEMO_SCENARIOS.find((item) => item.id === activeId) ?? DEMO_SCENARIOS[1];
  const isSafe = scenario.verdictTone === 'emerald';

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]">
      {/* Encabezado estilo consola contable */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] font-medium text-[var(--ink-secondary)]">
            simulador-antifraude / lima-pe
          </span>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-canvas)] p-0.5">
          {DEMO_SCENARIOS.map((item) => {
            const active = item.id === activeId;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveId(item.id)}
                className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                  active
                    ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-ink)]'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {item.tabLabel}
              </button>
            );
          })}
        </div>
      </div>

      {/* Cuerpo del escenario seleccionado */}
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-semibold text-[var(--ink-primary)]">
                {scenario.orderCode}
              </span>
              <span className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink-primary)]">
                <span className={`h-1.5 w-1.5 rounded-full ${scenario.entityDot}`} />
                {scenario.entity}
              </span>
              <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                {scenario.opCode}
              </span>
            </div>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
              {scenario.customer} · vía {scenario.channel}
            </p>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-1 text-xs font-medium ${
              isSafe
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
            }`}
          >
            {isSafe ? (
              <ShieldCheck className="h-3.5 w-3.5" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5" />
            )}
            {scenario.verdictLabel}
          </span>
        </div>

        {/* Comparación Lado a Lado: Captura vs Banco Real */}
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-md border border-[var(--border)] bg-[var(--bg-canvas)] p-3">
            <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
              Captura enviada (OCR)
            </div>
            <div className="tabular-nums mt-1 text-lg font-semibold text-[var(--ink-primary)]">
              {scenario.voucherAmount}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
              Extraído en 3.8 s · Gemini Vision
            </div>
          </div>

          <div
            className={`rounded-md border p-3 ${
              isSafe
                ? 'border-emerald-200/80 bg-emerald-50/40 dark:border-emerald-500/25 dark:bg-emerald-500/5'
                : 'border-rose-200/80 bg-rose-50/40 dark:border-rose-500/25 dark:bg-rose-500/5'
            }`}
          >
            <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
              Fuente real del banco
            </div>
            <div
              className={`tabular-nums mt-1 text-lg font-semibold ${
                isSafe
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : 'text-rose-700 dark:text-rose-300'
              }`}
            >
              {scenario.bankAmount}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
              {scenario.bankSource}
            </div>
          </div>
        </div>

        {/* Explicación y reglas deterministas */}
        <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
          {scenario.explanation}
        </p>

        <div className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)] bg-[var(--bg-canvas)] text-xs">
          {scenario.checks.map((chk) => (
            <div key={chk.label} className="flex items-center justify-between gap-2 px-3 py-2">
              <span className="flex items-center gap-2 font-medium text-[var(--ink-primary)]">
                {chk.pass ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                )}
                {chk.label}
              </span>
              <span className="font-mono text-[11px] text-[var(--ink-muted)]">{chk.detail}</span>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between pt-1 text-[11px]">
          <span
            className={`inline-flex items-center gap-1.5 font-medium ${
              isSafe
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-rose-700 dark:text-rose-400'
            }`}
          >
            <Lock className="h-3 w-3" />
            {scenario.dispatchLabel}
          </span>
          <Link
            href="/register"
            className="inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline"
          >
            Probar con Demo Perú
            <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
      </div>
    </div>
  );
}

const PAYMENT_OPTIONS = [
  { id: 'YAPE', label: 'Yape' },
  { id: 'PLIN', label: 'Plin' },
  { id: 'BCP', label: 'BCP' },
  { id: 'INTERBANK', label: 'Interbank' },
  { id: 'BBVA', label: 'BBVA' },
  { id: 'SCOTIABANK', label: 'Scotiabank' },
] as const;

export function PilotLeadForm() {
  const [businessName, setBusinessName] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactChannel, setContactChannel] = useState<'WHATSAPP' | 'INSTAGRAM' | 'EMAIL'>(
    'WHATSAPP',
  );
  const [contactHandle, setContactHandle] = useState('');
  const [dailyOrdersBand, setDailyOrdersBand] = useState<'1_10' | '11_30' | '31_100' | '100_PLUS'>(
    '11_30',
  );
  const [paymentMethods, setPaymentMethods] = useState<string[]>(['YAPE', 'PLIN', 'BCP']);
  const [painNote, setPainNote] = useState('');
  const [website, setWebsite] = useState('');
  const [sourceUtm, setSourceUtm] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const parts = [
        params.get('utm_source'),
        params.get('utm_campaign'),
        params.get('ref'),
      ].filter(Boolean);
      if (parts.length > 0) {
        setSourceUtm(parts.join(' / ').slice(0, 180));
      }
    } catch {
      // ignore URL parsing issues
    }
  }, []);

  function togglePayment(method: string) {
    setPaymentMethods((prev) =>
      prev.includes(method) ? prev.filter((item) => item !== method) : [...prev, method],
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (paymentMethods.length === 0) {
      setError('Selecciona al menos una billetera o banco que uses para cobrar.');
      return;
    }

    setSubmitting(true);
    try {
      await apiFetch('/api/v1/public/pilot-leads', {
        method: 'POST',
        body: JSON.stringify({
          businessName,
          contactName,
          contactChannel,
          contactHandle,
          dailyOrdersBand,
          paymentMethods,
          painNote: painNote.trim() || undefined,
          sourceUtm: sourceUtm || undefined,
          website,
        }),
      });
      setSubmitted(true);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'No pudimos registrar tu solicitud. Intenta nuevamente.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (submitted) {
    return (
      <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-6 dark:border-emerald-500/30 dark:bg-emerald-500/10">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-400" />
          <div className="space-y-3">
            <div>
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                Solicitud de piloto registrada
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                Guardamos los datos de <strong>{businessName}</strong> para ayudarte con la
                activación asistida. Si no quieres esperar, puedes crear tu cuenta ahora mismo y
                probar los 6 escenarios demo de Perú en menos de 1 minuto.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Link
                href="/register"
                className="vp-btn-primary inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-medium"
              >
                Crear cuenta piloto ahora
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <button
                type="button"
                onClick={() => {
                  setSubmitted(false);
                  setBusinessName('');
                  setContactName('');
                  setContactHandle('');
                  setPainNote('');
                }}
                className="text-xs font-medium text-[var(--ink-secondary)] underline-offset-4 hover:underline"
              >
                Registrar otra tienda
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const handlePlaceholder =
    contactChannel === 'WHATSAPP'
      ? 'Ej. +51 987 654 321'
      : contactChannel === 'INSTAGRAM'
        ? 'Ej. @tutienda.pe'
        : 'Ej. ventas@tutienda.pe';

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-6"
    >
      {/* Honeypot invisible anti-bots */}
      <input
        type="text"
        name="website"
        tabIndex={-1}
        autoComplete="off"
        value={website}
        onChange={(e) => setWebsite(e.target.value)}
        className="hidden"
        aria-hidden="true"
      />

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
            Nombre de tu tienda o negocio
          </label>
          <input
            type="text"
            required
            minLength={2}
            maxLength={140}
            value={businessName}
            onChange={(e) => setBusinessName(e.target.value)}
            placeholder="Ej. Kicks Lima Store"
            className="vp-input w-full rounded-md px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
            Tu nombre
          </label>
          <input
            type="text"
            required
            minLength={2}
            maxLength={120}
            value={contactName}
            onChange={(e) => setContactName(e.target.value)}
            placeholder="Ej. Valeria Rojas"
            className="vp-input w-full rounded-md px-3 py-2 text-sm"
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
            ¿Por dónde te contactamos?
          </label>
          <select
            value={contactChannel}
            onChange={(e) =>
              setContactChannel(e.target.value as 'WHATSAPP' | 'INSTAGRAM' | 'EMAIL')
            }
            className="vp-input w-full rounded-md px-3 py-2 text-sm"
          >
            <option value="WHATSAPP">WhatsApp del negocio</option>
            <option value="INSTAGRAM">DM de Instagram</option>
            <option value="EMAIL">Correo electrónico</option>
          </select>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
            Número, @usuario o correo
          </label>
          <input
            type="text"
            required
            minLength={3}
            maxLength={160}
            value={contactHandle}
            onChange={(e) => setContactHandle(e.target.value)}
            placeholder={handlePlaceholder}
            className="vp-input w-full rounded-md px-3 py-2 text-sm"
          />
        </div>
      </div>

      <div>
        <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
          Pedidos por transferencia / billetera al día
        </label>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            { id: '1_10', label: '1 a 10 / día' },
            { id: '11_30', label: '11 a 30 / día' },
            { id: '31_100', label: '31 a 100 / día' },
            { id: '100_PLUS', label: 'Más de 100' },
          ].map((band) => {
            const active = dailyOrdersBand === band.id;
            return (
              <button
                key={band.id}
                type="button"
                onClick={() =>
                  setDailyOrdersBand(band.id as '1_10' | '11_30' | '31_100' | '100_PLUS')
                }
                className={`rounded-md border px-2.5 py-2 text-xs font-medium transition ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink-primary)]'
                    : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                }`}
              >
                {band.label}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
          ¿Con qué billeteras o bancos cobras?
        </label>
        <div className="flex flex-wrap gap-2">
          {PAYMENT_OPTIONS.map((opt) => {
            const selected = paymentMethods.includes(opt.id);
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => togglePayment(opt.id)}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
                  selected
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink-primary)]'
                    : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                }`}
              >
                {selected && <Check className="h-3 w-3 text-[var(--accent)]" />}
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
          ¿Qué te quita más tiempo hoy? (opcional)
        </label>
        <textarea
          rows={2}
          maxLength={500}
          value={painNote}
          onChange={(e) => setPainNote(e.target.value)}
          placeholder="Ej. Revisamos 40 capturas de Yape al cierre y ya nos pasaron 2 comprobantes editados."
          className="vp-input w-full resize-none rounded-md px-3 py-2 text-sm"
        />
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="vp-btn-primary flex w-full items-center justify-center gap-2 rounded-md py-2.5 text-sm font-medium disabled:opacity-50"
      >
        {submitting ? 'Enviando solicitud...' : 'Solicitar piloto gratis de 14 días'}
        <ArrowRight className="h-4 w-4" />
      </button>

      <p className="text-center text-[11px] text-[var(--ink-muted)]">
        Sin tarjeta de crédito · Nunca solicitamos contraseñas bancarias ni tokens.
      </p>
    </form>
  );
}
