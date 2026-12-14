import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { signWebhookPayload } from '@conciliador/core';
import { buildApp } from '../src/app.js';
import { MemoryAppRepository } from '../src/repositories/memory-app-repository.js';
import { InMemoryReceiptStorage } from '../src/lib/storage.js';
import { renderDemoReceiptImage } from '../src/lib/demo-ocr-adapter.js';
import type { ApiConfig } from '../src/lib/env.js';

const TEST_CONFIG: ApiConfig = {
  port: 4000,
  host: '127.0.0.1',
  nodeEnv: 'test',
  databaseUrl: null,
  supabaseUrl: null,
  supabaseServiceRoleKey: null,
  supabaseStorageBucket: 'receipts',
  webOrigin: 'http://localhost:3000',
  inboundEmailDomain: 'ingesta.conciliador.pe',
  geminiApiKey: null,
  postmarkWebhookSecret: 'pm-test-token',
  cloudflareEmailWebhookSecret: 'cf-test-secret',
  webhookEncryptionKeyHex: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  receiptsDir: './.test-tmp',
};

function extractSessionCookie(setCookieHeader: string | string[] | undefined): string {
  const arr = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  const match = arr.find((c) => c.startsWith('conciliador_session='));
  if (!match) throw new Error('Expected conciliador_session cookie');
  return match.split(';')[0]!;
}

