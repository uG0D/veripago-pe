'use client';

import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Inbox,
  Landmark,
  FileSpreadsheet,
  Settings,
  Bell,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { apiFetch, formatDateTimePeru, type AuthSessionUser, type AuthTenant } from '@/lib/api';
import { BrandMark } from '@/components/BrandMark';
import { ThemeToggle } from '@/components/ThemeProvider';

interface NotificationItem {
  id: string;
  type: string;
  severity: 'INFO' | 'MEDIA' | 'ALTA' | 'CRITICA';
  title: string;
  body: string;
  readAtIso: string | null;
  createdAtIso: string;
}

export interface ShellContextValue {
  user: AuthSessionUser;
  tenant: AuthTenant;
  geminiEnabled: boolean;
  sseVersion: number;
  refreshAuth: () => Promise<void>;
}

const NAV_ITEMS = [
  { href: '/dashboard', label: 'Bandeja de Pedidos', icon: Inbox },
  { href: '/dashboard/movements', label: 'Abonos y Extractos', icon: Landmark },
  { href: '/dashboard/cash-close', label: 'Cierre de Caja', icon: FileSpreadsheet },
  { href: '/dashboard/settings', label: 'Configuración', icon: Settings },
];

export function AppShell({
  children,
}: {
  children: (ctx: ShellContextValue) => React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<AuthSessionUser | null>(null);
  const [tenant, setTenant] = useState<AuthTenant | null>(null);
  const [geminiEnabled, setGeminiEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [sseConnected, setSseConnected] = useState(false);
  const [sseVersion, setSseVersion] = useState(0);

  const loadSession = useCallback(async () => {
    try {
      const data = await apiFetch<{
        user: AuthSessionUser;
        tenant: AuthTenant;
        geminiEnabled: boolean;
      }>('/api/v1/auth/me');
      setUser(data.user);
      setTenant(data.tenant);
      setGeminiEnabled(data.geminiEnabled);
    } catch {
      router.replace('/login');
    } finally {
      setLoading(false);
    }
  }, [router]);

  const loadNotifications = useCallback(async () => {
    try {
      const data = await apiFetch<{ notifications: NotificationItem[] }>('/api/v1/notifications');
      setNotifications(data.notifications);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    if (!tenant) return;
    void loadNotifications();

    const es = new EventSource('/api/v1/events/stream', { withCredentials: true });
    es.addEventListener('connected', () => setSseConnected(true));
    const bump = () => {
      setSseVersion((v) => v + 1);
      void loadNotifications();
    };
    es.addEventListener('receipt.updated', bump);
    es.addEventListener('order.updated', bump);
    es.addEventListener('movement.created', bump);
    es.onerror = () => setSseConnected(false);

    // Respaldo ligero cada 30s para sincronizar correos/webhooks recibidos en otras instancias serverless
    const syncTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        bump();
      }
    }, 30_000);

    return () => {
      window.clearInterval(syncTimer);
      es.close();
      setSseConnected(false);
    };
  }, [tenant, loadNotifications]);

  async function handleLogout() {
    await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    router.replace('/login');
  }

  async function handleReadNotif(id: string) {
    await apiFetch(`/api/v1/notifications/${id}/read`, { method: 'PATCH' });
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, readAtIso: new Date().toISOString() } : n)),
    );
  }

  if (loading || !user || !tenant) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)]">
        <div className="flex items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-3">
          <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent" />
          <span className="text-xs font-medium text-[var(--ink-secondary)]">
            Cargando entorno financiero...
          </span>
        </div>
      </div>
    );
  }

  const unreadCount = notifications.filter((n) => !n.readAtIso).length;

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--ink-primary)] lg:flex">
      {/* Sidebar Escritorio — Rail arquitectónico limpio */}
      <aside className="hidden w-60 shrink-0 border-r border-[var(--border)] bg-[var(--bg-rail)] lg:flex lg:flex-col">
        <div className="flex h-14 items-center gap-2.5 border-b border-[var(--border)] px-4">
          <BrandMark size={24} />
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[13px] font-semibold tracking-tight text-[var(--ink-primary)]">
              VeriPago
            </div>
            <div className="truncate text-[11px] text-[var(--ink-muted)]">{tenant.name}</div>
          </div>
        </div>

        <nav className="flex-1 space-y-0.5 p-2.5">
          <div className="px-2.5 pb-1.5 pt-2 text-[10px] font-medium uppercase tracking-[0.06em] text-[var(--ink-muted)]">
            Operación
          </div>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === '/dashboard'
                ? pathname === '/dashboard'
                : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`relative flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] transition ${
                  active
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--ink-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-[var(--border)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {active && (
                  <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r bg-[var(--accent)]" />
                )}
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-muted)]'
                  }`}
                />
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* Telemetría operativa discreta */}
        <div className="border-t border-[var(--border)] px-4 py-3.5">
          <dl className="space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between">
              <dt className="text-[var(--ink-muted)]">OCR</dt>
              <dd className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-[var(--ink-primary)]">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    geminiEnabled ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                {geminiEnabled ? 'Gemini v1' : 'Local'}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-[var(--ink-muted)]">Despacho</dt>
              <dd className="font-mono text-[11px] text-[var(--ink-secondary)]">
                {tenant.dispatchPolicy === 'STRICT' ? 'Estricto' : 'Flexible'}
              </dd>
            </div>
          </dl>

          <div className="mt-3.5 flex items-center justify-between border-t border-[var(--border)] pt-3">
            <div className="min-w-0">
              <p className="truncate text-xs font-medium text-[var(--ink-primary)]">
                {user.fullName}
              </p>
              <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">
                {user.role}
              </p>
            </div>
            <button
              onClick={handleLogout}
              title="Cerrar sesión"
              aria-label="Cerrar sesión"
              className="rounded-md p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Drawer Móvil */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative flex w-72 max-w-[85vw] flex-col border-r border-[var(--border)] bg-[var(--bg-rail)] shadow-2xl">
            <div className="flex h-14 items-center justify-between border-b border-[var(--border)] px-4">
              <div className="flex items-center gap-2.5">
                <BrandMark size={22} />
                <span className="text-sm font-semibold text-[var(--ink-primary)]">
                  {tenant.name}
                </span>
              </div>
              <button
                onClick={() => setMobileOpen(false)}
                className="rounded-md p-1.5 text-[var(--ink-muted)] hover:bg-[var(--bg-hover)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="flex-1 space-y-0.5 p-2.5">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active =
                  item.href === '/dashboard'
                    ? pathname === '/dashboard'
                    : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    className={`flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] ${
                      active
                        ? 'bg-[var(--bg-surface)] font-medium text-[var(--ink-primary)] ring-1 ring-[var(--border)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </Link>
                );
              })}
            </nav>
            <div className="border-t border-[var(--border)] p-3">
              <button
                onClick={handleLogout}
                className="vp-btn-secondary flex w-full items-center justify-center gap-2 rounded-md py-2 text-xs font-medium"
              >
                <LogOut className="h-3.5 w-3.5" />
                Cerrar sesión
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Contenido Principal */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-[var(--border)] bg-[var(--bg-canvas)]/90 px-4 backdrop-blur-md lg:px-8">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileOpen(true)}
              aria-label="Abrir menú"
              className="rounded-md p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    sseConnected ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                <span className="font-medium text-[var(--ink-primary)]">
                  {sseConnected ? 'Tiempo real' : 'Conectando'}
                </span>
              </span>
              <span className="hidden text-[var(--border-strong)] sm:inline">|</span>
              <span className="hidden text-[var(--ink-muted)] sm:inline">
                Moneda{' '}
                <strong className="font-mono font-medium text-[var(--ink-primary)]">
                  {tenant.baseCurrency}
                </strong>{' '}
                · Solo lectura bancaria
              </span>
            </div>
          </div>

          <div className="relative flex items-center gap-2">
            <ThemeToggle />

            <button
              onClick={() => setNotifOpen((o) => !o)}
              className="relative inline-flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              aria-label="Notificaciones"
            >
              <Bell className="h-3.5 w-3.5" />
              {unreadCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 font-mono text-[9px] font-bold text-white">
                  {unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 top-10 z-40 w-80 max-w-[90vw] overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] shadow-xl">
                <div className="flex items-center justify-between border-b border-[var(--border)] px-3.5 py-2.5">
                  <span className="text-xs font-semibold text-[var(--ink-primary)]">
                    Alertas y Actividad
                  </span>
                  <button
                    onClick={() => setNotifOpen(false)}
                    className="text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  >
                    Cerrar
                  </button>
                </div>
                <div className="max-h-80 divide-y divide-[var(--border)] overflow-y-auto">
                  {notifications.length === 0 ? (
                    <p className="p-5 text-center text-xs text-[var(--ink-muted)]">
                      Sin notificaciones recientes.
                    </p>
                  ) : (
                    notifications.slice(0, 12).map((n) => (
                      <div
                        key={n.id}
                        onClick={() => !n.readAtIso && void handleReadNotif(n.id)}
                        className={`cursor-pointer p-3 transition hover:bg-[var(--bg-hover)] ${
                          !n.readAtIso ? 'bg-[var(--accent-soft)]' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-xs font-medium ${
                              n.severity === 'CRITICA'
                                ? 'text-rose-600 dark:text-rose-400'
                                : n.severity === 'ALTA'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-[var(--ink-primary)]'
                            }`}
                          >
                            {n.title}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-[var(--ink-muted)]">
                            {formatDateTimePeru(n.createdAtIso)}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                          {n.body}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1320px] flex-1 px-4 py-6 lg:px-8 lg:py-7">
          {children({
            user,
            tenant,
            geminiEnabled,
            sseVersion,
            refreshAuth: loadSession,
          })}
        </main>
      </div>
    </div>
  );
}
