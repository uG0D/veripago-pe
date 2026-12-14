import { randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import {
  CloudflareEmailWorkerAdapter,
  CurrencyCodeSchema,
  DomainOperationError,
  EmailIngestionService,
  EntityCodeSchema,
  GeminiTwoTierOcrAdapter,
  HitlResolveCommandSchema,
  PostmarkInboundAdapter,
  ReceiptIngestionService,
  ReconciliationService,
  WebhookReceiptPayloadSchema,
  computeMovementDedupFingerprint,
  computeSha256,
  extractTenantSlugFromRecipient,
  formatCentsToDecimal,
  normalizeAccountMask,
  normalizeOperationCode,
  normalizePersonName,
  parseNormalizedMoney,
  previewBankStatementImport,
  verifyWebhookSignature,
  type BankStatementPreset,
  type CurrencyCode,
  type EntityCode,
  type InboundEmailEnvelope,
  type OcrProviderAdapter,
  type StatementColumnMapping,
} from '@conciliador/core';
import type { ApiConfig } from './lib/env.js';
import {
  decryptSecret,
  encryptSecret,
  generateInboundEmailSlug,
  generateSessionToken,
  generateWebhookKey,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from './lib/security.js';
import type { ReceiptStorage } from './lib/storage.js';
import { TenantEventBus } from './lib/sse.js';
import { buildCashCloseCsv, buildCashCloseXlsx } from './lib/export.js';
import { FallbackLocalOcrAdapter, renderDemoReceiptImage } from './lib/demo-ocr-adapter.js';
import { startPendingExpirationScheduler } from './lib/scheduler.js';
import type { AppRepository, TenantRecord, UserRecord } from './repositories/app-repository.js';

const SESSION_COOKIE_NAME = 'conciliador_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface AuthContext {
  user: UserRecord;
  tenant: TenantRecord;
  correlationId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
    correlationId: string;
    rawBodyText?: string;
  }
}

export interface BuildAppOptions {
  config: ApiConfig;
  repo: AppRepository;
  storage: ReceiptStorage;
  ocrAdapter?: OcrProviderAdapter;
  eventBus?: TenantEventBus;
  disableRateLimit?: boolean;
  disableScheduler?: boolean;
}

function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  correlationId: string,
  details?: Record<string, unknown>,
) {
  return reply.code(status).send({
    error: { code, message, details, correlationId },
  });
}