describe('Fastify REST API Integration Tests (ENT-05 Backend)', () => {
  it('supports onboarding, RBAC enforcement, deferred email webhook, CSV import, HITL, XLSX/CSV export and multi-tenant isolation', async () => {
    const repo = new MemoryAppRepository();
    const storage = new InMemoryReceiptStorage();
    const app = await buildApp({
      config: TEST_CONFIG,
      repo,
      storage,
      disableRateLimit: true,
    });

    // 1. Register Tenant A (Admin)
    const regA = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        tenantName: 'Moda Lima SAC',
        fullName: 'María López',
        email: 'admin@modalima.pe',
        password: 'SuperPassword2026!',
      },
    });
    expect(regA.statusCode).toBe(201);
    const cookieAdminA = extractSessionCookie(regA.headers['set-cookie']);
    const bodyRegA = regA.json() as {
      tenant: { id: string; inboundEmailSlug: string; inboundEmailAddress: string };
    };
    const slugA = bodyRegA.tenant.inboundEmailSlug;
    const inboundEmailA = bodyRegA.tenant.inboundEmailAddress;

    // 2. Admin creates an OPERADOR user and checks RBAC
    const createOp = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { cookie: cookieAdminA },
      payload: {
        email: 'vendedor@modalima.pe',
        fullName: 'Luis Vendedor',
        password: 'OpPassword2026!',
        role: 'OPERADOR',
      },
    });
    expect(createOp.statusCode).toBe(201);

    const loginOp = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'vendedor@modalima.pe', password: 'OpPassword2026!' },
    });
    expect(loginOp.statusCode).toBe(200);
    const cookieOpA = extractSessionCookie(loginOp.headers['set-cookie']);

    // OPERADOR cannot access audit-logs or tenant settings PATCH
    const forbiddenAudit = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs',
      headers: { cookie: cookieOpA },
    });
    expect(forbiddenAudit.statusCode).toBe(403);

    // 3. Create Order + Receipt in 1 step -> PENDIENTE_ACREDITACION (no bank email yet)
    const receiptImg = await renderDemoReceiptImage({
      entity: 'BCP',
      accent: '#002a8d',
      bg: '#eff6ff',
      amountText: 'S/ 185.00',
      recipient: 'Moda Lima SAC',
      sender: 'Rosa Torres',
      opCode: 'BCP998811',
      dateText: '11/12/2026 19:00',
    });

    const createOrdRes = await app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      headers: { cookie: cookieOpA },
      payload: {
        customerName: 'Rosa Torres',
        channel: 'WHATSAPP',
        chatReference: '+51999111333',
        expectedAmount: '185.00',
        receiptBase64: receiptImg.toString('base64'),
        manualHint: {
          amount: '185.00',
          entityCode: 'BCP',
          opCode: 'BCP998811',
          senderName: 'Rosa Torres',
          recipientName: 'Moda Lima SAC',
        },
      },
    });
    expect(createOrdRes.statusCode).toBe(201);
    const createdOrd = createOrdRes.json() as {
      order: { id: string; status: string };
      receipt: { id: string; status: string };
    };
    expect(createdOrd.receipt.status).toBe('PENDIENTE_ACREDITACION');
    expect(createdOrd.order.status).toBe('PENDIENTE_PAGO');

    // STRICT dispatch policy blocks dispatch before bank accreditation
    const blockedDispatch = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${createdOrd.order.id}/dispatch`,
      headers: { cookie: cookieOpA },
    });
    expect(blockedDispatch.statusCode).toBe(409);

    // 4. Inbound Postmark Bank Email arrives -> automatically reconciles deferred payment!
    const nowLima = new Date(Date.now() - 5 * 60 * 60 * 1000);
    const dd = String(nowLima.getUTCDate()).padStart(2, '0');
    const mm = String(nowLima.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = nowLima.getUTCFullYear();
    const hh = String(nowLima.getUTCHours()).padStart(2, '0');
    const min = String(nowLima.getUTCMinutes()).padStart(2, '0');

    const postmarkRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/inbound-email?provider=postmark',
      headers: { 'x-postmark-webhook-token': 'pm-test-token' },
      payload: {
        MessageID: 'pm-bcp-185',
        FromFull: { Email: 'notificaciones@bcp.com.pe', Name: 'BCP' },
        OriginalRecipient: inboundEmailA,
        Subject: 'Constancia de abono en tu cuenta BCP',
        TextBody: `Abono en tu cuenta ****4821\nMonto: S/ 185.00\nN° de operación: BCP998811\nOrdenante: Rosa Torres\nFecha: ${dd}/${mm}/${yyyy} ${hh}:${min}`,
        Headers: [{ Name: 'Authentication-Results', Value: 'spf=pass; dkim=pass; dmarc=pass' }],
      },
    });
    expect(postmarkRes.statusCode).toBe(200);
    expect(postmarkRes.json()).toMatchObject({
      parseStatus: 'PARSED',
      deferredVerifiedCount: 1,
    });

    // Order is now PAGADO and dispatch succeeds!
    const dispatchOk = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${createdOrd.order.id}/dispatch`,
      headers: { cookie: cookieOpA },
    });
    expect(dispatchOk.statusCode).toBe(200);
    expect(dispatchOk.json().order.status).toBe('DESPACHADO');

    // 5. External HMAC Webhook idempotency (RF-202)
    const keyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhook-keys',
      headers: { cookie: cookieAdminA },
      payload: { label: 'Make.com Bot' },
    });
    expect(keyRes.statusCode).toBe(201);
    const { keyPrefix, secretOnce } = keyRes.json() as { keyPrefix: string; secretOnce: string };

    const whPayload = JSON.stringify({
      externalMessageId: 'wamid.UNIQUE-001',
      channel: 'WHATSAPP',
      customerName: 'Cliente Bot',
      expectedAmount: '60.00',
      currency: 'PEN',
      image: { base64: receiptImg.toString('base64') },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = signWebhookPayload(secretOnce, ts, whPayload);

    const whFirst = await app.inject({
      method: 'POST',
      url: `/api/v1/webhooks/receipts/${slugA}`,
      headers: {
        'content-type': 'application/json',
        'x-webhook-key-prefix': keyPrefix,
        'x-timestamp': String(ts),
        'x-signature-256': sig,
      },
      payload: whPayload,
    });
    expect(whFirst.statusCode).toBe(202);
    expect(whFirst.json().idempotentReplay).toBe(false);

    const whReplay = await app.inject({
      method: 'POST',
      url: `/api/v1/webhooks/receipts/${slugA}`,
      headers: {
        'content-type': 'application/json',
        'x-webhook-key-prefix': keyPrefix,
        'x-timestamp': String(ts),
        'x-signature-256': sig,
      },
      payload: whPayload,
    });
    expect(whReplay.statusCode).toBe(200);
    expect(whReplay.json().idempotentReplay).toBe(true);

    // Invalid signature rejected with 401
    const whBadSig = await app.inject({
      method: 'POST',
      url: `/api/v1/webhooks/receipts/${slugA}`,
      headers: {
        'content-type': 'application/json',
        'x-webhook-key-prefix': keyPrefix,
        'x-timestamp': String(ts),
        'x-signature-256': 'sha256=' + '0'.repeat(64),
      },
      payload: whPayload,
    });
    expect(whBadSig.statusCode).toBe(401);

    // 5b. Gmail Apps Script Inbound Email Webhook (HMAC-SHA256 + Antispoofing RN-10 + Idempotency)
    const gmailBody = JSON.stringify({
      messageId: '193a8f12bc009911',
      from: 'BCP Notificaciones <notificaciones@bcp.com.pe>',
      subject: 'Constancia de Transferencia BCP - Abono recibido',
      textBody:
        'Estimado cliente, recibiste una transferencia por S/ 75.00 de Rosa Morales. Número de operación: 99812345. Cuenta destino ****4821.',
      headers: {
        'authentication-results': 'mx.google.com; dkim=pass header.i=@bcp.com.pe; spf=pass; dmarc=pass',
        'message-id': '<bcp-99812345@bcp.com.pe>',
      },
      receivedAt: nowLima.toISOString(),
    });
    const gmailSig = signWebhookPayload(secretOnce, ts, gmailBody);
    const gmailOk = await app.inject({
      method: 'POST',
      url: `/api/v1/webhooks/gmail-inbound/${slugA}`,
      headers: {
        'content-type': 'application/json',
        'x-webhook-key-prefix': keyPrefix,
        'x-timestamp': String(ts),
        'x-signature-256': gmailSig,
      },
      payload: gmailBody,
    });
    expect(gmailOk.statusCode).toBe(200);
    expect(gmailOk.json().parseStatus).toBe('PARSED');
    expect(gmailOk.json().idempotentReplay).toBe(false);
    expect(gmailOk.json().movementId).toBeTruthy();

    const gmailReplay = await app.inject({
      method: 'POST',
      url: `/api/v1/webhooks/gmail-inbound/${slugA}`,
      headers: {
        'content-type': 'application/json',
        'x-webhook-key-prefix': keyPrefix,
        'x-timestamp': String(ts),
        'x-signature-256': gmailSig,
      },
      payload: gmailBody,
    });
    expect(gmailReplay.statusCode).toBe(200);
    expect(gmailReplay.json().idempotentReplay).toBe(true);

    const gmailBadSig = await app.inject({
      method: 'POST',
      url: `/api/v1/webhooks/gmail-inbound/${slugA}`,
      headers: {
        'content-type': 'application/json',
        'x-webhook-key-prefix': keyPrefix,
        'x-timestamp': String(ts),
        'x-signature-256': 'sha256=' + 'f'.repeat(64),
      },
      payload: gmailBody,
    });
    expect(gmailBadSig.statusCode).toBe(401);

    // 6. Cash Close Summary + CSV & 3-sheet XLSX Export (RF-507 / RF-508)
    const todayStr = nowLima.toISOString().slice(0, 10);
    const summaryRes = await app.inject({
      method: 'GET',
      url: `/api/v1/cash-close/summary?from=${todayStr}&to=${todayStr}`,
      headers: { cookie: cookieAdminA },
    });
    expect(summaryRes.statusCode).toBe(200);
    const summary = summaryRes.json();
    expect(summary.totals.autoVerifiedAmount).toBe('185.00');
    expect(summary.reconciliationCheck.balanced).toBe(true);

    const csvRes = await app.inject({
      method: 'GET',
      url: `/api/v1/cash-close/export?from=${todayStr}&to=${todayStr}&format=csv`,
      headers: { cookie: cookieAdminA },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body.startsWith('\uFEFFPedido,')).toBe(true);

    const xlsxRes = await app.inject({
      method: 'GET',
      url: `/api/v1/cash-close/export?from=${todayStr}&to=${todayStr}&format=xlsx`,
      headers: { cookie: cookieAdminA },
    });
    expect(xlsxRes.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxRes.rawPayload as unknown as ArrayBuffer);
    expect(wb.worksheets.map((s) => s.name)).toEqual([
      'Resumen',
      'Detalle_Pagos_Pedidos',
      'Alertas_y_Movimientos_Huerfanos',
    ]);

    // 7. Multi-Tenant Isolation: Register Tenant B -> cannot read Tenant A order or receipt image (404)
    const regB = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        tenantName: 'Otro Comercio SAC',
        fullName: 'Pedro B',
        email: 'admin@otro.pe',
        password: 'OtherPassword2026!',
      },
    });
    const cookieB = extractSessionCookie(regB.headers['set-cookie']);

    const crossOrder = await app.inject({
      method: 'GET',
      url: `/api/v1/orders/${createdOrd.order.id}`,
      headers: { cookie: cookieB },
    });
    expect(crossOrder.statusCode).toBe(404);

    const crossImage = await app.inject({
      method: 'GET',
      url: `/api/v1/receipts/${createdOrd.receipt.id}/image`,
      headers: { cookie: cookieB },
    });
    expect(crossImage.statusCode).toBe(404);

    // 8. Public Pilot Lead Capture (Landing Page): valid submission + validation rejection
    const validLeadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/pilot-leads',
      payload: {
        businessName: 'Sneakers Miraflores SAC',
        contactName: 'Valeria Rojas',
        contactChannel: 'INSTAGRAM',
        contactHandle: '@sneakersmiraflores.pe',
        dailyOrdersBand: '11_30',
        paymentMethods: ['YAPE', 'PLIN', 'BCP'],
        painNote: 'Nos mandaron 2 capturas de Yape falsas el mes pasado.',
        sourceUtm: 'tiktok-yape-trucho',
      },
    });
    expect(validLeadRes.statusCode).toBe(201);
    expect(validLeadRes.json().received).toBe(true);
    expect(validLeadRes.json().leadId).toBeTruthy();

    const invalidLeadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/pilot-leads',
      payload: {
        businessName: 'A',
        contactName: 'X',
        contactChannel: 'EMAIL',
        contactHandle: 'a',
        dailyOrdersBand: '11_30',
        paymentMethods: [],
      },
    });
    expect(invalidLeadRes.statusCode).toBe(400);

    await app.close();
  });
});
