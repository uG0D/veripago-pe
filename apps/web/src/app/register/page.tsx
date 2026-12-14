'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, ArrowRight } from 'lucide-react';
import { apiFetch, ApiError } from '@/lib/api';
import { BrandMark } from '@/components/BrandMark';
import { ThemeToggle } from '@/components/ThemeProvider';

export default function RegisterPage() {
  const router = useRouter();
  const [tenantName, setTenantName] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await apiFetch('/api/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          tenantName,
          fullName,
          email,
          password,
          baseCurrency: 'PEN',
          timezone: 'America/Lima',
        }),
      });
      router.push('/dashboard');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo completar el registro.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] p-6 text-[var(--ink-primary)]">
      <div className="absolute right-5 top-5">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-[420px] rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-7 sm:p-8">
        <div className="mb-6 flex items-center gap-3">
          <Link href="/" aria-label="Volver al inicio de VeriPago">
            <BrandMark size={28} />
          </Link>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-[var(--ink-primary)]">
              Registrar Comercio (Perú · PEN)
            </h1>
            <p className="text-xs text-[var(--ink-muted)]">
              Crearemos tu entorno aislado y casilla segura de abonos
            </p>
          </div>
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
              Nombre de tu tienda o negocio
            </label>
            <input
              required
              value={tenantName}
              onChange={(e) => setTenantName(e.target.value)}
              placeholder="Ej. Moda Urbana Lima SAC"
              className="vp-input w-full rounded-md px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
              Tu nombre completo (Administrador)
            </label>
            <input
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ej. María López"
              className="vp-input w-full rounded-md px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
              Correo electrónico
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@tutienda.pe"
              className="vp-input w-full rounded-md px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
              Contraseña (mín. 8 caracteres)
            </label>
            <input
              type="password"
              required
              minLength={8}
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
            {loading ? 'Creando entorno...' : 'Crear Comercio y Entrar'}
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>

        <p className="mt-6 border-t border-[var(--border)] pt-5 text-center text-xs text-[var(--ink-secondary)]">
          ¿Ya tienes cuenta?{' '}
          <Link
            href="/login"
            className="font-medium text-[var(--accent)] underline-offset-4 hover:underline"
          >
            Iniciar sesión
          </Link>
        </p>
      </div>
    </div>
  );
}