function toPeruDayRange(fromDate?: string, toDate?: string): { fromIso: string; toIso: string } {
  const nowLima = new Date(Date.now() - 5 * 60 * 60 * 1000);
  const todayStr = nowLima.toISOString().slice(0, 10);
  const fromStr = fromDate && /^\d{4}-\d{2}-\d{2}$/.test(fromDate) ? fromDate : todayStr;
  const toStr = toDate && /^\d{4}-\d{2}-\d{2}$/.test(toDate) ? toDate : fromStr;
  return {
    fromIso: `${fromStr}T00:00:00.000-05:00`,
    toIso: `${toStr}T23:59:59.999-05:00`,
  };
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const { config, repo, storage } = opts;
  const eventBus = opts.eventBus ?? new TenantEventBus();
  const fallbackOcr = new FallbackLocalOcrAdapter();
  const ocrAdapter: OcrProviderAdapter =
    opts.ocrAdapter ??
    (config.geminiApiKey
      ? new GeminiTwoTierOcrAdapter({ apiKey: config.geminiApiKey })
      : fallbackOcr);

  const receiptIngestion = new ReceiptIngestionService(ocrAdapter);
  const demoReceiptIngestion = new ReceiptIngestionService(fallbackOcr);
  const emailIngestion = new EmailIngestionService();
  const reconciliation = new ReconciliationService(repo.reconciliationStore);
  const postmarkAdapter = new PostmarkInboundAdapter(config.postmarkWebhookSecret ?? undefined);
  const cloudflareAdapter = new CloudflareEmailWorkerAdapter(
    config.cloudflareEmailWebhookSecret ?? undefined,
  );

  // Cache breve en memoria para preview -> commit de extractos CSV/XLSX (TTL 15 min)
  const pendingStatementPreviews = new Map<
    string,
    {
      tenantId: string;
      fileName: string;
      preset: BankStatementPreset;
      receivingAccountId: string | null;
      preview: Awaited<ReturnType<typeof previewBankStatementImport>>;
      createdAtMs: number;
    }
  >();

  const app = Fastify({
    trustProxy: true,
    logger:
      config.nodeEnv === 'test'
        ? false
        : {
            level: process.env.LOG_LEVEL ?? 'info',
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'req.headers["x-signature-256"]',
                'req.body.password',
                'req.body.customerName',
                'req.body.receiptBase64',
                'res.headers["set-cookie"]',
              ],
              censor: '[REDACTED]',
            },
          },
    bodyLimit: 15 * 1024 * 1024, // 15 MB para base64/multipart
  });

  // Preservar rawBody en JSON para verificación HMAC-SHA256 exacta sobre bytes originales
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const raw = typeof body === 'string' ? body : body.toString('utf8');
    req.rawBodyText = raw;
    if (!raw.trim()) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch (err) {
      done(err as Error);
    }
  });

  await app.register(cookie);
  const allowedOrigins = config.webOrigin
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  await app.register(cors, {
    origin: [...allowedOrigins, 'http://localhost:3000', 'http://127.0.0.1:3000'],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  await app.register(multipart, {
    limits: { fileSize: 10 * 1024 * 1024, files: 5 },
  });
  if (!opts.disableRateLimit) {
    await app.register(rateLimit, {
      max: 200,
      timeWindow: '1 minute',
    });
  }

  // Correlation ID y cabeceras de seguridad HTTP (RNF-13 / RNF-17)
  app.addHook('onRequest', async (req, reply) => {
    const headerCid = req.headers['x-correlation-id'];
    req.correlationId =
      typeof headerCid === 'string' && headerCid.trim().length > 0 ? headerCid.trim() : randomUUID();
    reply.header('X-Correlation-Id', req.correlationId);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (config.nodeEnv === 'production') {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  });

  // Manejo centralizado de errores Zod y DomainOperationError
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof DomainOperationError) {
      return sendError(reply, err.httpStatus, err.code, err.message, req.correlationId);
    }
    if (err instanceof z.ZodError) {
      return sendError(reply, 400, 'VALIDATION_ERROR', 'Datos de entrada inválidos.', req.correlationId, {
        issues: err.issues,
      });
    }
    app.log.error(err);
    return sendError(
      reply,
      500,
      'INTERNAL_SERVER_ERROR',
      err instanceof Error ? err.message : 'Error interno del servidor.',
      req.correlationId,
    );
  });

  // ===========================================================================
  // Helpers de Autenticación y RBAC
  // ===========================================================================

  async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<AuthContext | null> {
    const rawCookie = req.cookies[SESSION_COOKIE_NAME];
    const authHeader = req.headers.authorization;
    const rawToken =
      rawCookie ??
      (authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : undefined);

    if (!rawToken) {
      sendError(reply, 401, 'UNAUTHENTICATED', 'Sesión requerida.', req.correlationId);
      return null;
    }

    const found = await repo.findActiveSessionWithUser(hashSessionToken(rawToken));
    if (!found) {
      sendError(reply, 401, 'SESSION_EXPIRED', 'Sesión inválida o expirada.', req.correlationId);
      return null;
    }

    req.auth = { user: found.user, tenant: found.tenant, correlationId: req.correlationId };
    return req.auth;
  }

  async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<AuthContext | null> {
    const auth = await requireAuth(req, reply);
    if (!auth) return null;
    if (auth.user.role !== 'ADMIN') {
      sendError(
        reply,
        403,
        'FORBIDDEN_ADMIN_ONLY',
        'Esta acción requiere rol de Administrador (ADMIN).',
        req.correlationId,
      );
      return null;
    }
    return auth;
  }

  function setSessionCookie(reply: FastifyReply, rawToken: string): void {
    reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.nodeEnv === 'production',
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });
  }

  // ===========================================================================
  // Healthcheck Productivo con verificación real de PostgreSQL (ENT-06)
  // ===========================================================================
  app.get('/api/v1/health', async (_req, reply) => {
    const dbStatus = await repo.pingDatabase();
    const healthy = dbStatus.ok;
    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'degraded',
      db: dbStatus,
      storageDriver: storage.driverName,
      uptimeSec: Math.round(process.uptime()),
      ocrProvider: ocrAdapter.providerName,
      geminiEnabled: Boolean(config.geminiApiKey),
      timestampIso: new Date().toISOString(),
    });
  });

  // ===========================================================================
  // Captación Pública de Leads Piloto desde Landing Page (sin exponer datos personales)
  // ===========================================================================
  const PilotLeadCreateSchema = z.object({
    businessName: z.string().trim().min(2, 'Ingresa el nombre de tu tienda o negocio.').max(140),
    contactName: z.string().trim().min(2, 'Ingresa tu nombre.').max(120),
    contactChannel: z.enum(['WHATSAPP', 'INSTAGRAM', 'EMAIL']),
    contactHandle: z.string().trim().min(3, 'Ingresa un canal de contacto válido.').max(160),
    dailyOrdersBand: z.enum(['1_10', '11_30', '31_100', '100_PLUS']),
    paymentMethods: z
      .array(z.enum(['YAPE', 'PLIN', 'BCP', 'INTERBANK', 'BBVA', 'SCOTIABANK']))
      .min(1, 'Selecciona al menos una billetera o banco.')
      .max(6),
    painNote: z.string().trim().max(500).optional(),
    sourceUtm: z.string().trim().max(200).optional(),
    website: z.string().max(120).optional(), // Honeypot anti-bots
  });

  app.post(
    '/api/v1/public/pilot-leads',
    {
      config: {
        rateLimit: { max: 8, timeWindow: '15 minutes' },
      },
    },
    async (req, reply) => {
      const parsed = PilotLeadCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        const firstMsg = parsed.error.issues[0]?.message ?? 'Datos incompletos en la solicitud.';
        return sendError(reply, 400, 'VALIDATION_ERROR', firstMsg, req.correlationId);
      }

      const body = parsed.data;
      if (body.website && body.website.trim().length > 0) {
        return reply.code(201).send({
          received: true,
          leadId: randomUUID(),
          message: 'Solicitud recibida. Activaremos tu piloto en menos de 24 horas.',
        });
      }

      const lead = await repo.createPilotLead({
        businessName: body.businessName,
        contactName: body.contactName,
        contactChannel: body.contactChannel,
        contactHandle: body.contactHandle,
        dailyOrdersBand: body.dailyOrdersBand,
        paymentMethods: body.paymentMethods,
        painNote: body.painNote && body.painNote.length > 0 ? body.painNote : null,
        sourceUtm: body.sourceUtm && body.sourceUtm.length > 0 ? body.sourceUtm : null,
      });

      return reply.code(201).send({
        received: true,
        leadId: lead.id,
        message: 'Solicitud recibida. También puedes crear tu cuenta piloto ahora mismo sin esperar.',
      });
    },
  );

  // Planificador de expiración de pagos pendientes (RF-406 / RN-09).
  // En Vercel serverless se ejecuta mediante Vercel Schedules (`api/schedules/expire-pending`).
  if (config.nodeEnv !== 'test' && !opts.disableScheduler && process.env.VERCEL !== '1') {
    const scheduler = startPendingExpirationScheduler({
      repo,
      reconciliation,
      log: app.log,
    });
    app.addHook('onClose', async () => {
      scheduler.stop();
    });
  }

  // ===========================================================================
  // MÓDULO 1: Auth, Onboarding, Tenant, Cuentas, Usuarios y Webhook Keys
  // ===========================================================================

  const RegisterSchema = z.object({
    tenantName: z.string().min(2).max(120),
    fullName: z.string().min(2).max(120),
    email: z.string().email(),
    password: z.string().min(8).max(128),
    baseCurrency: CurrencyCodeSchema.default('PEN'),
    timezone: z.string().default('America/Lima'),
  });

  app.post('/api/v1/auth/register', async (req, reply) => {
    const body = RegisterSchema.parse(req.body);
    const existing = await repo.findUserByEmailForLogin(body.email);
    if (existing) {
      return sendError(reply, 409, 'EMAIL_EXISTS', 'Ya existe una cuenta registrada con ese correo.', req.correlationId);
    }

    const { tenant, user } = await repo.createTenantWithAdmin({
      tenantName: body.tenantName.trim(),
      baseCurrency: body.baseCurrency,
      timezone: body.timezone,
      inboundEmailSlug: generateInboundEmailSlug(),
      adminEmail: body.email.trim().toLowerCase(),
      adminFullName: body.fullName.trim(),
      adminPasswordHash: hashPassword(body.password),
    });

    const { rawToken, tokenHash } = generateSessionToken();
    await repo.createSession({
      tenantId: tenant.id,
      userId: user.id,
      tokenHash,
      expiresAtIso: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });

    setSessionCookie(reply, rawToken);
    return reply.code(201).send({
      user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role },
      tenant: {
        ...tenant,
        inboundEmailAddress: `abonos.${tenant.inboundEmailSlug}@${config.inboundEmailDomain}`,
      },
    });
  });

  const LoginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
  });

  app.post('/api/v1/auth/login', async (req, reply) => {
    const body = LoginSchema.parse(req.body);
    const user = await repo.findUserByEmailForLogin(body.email);
    if (!user || !user.isActive || !verifyPassword(body.password, user.passwordHash)) {
      return sendError(reply, 401, 'INVALID_CREDENTIALS', 'Correo o contraseña incorrectos.', req.correlationId);
    }
    const tenant = await repo.getTenantById(user.tenantId);
    if (!tenant) {
      return sendError(reply, 401, 'INVALID_CREDENTIALS', 'Comercio no encontrado.', req.correlationId);
    }

    const { rawToken, tokenHash } = generateSessionToken();
    await repo.createSession({
      tenantId: tenant.id,
      userId: user.id,
      tokenHash,
      expiresAtIso: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });

    setSessionCookie(reply, rawToken);
    return {
      user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role },
      tenant: {
        ...tenant,
        inboundEmailAddress: `abonos.${tenant.inboundEmailSlug}@${config.inboundEmailDomain}`,
      },
    };
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const rawCookie = req.cookies[SESSION_COOKIE_NAME];
    if (rawCookie) {
      await repo.revokeSession(hashSessionToken(rawCookie));
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return { ok: true };
  });

  app.get('/api/v1/auth/me', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    return {
      user: {
        id: auth.user.id,
        email: auth.user.email,
        fullName: auth.user.fullName,
        role: auth.user.role,
      },
      tenant: {
        ...auth.tenant,
        inboundEmailAddress: `abonos.${auth.tenant.inboundEmailSlug}@${config.inboundEmailDomain}`,
      },
      geminiEnabled: Boolean(config.geminiApiKey),
    };
  });

  app.get('/api/v1/tenant/settings', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    return {
      ...auth.tenant,
      inboundEmailAddress: `abonos.${auth.tenant.inboundEmailSlug}@${config.inboundEmailDomain}`,
    };
  });

  const PatchSettingsSchema = z.object({
    name: z.string().min(2).max(120).optional(),
    dispatchPolicy: z.enum(['STRICT', 'FLEXIBLE_AUDITED']).optional(),
    reconciliationConfig: z
      .object({
        strongMatchWindowHours: z.number().int().min(1).max(72).optional(),
        strictMatchWindowMinutes: z.number().int().min(5).max(120).optional(),
        pendingExpirationHours: z.number().int().min(2).max(72).optional(),
        phashMaxHammingDistance: z.number().int().min(1).max(15).optional(),
        senderSimilarityThreshold: z.number().min(0.6).max(1).optional(),
        operatorCanApproveLinked: z.boolean().optional(),
      })
      .optional(),
  });

  app.patch('/api/v1/tenant/settings', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const patch = PatchSettingsSchema.parse(req.body);
    const updated = await repo.updateTenantSettings(auth.tenant.id, patch);
    await repo.appendAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      actorRole: auth.user.role,
      action: 'TENANT_SETTINGS_UPDATED',
      entityType: 'TENANT',
      entityId: auth.tenant.id,
      previousState: {
        dispatchPolicy: auth.tenant.dispatchPolicy,
        reconciliationConfig: auth.tenant.reconciliationConfig,
      },
      newState: {
        dispatchPolicy: updated.dispatchPolicy,
        reconciliationConfig: updated.reconciliationConfig,
      },
      reasonCode: null,
      note: null,
      correlationId: auth.correlationId,
    });
    return {
      ...updated,
      inboundEmailAddress: `abonos.${updated.inboundEmailSlug}@${config.inboundEmailDomain}`,
    };
  });

  app.get('/api/v1/tenant/inbound-email/status', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const status = await repo.getInboundEmailStatus(auth.tenant.id);
    return {
      inboundEmailAddress: `abonos.${auth.tenant.inboundEmailSlug}@${config.inboundEmailDomain}`,
      ...status,
    };
  });

  // Usuarios del comercio (RBAC — RF-104)
  app.get('/api/v1/users', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const list = await repo.listUsers(auth.tenant.id);
    return {
      users: list.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.fullName,
        role: u.role,
        isActive: u.isActive,
        createdAtIso: u.createdAtIso,
      })),
    };
  });

  const CreateUserSchema = z.object({
    email: z.string().email(),
    fullName: z.string().min(2).max(120),
    password: z.string().min(8).max(128),
    role: z.enum(['ADMIN', 'OPERADOR']),
  });

  app.post('/api/v1/users', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const body = CreateUserSchema.parse(req.body);
    const user = await repo.createUser({
      tenantId: auth.tenant.id,
      email: body.email,
      fullName: body.fullName,
      passwordHash: hashPassword(body.password),
      role: body.role,
    });
    return reply.code(201).send({
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      isActive: user.isActive,
    });
  });

  app.patch('/api/v1/users/:id', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const patch = z
      .object({
        role: z.enum(['ADMIN', 'OPERADOR']).optional(),
        isActive: z.boolean().optional(),
        fullName: z.string().min(2).max(120).optional(),
      })
      .parse(req.body);

    // Impedir desactivar o degradar al último ADMIN activo (RF-104)
    const allUsers = await repo.listUsers(auth.tenant.id);
    const target = allUsers.find((u) => u.id === id);
    if (!target) {
      return sendError(reply, 404, 'USER_NOT_FOUND', 'Usuario no encontrado.', req.correlationId);
    }
    const activeAdmins = allUsers.filter((u) => u.role === 'ADMIN' && u.isActive);
    if (
      target.role === 'ADMIN' &&
      activeAdmins.length <= 1 &&
      (patch.isActive === false || patch.role === 'OPERADOR')
    ) {
      return sendError(
        reply,
        409,
        'LAST_ADMIN_PROTECTED',
        'No se puede desactivar ni degradar al último ADMIN activo del comercio.',
        req.correlationId,
      );
    }

    const updated = await repo.updateUser(auth.tenant.id, id, patch);
    return {
      id: updated?.id,
      email: updated?.email,
      fullName: updated?.fullName,
      role: updated?.role,
      isActive: updated?.isActive,
    };
  });

  // Cuentas Receptoras (RF-105)
  app.get('/api/v1/receiving-accounts', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const accounts = await repo.listReceivingAccounts(auth.tenant.id);
    return { accounts };
  });

  const CreateReceivingAccountSchema = z.object({
    entityCode: EntityCodeSchema,
    accountType: z.enum(['BILLETERA', 'CUENTA_BANCARIA']),
    holderName: z.string().min(2).max(140),
    holderAliases: z.array(z.string().min(2).max(140)).default([]),
    accountMask: z.string().max(32).nullable().optional(),
    currency: CurrencyCodeSchema.default('PEN'),
  });

  app.post('/api/v1/receiving-accounts', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const body = CreateReceivingAccountSchema.parse(req.body);
    const account = await repo.createReceivingAccount({
      tenantId: auth.tenant.id,
      entityCode: body.entityCode,
      accountType: body.accountType,
      holderName: body.holderName.trim(),
      holderNameNorm: normalizePersonName(body.holderName) ?? body.holderName.toUpperCase(),
      holderAliasesNorm: body.holderAliases
        .map((a) => normalizePersonName(a))
        .filter((x): x is string => Boolean(x)),
      accountMask: normalizeAccountMask(body.accountMask),
      currency: body.currency,
    });
    return reply.code(201).send({ account });
  });

  app.patch('/api/v1/receiving-accounts/:id', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);
    const updated = await repo.toggleReceivingAccount(auth.tenant.id, id, isActive);
    if (!updated) {
      return sendError(reply, 404, 'ACCOUNT_NOT_FOUND', 'Cuenta receptora no encontrada.', req.correlationId);
    }
    return { account: updated };
  });

  // Webhook Keys HMAC (RF-108)
  app.get('/api/v1/webhook-keys', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const keys = await repo.listWebhookKeys(auth.tenant.id);
    return {
      keys: keys.map((k) => ({
        id: k.id,
        keyPrefix: k.keyPrefix,
        label: k.label,
        isActive: k.isActive,
        createdAtIso: k.createdAtIso,
      })),
    };
  });

  app.post('/api/v1/webhook-keys', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const { label } = z.object({ label: z.string().min(1).max(80).default('Webhook Principal') }).parse(req.body ?? {});
    const { keyPrefix, rawSecret } = generateWebhookKey();
    const record = await repo.createWebhookKey({
      tenantId: auth.tenant.id,
      keyPrefix,
      secretEncrypted: encryptSecret(rawSecret, config.webhookEncryptionKeyHex),
      label,
    });
    return reply.code(201).send({
      id: record.id,
      keyPrefix: record.keyPrefix,
      label: record.label,
      secretOnce: rawSecret, // Solo se muestra al crearse
      webhookUrl: `/api/v1/webhooks/receipts/${auth.tenant.inboundEmailSlug}`,
      gmailWebhookUrl: `/api/v1/webhooks/gmail-inbound/${auth.tenant.inboundEmailSlug}`,
    });
  });

  app.delete('/api/v1/webhook-keys/:id', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const ok = await repo.revokeWebhookKey(auth.tenant.id, id);
    if (!ok) return sendError(reply, 404, 'KEY_NOT_FOUND', 'Llave webhook no encontrada.', req.correlationId);
    return { ok: true };
  });

  // ===========================================================================
  // MÓDULO 2, 4 y 5: Pedidos, Comprobantes, HITL y Despacho
  // ===========================================================================

  async function processUploadedReceipt(params: {
    tenantId: string;
    tenantCurrency: CurrencyCode;
    orderId: string;
    sourceChannel: 'WEB_UPLOAD' | 'WEBHOOK';
    externalMessageId: string | null;
    imageBuffer: Buffer;
    correlationId: string;
    useDemoOcr?: boolean;
    manualHint?: {
      amount?: string;
      entityCode?: EntityCode;
      opCode?: string;
      securityCode?: string;
      senderName?: string;
      recipientName?: string;
    };
  }) {
    const { tenantId, orderId, imageBuffer, correlationId } = params;

    // Si es demo sintético o modo sin GEMINI_API_KEY con pista manual, usamos fallback local determinista
    const useFallback = Boolean(params.useDemoOcr) || !config.geminiApiKey;
    if (useFallback && params.manualHint?.amount) {
      const sha = computeSha256(imageBuffer);
      fallbackOcr.registerHint(sha, {
        esComprobante: true,
        legibilidad: 'ALTA',
        montoRaw: params.manualHint.amount,
        monedaRaw: params.tenantCurrency,
        fechaHoraRaw: new Date().toISOString(),
        entidadOrigenRaw: params.manualHint.entityCode ?? 'YAPE',
        codigoOperacionRaw: params.manualHint.opCode ?? null,
        codigoSeguridadRaw: params.manualHint.securityCode ?? null,
        nombreEmisorRaw: params.manualHint.senderName ?? null,
        nombreDestinatarioRaw: params.manualHint.recipientName ?? null,
        confianza: {
          monto: 0.99,
          moneda: 0.99,
          fechaHora: 0.95,
          entidadOrigen: 0.99,
          codigoOperacion: params.manualHint.opCode ? 0.98 : 0,
          codigoSeguridad: params.manualHint.securityCode ? 0.95 : 0,
          nombreEmisor: params.manualHint.senderName ? 0.95 : 0,
          nombreDestinatario: params.manualHint.recipientName ? 0.95 : 0,
        },
      });
    }

    const activeIngestion = params.useDemoOcr ? demoReceiptIngestion : receiptIngestion;
    const ingested = await activeIngestion.ingest({
      imageBuffer,
      defaultCurrency: params.tenantCurrency,
      correlationId,
    });

    const receiptId = randomUUID();
    const ext = ingested.fingerprint.mimeType === 'application/pdf' ? 'pdf' : ingested.fingerprint.mimeType.split('/')[1] ?? 'bin';
    const storageKey = `${tenantId}/${receiptId}.${ext}`;
    await storage.putObject(storageKey, imageBuffer, ingested.fingerprint.mimeType);

    const persisted = await repo.createReceipt({
      id: receiptId,
      tenantId,
      orderId,
      sourceChannel: params.sourceChannel,
      externalMessageId: params.externalMessageId,
      storageKey,
      mimeType: ingested.fingerprint.mimeType,
      fileSizeBytes: ingested.fingerprint.fileSizeBytes,
      sha256Hash: ingested.fingerprint.sha256Hash,
      perceptualHash: ingested.fingerprint.perceptualHash,
      ocrStatus: ingested.extraction.ocrStatus,
      ocrProvider: ingested.extraction.provider,
      ocrModel: ingested.extraction.model,
      ocrRawPayload: ingested.extraction.rawPayload,
      ocrConfidence: ingested.extraction.confidence,
      extractedAmountCents: ingested.extraction.amountCents,
      extractedCurrency: ingested.extraction.currency,
      extractedOccurredAtIso: ingested.extraction.occurredAtIso,
      extractedEntity: ingested.extraction.entityCode,
      extractedOpCodeNorm: ingested.extraction.operationCodeNorm,
      extractedSecurityCode: ingested.extraction.securityCode,
      extractedSenderNorm: ingested.extraction.senderNameNorm,
      extractedRecipientNorm: ingested.extraction.recipientNameNorm,
      extractedAccountMask: ingested.extraction.accountMask,
      anomalySignals: ingested.extraction.anomalySignals,
    });

    if (!persisted.created) {
      return { idempotentReplay: true, receipt: persisted.receipt, order: null, decision: null };
    }

    const outcome = await reconciliation.evaluateReceipt(tenantId, persisted.receipt.id, 'INITIAL_OCR', {
      correlationId,
    });

    eventBus.publish({
      type: 'receipt.updated',
      tenantId,
      payload: {
        receiptId: outcome.receipt.id,
        orderId: outcome.order.id,
        status: outcome.receipt.status,
        orderStatus: outcome.order.status,
      },
      timestampIso: new Date().toISOString(),
    });

    return {
      idempotentReplay: false,
      receipt: outcome.receipt,
      order: outcome.order,
      decision: outcome.decision,
    };
  }

  app.get('/api/v1/orders', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const query = req.query as { status?: string; channel?: string; search?: string };
    const items = await repo.listOrdersWithReceipts(auth.tenant.id, query);
    return { items };
  });

  const CreateOrderJsonSchema = z.object({
    customerName: z.string().min(1).max(160),
    channel: z.enum(['WHATSAPP', 'INSTAGRAM', 'OTRO']).default('WHATSAPP'),
    chatReference: z.string().max(128).nullable().optional(),
    expectedAmount: z.union([z.string(), z.number()]),
    currency: CurrencyCodeSchema.optional(),
    notes: z.string().max(500).nullable().optional(),
    receiptBase64: z.string().optional(),
    manualHint: z
      .object({
        amount: z.string().optional(),
        entityCode: EntityCodeSchema.optional(),
        opCode: z.string().optional(),
        securityCode: z.string().optional(),
        senderName: z.string().optional(),
        recipientName: z.string().optional(),
      })
      .optional(),
  });

  app.post('/api/v1/orders', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;

    let customerName = '';
    let channel: 'WHATSAPP' | 'INSTAGRAM' | 'OTRO' = 'WHATSAPP';
    let chatReference: string | null = null;
    let expectedAmountRaw: string | number = '';
    let currency: CurrencyCode = auth.tenant.baseCurrency;
    let notes: string | null = null;
    let imageBuffer: Buffer | null = null;
    let manualHint:
      | {
          amount?: string;
          entityCode?: EntityCode;
          opCode?: string;
          securityCode?: string;
          senderName?: string;
          recipientName?: string;
        }
      | undefined;

    if (req.isMultipart()) {
      const parts = req.parts();
      const fields: Record<string, string> = {};
      for await (const part of parts) {
        if (part.type === 'file') {
          imageBuffer = await part.toBuffer();
        } else {
          fields[part.fieldname] = String(part.value ?? '');
        }
      }
      customerName = fields.customerName?.trim() ?? '';
      channel = (['WHATSAPP', 'INSTAGRAM', 'OTRO'].includes(fields.channel ?? '')
        ? fields.channel
        : 'WHATSAPP') as 'WHATSAPP' | 'INSTAGRAM' | 'OTRO';
      chatReference = fields.chatReference?.trim() || null;
      expectedAmountRaw = fields.expectedAmount ?? '';
      currency = (fields.currency as CurrencyCode | undefined) || auth.tenant.baseCurrency;
      notes = fields.notes?.trim() || null;
      if (fields.hintAmount) {
        manualHint = {
          amount: fields.hintAmount,
          entityCode: (fields.hintEntityCode as EntityCode | undefined) || undefined,
          opCode: fields.hintOpCode || undefined,
          securityCode: fields.hintSecurityCode || undefined,
          senderName: fields.hintSenderName || undefined,
          recipientName: fields.hintRecipientName || undefined,
        };
      }
    } else {
      const body = CreateOrderJsonSchema.parse(req.body);
      customerName = body.customerName.trim();
      channel = body.channel;
      chatReference = body.chatReference?.trim() || null;
      expectedAmountRaw = body.expectedAmount;
      currency = body.currency ?? auth.tenant.baseCurrency;
      notes = body.notes?.trim() || null;
      manualHint = body.manualHint;
      if (body.receiptBase64) {
        const cleaned = body.receiptBase64.replace(/^data:[^;]+;base64,/, '');
        imageBuffer = Buffer.from(cleaned, 'base64');
      }
    }

    const money = parseNormalizedMoney(expectedAmountRaw);
    if (!customerName || !money || money.isNegative || money.amountCents <= 0) {
      return sendError(
        reply,
        400,
        'INVALID_ORDER',
        'Nombre del cliente y monto esperado mayor a cero son obligatorios.',
        req.correlationId,
      );
    }

    const order = await repo.createOrder({
      tenantId: auth.tenant.id,
      customerName,
      channel,
      chatReference,
      expectedAmountCents: money.amountCents,
      currency,
      notes,
      createdBy: auth.user.id,
    });

    if (imageBuffer && imageBuffer.length > 0) {
      const uploaded = await processUploadedReceipt({
        tenantId: auth.tenant.id,
        tenantCurrency: auth.tenant.baseCurrency,
        orderId: order.id,
        sourceChannel: 'WEB_UPLOAD',
        externalMessageId: null,
        imageBuffer,
        correlationId: auth.correlationId,
        manualHint,
      });
      return reply.code(201).send({
        order: uploaded.order ?? order,
        receipt: uploaded.receipt,
        decision: uploaded.decision,
      });
    }

    eventBus.publish({
      type: 'order.updated',
      tenantId: auth.tenant.id,
      payload: { orderId: order.id, status: order.status },
      timestampIso: new Date().toISOString(),
    });

    return reply.code(201).send({ order, receipt: null, decision: null });
  });

  app.get('/api/v1/orders/:id', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const found = await repo.getOrderWithReceipts(auth.tenant.id, id);
    if (!found) {
      return sendError(reply, 404, 'ORDER_NOT_FOUND', 'Pedido no encontrado.', req.correlationId);
    }
    return found;
  });

  app.post('/api/v1/orders/:id/dispatch', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const body = z.object({ overrideReason: z.string().max(400).optional() }).parse(req.body ?? {});

    const updated = await reconciliation.dispatchOrder(
      auth.tenant.id,
      id,
      { userId: auth.user.id, role: auth.user.role, correlationId: auth.correlationId },
      { overrideReason: body.overrideReason },
    );

    eventBus.publish({
      type: 'order.updated',
      tenantId: auth.tenant.id,
      payload: { orderId: updated.id, status: updated.status },
      timestampIso: new Date().toISOString(),
    });

    return { order: updated };
  });

  app.post('/api/v1/orders/:id/cancel', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const existing = await repo.getOrderWithReceipts(auth.tenant.id, id);
    if (!existing) {
      return sendError(reply, 404, 'ORDER_NOT_FOUND', 'Pedido no encontrado.', req.correlationId);
    }
    if (existing.order.verifiedAmountCents > 0 && auth.user.role !== 'ADMIN') {
      return sendError(
        reply,
        403,
        'FORBIDDEN_ADMIN_ONLY',
        'Solo un ADMIN puede cancelar pedidos con pagos verificados.',
        req.correlationId,
      );
    }
    const cancelled = await repo.cancelOrder(auth.tenant.id, id);
    return { order: cancelled };
  });

  app.post('/api/v1/orders/:orderId/receipts', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { orderId } = req.params as { orderId: string };
    const existingOrder = await repo.getOrderWithReceipts(auth.tenant.id, orderId);
    if (!existingOrder) {
      return sendError(reply, 404, 'ORDER_NOT_FOUND', 'Pedido no encontrado.', req.correlationId);
    }

    let imageBuffer: Buffer | null = null;
    let manualHint:
      | {
          amount?: string;
          entityCode?: EntityCode;
          opCode?: string;
          securityCode?: string;
          senderName?: string;
          recipientName?: string;
        }
      | undefined;

    if (req.isMultipart()) {
      const fields: Record<string, string> = {};
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          imageBuffer = await part.toBuffer();
        } else {
          fields[part.fieldname] = String(part.value ?? '');
        }
      }
      if (fields.hintAmount) {
        manualHint = {
          amount: fields.hintAmount,
          entityCode: (fields.hintEntityCode as EntityCode | undefined) || undefined,
          opCode: fields.hintOpCode || undefined,
          securityCode: fields.hintSecurityCode || undefined,
          senderName: fields.hintSenderName || undefined,
          recipientName: fields.hintRecipientName || undefined,
        };
      }
    } else {
      const body = z
        .object({
          base64: z.string().min(16),
          manualHint: z
            .object({
              amount: z.string().optional(),
              entityCode: EntityCodeSchema.optional(),
              opCode: z.string().optional(),
              securityCode: z.string().optional(),
              senderName: z.string().optional(),
              recipientName: z.string().optional(),
            })
            .optional(),
        })
        .parse(req.body);
      const cleaned = body.base64.replace(/^data:[^;]+;base64,/, '');
      imageBuffer = Buffer.from(cleaned, 'base64');
      manualHint = body.manualHint;
    }

    if (!imageBuffer || imageBuffer.length === 0) {
      return sendError(reply, 400, 'IMAGE_REQUIRED', 'Debe adjuntar una imagen de comprobante.', req.correlationId);
    }

    const result = await processUploadedReceipt({
      tenantId: auth.tenant.id,
      tenantCurrency: auth.tenant.baseCurrency,
      orderId,
      sourceChannel: 'WEB_UPLOAD',
      externalMessageId: null,
      imageBuffer,
      correlationId: auth.correlationId,
      manualHint,
    });

    return reply.code(201).send(result);
  });

  app.get('/api/v1/receipts/:id', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const detail = await repo.getReceiptFullDetail(auth.tenant.id, id);
    if (!detail) {
      return sendError(reply, 404, 'RECEIPT_NOT_FOUND', 'Comprobante no encontrado.', req.correlationId);
    }
    return {
      ...detail,
      imageUrl: `/api/v1/receipts/${id}/image`,
      duplicateOriginal: detail.duplicateOriginal
        ? {
            ...detail.duplicateOriginal,
            imageUrl: `/api/v1/receipts/${detail.duplicateOriginal.receipt.id}/image`,
          }
        : null,
    };
  });

  app.get('/api/v1/receipts/:id/image', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const meta = await repo.getReceiptStorageMeta(auth.tenant.id, id);
    if (!meta) {
      return sendError(reply, 404, 'RECEIPT_NOT_FOUND', 'Comprobante no encontrado.', req.correlationId);
    }
    const bytes = await storage.getObject(meta.storageKey);
    if (!bytes) {
      return sendError(reply, 404, 'FILE_NOT_FOUND', 'Archivo de evidencia no disponible.', req.correlationId);
    }
    reply.header('Content-Type', meta.mimeType);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, max-age=300');
    return reply.send(bytes);
  });

  const OcrCorrectionBodySchema = z.object({
    amount: z.union([z.string(), z.number()]).optional(),
    currency: CurrencyCodeSchema.optional(),
    occurredAtIso: z.string().optional(),
    entityCode: EntityCodeSchema.optional(),
    operationCode: z.string().nullable().optional(),
    securityCode: z.string().nullable().optional(),
    senderName: z.string().nullable().optional(),
    recipientName: z.string().nullable().optional(),
    accountMask: z.string().nullable().optional(),
    note: z.string().max(400).optional(),
  });

  app.patch('/api/v1/receipts/:id/ocr-correction', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const body = OcrCorrectionBodySchema.parse(req.body);

    const money = body.amount !== undefined ? parseNormalizedMoney(body.amount) : undefined;
    const outcome = await reconciliation.applyOcrCorrectionAndReevaluate(
      auth.tenant.id,
      id,
      { userId: auth.user.id, role: auth.user.role, correlationId: auth.correlationId },
      {
        extractedAmountCents: money ? money.amountCents : undefined,
        extractedCurrency: body.currency,
        extractedOccurredAtIso: body.occurredAtIso,
        extractedEntity: body.entityCode,
        extractedOpCodeNorm:
          body.operationCode !== undefined ? normalizeOperationCode(body.operationCode) : undefined,
        extractedSecurityCode: body.securityCode,
        extractedSenderNorm:
          body.senderName !== undefined ? normalizePersonName(body.senderName) : undefined,
        extractedRecipientNorm:
          body.recipientName !== undefined ? normalizePersonName(body.recipientName) : undefined,
        extractedAccountMask:
          body.accountMask !== undefined ? normalizeAccountMask(body.accountMask) : undefined,
        note: body.note,
      },
    );

    eventBus.publish({
      type: 'receipt.updated',
      tenantId: auth.tenant.id,
      payload: { receiptId: outcome.receipt.id, status: outcome.receipt.status, orderStatus: outcome.order.status },
      timestampIso: new Date().toISOString(),
    });

    return outcome;
  });

  app.post('/api/v1/receipts/:id/resolve', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const command = HitlResolveCommandSchema.parse(req.body);

    const res = await reconciliation.resolveReceiptHitl(
      auth.tenant.id,
      id,
      { userId: auth.user.id, role: auth.user.role, correlationId: auth.correlationId },
      command,
    );

    eventBus.publish({
      type: 'receipt.updated',
      tenantId: auth.tenant.id,
      payload: { receiptId: res.receipt.id, status: res.receipt.status, orderStatus: res.order.status },
      timestampIso: new Date().toISOString(),
    });

    return res;
  });

  // ===========================================================================
  // MÓDULO 3: Movimientos Reales, Extractos CSV/XLSX y Webhooks Externos
  // ===========================================================================

  app.get('/api/v1/movements', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const query = req.query as { status?: string; entityCode?: string; search?: string };
    const movements = await repo.listMovements(auth.tenant.id, query);
    return { movements };
  });

  app.post('/api/v1/movements/:id/create-order', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const body = z
      .object({
        customerName: z.string().min(1).max(160),
        channel: z.enum(['WHATSAPP', 'INSTAGRAM', 'OTRO']).default('WHATSAPP'),
        notes: z.string().max(400).nullable().optional(),
      })
      .parse(req.body);

    const created = await repo.createOrderFromOrphanMovement(auth.tenant.id, id, {
      customerName: body.customerName.trim(),
      channel: body.channel,
      notes: body.notes ?? null,
      actorUserId: auth.user.id,
    });
    if (!created) {
      return sendError(
        reply,
        409,
        'MOVEMENT_NOT_AVAILABLE',
        'El abono no existe o ya no está en estado DISPONIBLE.',
        req.correlationId,
      );
    }

    eventBus.publish({
      type: 'order.updated',
      tenantId: auth.tenant.id,
      payload: { orderId: created.order.id, status: created.order.status },
      timestampIso: new Date().toISOString(),
    });
    return reply.code(201).send(created);
  });

  app.post('/api/v1/movements/:id/ignore', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const { restore } = z.object({ restore: z.boolean().default(false) }).parse(req.body ?? {});
    const updated = await repo.updateMovementStatus(auth.tenant.id, id, restore ? 'DISPONIBLE' : 'IGNORADO');
    if (!updated) {
      return sendError(reply, 404, 'MOVEMENT_NOT_FOUND', 'Movimiento no encontrado.', req.correlationId);
    }
    return { movement: updated };
  });

  app.post('/api/v1/movements/:id/approve-quarantine', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
    const updated = await repo.updateMovementStatus(
      auth.tenant.id,
      id,
      approve ? 'DISPONIBLE' : 'IGNORADO',
    );
    if (!updated) {
      return sendError(reply, 404, 'MOVEMENT_NOT_FOUND', 'Movimiento no encontrado.', req.correlationId);
    }
    if (approve) {
      await reconciliation.reconcileDeferredForTenant(auth.tenant.id, {
        correlationId: auth.correlationId,
      });
    }
    return { movement: updated };
  });

  // Importador CSV/XLSX: Preview & Commit (RF-305 / RF-306 / RF-307)
  app.post('/api/v1/statements/preview', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;

    let fileName = 'extracto.csv';
    let fileBuffer: Buffer | null = null;
    let preset: BankStatementPreset = 'BCP';
    let receivingAccountId: string | null = null;
    let customMapping: StatementColumnMapping | undefined;

    if (req.isMultipart()) {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          fileName = part.filename || fileName;
          fileBuffer = await part.toBuffer();
        } else if (part.fieldname === 'preset') {
          preset = String(part.value) as BankStatementPreset;
        } else if (part.fieldname === 'receivingAccountId') {
          receivingAccountId = String(part.value) || null;
        } else if (part.fieldname === 'customMapping' && part.value) {
          customMapping = JSON.parse(String(part.value)) as StatementColumnMapping;
        }
      }
    } else {
      const body = z
        .object({
          fileName: z.string().min(1),
          fileBase64: z.string().min(4),
          preset: z.enum(['BCP', 'INTERBANK', 'BBVA', 'YAPE_PLIN', 'CUSTOM']).default('BCP'),
          receivingAccountId: z.string().uuid().nullable().optional(),
          customMapping: z.any().optional(),
        })
        .parse(req.body);
      fileName = body.fileName;
      fileBuffer = Buffer.from(body.fileBase64, 'base64');
      preset = body.preset;
      receivingAccountId = body.receivingAccountId ?? null;
      customMapping = body.customMapping as StatementColumnMapping | undefined;
    }

    if (!fileBuffer) {
      return sendError(reply, 400, 'FILE_REQUIRED', 'Debe subir un archivo CSV o XLSX.', req.correlationId);
    }

    const existingFingerprints = await repo.listMovementFingerprints(auth.tenant.id);
    const preview = await previewBankStatementImport({
      tenantId: auth.tenant.id,
      fileName,
      fileBuffer,
      preset,
      defaultCurrency: auth.tenant.baseCurrency,
      customMapping,
      existingFingerprints,
    });

    const previewId = randomUUID();
    const previewEntry = {
      tenantId: auth.tenant.id,
      fileName,
      preset,
      receivingAccountId,
      preview,
      createdAtMs: Date.now(),
    };
    pendingStatementPreviews.set(previewId, previewEntry);

    // Token cifrado stateless (AES-256-GCM + gzip) para soportar Vercel Serverless entre preview -> commit
    let previewToken: string | null = null;
    try {
      const compactJson = JSON.stringify({
        previewId,
        tenantId: auth.tenant.id,
        fileName,
        preset,
        receivingAccountId,
        createdAtMs: previewEntry.createdAtMs,
        fileSha256: preview.fileSha256,
        resolvedMapping: preview.resolvedMapping,
        totalRows: preview.totalRows,
        ignoredDebits: preview.ignoredDebits,
        skippedDuplicates: preview.skippedDuplicates,
        errorCount: preview.errors.length,
        validCredits: preview.validCredits,
      });
      const compressed = gzipSync(Buffer.from(compactJson, 'utf8')).toString('base64');
      if (compressed.length <= 262_144) {
        previewToken = encryptSecret(compressed, config.webhookEncryptionKeyHex);
      }
    } catch {
      previewToken = null;
    }

    return {
      previewId,
      previewToken,
      fileName,
      fileFormat: preview.fileFormat,
      detectedHeaders: preview.detectedHeaders,
      resolvedMapping: preview.resolvedMapping,
      totalRows: preview.totalRows,
      validCreditsCount: preview.validCredits.length,
      ignoredDebits: preview.ignoredDebits,
      skippedDuplicates: preview.skippedDuplicates,
      errors: preview.errors,
      sampleCredits: preview.validCredits.slice(0, 15),
    };
  });

  app.post('/api/v1/statements/commit', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { previewId, previewToken } = z
      .object({
        previewId: z.string().uuid(),
        previewToken: z.string().min(16).optional().nullable(),
      })
      .parse(req.body);

    let cached = pendingStatementPreviews.get(previewId);
    if ((!cached || cached.tenantId !== auth.tenant.id) && previewToken) {
      try {
        const compressedB64 = decryptSecret(previewToken, config.webhookEncryptionKeyHex);
        const decoded = JSON.parse(gunzipSync(Buffer.from(compressedB64, 'base64')).toString('utf8')) as {
          previewId: string;
          tenantId: string;
          fileName: string;
          preset: BankStatementPreset;
          receivingAccountId: string | null;
          createdAtMs: number;
          fileSha256: string;
          resolvedMapping: StatementColumnMapping;
          totalRows: number;
          ignoredDebits: number;
          skippedDuplicates: number;
          errorCount: number;
          validCredits: Awaited<ReturnType<typeof previewBankStatementImport>>['validCredits'];
        };
        const isNotExpired = Date.now() - decoded.createdAtMs <= 15 * 60 * 1000;
        if (decoded.previewId === previewId && decoded.tenantId === auth.tenant.id && isNotExpired) {
          cached = {
            tenantId: decoded.tenantId,
            fileName: decoded.fileName,
            preset: decoded.preset,
            receivingAccountId: decoded.receivingAccountId,
            createdAtMs: decoded.createdAtMs,
            preview: {
              fileFormat: decoded.fileName.toLowerCase().endsWith('.xlsx') ? 'XLSX' : 'CSV',
              fileSha256: decoded.fileSha256,
              detectedHeaders: [],
              resolvedMapping: decoded.resolvedMapping,
              totalRows: decoded.totalRows,
              validCredits: decoded.validCredits,
              ignoredDebits: decoded.ignoredDebits,
              skippedDuplicates: decoded.skippedDuplicates,
              errors: Array.from({ length: decoded.errorCount }, (_, idx) => ({
                rowNumber: idx + 1,
                reason: 'row_error',
              })),
            },
          };
        }
      } catch {
        // Token inválido o expirado -> caerá en PREVIEW_EXPIRED
      }
    }

    if (!cached || cached.tenantId !== auth.tenant.id) {
      return sendError(
        reply,
        404,
        'PREVIEW_EXPIRED',
        'La vista previa del extracto expiró o no existe. Vuelva a subir el archivo.',
        req.correlationId,
      );
    }

    let insertedCount = 0;
    let extraDupCount = 0;
    const importId = await repo.recordStatementImport({
      tenantId: auth.tenant.id,
      receivingAccountId: cached.receivingAccountId,
      fileName: cached.fileName,
      fileSha256: cached.preview.fileSha256,
      bankPreset: cached.preset,
      totalRows: cached.preview.totalRows,
      insertedCredits: cached.preview.validCredits.length,
      ignoredDebits: cached.preview.ignoredDebits,
      skippedDuplicates: cached.preview.skippedDuplicates,
      errorRows: cached.preview.errors.length,
      importedBy: auth.user.id,
    });

    for (const m of cached.preview.validCredits) {
      const ins = await repo.insertMovementIdempotent({
        id: randomUUID(),
        tenantId: auth.tenant.id,
        sourceType: 'CSV_IMPORT',
        statementImportId: importId,
        receivingAccountId: cached.receivingAccountId,
        dedupFingerprint: m.dedupFingerprint,
        entityCode: m.entityCode,
        operationCodeNorm: m.operationCodeNorm,
        securityCode: m.securityCode,
        amountCents: m.amountCents,
        currency: m.currency,
        occurredAtIso: m.occurredAtIso,
        senderNameRaw: m.senderNameRaw,
        senderNameNorm: m.senderNameNorm,
        accountMask: m.accountMask,
        status: 'DISPONIBLE',
        rawMetadata: m.rawMetadata,
      });
      if (ins.inserted) insertedCount++;
      else extraDupCount++;
    }

    pendingStatementPreviews.delete(previewId);

    const deferred = await reconciliation.reconcileDeferredForTenant(auth.tenant.id, {
      correlationId: auth.correlationId,
    });

    eventBus.publish({
      type: 'movement.created',
      tenantId: auth.tenant.id,
      payload: { insertedCount, deferredVerifiedCount: deferred.verifiedCount },
      timestampIso: new Date().toISOString(),
    });

    return {
      importId,
      insertedCredits: insertedCount,
      skippedDuplicates: cached.preview.skippedDuplicates + extraDupCount,
      ignoredDebits: cached.preview.ignoredDebits,
      deferredReconciliation: deferred,
    };
  });

  // ===========================================================================
  // Cierre de Caja, Exportaciones CSV/XLSX, Notificaciones, Auditoría y SSE
  // ===========================================================================

  app.get('/api/v1/cash-close/summary', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { from, to } = req.query as { from?: string; to?: string };
    const period = toPeruDayRange(from, to);
    const summary = await reconciliation.computeCashCloseSummary(auth.tenant.id, period);
    return summary;
  });

  app.get('/api/v1/cash-close/export', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { from, to, format = 'xlsx' } = req.query as { from?: string; to?: string; format?: string };
    const period = toPeruDayRange(from, to);
    const [summary, entities] = await Promise.all([
      reconciliation.computeCashCloseSummary(auth.tenant.id, period),
      repo.getCashCloseEntities(auth.tenant.id, period.fromIso, period.toIso),
    ]);

    const exportData = {
      tenantName: auth.tenant.name,
      summary,
      ...entities,
    };

    const fileTag = `${period.fromIso.slice(0, 10)}_${period.toIso.slice(0, 10)}`;

    await repo.appendAuditLog({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      actorRole: auth.user.role,
      action: `CASH_CLOSE_EXPORTED_${format.toUpperCase()}`,
      entityType: 'TENANT',
      entityId: auth.tenant.id,
      previousState: null,
      newState: { period, format },
      reasonCode: null,
      note: null,
      correlationId: auth.correlationId,
    });

    if (format === 'csv') {
      const csvBuf = buildCashCloseCsv(exportData);
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="cierre-caja-${fileTag}.csv"`);
      return reply.send(csvBuf);
    }

    const xlsxBuf = await buildCashCloseXlsx(exportData);
    reply.header(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    reply.header('Content-Disposition', `attachment; filename="cierre-caja-${fileTag}.xlsx"`);
    return reply.send(xlsxBuf);
  });

  app.get('/api/v1/notifications', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const items = await repo.listNotifications(auth.tenant.id);
    return { notifications: items };
  });

  app.patch('/api/v1/notifications/:id/read', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    await repo.markNotificationRead(auth.tenant.id, id);
    return { ok: true };
  });

  app.get('/api/v1/audit-logs', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;
    const logs = await repo.listAuditLogs(auth.tenant.id, 150);
    return { logs };
  });

  // Server-Sent Events (SSE) en tiempo real scoped por tenant
  app.get('/api/v1/events/stream', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': config.webOrigin,
      'Access-Control-Allow-Credentials': 'true',
    });

    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ tenantId: auth.tenant.id })}\n\n`);

    const unsubscribe = eventBus.subscribe(auth.tenant.id, (ev) => {
      reply.raw.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev.payload)}\n\n`);
    });

    const heartbeat = setInterval(() => {
      reply.raw.write(': keepalive\n\n');
    }, 25_000);

    req.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });

    return reply;
  });

  // ===========================================================================
  // WEBHOOKS EXTERNOS (HMAC-SHA256 + Idempotencia Persistente)
  // ===========================================================================

  app.post('/api/v1/webhooks/receipts/:tenantSlug', async (req, reply) => {
    const { tenantSlug } = req.params as { tenantSlug: string };
    const tenant = await repo.getTenantByInboundSlug(tenantSlug);
    if (!tenant) {
      return sendError(reply, 404, 'TENANT_NOT_FOUND', 'Comercio no encontrado.', req.correlationId);
    }

    const keyPrefix = req.headers['x-webhook-key-prefix'];
    if (typeof keyPrefix !== 'string' || !keyPrefix) {
      return sendError(reply, 401, 'MISSING_KEY_PREFIX', 'Falta cabecera X-Webhook-Key-Prefix.', req.correlationId);
    }

    const keyRec = await repo.findActiveWebhookKey(tenant.id, keyPrefix);
    if (!keyRec) {
      return sendError(reply, 401, 'INVALID_WEBHOOK_KEY', 'Llave webhook inválida o revocada.', req.correlationId);
    }

    const secret = decryptSecret(keyRec.secretEncrypted, config.webhookEncryptionKeyHex);
    const sigCheck = verifyWebhookSignature({
      secret,
      signatureHeader: req.headers['x-signature-256'] as string | undefined,
      timestampHeader: req.headers['x-timestamp'] as string | undefined,
      rawBody: req.rawBodyText ?? JSON.stringify(req.body ?? {}),
    });
    if (!sigCheck.valid) {
      return sendError(reply, 401, 'INVALID_SIGNATURE', sigCheck.reason ?? 'Firma inválida.', req.correlationId);
    }

    const payload = WebhookReceiptPayloadSchema.parse(req.body);
    let imageBuffer: Buffer;
    if (payload.image.base64) {
      imageBuffer = Buffer.from(payload.image.base64.replace(/^data:[^;]+;base64,/, ''), 'base64');
    } else {
      return sendError(
        reply,
        400,
        'BASE64_REQUIRED_IN_MVP',
        'Envíe la imagen en image.base64 (protección SSRF activa).',
        req.correlationId,
      );
    }

    let orderId = payload.orderId ?? null;
    if (!orderId) {
      const money = parseNormalizedMoney(payload.expectedAmount ?? '1.00');
      const createdOrder = await repo.createOrder({
        tenantId: tenant.id,
        customerName: payload.customerName,
        channel: payload.channel,
        chatReference: payload.chatReference ?? null,
        expectedAmountCents: money?.amountCents ?? 100,
        currency: payload.currency,
        notes: payload.notes ?? null,
        createdBy: null,
      });
      orderId = createdOrder.id;
    }

    const result = await processUploadedReceipt({
      tenantId: tenant.id,
      tenantCurrency: tenant.baseCurrency,
      orderId,
      sourceChannel: 'WEBHOOK',
      externalMessageId: payload.externalMessageId,
      imageBuffer,
      correlationId: req.correlationId,
    });

    return reply.code(result.idempotentReplay ? 200 : 202).send({
      idempotentReplay: result.idempotentReplay,
      orderId: result.order?.id ?? orderId,
      receiptId: result.receipt.id,
      status: result.receipt.status,
    });
  });

  async function processInboundEmailEnvelope(
    tenant: TenantRecord,
    envelope: InboundEmailEnvelope,
    correlationId: string,
  ) {
    const ingested = emailIngestion.ingest(envelope, tenant.id);
    const emailRec = await repo.recordInboundEmail({
      tenantId: tenant.id,
      provider: envelope.provider,
      providerMessageId: envelope.providerMessageId,
      rfcMessageId: envelope.rfcMessageId ?? null,
      fromAddress: envelope.fromAddress,
      originalSender: ingested.authVerdict.originalSenderEmail,
      toAddress: envelope.toAddress,
      subject: envelope.subject,
      authVerdict: ingested.authVerdict as unknown as Record<string, unknown>,
      parseStatus: ingested.parseStatus,
      parserVersion: ingested.parserVersion,
      forwardingVerificationData: ingested.forwardingVerification as unknown as Record<string, unknown> | null,
      parseError: ingested.parseError,
    });

    if (!emailRec.inserted) {
      return { idempotentReplay: true, parseStatus: ingested.parseStatus, movementId: null, deferredVerifiedCount: 0 };
    }

    let movementId: string | null = null;
    let deferredVerifiedCount = 0;

    if (ingested.parseStatus === 'PARSED' && ingested.movement) {
      const mov = await repo.insertMovementIdempotent({
        id: randomUUID(),
        tenantId: tenant.id,
        sourceType: 'EMAIL',
        inboundEmailId: emailRec.id,
        dedupFingerprint: ingested.movement.dedupFingerprint,
        entityCode: ingested.movement.entityCode,
        operationCodeNorm: ingested.movement.operationCodeNorm,
        securityCode: ingested.movement.securityCode,
        amountCents: ingested.movement.amountCents,
        currency: ingested.movement.currency,
        occurredAtIso: ingested.movement.occurredAtIso,
        senderNameRaw: ingested.movement.senderNameRaw,
        senderNameNorm: ingested.movement.senderNameNorm,
        accountMask: ingested.movement.accountMask,
        status: 'DISPONIBLE',
        rawMetadata: ingested.movement.rawMetadata,
      });
      movementId = mov.movement?.id ?? null;

      if (mov.inserted) {
        const deferred = await reconciliation.reconcileDeferredForTenant(tenant.id, {
          correlationId,
        });
        deferredVerifiedCount = deferred.verifiedCount;
        eventBus.publish({
          type: 'movement.created',
          tenantId: tenant.id,
          payload: { movementId, deferredVerifiedCount },
          timestampIso: new Date().toISOString(),
        });
      }
    } else if (ingested.parseStatus === 'QUARANTINED') {
      const fallbackFp = computeMovementDedupFingerprint({
        tenantId: tenant.id,
        entityCode: 'OTRO',
        operationCodeNorm: emailRec.id.slice(0, 12),
        securityCode: null,
        amountCents: 100,
        currency: tenant.baseCurrency,
        occurredAtIso: envelope.receivedAtIso,
        senderNameNorm: normalizePersonName(envelope.fromAddress),
      });
      await repo.insertMovementIdempotent({
        id: randomUUID(),
        tenantId: tenant.id,
        sourceType: 'EMAIL',
        inboundEmailId: emailRec.id,
        dedupFingerprint: fallbackFp,
        entityCode: 'OTRO',
        operationCodeNorm: null,
        securityCode: null,
        amountCents: 100,
        currency: tenant.baseCurrency,
        occurredAtIso: envelope.receivedAtIso,
        senderNameRaw: envelope.fromAddress,
        senderNameNorm: normalizePersonName(envelope.fromAddress),
        accountMask: null,
        status: 'CUARENTENA',
        rawMetadata: { subject: envelope.subject, quarantineReason: ingested.quarantineReason },
      });
    }

    return {
      idempotentReplay: false,
      parseStatus: ingested.parseStatus,
      movementId,
      deferredVerifiedCount,
    };
  }

  app.post('/api/v1/webhooks/inbound-email', async (req, reply) => {
    const providerQuery = ((req.query as { provider?: string }).provider ?? 'postmark').toLowerCase();
    const rawBody = req.rawBodyText ?? JSON.stringify(req.body ?? {});
    const headerMap: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      headerMap[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
    }

    const envelope =
      providerQuery === 'cloudflare'
        ? cloudflareAdapter.parseWebhook(rawBody, headerMap)
        : postmarkAdapter.parseWebhook(rawBody, headerMap);

    const slug = extractTenantSlugFromRecipient(envelope.toAddress);
    if (!slug) {
      return sendError(reply, 404, 'INVALID_RECIPIENT', 'Casilla inbound no reconocida.', req.correlationId);
    }
    const tenant = await repo.getTenantByInboundSlug(slug);
    if (!tenant) {
      return sendError(reply, 404, 'TENANT_NOT_FOUND', 'Comercio no encontrado.', req.correlationId);
    }

    return processInboundEmailEnvelope(tenant, envelope, req.correlationId);
  });

  const GmailInboundPayloadSchema = z.object({
    messageId: z.string().min(1).max(200),
    rfcMessageId: z.string().max(300).nullable().optional(),
    from: z.string().min(3).max(320),
    fromName: z.string().max(200).nullable().optional(),
    subject: z.string().max(500).default(''),
    textBody: z.string().max(200_000).default(''),
    htmlBody: z.string().max(200_000).default(''),
    headers: z.record(z.string()).default({}),
    receivedAt: z.string().optional(),
  });

  /**
   * Conector gratuito sin dominio propio (Google Apps Script sobre el Gmail del comercio).
   * Autenticado por llave HMAC-SHA256 propia del tenant (`X-Webhook-Key-Prefix` + `X-Timestamp` + `X-Signature-256`)
   * y sometido al mismo motor antispoofing SPF/DKIM/DMARC (RN-10) y parsers bancarios de Perú.
   */
  app.post('/api/v1/webhooks/gmail-inbound/:tenantSlug', async (req, reply) => {
    const { tenantSlug } = req.params as { tenantSlug: string };
    const tenant = await repo.getTenantByInboundSlug(tenantSlug);
    if (!tenant) {
      return sendError(reply, 404, 'TENANT_NOT_FOUND', 'Comercio no encontrado.', req.correlationId);
    }

    const keyPrefix = req.headers['x-webhook-key-prefix'];
    if (typeof keyPrefix !== 'string' || !keyPrefix) {
      return sendError(reply, 401, 'MISSING_KEY_PREFIX', 'Falta cabecera X-Webhook-Key-Prefix.', req.correlationId);
    }

    const keyRec = await repo.findActiveWebhookKey(tenant.id, keyPrefix);
    if (!keyRec) {
      return sendError(reply, 401, 'INVALID_WEBHOOK_KEY', 'Llave webhook inválida o revocada.', req.correlationId);
    }

    const secret = decryptSecret(keyRec.secretEncrypted, config.webhookEncryptionKeyHex);
    const sigCheck = verifyWebhookSignature({
      secret,
      signatureHeader: req.headers['x-signature-256'] as string | undefined,
      timestampHeader: req.headers['x-timestamp'] as string | undefined,
      rawBody: req.rawBodyText ?? JSON.stringify(req.body ?? {}),
    });
    if (!sigCheck.valid) {
      return sendError(reply, 401, 'INVALID_SIGNATURE', sigCheck.reason ?? 'Firma inválida.', req.correlationId);
    }

    const payload = GmailInboundPayloadSchema.parse(req.body);
    const emailExtract = payload.from.match(/<([^>\s]+@[^>\s]+)>/)?.[1] ?? payload.from.trim();
    const lowerHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(payload.headers)) {
      lowerHeaders[k.toLowerCase()] = v;
    }

    const envelope: InboundEmailEnvelope = {
      provider: 'GMAIL_SCRIPT',
      providerMessageId: payload.messageId.startsWith('gmail:')
        ? payload.messageId
        : `gmail:${payload.messageId}`,
      rfcMessageId: payload.rfcMessageId ?? lowerHeaders['message-id'] ?? null,
      fromAddress: emailExtract.toLowerCase(),
      fromName: payload.fromName ?? null,
      toAddress: `abonos.${tenant.inboundEmailSlug}@${config.inboundEmailDomain}`,
      subject: payload.subject,
      textBody: payload.textBody,
      htmlBody: payload.htmlBody,
      headers: lowerHeaders,
      receivedAtIso: payload.receivedAt ?? new Date().toISOString(),
    };

    return processInboundEmailEnvelope(tenant, envelope, req.correlationId);
  });

  // ===========================================================================
  // Utilidades Interactivas de Pruebas Perú (Solo ADMIN)
  // ===========================================================================

  app.post('/api/v1/dev/simulate-email', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;

    const body = z
      .object({
        entity: z.enum(['YAPE', 'PLIN', 'BCP', 'INTERBANK', 'BBVA', 'SPOOFED', 'GMAIL_VERIFY']),
        amount: z.string().default('180.00'),
        operationCode: z.string().default('IBK558899'),
        senderName: z.string().default('Lucía Fernández'),
        securityCode: z.string().optional(),
      })
      .parse(req.body);

    const nowLima = new Date(Date.now() - 5 * 60 * 60 * 1000);
    const dd = String(nowLima.getUTCDate()).padStart(2, '0');
    const mm = String(nowLima.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = nowLima.getUTCFullYear();
    const hh = String(nowLima.getUTCHours()).padStart(2, '0');
    const min = String(nowLima.getUTCMinutes()).padStart(2, '0');
    const dateStr = `${dd}/${mm}/${yyyy} ${hh}:${min}`;

    const toAddress = `abonos.${auth.tenant.inboundEmailSlug}@${config.inboundEmailDomain}`;
    let envelope;

    if (body.entity === 'GMAIL_VERIFY') {
      envelope = {
        provider: 'GENERIC' as const,
        providerMessageId: `sim-gmail-${randomUUID()}`,
        fromAddress: 'forwarding-noreply@google.com',
        toAddress,
        subject: 'Confirmación de reenvío de Gmail',
        textBody:
          'Código de confirmación: 77492011\nEnlace: https://mail-settings.google.com/mail/vf-demo-ok',
        htmlBody: '',
        headers: { 'authentication-results': 'spf=pass; dkim=pass; dmarc=pass' },
        receivedAtIso: new Date().toISOString(),
      };
    } else if (body.entity === 'SPOOFED') {
      envelope = {
        provider: 'GENERIC' as const,
        providerMessageId: `sim-spoof-${randomUUID()}`,
        fromAddress: 'alertas@bcp-falso-seguro.xyz',
        toAddress,
        subject: 'Constancia de abono en tu cuenta BCP',
        textBody: `Abono en tu cuenta ****4821\nMonto: S/ ${body.amount}\nN° de operación: ${body.operationCode}\nOrdenante: ${body.senderName}\nFecha: ${dateStr}`,
        htmlBody: '',
        headers: { 'authentication-results': 'spf=fail; dkim=fail; dmarc=fail' },
        receivedAtIso: new Date().toISOString(),
      };
    } else if (body.entity === 'YAPE') {
      envelope = {
        provider: 'GENERIC' as const,
        providerMessageId: `sim-yape-${randomUUID()}`,
        fromAddress: 'notificaciones@yape.pe',
        toAddress,
        subject: `¡Te yapearon S/ ${body.amount}!`,
        textBody: `${body.senderName} te yapeó S/ ${body.amount}\nN° de operación: ${body.operationCode}\nCódigo de seguridad: ${body.securityCode ?? '482'}\nFecha: ${dateStr}`,
        htmlBody: '',
        headers: { 'authentication-results': 'spf=pass; dkim=pass; dmarc=pass' },
        receivedAtIso: new Date().toISOString(),
      };
    } else if (body.entity === 'PLIN') {
      envelope = {
        provider: 'GENERIC' as const,
        providerMessageId: `sim-plin-${randomUUID()}`,
        fromAddress: 'notificaciones@interbank.com.pe',
        toAddress,
        subject: 'Recibiste un Plin',
        textBody: `Recibiste un Plin de ${body.senderName} por S/ ${body.amount} el ${dateStr}. N° de operación: ${body.operationCode}`,
        htmlBody: '',
        headers: { 'authentication-results': 'spf=pass; dkim=pass; dmarc=pass' },
        receivedAtIso: new Date().toISOString(),
      };
    } else if (body.entity === 'INTERBANK') {
      envelope = {
        provider: 'GENERIC' as const,
        providerMessageId: `sim-ibk-${randomUUID()}`,
        fromAddress: 'alertas@interbank.com.pe',
        toAddress,
        subject: 'Recibiste una transferencia',
        textBody: `Recibiste una transferencia en tu cuenta ****4821\nMonto: S/ ${body.amount}\nCódigo de operación: ${body.operationCode}\nEnviado por: ${body.senderName}\nFecha: ${dateStr}`,
        htmlBody: '',
        headers: { 'authentication-results': 'spf=pass; dkim=pass; dmarc=pass' },
        receivedAtIso: new Date().toISOString(),
      };
    } else if (body.entity === 'BBVA') {
      envelope = {
        provider: 'GENERIC' as const,
        providerMessageId: `sim-bbva-${randomUUID()}`,
        fromAddress: 'notificaciones@bbva.pe',
        toAddress,
        subject: 'Aviso de abono BBVA',
        textBody: `Has recibido una transferencia\nImporte: S/ ${body.amount}\nReferencia: ${body.operationCode}\nOrdenante: ${body.senderName}\nFecha: ${dateStr}`,
        htmlBody: '',
        headers: { 'authentication-results': 'spf=pass; dkim=pass; dmarc=pass' },
        receivedAtIso: new Date().toISOString(),
      };
    } else {
      envelope = {
        provider: 'GENERIC' as const,
        providerMessageId: `sim-bcp-${randomUUID()}`,
        fromAddress: 'notificaciones@bcp.com.pe',
        toAddress,
        subject: 'Constancia de abono en cuenta BCP',
        textBody: `Abono en tu cuenta ****4821\nMonto: S/ ${body.amount}\nN° de operación: ${body.operationCode}\nOrdenante: ${body.senderName}\nFecha: ${dateStr}`,
        htmlBody: '',
        headers: { 'authentication-results': 'spf=pass; dkim=pass; dmarc=pass' },
        receivedAtIso: new Date().toISOString(),
      };
    }

    const ingested = emailIngestion.ingest(envelope, auth.tenant.id);
    const emailRec = await repo.recordInboundEmail({
      tenantId: auth.tenant.id,
      provider: 'GENERIC',
      providerMessageId: envelope.providerMessageId,
      rfcMessageId: null,
      fromAddress: envelope.fromAddress,
      originalSender: ingested.authVerdict.originalSenderEmail,
      toAddress: envelope.toAddress,
      subject: envelope.subject,
      authVerdict: ingested.authVerdict as unknown as Record<string, unknown>,
      parseStatus: ingested.parseStatus,
      parserVersion: ingested.parserVersion,
      forwardingVerificationData: ingested.forwardingVerification as unknown as Record<string, unknown> | null,
      parseError: ingested.parseError,
    });

    let deferred = null;
    if (ingested.parseStatus === 'PARSED' && ingested.movement) {
      await repo.insertMovementIdempotent({
        id: randomUUID(),
        tenantId: auth.tenant.id,
        sourceType: 'EMAIL',
        inboundEmailId: emailRec.id,
        dedupFingerprint: ingested.movement.dedupFingerprint,
        entityCode: ingested.movement.entityCode,
        operationCodeNorm: ingested.movement.operationCodeNorm,
        securityCode: ingested.movement.securityCode,
        amountCents: ingested.movement.amountCents,
        currency: ingested.movement.currency,
        occurredAtIso: ingested.movement.occurredAtIso,
        senderNameRaw: ingested.movement.senderNameRaw,
        senderNameNorm: ingested.movement.senderNameNorm,
        accountMask: ingested.movement.accountMask,
        status: 'DISPONIBLE',
        rawMetadata: ingested.movement.rawMetadata,
      });
      deferred = await reconciliation.reconcileDeferredForTenant(auth.tenant.id, {
        correlationId: auth.correlationId,
      });
      eventBus.publish({
        type: 'movement.created',
        tenantId: auth.tenant.id,
        payload: { entity: body.entity, deferredVerifiedCount: deferred.verifiedCount },
        timestampIso: new Date().toISOString(),
      });
    } else if (ingested.parseStatus === 'QUARANTINED') {
      const fp = computeMovementDedupFingerprint({
        tenantId: auth.tenant.id,
        entityCode: 'OTRO',
        operationCodeNorm: emailRec.id.slice(0, 10),
        securityCode: null,
        amountCents: parseNormalizedMoney(body.amount)?.amountCents ?? 10000,
        currency: 'PEN',
        occurredAtIso: envelope.receivedAtIso,
        senderNameNorm: normalizePersonName(body.senderName),
      });
      await repo.insertMovementIdempotent({
        id: randomUUID(),
        tenantId: auth.tenant.id,
        sourceType: 'EMAIL',
        inboundEmailId: emailRec.id,
        dedupFingerprint: fp,
        entityCode: 'OTRO',
        operationCodeNorm: normalizeOperationCode(body.operationCode),
        securityCode: null,
        amountCents: parseNormalizedMoney(body.amount)?.amountCents ?? 10000,
        currency: 'PEN',
        occurredAtIso: envelope.receivedAtIso,
        senderNameRaw: envelope.fromAddress,
        senderNameNorm: normalizePersonName(envelope.fromAddress),
        accountMask: null,
        status: 'CUARENTENA',
        rawMetadata: { quarantineReason: ingested.quarantineReason },
      });
    }

    return {
      parseStatus: ingested.parseStatus,
      authVerdict: ingested.authVerdict,
      forwardingVerification: ingested.forwardingVerification,
      deferred,
    };
  });

  app.post('/api/v1/dev/seed-demo', async (req, reply) => {
    const auth = await requireAdmin(req, reply);
    if (!auth) return;

    const tenantId = auth.tenant.id;
    const recipientName = auth.tenant.name;
    const nowIso = new Date().toISOString();
    const nowDisplay = 'Hoy · Lima';

    // 1. Cuentas receptoras base (si no tiene ninguna)
    const existingAccs = await repo.listReceivingAccounts(tenantId);
    if (existingAccs.length === 0) {
      await repo.createReceivingAccount({
        tenantId,
        entityCode: 'YAPE',
        accountType: 'BILLETERA',
        holderName: recipientName,
        holderNameNorm: normalizePersonName(recipientName) ?? 'COMERCIO DEMO',
        holderAliasesNorm: [normalizePersonName(auth.user.fullName) ?? 'ADMIN'],
        accountMask: '7766',
        currency: 'PEN',
      });
      await repo.createReceivingAccount({
        tenantId,
        entityCode: 'BCP',
        accountType: 'CUENTA_BANCARIA',
        holderName: recipientName,
        holderNameNorm: normalizePersonName(recipientName) ?? 'COMERCIO DEMO',
        holderAliasesNorm: [],
        accountMask: '4821',
        currency: 'PEN',
      });
    }

    const runTag = randomUUID().slice(0, 4).toUpperCase();

    // Escenario 1: Pago Yape legítimo VERIFICADO 1:1 (S/ 120.00)
    const opYape = `YP${runTag}01`;
    await repo.insertMovementIdempotent({
      id: randomUUID(),
      tenantId,
      sourceType: 'EMAIL',
      dedupFingerprint: computeMovementDedupFingerprint({
        tenantId,
        entityCode: 'YAPE',
        operationCodeNorm: opYape,
        securityCode: '482',
        amountCents: 12000,
        currency: 'PEN',
        occurredAtIso: nowIso,
        senderNameNorm: 'CARLOS RUIZ',
      }),
      entityCode: 'YAPE',
      operationCodeNorm: opYape,
      securityCode: '482',
      amountCents: 12000,
      currency: 'PEN',
      occurredAtIso: nowIso,
      senderNameRaw: 'Carlos Ruiz',
      senderNameNorm: 'CARLOS RUIZ',
      accountMask: '7766',
      status: 'DISPONIBLE',
    });
    const ord1 = await repo.createOrder({
      tenantId,
      customerName: 'Carlos Ruiz',
      channel: 'WHATSAPP',
      chatReference: '+51 999 441 200',
      expectedAmountCents: 12000,
      currency: 'PEN',
      notes: '2 Polos Oversize + envío Miraflores',
      createdBy: auth.user.id,
    });
    const imgYape = await renderDemoReceiptImage({
      entity: 'YAPE',
      accent: '#742284',
      bg: '#f5effc',
      amountText: 'S/ 120.00',
      recipient: recipientName,
      sender: 'Carlos Ruiz',
      opCode: opYape,
      dateText: nowDisplay,
      securityCode: '482',
    });
    await processUploadedReceipt({
      tenantId,
      tenantCurrency: 'PEN',
      orderId: ord1.id,
      sourceChannel: 'WEB_UPLOAD',
      externalMessageId: null,
      imageBuffer: imgYape,
      correlationId: auth.correlationId,
      useDemoOcr: true,
      manualHint: {
        amount: '120.00',
        entityCode: 'YAPE',
        opCode: opYape,
        securityCode: '482',
        senderName: 'Carlos Ruiz',
        recipientName,
      },
    });

    // Escenario 2: Fraude DUPLICADO (reutiliza exactamente la captura Yape de S/ 120.00 en otro pedido!)
    const ordDup = await repo.createOrder({
      tenantId,
      customerName: 'Diego Estafador (Prueba)',
      channel: 'INSTAGRAM',
      chatReference: '@diego_fake99',
      expectedAmountCents: 12000,
      currency: 'PEN',
      notes: 'Zapatillas Urban 42',
      createdBy: auth.user.id,
    });
    await processUploadedReceipt({
      tenantId,
      tenantCurrency: 'PEN',
      orderId: ordDup.id,
      sourceChannel: 'WEB_UPLOAD',
      externalMessageId: null,
      imageBuffer: imgYape,
      correlationId: auth.correlationId,
      useDemoOcr: true,
      manualHint: {
        amount: '120.00',
        entityCode: 'YAPE',
        opCode: opYape,
        securityCode: '482',
        senderName: 'Carlos Ruiz',
        recipientName,
      },
    });

    // Escenario 3: Fraude CRÍTICO MONTO ALTERADO (Banco acreditó S/ 25.00, captura editada dice S/ 250.00!)
    const opTamper = `BCP${runTag}25`;
    await repo.insertMovementIdempotent({
      id: randomUUID(),
      tenantId,
      sourceType: 'EMAIL',
      dedupFingerprint: computeMovementDedupFingerprint({
        tenantId,
        entityCode: 'BCP',
        operationCodeNorm: opTamper,
        securityCode: null,
        amountCents: 2500, // Banco real: S/ 25.00
        currency: 'PEN',
        occurredAtIso: nowIso,
        senderNameNorm: 'MARCO EDITADO',
      }),
      entityCode: 'BCP',
      operationCodeNorm: opTamper,
      securityCode: null,
      amountCents: 2500,
      currency: 'PEN',
      occurredAtIso: nowIso,
      senderNameRaw: 'Marco Editado',
      senderNameNorm: 'MARCO EDITADO',
      accountMask: '4821',
      status: 'DISPONIBLE',
    });
    const ordTamper = await repo.createOrder({
      tenantId,
      customerName: 'Marco Silva',
      channel: 'WHATSAPP',
      chatReference: '+51 944 001 888',
      expectedAmountCents: 25000,
      currency: 'PEN',
      notes: 'Combo Audífonos Pro',
      createdBy: auth.user.id,
    });
    const imgTamper = await renderDemoReceiptImage({
      entity: 'BCP',
      accent: '#002a8d',
      bg: '#eff6ff',
      amountText: 'S/ 250.00',
      recipient: recipientName,
      sender: 'Marco Silva',
      opCode: opTamper,
      dateText: nowDisplay,
    });
    await processUploadedReceipt({
      tenantId,
      tenantCurrency: 'PEN',
      orderId: ordTamper.id,
      sourceChannel: 'WEB_UPLOAD',
      externalMessageId: null,
      imageBuffer: imgTamper,
      correlationId: auth.correlationId,
      useDemoOcr: true,
      manualHint: {
        amount: '250.00',
        entityCode: 'BCP',
        opCode: opTamper,
        senderName: 'Marco Silva',
        recipientName,
      },
    });

    // Escenario 4: Pago Parcial (Adelanto S/ 300.00 de S/ 500.00)
    const opPartial = `BCP${runTag}30`;
    await repo.insertMovementIdempotent({
      id: randomUUID(),
      tenantId,
      sourceType: 'EMAIL',
      dedupFingerprint: computeMovementDedupFingerprint({
        tenantId,
        entityCode: 'BCP',
        operationCodeNorm: opPartial,
        securityCode: null,
        amountCents: 30000,
        currency: 'PEN',
        occurredAtIso: nowIso,
        senderNameNorm: 'SOFIA MENDOZA',
      }),
      entityCode: 'BCP',
      operationCodeNorm: opPartial,
      securityCode: null,
      amountCents: 30000,
      currency: 'PEN',
      occurredAtIso: nowIso,
      senderNameRaw: 'Sofía Mendoza',
      senderNameNorm: 'SOFIA MENDOZA',
      accountMask: '4821',
      status: 'DISPONIBLE',
    });
    const ordPartial = await repo.createOrder({
      tenantId,
      customerName: 'Sofía Mendoza',
      channel: 'INSTAGRAM',
      chatReference: '@sofiam.pe',
      expectedAmountCents: 50000,
      currency: 'PEN',
      notes: 'Pedido mayorista 10 cajas (50%+ adelanto)',
      createdBy: auth.user.id,
    });
    const imgPartial = await renderDemoReceiptImage({
      entity: 'BCP',
      accent: '#002a8d',
      bg: '#eef2ff',
      amountText: 'S/ 300.00',
      recipient: recipientName,
      sender: 'Sofía Mendoza',
      opCode: opPartial,
      dateText: nowDisplay,
    });
    await processUploadedReceipt({
      tenantId,
      tenantCurrency: 'PEN',
      orderId: ordPartial.id,
      sourceChannel: 'WEB_UPLOAD',
      externalMessageId: null,
      imageBuffer: imgPartial,
      correlationId: auth.correlationId,
      useDemoOcr: true,
      manualHint: {
        amount: '300.00',
        entityCode: 'BCP',
        opCode: opPartial,
        senderName: 'Sofía Mendoza',
        recipientName,
      },
    });

    // Escenario 5: PENDIENTE_ACREDITACION (Transferencia Interbank S/ 180.00 esperando correo)
    const opPending = `IBK${runTag}18`;
    const ordPending = await repo.createOrder({
      tenantId,
      customerName: 'Lucía Fernández',
      channel: 'WHATSAPP',
      chatReference: '+51 981 223 344',
      expectedAmountCents: 18000,
      currency: 'PEN',
      notes: 'Pack Skincare (Interbank diferido)',
      createdBy: auth.user.id,
    });
    const imgPending = await renderDemoReceiptImage({
      entity: 'INTERBANK',
      accent: '#009c3b',
      bg: '#ecfdf5',
      amountText: 'S/ 180.00',
      recipient: recipientName,
      sender: 'Lucía Fernández',
      opCode: opPending,
      dateText: nowDisplay,
    });
    await processUploadedReceipt({
      tenantId,
      tenantCurrency: 'PEN',
      orderId: ordPending.id,
      sourceChannel: 'WEB_UPLOAD',
      externalMessageId: null,
      imageBuffer: imgPending,
      correlationId: auth.correlationId,
      useDemoOcr: true,
      manualHint: {
        amount: '180.00',
        entityCode: 'INTERBANK',
        opCode: opPending,
        senderName: 'Lucía Fernández',
        recipientName,
      },
    });

    // Escenario 6: Abono bancario huérfano DISPONIBLE (Plin S/ 95.00 sin pedido aún)
    const opOrphan = `PL${runTag}95`;
    await repo.insertMovementIdempotent({
      id: randomUUID(),
      tenantId,
      sourceType: 'EMAIL',
      dedupFingerprint: computeMovementDedupFingerprint({
        tenantId,
        entityCode: 'PLIN',
        operationCodeNorm: opOrphan,
        securityCode: null,
        amountCents: 9500,
        currency: 'PEN',
        occurredAtIso: nowIso,
        senderNameNorm: 'ANDREA QUISPE',
      }),
      entityCode: 'PLIN',
      operationCodeNorm: opOrphan,
      securityCode: null,
      amountCents: 9500,
      currency: 'PEN',
      occurredAtIso: nowIso,
      senderNameRaw: 'Andrea Quispe',
      senderNameNorm: 'ANDREA QUISPE',
      accountMask: null,
      status: 'DISPONIBLE',
    });

    return reply.code(201).send({
      seeded: true,
      pendingOperationCodeHint: opPending,
      summary: '6 escenarios realistas de Perú cargados (Verificado, Duplicado, Monto Alterado, Pago Parcial, Pendiente Diferido y Abono Huérfano).',
    });
  });

  return app;
}
