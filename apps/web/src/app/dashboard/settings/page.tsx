'use client';

import { useEffect, useState, useCallback } from 'react';
import {
  Mail,
  Copy,
  Check,
  Landmark,
  Sliders,
  Users,
  KeyRound,
  History,
  Trash2,
} from 'lucide-react';
import { apiFetch, ApiError, formatDateTimePeru, type EntityCode } from '@/lib/api';
import { AppShell, type ShellContextValue } from '@/components/AppShell';
import { EntityBadge } from '@/components/StatusBadges';

interface ReceivingAccount {
  id: string;
  entityCode: EntityCode;
  accountType: 'BILLETERA' | 'CUENTA_BANCARIA';
  holderName: string;
  accountMask: string | null;
  currency: string;
  isActive: boolean;
}

interface InboundStatus {
  inboundEmailAddress: string;
  lastEmailAtIso: string | null;
  totalParsedEmails: number;
  quarantinedEmails: number;
  forwardingVerification: {
    provider: string;
    confirmationCode: string | null;
    confirmationUrl: string | null;
    receivedAtIso: string;
  } | null;
}

interface TeamUser {
  id: string;
  email: string;
  fullName: string;
  role: 'ADMIN' | 'OPERADOR';
  isActive: boolean;
}

interface WebhookKeyItem {
  id: string;
  keyPrefix: string;
  label: string;
  isActive: boolean;
  createdAtIso: string;
}

interface AuditLogItem {
  id: string;
  actorRole: string;
  action: string;
  entityType: string;
  reasonCode: string | null;
  note: string | null;
  createdAtIso: string;
}

