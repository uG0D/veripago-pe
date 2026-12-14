'use client';

import { useEffect, useState, useCallback } from 'react';
import { Copy, Check, Trash2, X, Sun, Moon, Monitor } from 'lucide-react';
import { apiFetch, ApiError, formatDateTimePeru, type EntityCode } from '@/lib/api';
import { AppShell, type ShellContextValue } from '@/components/AppShell';
import { EntityBadge } from '@/components/StatusBadges';
import { useTheme, type ThemeMode } from '@/components/ThemeProvider';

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

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; icon: typeof Sun }> = [
  { value: 'light', label: 'Claro', icon: Sun },
  { value: 'dark', label: 'Oscuro', icon: Moon },
  { value: 'system', label: 'Sistema', icon: Monitor },
];

function SettingsContent({ ctx }: { ctx: ShellContextValue }) {
  const isAdmin = ctx.user.role === 'ADMIN';
  const { mode, setMode } = useTheme();
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [inboundStatus, setInboundStatus] = useState<InboundStatus | null>(null);
  const [accounts, setAccounts] = useState<ReceivingAccount[]>([]);
  const [users, setUsers] = useState<TeamUser[]>([]);
  const [webhookKeys, setWebhookKeys] = useState<WebhookKeyItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [newSecretOnce, setNewSecretOnce] = useState<{
    prefix: string;
    secret: string;
    url: string;
    gmailUrl: string;
  } | null>(null);
  const [copiedGmailScript, setCopiedGmailScript] = useState(false);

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
      setMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Error cargando configuración.',
      });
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
          accountType:
            accEntity === 'YAPE' || accEntity === 'PLIN' ? 'BILLETERA' : 'CUENTA_BANCARIA',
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
      const res = await apiFetch<{
        keyPrefix: string;
        secretOnce: string;
        webhookUrl: string;
        gmailWebhookUrl?: string;
      }>('/api/v1/webhook-keys', {
        method: 'POST',
        body: JSON.stringify({ label: 'Gmail Bancario / Make / n8n' }),
      });
      setNewSecretOnce({
        prefix: res.keyPrefix,
        secret: res.secretOnce,
        url: res.webhookUrl,
        gmailUrl:
          res.gmailWebhookUrl ??
          res.webhookUrl.replace('/webhooks/receipts/', '/webhooks/gmail-inbound/'),
      });
      setCopiedGmailScript(false);
      await loadAll();
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Error generando llave.' });
    }
  }

  function buildGmailAppsScript(info: { prefix: string; secret: string; gmailUrl: string }): string {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://veripago-pe.vercel.app';
    return `var CONFIG = {
  VERIPAGO_URL: '${origin}${info.gmailUrl}',
  WEBHOOK_KEY_PREFIX: '${info.prefix}',
  WEBHOOK_SECRET: '${info.secret}',
  PROCESSED_LABEL: 'VeriPago-Procesado',
  BANK_QUERY: 'from:(bcp.com.pe OR viabcp.com OR notificacionesbcp.com.pe OR interbank.com.pe OR interbank.pe OR bbva.pe OR bbva.com.pe OR yape.pe OR plin.pe OR scotiabank.com.pe) newer_than:2d -label:VeriPago-Procesado',
};

function syncBankEmails() {
  var label = GmailApp.getUserLabelByName(CONFIG.PROCESSED_LABEL) || GmailApp.createLabel(CONFIG.PROCESSED_LABEL);
  var threads = GmailApp.search(CONFIG.BANK_QUERY, 0, 25);
  for (var i = 0; i < threads.length; i++) {
    var messages = threads[i].getMessages();
    var allHandled = true;
    for (var j = 0; j < messages.length; j++) {
      try {
        if (!forwardMessageToVeriPago_(messages[j])) allHandled = false;
      } catch (err) {
        allHandled = false;
        Logger.log('Error: ' + err);
      }
    }
    if (allHandled) threads[i].addLabel(label);
  }
}

function forwardMessageToVeriPago_(msg) {
  var headers = {};
  var names = ['Authentication-Results', 'Received-SPF', 'DKIM-Signature', 'Message-ID', 'Reply-To'];
  for (var k = 0; k < names.length; k++) {
    var val = msg.getHeader(names[k]);
    if (val) headers[names[k].toLowerCase()] = val;
  }
  var rawBody = JSON.stringify({
    messageId: msg.getId(),
    rfcMessageId: headers['message-id'] || null,
    from: msg.getFrom(),
    subject: msg.getSubject() || '',
    textBody: (msg.getPlainBody() || '').slice(0, 150000),
    htmlBody: (msg.getBody() || '').slice(0, 150000),
    headers: headers,
    receivedAt: msg.getDate().toISOString(),
  });
  var ts = String(Math.floor(Date.now() / 1000));
  var sigBytes = Utilities.computeHmacSha256Signature(
    Utilities.newBlob(ts + '.' + rawBody).getBytes(),
    Utilities.newBlob(CONFIG.WEBHOOK_SECRET).getBytes()
  );
  var hex = [];
  for (var i = 0; i < sigBytes.length; i++) {
    var b = (sigBytes[i] < 0 ? sigBytes[i] + 256 : sigBytes[i]).toString(16);
    hex.push(b.length === 1 ? '0' + b : b);
  }
  var resp = UrlFetchApp.fetch(CONFIG.VERIPAGO_URL, {
    method: 'post',
    contentType: 'application/json',
    payload: rawBody,
    muteHttpExceptions: true,
    headers: {
      'X-Webhook-Key-Prefix': CONFIG.WEBHOOK_KEY_PREFIX,
      'X-Timestamp': ts,
      'X-Signature-256': 'sha256=' + hex.join(''),
    },
  });
  Logger.log('VeriPago HTTP ' + resp.getResponseCode() + ' -> ' + resp.getContentText());
  return resp.getResponseCode() >= 200 && resp.getResponseCode() < 300;
}

function instalarSincronizacionCadaMinuto() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'syncBankEmails') ScriptApp.deleteTrigger(triggers[i]);
  }
  ScriptApp.newTrigger('syncBankEmails').timeBased().everyMinutes(1).create();
  syncBankEmails();
}`;
  }

  function copyGmailAppsScript() {
    if (!newSecretOnce) return;
    void navigator.clipboard.writeText(buildGmailAppsScript(newSecretOnce));
    setCopiedGmailScript(true);
    setTimeout(() => setCopiedGmailScript(false), 2500);
  }

  async function handleRevokeWebhookKey(id: string) {
    await apiFetch(`/api/v1/webhook-keys/${id}`, { method: 'DELETE' });
    await loadAll();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-lg font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
            Configuración del Comercio, Seguridad y Auditoría
          </h1>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            Casilla de reenvío bancario, cuentas receptoras Perú, reglas antifraude y bitácora inmutable.
          </p>
        </div>

        {/* Selector de apariencia Light / Dark / System */}
        <div className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--bg-surface)] p-0.5">
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = mode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setMode(opt.value)}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition ${
                  active
                    ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-ink)]'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Icon className="h-3 w-3" />
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {msg && (
        <div
          className={`flex items-center justify-between gap-3 rounded-md border px-3.5 py-2.5 text-xs ${
            msg.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'
              : 'border-rose-200 bg-rose-50/80 text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200'
          }`}
        >
          <span>{msg.text}</span>
          <button
            onClick={() => setMsg(null)}
            aria-label="Cerrar aviso"
            className="rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 1. Casilla Segura de Reenvío Bancario (RF-107) */}
      <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-5">
        <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
          Ingesta de solo lectura
        </div>
        <h2 className="mt-1 text-sm font-semibold text-[var(--ink-primary)]">
          Casilla Dedicada para Correos Bancarios
        </h2>
        <p className="mt-1 text-xs text-[var(--ink-secondary)]">
          Configura un filtro en Gmail u Outlook para reenviar solo correos de abonos de Yape, Plin,
          BCP, Interbank y BBVA hacia esta dirección única:
        </p>
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <code className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-xs font-medium text-[var(--ink-primary)]">
            {inboundStatus?.inboundEmailAddress ?? ctx.tenant.inboundEmailAddress}
          </code>
          <button
            onClick={copyInboundAddress}
            className="vp-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
            )}
            {copied ? 'Copiado' : 'Copiar correo'}
          </button>
        </div>

        {inboundStatus?.forwardingVerification && (
          <div className="mt-4 rounded-md border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
            <strong>
              Confirmación de reenvío detectada ({inboundStatus.forwardingVerification.provider}):
            </strong>{' '}
            Código{' '}
            <code className="rounded border border-[var(--border)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono font-semibold text-[var(--ink-primary)]">
              {inboundStatus.forwardingVerification.confirmationCode ?? 'N/A'}
            </code>
            {inboundStatus.forwardingVerification.confirmationUrl && (
              <>
                {' '}
                ·{' '}
                <a
                  href={inboundStatus.forwardingVerification.confirmationUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium underline"
                >
                  Abrir enlace de confirmación
                </a>
              </>
            )}
          </div>
        )}
      </div>

      {/* 2. Cuentas Receptoras (RF-105) + 3. Reglas Antifraude (RF-106) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-5">
          <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
            Validación de destino (RN-06)
          </div>
          <h2 className="mt-1 mb-4 text-sm font-semibold text-[var(--ink-primary)]">
            Cuentas y Billeteras Receptoras
          </h2>

          <div className="mb-4 divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
            {accounts.length === 0 ? (
              <p className="p-3.5 text-xs text-[var(--ink-muted)]">
                Registra las cuentas donde recibes tus cobros para activar RN-06.
              </p>
            ) : (
              accounts.map((a) => (
                <div
                  key={a.id}
                  className="flex items-center justify-between px-3.5 py-2.5 text-xs"
                >
                  <div className="flex items-center gap-2.5">
                    <EntityBadge entity={a.entityCode} />
                    <div>
                      <div className="font-medium text-[var(--ink-primary)]">{a.holderName}</div>
                      <div className="font-mono text-[10px] text-[var(--ink-muted)]">
                        {a.accountType} {a.accountMask ? `· ****${a.accountMask}` : ''} · {a.currency}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
                      a.isActive
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-[var(--ink-muted)]'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        a.isActive ? 'bg-emerald-500' : 'bg-[var(--border-strong)]'
                      }`}
                    />
                    {a.isActive ? 'Activa' : 'Inactiva'}
                  </span>
                </div>
              ))
            )}
          </div>

          {isAdmin && (
            <form
              onSubmit={handleAddAccount}
              className="grid grid-cols-3 gap-2 border-t border-[var(--border)] pt-3.5"
            >
              <select
                value={accEntity}
                onChange={(e) => setAccEntity(e.target.value as EntityCode)}
                className="vp-input rounded-md px-2 py-1.5 text-xs"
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
                className="vp-input rounded-md px-2.5 py-1.5 text-xs"
              />
              <input
                value={accMask}
                onChange={(e) => setAccMask(e.target.value)}
                placeholder="Últ. 4 dígitos"
                className="vp-input rounded-md px-2.5 py-1.5 font-mono text-xs"
              />
              <button
                type="submit"
                className="vp-btn-primary col-span-3 rounded-md py-2 text-xs font-medium"
              >
                Agregar Cuenta Receptora
              </button>
            </form>
          )}
        </div>

        {/* Reglas Antifraude & Política de Despacho */}
        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-5">
          <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
            Gobierno operativo (ADR-06)
          </div>
          <h2 className="mt-1 mb-4 text-sm font-semibold text-[var(--ink-primary)]">
            Política de Despacho y Reglas Antifraude
          </h2>

          <form onSubmit={handleSavePolicy} className="space-y-4 text-xs">
            <div>
              <label className="mb-1.5 block font-medium text-[var(--ink-secondary)]">
                Política de Despacho (ADR-06)
              </label>
              <select
                disabled={!isAdmin}
                value={dispatchPolicy}
                onChange={(e) => setDispatchPolicy(e.target.value as 'STRICT' | 'FLEXIBLE_AUDITED')}
                className="vp-input w-full rounded-md px-3 py-2 text-xs"
              >
                <option value="STRICT">
                  Estricto (Recomendado): exige pedido PAGADO 100% verificado
                </option>
                <option value="FLEXIBLE_AUDITED">
                  Flexible Auditado: permite despachar pendientes con motivo obligatorio (bloquea siempre alertas)
                </option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block font-medium text-[var(--ink-secondary)]">
                Ventana máxima de espera diferida (horas)
              </label>
              <input
                type="number"
                min={2}
                max={72}
                disabled={!isAdmin}
                value={pendingHours}
                onChange={(e) => setPendingHours(Number(e.target.value))}
                className="vp-input tabular-nums w-28 rounded-md px-3 py-1.5 text-xs"
              />
            </div>

            <label className="flex items-center gap-2 text-[var(--ink-secondary)]">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={opApprove}
                onChange={(e) => setOpApprove(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              Permitir que el rol OPERADOR vincule manualmente abonos sin alertas críticas
            </label>

            {isAdmin && (
              <button
                type="submit"
                className="vp-btn-primary rounded-md px-4 py-2 text-xs font-medium"
              >
                Guardar Configuración
              </button>
            )}
          </form>
        </div>
      </div>

      {/* 4. Equipo RBAC + 5. Llaves Webhook HMAC (Solo Admin) */}
      {isAdmin && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-5">
            <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
              Control de acceso
            </div>
            <h2 className="mt-1 mb-4 text-sm font-semibold text-[var(--ink-primary)]">
              Equipo y Roles (RBAC)
            </h2>
            <div className="mb-4 divide-y divide-[var(--border)] rounded-md border border-[var(--border)] text-xs">
              {users.map((u) => (
                <div key={u.id} className="flex items-center justify-between px-3.5 py-2.5">
                  <div>
                    <div className="font-medium text-[var(--ink-primary)]">{u.fullName}</div>
                    <div className="font-mono text-[11px] text-[var(--ink-muted)]">{u.email}</div>
                  </div>
                  <span className="rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--ink-secondary)]">
                    {u.role}
                  </span>
                </div>
              ))}
            </div>
            <form
              onSubmit={handleCreateUser}
              className="grid grid-cols-2 gap-2 border-t border-[var(--border)] pt-3.5"
            >
              <input
                required
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                placeholder="Nombre operador"
                className="vp-input rounded-md px-2.5 py-1.5 text-xs"
              />
              <input
                required
                type="email"
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
                placeholder="correo@tienda.pe"
                className="vp-input rounded-md px-2.5 py-1.5 text-xs"
              />
              <input
                required
                type="password"
                minLength={8}
                value={newUserPass}
                onChange={(e) => setNewUserPass(e.target.value)}
                placeholder="Contraseña (mín. 8)"
                className="vp-input rounded-md px-2.5 py-1.5 text-xs"
              />
              <select
                value={newUserRole}
                onChange={(e) => setNewUserRole(e.target.value as 'OPERADOR' | 'ADMIN')}
                className="vp-input rounded-md px-2 py-1.5 text-xs"
              >
                <option value="OPERADOR">OPERADOR (Vendedor)</option>
                <option value="ADMIN">ADMIN (Dueño)</option>
              </select>
              <button
                type="submit"
                className="vp-btn-primary col-span-2 rounded-md py-2 text-xs font-medium"
              >
                Crear Usuario
              </button>
            </form>
          </div>

          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-5">
            <div className="mb-4 flex items-start justify-between gap-2">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                  Integración HMAC-SHA256
                </div>
                <h2 className="mt-1 text-sm font-semibold text-[var(--ink-primary)]">
                  Webhooks Firmados (Make / n8n / Bots)
                </h2>
              </div>
              <button
                onClick={() => void handleCreateWebhookKey()}
                className="vp-btn-primary shrink-0 rounded-md px-3 py-1.5 text-xs font-medium"
              >
                + Generar Llave HMAC
              </button>
            </div>

            {newSecretOnce && (
              <div className="mb-3 space-y-2.5 rounded-md border border-amber-300 bg-amber-50/70 p-3 text-xs text-amber-950 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-200">
                <div className="font-semibold">
                  Guarda este secreto ahora (solo se muestra una vez):
                </div>
                <div className="break-all font-mono text-[11px] leading-relaxed">
                  Prefijo: {newSecretOnce.prefix}
                  <br />
                  Secreto: {newSecretOnce.secret}
                  <br />
                  Comprobantes: POST {newSecretOnce.url}
                  <br />
                  Gmail Bancario: POST {newSecretOnce.gmailUrl}
                </div>
                <div className="flex flex-wrap items-center gap-2 border-t border-amber-300/60 pt-2.5 dark:border-amber-500/25">
                  <button
                    type="button"
                    onClick={copyGmailAppsScript}
                    className="vp-btn-primary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[11px] font-medium"
                  >
                    {copiedGmailScript ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedGmailScript
                      ? 'Script Gmail copiado'
                      : 'Copiar Script Gmail (USD 0, sin dominio)'}
                  </button>
                  <a
                    href="https://script.google.com/home/start"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] font-medium underline underline-offset-2"
                  >
                    Abrir Google Apps Script →
                  </a>
                </div>
              </div>
            )}

            <div className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)] text-xs">
              {webhookKeys.length === 0 ? (
                <p className="p-3.5 text-[var(--ink-muted)]">
                  Sin llaves activas. Genera una para conectar WhatsApp/Make/n8n.
                </p>
              ) : (
                webhookKeys.map((k) => (
                  <div key={k.id} className="flex items-center justify-between px-3.5 py-2.5">
                    <div>
                      <div className="font-mono font-medium text-[var(--ink-primary)]">
                        {k.keyPrefix}
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)]">
                        {k.label} · {k.isActive ? 'Activa' : 'Revocada'}
                      </div>
                    </div>
                    {k.isActive && (
                      <button
                        onClick={() => void handleRevokeWebhookKey(k.id)}
                        className="rounded-md p-1.5 text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10"
                        title="Revocar llave"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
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
        <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]">
          <div className="border-b border-[var(--border)] px-5 py-3">
            <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
              Bitácora de Auditoría Inmutable (Append-Only)
            </h2>
          </div>
          <div className="max-h-72 overflow-y-auto">
            <table className="min-w-full divide-y divide-[var(--border)] text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                <tr>
                  <th className="px-4 py-2.5">Fecha</th>
                  <th className="px-4 py-2.5">Actor</th>
                  <th className="px-4 py-2.5">Acción</th>
                  <th className="px-4 py-2.5">Motivo / Nota</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-[var(--ink-muted)]">
                      Aún no hay eventos registrados.
                    </td>
                  </tr>
                ) : (
                  auditLogs.slice(0, 40).map((l) => (
                    <tr
                      key={l.id}
                      className="transition-colors hover:bg-[var(--bg-subtle)]/70"
                    >
                      <td className="px-4 py-2 font-mono text-[11px] text-[var(--ink-muted)]">
                        {formatDateTimePeru(l.createdAtIso)}
                      </td>
                      <td className="px-4 py-2 font-mono text-[11px] font-medium text-[var(--ink-secondary)]">
                        {l.actorRole}
                      </td>
                      <td className="px-4 py-2 font-mono text-[11px] font-medium text-[var(--ink-primary)]">
                        {l.action}
                      </td>
                      <td className="px-4 py-2 text-[var(--ink-secondary)]">
                        {l.reasonCode ? (
                          <span className="font-mono text-[11px] font-medium text-[var(--ink-primary)]">
                            {l.reasonCode}
                          </span>
                        ) : null}{' '}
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
