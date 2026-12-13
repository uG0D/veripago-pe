'use client';

import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  ShieldCheck,
  Inbox,
  Landmark,
  FileSpreadsheet,
  Settings,
  Bell,
  LogOut,
  Menu,
  X,
  Radio,
} from 'lucide-react';
import { apiFetch, formatDateTimePeru, type AuthSessionUser, type AuthTenant } from '@/lib/api';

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
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
          <div className="h-4 w-4 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
          <span className="text-sm font-medium text-slate-600">Cargando panel antifraude...</span>
        </div>
      </div>
    );
  }

  const unreadCount = notifications.filter((n) => !n.readAtIso).length;

  return (
    <div className="min-h-screen bg-slate-50 lg:flex">
      {/* Sidebar Escritorio */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:flex lg:flex-col">
        <div className="flex h-16 items-center gap-2.5 border-b border-slate-200 px-5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-700 text-white shadow-sm">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-bold tracking-tight text-slate-900">VeriPago PE</div>
            <div className="truncate text-[11px] text-slate-500">{tenant.name}</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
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
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4">
          <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-600">Motor OCR</span>
              <span
                className={`font-semibold ${geminiEnabled ? 'text-emerald-700' : 'text-amber-700'}`}
              >
                {geminiEnabled ? 'Gemini Activo' : 'Modo Local'}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between text-xs">
              <span className="text-slate-500">Despacho</span>
              <span className="font-medium text-slate-800">
                {tenant.dispatchPolicy === 'STRICT' ? 'Estricto' : 'Flexible Audit.'}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-slate-900">{user.fullName}</p>
              <p className="text-[11px] font-medium text-blue-700">{user.role}</p>
            </div>
            <button
              onClick={handleLogout}
              title="Cerrar sesión"
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Drawer Móvil */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileOpen(false)} />
          <div className="relative flex w-72 max-w-[85vw] flex-col bg-white shadow-xl">
            <div className="flex h-16 items-center justify-between border-b border-slate-200 px-4">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-blue-700" />
                <span className="font-bold text-slate-900">{tenant.name}</span>
              </div>
              <button onClick={() => setMobileOpen(false)} className="rounded-lg p-1.5 text-slate-500">
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 p-3">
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
                    className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium ${
                      active ? 'bg-blue-50 text-blue-700' : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </Link>
                );
              })}
            </nav>
            <div className="border-t border-slate-200 p-4">
              <button
                onClick={handleLogout}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <LogOut className="h-4 w-4" />
                Cerrar sesión
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Contenido Principal */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-200 bg-white/95 px-4 backdrop-blur lg:px-8">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileOpen(true)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  sseConnected
                    ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20'
                    : 'bg-slate-100 text-slate-500'
                }`}
              >
                <Radio className="h-3 w-3" />
                {sseConnected ? 'Tiempo real' : 'Conectando'}
              </span>
              <span className="hidden text-xs text-slate-500 sm:inline">
                Moneda base: <strong className="text-slate-700">{tenant.baseCurrency}</strong> · Solo lectura bancaria
              </span>
            </div>
          </div>

          <div className="relative flex items-center gap-3">
            <button
              onClick={() => setNotifOpen((o) => !o)}
              className="relative rounded-lg border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-50"
              aria-label="Notificaciones"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
                  {unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 top-12 z-40 w-80 max-w-[90vw] rounded-xl border border-slate-200 bg-white shadow-xl">
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                  <span className="text-sm font-semibold text-slate-900">Alertas y Actividad</span>
                  <button
                    onClick={() => setNotifOpen(false)}
                    className="text-xs text-slate-400 hover:text-slate-700"
                  >
                    Cerrar
                  </button>
                </div>
                <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
                  {notifications.length === 0 ? (
                    <p className="p-4 text-center text-xs text-slate-500">Sin notificaciones recientes.</p>
                  ) : (
                    notifications.slice(0, 12).map((n) => (
                      <div
                        key={n.id}
                        onClick={() => !n.readAtIso && void handleReadNotif(n.id)}
                        className={`cursor-pointer p-3 transition hover:bg-slate-50 ${
                          !n.readAtIso ? 'bg-blue-50/40' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-xs font-semibold ${
                              n.severity === 'CRITICA'
                                ? 'text-rose-700'
                                : n.severity === 'ALTA'
                                  ? 'text-amber-700'
                                  : 'text-slate-900'
                            }`}
                          >
                            {n.title}
                          </span>
                          <span className="shrink-0 text-[10px] text-slate-400">
                            {formatDateTimePeru(n.createdAtIso)}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-600">{n.body}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 lg:p-8">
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