function SettingsContent({ ctx }: { ctx: ShellContextValue }) {
  const isAdmin = ctx.user.role === 'ADMIN';
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [inboundStatus, setInboundStatus] = useState<InboundStatus | null>(null);
  const [accounts, setAccounts] = useState<ReceivingAccount[]>([]);
  const [users, setUsers] = useState<TeamUser[]>([]);
  const [webhookKeys, setWebhookKeys] = useState<WebhookKeyItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [newSecretOnce, setNewSecretOnce] = useState<{ prefix: string; secret: string; url: string } | null>(null);

  // Forms
  const [accEntity, setAccEntity] = useState<EntityCode>('YAPE');
  const [accHolder, setAccHolder] = useState(ctx.tenant.name);
  const [accMask, setAccMask] = useState('');

  const [dispatchPolicy, setDispatchPolicy] = useState<'STRICT' | 'FLEXIBLE_AUDITED'>(
    ctx.tenant.dispatchPolicy,
  );
  const [pendingHours, setPendingHours] = useState(
    ctx.tenant.reconciliationConfig.pendingExpirationHours,
  );
  const [opApprove, setOpApprove] = useState(
    Boolean(ctx.tenant.reconciliationConfig.operatorCanApproveLinked),
  );

  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserPass, setNewUserPass] = useState('');
  const [newUserRole, setNewUserRole] = useState<'OPERADOR' | 'ADMIN'>('OPERADOR');

  const loadAll = useCallback(async () => {
    try {
      const [inb, accs] = await Promise.all([
        apiFetch<InboundStatus>('/api/v1/tenant/inbound-email/status'),
        apiFetch<{ accounts: ReceivingAccount[] }>('/api/v1/receiving-accounts'),
      ]);
      setInboundStatus(inb);
      setAccounts(accs.accounts);

      if (isAdmin) {
        const [us, wk, logs] = await Promise.all([
          apiFetch<{ users: TeamUser[] }>('/api/v1/users'),
          apiFetch<{ keys: WebhookKeyItem[] }>('/api/v1/webhook-keys'),
          apiFetch<{ logs: AuditLogItem[] }>('/api/v1/audit-logs'),
        ]);
        setUsers(us.users);
        setWebhookKeys(wk.keys);
        setAuditLogs(logs.logs);
      }
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Error cargando configuración.' });
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function copyInboundAddress() {
    if (!inboundStatus) return;
    void navigator.clipboard.writeText(inboundStatus.inboundEmailAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function handleAddAccount(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/v1/receiving-accounts', {
        method: 'POST',
        body: JSON.stringify({
          entityCode: accEntity,
          accountType: accEntity === 'YAPE' || accEntity === 'PLIN' ? 'BILLETERA' : 'CUENTA_BANCARIA',
          holderName: accHolder,
          accountMask: accMask || null,
          currency: ctx.tenant.baseCurrency,
        }),
      });
      setAccMask('');
      setMsg({ type: 'ok', text: 'Cuenta receptora agregada.' });
      await loadAll();
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Error creando cuenta.' });
    }
  }

  async function handleSavePolicy(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/v1/tenant/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          dispatchPolicy,
          reconciliationConfig: {
            pendingExpirationHours: Number(pendingHours),
            operatorCanApproveLinked: opApprove,
          },
        }),
      });
      await ctx.refreshAuth();
      setMsg({ type: 'ok', text: 'Reglas antifraude y política de despacho actualizadas.' });
      await loadAll();
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Error guardando reglas.' });
    }
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/v1/users', {
        method: 'POST',
        body: JSON.stringify({
          email: newUserEmail,
          fullName: newUserName,
          password: newUserPass,
          role: newUserRole,
        }),
      });
      setNewUserEmail('');
      setNewUserName('');
      setNewUserPass('');
      setMsg({ type: 'ok', text: 'Usuario creado correctamente.' });
      await loadAll();
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Error creando usuario.' });
    }
  }

  async function handleCreateWebhookKey() {
    try {
      const res = await apiFetch<{ keyPrefix: string; secretOnce: string; webhookUrl: string }>(
        '/api/v1/webhook-keys',
        { method: 'POST', body: JSON.stringify({ label: 'Make / n8n / Bot WhatsApp' }) },
      );
      setNewSecretOnce({ prefix: res.keyPrefix, secret: res.secretOnce, url: res.webhookUrl });
      await loadAll();
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Error generando llave.' });
    }
  }

  async function handleRevokeWebhookKey(id: string) {
    await apiFetch(`/api/v1/webhook-keys/${id}`, { method: 'DELETE' });
    await loadAll();
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900">
          Configuración del Comercio, Seguridad y Auditoría
        </h1>
        <p className="text-sm text-slate-500">
          Casilla de reenvío bancario, cuentas receptoras Perú, reglas antifraude y bitácora inmutable.
        </p>
      </div>

      {msg && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-xs font-medium ${
            msg.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span>{msg.text}</span>
          <button onClick={() => setMsg(null)}>✕</button>
        </div>
      )}

      {/* 1. Casilla Segura de Reenvío Bancario (RF-107) */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-2">
          <Mail className="h-5 w-5 text-blue-700" />
          <h2 className="text-sm font-bold text-slate-900">
            Casilla Dedicada para Correos Bancarios (Solo Lectura)
          </h2>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          Configura un filtro en Gmail u Outlook para reenviar solo correos de abonos de Yape, Plin, BCP,
          Interbank y BBVA hacia esta dirección única:
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <code className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 font-mono text-xs font-semibold text-slate-900">
            {inboundStatus?.inboundEmailAddress ?? ctx.tenant.inboundEmailAddress}
          </code>
          <button
            onClick={copyInboundAddress}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copiado' : 'Copiar correo'}
          </button>
        </div>

        {inboundStatus?.forwardingVerification && (
          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900">
            <strong>Confirmación de reenvío detectada ({inboundStatus.forwardingVerification.provider}):</strong>{' '}
            Código{' '}
            <code className="rounded bg-white px-1.5 py-0.5 font-mono font-bold">
              {inboundStatus.forwardingVerification.confirmationCode ?? 'N/A'}
            </code>
            {inboundStatus.forwardingVerification.confirmationUrl && (
              <>
                {' '}·{' '}
                <a
                  href={inboundStatus.forwardingVerification.confirmationUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold underline"
                >
                  Abrir enlace de confirmación
                </a>
              </>
            )}
          </div>
        )}
      </div>

      {/* 2. Cuentas Receptoras (RF-105) + 3. Reglas Antifraude (RF-106) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-3 flex items-center gap-2">
            <Landmark className="h-5 w-5 text-blue-700" />
            <h2 className="text-sm font-bold text-slate-900">Cuentas y Billeteras Receptoras</h2>
          </div>

          <div className="mb-4 space-y-2">
            {accounts.length === 0 ? (
              <p className="text-xs text-slate-400">Registra las cuentas donde recibes tus cobros para activar RN-06.</p>
            ) : (
              accounts.map((a) => (
                <div
                  key={a.id}
                  className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <EntityBadge entity={a.entityCode} />
                    <div>
                      <div className="font-semibold text-slate-900">{a.holderName}</div>
                      <div className="text-[11px] text-slate-400">
                        {a.accountType} {a.accountMask ? `· ****${a.accountMask}` : ''} · {a.currency}
                      </div>
                    </div>
                  </div>
                  <span className={`text-[11px] font-semibold ${a.isActive ? 'text-emerald-700' : 'text-slate-400'}`}>
                    {a.isActive ? 'Activa' : 'Inactiva'}
                  </span>
                </div>
              ))
            )}
          </div>

          {isAdmin && (
            <form onSubmit={handleAddAccount} className="grid grid-cols-3 gap-2 border-t border-slate-100 pt-3">
              <select
                value={accEntity}
                onChange={(e) => setAccEntity(e.target.value as EntityCode)}
                className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
              >
                <option value="YAPE">Yape</option>
                <option value="PLIN">Plin</option>
                <option value="BCP">BCP</option>
                <option value="INTERBANK">Interbank</option>
                <option value="BBVA">BBVA</option>
                <option value="SCOTIABANK">Scotiabank</option>
              </select>
              <input
                required
                value={accHolder}
                onChange={(e) => setAccHolder(e.target.value)}
                placeholder="Titular exacto"
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <input
                value={accMask}
                onChange={(e) => setAccMask(e.target.value)}
                placeholder="Últ. 4 dígitos"
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <button
                type="submit"
                className="col-span-3 rounded-lg bg-slate-900 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Agregar Cuenta Receptora
              </button>
            </form>
          )}
        </div>

        {/* Reglas Antifraude & Política de Despacho */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-3 flex items-center gap-2">
            <Sliders className="h-5 w-5 text-blue-700" />
            <h2 className="text-sm font-bold text-slate-900">Política de Despacho y Reglas Antifraude</h2>
          </div>

          <form onSubmit={handleSavePolicy} className="space-y-4 text-xs">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">Política de Despacho (ADR-06)</label>
              <select
                disabled={!isAdmin}
                value={dispatchPolicy}
                onChange={(e) => setDispatchPolicy(e.target.value as 'STRICT' | 'FLEXIBLE_AUDITED')}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs disabled:bg-slate-50"
              >
                <option value="STRICT">Estricto (Recomendado): exige pedido PAGADO 100% verificado</option>
                <option value="FLEXIBLE_AUDITED">
                  Flexible Auditado: permite despachar pendientes con motivo obligatorio (bloquea siempre alertas)
                </option>
              </select>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Ventana máxima de espera diferida (horas)
              </label>
              <input
                type="number"
                min={2}
                max={72}
                disabled={!isAdmin}
                value={pendingHours}
                onChange={(e) => setPendingHours(Number(e.target.value))}
                className="w-28 rounded-lg border border-slate-300 px-3 py-1.5 text-xs disabled:bg-slate-50"
              />
            </div>

            <label className="flex items-center gap-2 text-slate-700">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={opApprove}
                onChange={(e) => setOpApprove(e.target.checked)}
              />
              Permitir que el rol OPERADOR vincule manualmente abonos sin alertas críticas
            </label>

            {isAdmin && (
              <button
                type="submit"
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                Guardar Configuración
              </button>
            )}
          </form>
        </div>
      </div>

      {/* 4. Equipo RBAC + 5. Llaves Webhook HMAC (Solo Admin) */}
      {isAdmin && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="mb-3 flex items-center gap-2">
              <Users className="h-5 w-5 text-blue-700" />
              <h2 className="text-sm font-bold text-slate-900">Equipo y Roles (RBAC)</h2>
            </div>
            <div className="mb-4 space-y-2 text-xs">
              {users.map((u) => (
                <div
                  key={u.id}
                  className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2"
                >
                  <div>
                    <div className="font-semibold text-slate-900">{u.fullName}</div>
                    <div className="text-[11px] text-slate-500">{u.email}</div>
                  </div>
                  <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
                    {u.role}
                  </span>
                </div>
              ))}
            </div>
            <form onSubmit={handleCreateUser} className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-3">
              <input
                required
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                placeholder="Nombre operador"
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <input
                required
                type="email"
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
                placeholder="correo@tienda.pe"
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <input
                required
                type="password"
                minLength={8}
                value={newUserPass}
                onChange={(e) => setNewUserPass(e.target.value)}
                placeholder="Contraseña (mín. 8)"
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <select
                value={newUserRole}
                onChange={(e) => setNewUserRole(e.target.value as 'OPERADOR' | 'ADMIN')}
                className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
              >
                <option value="OPERADOR">OPERADOR (Vendedor)</option>
                <option value="ADMIN">ADMIN (Dueño)</option>
              </select>
              <button
                type="submit"
                className="col-span-2 rounded-lg bg-slate-900 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Crear Usuario
              </button>
            </form>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="h-5 w-5 text-blue-700" />
                <h2 className="text-sm font-bold text-slate-900">Webhooks Firmados (Make / n8n / Bots)</h2>
              </div>
              <button
                onClick={() => void handleCreateWebhookKey()}
                className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
              >
                + Generar Llave HMAC
              </button>
            </div>

            {newSecretOnce && (
              <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                <div className="font-bold">Guarda este secreto ahora (solo se muestra una vez):</div>
                <div className="mt-1 font-mono text-[11px] break-all">
                  Prefijo: {newSecretOnce.prefix}
                  <br />
                  Secreto: {newSecretOnce.secret}
                  <br />
                  Endpoint: POST {newSecretOnce.url}
                </div>
              </div>
            )}

            <div className="space-y-2 text-xs">
              {webhookKeys.length === 0 ? (
                <p className="text-slate-400">Sin llaves activas. Genera una para conectar WhatsApp/Make/n8n.</p>
              ) : (
                webhookKeys.map((k) => (
                  <div
                    key={k.id}
                    className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2"
                  >
                    <div>
                      <div className="font-mono font-semibold text-slate-800">{k.keyPrefix}</div>
                      <div className="text-[11px] text-slate-400">
                        {k.label} · {k.isActive ? 'Activa' : 'Revocada'}
                      </div>
                    </div>
                    {k.isActive && (
                      <button
                        onClick={() => void handleRevokeWebhookKey(k.id)}
                        className="rounded p-1.5 text-rose-600 hover:bg-rose-50"
                        title="Revocar llave"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* 6. Bitácora Inmutable de Auditoría (Solo Admin — RF-510) */}
      {isAdmin && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-3.5">
            <History className="h-4 w-4 text-slate-600" />
            <h2 className="text-sm font-bold text-slate-900">Bitácora de Auditoría Inmutable (Append-Only)</h2>
          </div>
          <div className="max-h-72 overflow-y-auto">
            <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Fecha</th>
                  <th className="px-4 py-2.5">Actor</th>
                  <th className="px-4 py-2.5">Acción</th>
                  <th className="px-4 py-2.5">Motivo / Nota</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-slate-400">
                      Aún no hay eventos registrados.
                    </td>
                  </tr>
                ) : (
                  auditLogs.slice(0, 40).map((l) => (
                    <tr key={l.id}>
                      <td className="px-4 py-2 text-slate-500">{formatDateTimePeru(l.createdAtIso)}</td>
                      <td className="px-4 py-2 font-semibold text-slate-700">{l.actorRole}</td>
                      <td className="px-4 py-2 font-mono text-[11px] text-slate-800">{l.action}</td>
                      <td className="px-4 py-2 text-slate-600">
                        {l.reasonCode ? <span className="font-semibold">{l.reasonCode}</span> : null}{' '}
                        {l.note ?? ''}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export default function SettingsPage() {
  return <AppShell>{(ctx) => <SettingsContent ctx={ctx} />}</AppShell>;
}
