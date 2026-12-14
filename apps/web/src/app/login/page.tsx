'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, ArrowRight } from 'lucide-react';
import { apiFetch, ApiError } from '@/lib/api';
import { BrandMark } from '@/components/BrandMark';
import { ThemeToggle } from '@/components/ThemeProvider';

const SAMPLE_LEDGER_ROWS = [
  {
    code: 'PED-1042',
    entity: 'YAPE',
    dot: 'bg-[#742284] dark:bg-[#c084fc]',
    op: '#84729103',
    amount: 'S/ 145.50',
    status: 'Verificado 1:1',
    statusCls: 'text-emerald-700 dark:text-emerald-400',
  },
  {
    code: 'PED-1043',
    entity: 'BCP',
    dot: 'bg-[#ea580c] dark:bg-[#fb923c]',
    op: '#00918421',
    amount: 'S/ 250.00',
    status: 'Alterado (Abono S/ 25.00)',
    statusCls: 'text-rose-700 dark:text-rose-400',
  },
  {
    code: 'PED-1044',
    entity: 'PLIN',
    dot: 'bg-[#0891b2] dark:bg-[#22d3ee]',
    op: '#44120981',
    amount: 'S/ 95.00',
    status: 'Duplicado bloqueado',
    statusCls: 'text-rose-700 dark:text-rose-400',
  },
];

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await apiFetch('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      router.push('/dashboard');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo iniciar sesión.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--ink-primary)] lg:grid lg:grid-cols-12">
      {/* Columna Izquierda: Muestra arquitectónica de libro de conciliación */}
      <div className="hidden flex-col justify-between border-r border-[var(--border)] bg-[var(--bg-rail)] p-10 lg:col-span-6 lg:flex xl:p-14">
        <Link href="/" className="flex items-center gap-2.5">
          <BrandMark size={26} />
          <span className="text-sm font-semibold tracking-tight text-[var(--ink-primary)]">
            VeriPago
          </span>
          <span className="rounded border border-[var(--border)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
            PE · PEN
          </span>
        </Link>

        <div className="my-auto space-y-8 py-10">
          <div className="max-w-md space-y-3">
            <h1 className="text-3xl font-semibold leading-[1.15] tracking-[-0.025em] text-[var(--ink-primary)]">
              Conciliación bancaria exacta para ventas por chat.
            </h1>
            <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
              Cruza cada captura de Yape, Plin, BCP, Interbank y BBVA contra abonos reales de solo
              lectura antes de liberar un despacho.
            </p>
          </div>

          {/* Vista previa real de libro contable (sin tarjetas genéricas) */}
          <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]">
            <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-2.5">
              <span className="font-mono text-[11px] font-medium text-[var(--ink-secondary)]">
                motor-antifraude / lima-pe
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                solo lectura
              </span>
            </div>
            <div className="divide-y divide-[var(--border)] text-xs">
              {SAMPLE_LEDGER_ROWS.map((row) => (
                <div key={row.code} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono text-[11px] font-medium text-[var(--ink-muted)]">
                      {row.code}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                      <span className={`h-1.5 w-1.5 rounded-full ${row.dot}`} />
                      {row.entity}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                      {row.op}
                    </span>
                  </div>
                  <div className="text-right">
                    <div className="tabular-nums font-semibold text-[var(--ink-primary)]">
                      {row.amount}
                    </div>
                    <div className={`text-[10px] font-medium ${row.statusCls}`}>{row.status}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-6 border-t border-[var(--border)] pt-6 text-xs">
            <div>
              <div className="font-medium text-[var(--ink-primary)]">Sin claves bancarias</div>
              <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                Reenvío de alertas y extractos CSV/XLSX.
              </p>
            </div>
            <div>
              <div className="font-medium text-[var(--ink-primary)]">Antiduplicados</div>
              <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                SHA-256, pHash y bloqueo 1:1 en PostgreSQL.
              </p>
            </div>
            <div>
              <div className="font-medium text-[var(--ink-primary)]">Cierre exacto</div>
              <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                Cuadre diario al centavo en Excel y CSV.
              </p>
            </div>
          </div>
        </div>

        <div className="font-mono text-[11px] text-[var(--ink-muted)]">
          Multi-tenant aislado con Row-Level Security · America/Lima
        </div>
      </div>

      {/* Columna Derecha: Formulario limpio */}
      <div className="relative flex min-h-screen flex-col items-center justify-center p-6 lg:col-span-6 lg:p-12">
        <div className="absolute right-5 top-5">
          <ThemeToggle />
        </div>

        <div className="w-full max-w-[380px]">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <BrandMark size={26} />
            <span className="text-sm font-semibold text-[var(--ink-primary)]">VeriPago Perú</span>
          </div>

          <div className="mb-6">
            <h2 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
              Iniciar sesión
            </h2>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
              Accede a tu bandeja de conciliación y cierre de caja.
            </p>
          </div>

          {error && (
            <div className="mb-4 flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
                Correo electrónico
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@tucomercio.pe"
                className="vp-input w-full rounded-md px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
                Contraseña
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="vp-input w-full rounded-md px-3 py-2 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="vp-btn-primary mt-2 flex w-full items-center justify-center gap-2 rounded-md py-2.5 text-sm font-medium disabled:opacity-50"
            >
              {loading ? 'Verificando...' : 'Ingresar al Panel'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          <p className="mt-6 border-t border-[var(--border)] pt-5 text-center text-xs text-[var(--ink-secondary)]">
            ¿Aún no registras tu comercio?{' '}
            <Link
              href="/register"
              className="font-medium text-[var(--accent)] underline-offset-4 hover:underline"
            >
              Crear cuenta gratis
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
