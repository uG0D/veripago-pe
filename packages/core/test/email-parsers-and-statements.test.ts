import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import {
  EmailIngestionService,
  PostmarkInboundAdapter,
  CloudflareEmailWorkerAdapter,
  extractTenantSlugFromRecipient,
  previewBankStatementImport,
  signWebhookPayload,
  type InboundEmailEnvelope,
} from '../src/index.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';

function makeEnvelope(overrides: Partial<InboundEmailEnvelope>): InboundEmailEnvelope {
  return {
    provider: 'POSTMARK',
    providerMessageId: `msg-${Math.random().toString(36).slice(2)}`,
    fromAddress: 'notificaciones@bcp.com.pe',
    toAddress: 'abonos.9f3a8c12ab34cd56@ingesta.midominio.com',
    subject: 'Constancia de abono en tu cuenta',
    textBody: '',
    htmlBody: '',
    headers: {
      'authentication-results': 'mx.postmark.com; spf=pass; dkim=pass; dmarc=pass',
    },
    receivedAtIso: '2026-12-11T19:35:00.000Z',
    ...overrides,
  };
}

describe('Inbound Email Adapters, Antispoofing & Peru Bank Parsers (Módulo 3)', () => {
  it('extracts tenant slug and parses Postmark & Cloudflare webhooks securely', () => {
    expect(extractTenantSlugFromRecipient('abonos.9f3a8c12ab34cd56@ingesta.midominio.com')).toBe(
      '9f3a8c12ab34cd56',
    );
    expect(extractTenantSlugFromRecipient('random@ingesta.midominio.com')).toBeNull();

    const postmark = new PostmarkInboundAdapter('pm-secret-123');
    const pmBody = JSON.stringify({
      MessageID: 'pm-001',
      FromFull: { Email: 'notificaciones@yape.pe', Name: 'Yape' },
      OriginalRecipient: 'abonos.9f3a8c12ab34cd56@ingesta.midominio.com',
      Subject: '¡Te yapearon S/ 45.00!',
      TextBody: 'Carlos Ruiz te yapeó S/ 45.00. Código de seguridad: 482. Fecha: 11/12/2026 14:30',
      Headers: [{ Name: 'Authentication-Results', Value: 'spf=pass; dkim=pass; dmarc=pass' }],
      Date: '2026-12-11T19:30:00Z',
    });

    const envPm = postmark.parseWebhook(pmBody, { 'x-postmark-webhook-token': 'pm-secret-123' });
    expect(envPm.provider).toBe('POSTMARK');
    expect(envPm.fromAddress).toBe('notificaciones@yape.pe');
    expect(() => postmark.parseWebhook(pmBody, { 'x-postmark-webhook-token': 'wrong' })).toThrow();

    const cfSecret = 'cf-hmac-secret';
    const cf = new CloudflareEmailWorkerAdapter(cfSecret);
    const cfBody = JSON.stringify({
      messageId: 'cf-001',
      from: 'alertas@interbank.com.pe',
      to: 'abonos.9f3a8c12ab34cd56@ingesta.midominio.com',
      subject: 'Recibiste un Plin',
      textBody: 'Recibiste un Plin de Ana Torres por S/ 80.00 el 11/12/2026 15:00. Operación: PL998877',
      headers: { 'Authentication-Results': 'spf=pass; dkim=pass' },
    });
    const ts = 1797021600;
    const sig = signWebhookPayload(cfSecret, ts, cfBody);
    const envCf = cf.parseWebhook(cfBody, { 'x-signature-256': sig, 'x-timestamp': String(ts) }, ts + 5);
    expect(envCf.provider).toBe('CLOUDFLARE');
    expect(envCf.providerMessageId).toBe('cf-001');
  });

  it('quarantines spoofed domains and failed DKIM/SPF emails (RN-10)', () => {
    const service = new EmailIngestionService();

    // Dominio falso simulando BCP
    const spoofedDomain = service.ingest(
      makeEnvelope({
        fromAddress: 'notificaciones@bcp-alertas-peru.xyz',
        textBody: 'Abono en tu cuenta por S/ 500.00. N° de operación: 999999.',
      }),
      TENANT_ID,
    );
    expect(spoofedDomain.parseStatus).toBe('QUARANTINED');
    expect(spoofedDomain.authVerdict.trusted).toBe(false);
    expect(spoofedDomain.movement).toBeNull();

    // Dominio oficial pero DKIM FAIL
    const dkimFailed = service.ingest(
      makeEnvelope({
        fromAddress: 'notificaciones@bcp.com.pe',
        headers: { 'authentication-results': 'spf=pass; dkim=fail; dmarc=fail' },
        textBody: 'Abono en tu cuenta por S/ 500.00. N° de operación: 999999.',
      }),
      TENANT_ID,
    );
    expect(dkimFailed.parseStatus).toBe('QUARANTINED');
    expect(dkimFailed.authVerdict.dkim).toBe('FAIL');
  });

  it('detects Gmail forwarding verification email for onboarding wizard (RF-107)', () => {
    const service = new EmailIngestionService();
    const res = service.ingest(
      makeEnvelope({
        fromAddress: 'forwarding-noreply@google.com',
        subject: 'Confirmación de reenvío de Gmail - Recibir correo de tienda@gmail.com',
        textBody:
          'Código de confirmación: 84920144\nHaz clic aquí para confirmar: https://mail-settings.google.com/mail/vf-12345abc',
      }),
      TENANT_ID,
    );

    expect(res.parseStatus).toBe('FORWARDING_VERIFICATION');
    expect(res.forwardingVerification).toEqual({
      provider: 'GMAIL',
      confirmationCode: '84920144',
      confirmationUrl: 'https://mail-settings.google.com/mail/vf-12345abc',
    });
  });

  it('parses credits across all 5 Peru entities (Yape, Plin, BCP, Interbank, BBVA) and ignores debits (RF-304)', () => {
    const service = new EmailIngestionService();

    // 1. Yape crédito (reenviado vía Gmail del comercio)
    const yapeCredit = service.ingest(
      makeEnvelope({
        fromAddress: 'mitienda@gmail.com',
        headers: {
          'authentication-results': 'spf=pass; dkim=pass; dmarc=pass',
          'x-original-from': 'Yape <notificaciones@yape.pe>',
        },
        subject: '¡Te yapearon S/ 65.50!',
        textBody:
          'Juan Carlos Mendoza te yapeó S/ 65.50\nCódigo de seguridad: 739\nN° de operación: 01234567\nFecha: 11 dic. 2026 - 02:35 p. m.',
      }),
      TENANT_ID,
    );
    expect(yapeCredit.parseStatus).toBe('PARSED');
    expect(yapeCredit.movement).toMatchObject({
      entityCode: 'YAPE',
      amount: '65.50',
      currency: 'PEN',
      operationCodeNorm: '01234567',
      securityCode: '739',
      senderNameNorm: 'JUAN CARLOS MENDOZA',
    });

    // Yape débito -> DEBIT_IGNORED
    const yapeDebit = service.ingest(
      makeEnvelope({
        fromAddress: 'notificaciones@yape.pe',
        subject: '¡Yapeaste S/ 25.00!',
        textBody: 'Yapeaste S/ 25.00 a Bodega Don Pepe el 11/12/2026 15:00.',
      }),
      TENANT_ID,
    );
    expect(yapeDebit.parseStatus).toBe('DEBIT_IGNORED');
    expect(yapeDebit.movement).toBeNull();

    // 2. Plin crédito (vía Interbank)
    const plinCredit = service.ingest(
      makeEnvelope({
        fromAddress: 'notificaciones@interbank.com.pe',
        subject: 'Recibiste un Plin',
        textBody:
          'Recibiste un Plin de Lucía Paredes por S/ 140.00 el 11/12/2026 16:10. N° de operación: PL-883412.',
      }),
      TENANT_ID,
    );
    expect(plinCredit.parseStatus).toBe('PARSED');
    expect(plinCredit.movement).toMatchObject({
      entityCode: 'PLIN',
      amount: '140.00',
      operationCodeNorm: 'PL883412',
      senderNameNorm: 'LUCIA PAREDES',
    });

    // Plin débito -> DEBIT_IGNORED
    const plinDebit = service.ingest(
      makeEnvelope({
        fromAddress: 'notificaciones@interbank.com.pe',
        subject: 'Enviaste un Plin',
        textBody: 'Enviaste un Plin por S/ 30.00 el 11/12/2026 16:15.',
      }),
      TENANT_ID,
    );
    expect(plinDebit.parseStatus).toBe('DEBIT_IGNORED');

    // 3. BCP crédito
    const bcpCredit = service.ingest(
      makeEnvelope({
        fromAddress: 'notificaciones@bcp.com.pe',
        subject: 'Constancia de abono en cuenta BCP',
        textBody:
          'Abono en tu cuenta ****4821\nMonto: S/ 1,250.00\nN° de operación: 00982341\nOrdenante: Inversiones Sol SAC\nFecha y hora: 11/12/2026 14:35:00',
      }),
      TENANT_ID,
    );
    expect(bcpCredit.parseStatus).toBe('PARSED');
    expect(bcpCredit.movement).toMatchObject({
      entityCode: 'BCP',
      amount: '1250.00',
      currency: 'PEN',
      operationCodeNorm: '00982341',
      accountMask: '4821',
    });

    // BCP débito -> DEBIT_IGNORED
    const bcpDebit = service.ingest(
      makeEnvelope({
        fromAddress: 'notificaciones@bcp.com.pe',
        subject: 'Cargo en cuenta BCP',
        textBody: 'Realizaste una transferencia por S/ 200.00. N° de operación: 00982999.',
      }),
      TENANT_ID,
    );
    expect(bcpDebit.parseStatus).toBe('DEBIT_IGNORED');

    // 4. Interbank crédito
    const ibkCredit = service.ingest(
      makeEnvelope({
        fromAddress: 'alertas@interbank.com.pe',
        subject: 'Recibiste una transferencia',
        textBody:
          'Recibiste una transferencia en tu cuenta ****9910\nMonto: S/ 310.00\nCódigo de operación: IBK776655\nEnviado por: Pedro Quispe\nFecha: 11/12/2026 17:20',
      }),
      TENANT_ID,
    );
    expect(ibkCredit.parseStatus).toBe('PARSED');
    expect(ibkCredit.movement).toMatchObject({
      entityCode: 'INTERBANK',
      amount: '310.00',
      operationCodeNorm: 'IBK776655',
      accountMask: '9910',
    });

    // 5. BBVA crédito (USD)
    const bbvaCredit = service.ingest(
      makeEnvelope({
        fromAddress: 'notificaciones@bbva.pe',
        subject: 'Aviso de abono BBVA',
        textBody:
          'Has recibido una transferencia\nImporte: US$ 150.00\nReferencia: BBVA443322\nOrdenante: Sofía Chávez\nCuenta destino: ****2201\nFecha: 11/12/2026 18:05',
      }),
      TENANT_ID,
    );
    expect(bbvaCredit.parseStatus).toBe('PARSED');
    expect(bbvaCredit.movement).toMatchObject({
      entityCode: 'BBVA',
      amount: '150.00',
      currency: 'USD',
      operationCodeNorm: 'BBVA443322',
      accountMask: '2201',
    });
  });

  it('tracks parser failure rate and flags degraded health > 5% (RF-308)', () => {
    const service = new EmailIngestionService();
    for (let i = 0; i < 5; i++) {
      const res = service.ingest(
        makeEnvelope({
          fromAddress: 'notificaciones@bbva.pe',
          subject: 'Nuevo formato desconocido de BBVA',
          textBody: 'Mensaje promocional o plantilla cambiada sin estructura esperada.',
        }),
        TENANT_ID,
      );
      expect(res.parseStatus).toBe('PENDING_PARSE');
    }

    const report = service.getParserHealthReport(0.05);
    const bbvaHealth = report.find((r) => r.entityCode === 'BBVA');
    expect(bbvaHealth?.degraded).toBe(true);
    expect(bbvaHealth?.failureRate).toBe(1);
  });

  it('imports BCP CSV with split Abono/Cargo and deduplicates against existing Email movement (RF-305 / RF-306)', async () => {
    const emailService = new EmailIngestionService();
    const bcpEmail = emailService.ingest(
      makeEnvelope({
        fromAddress: 'notificaciones@bcp.com.pe',
        subject: 'Constancia de abono en cuenta BCP',
        textBody:
          'Abono en tu cuenta ****4821\nMonto: S/ 1,250.00\nN° de operación: 00982341\nOrdenante: Inversiones Sol SAC\nFecha: 11/12/2026 14:35:00',
      }),
      TENANT_ID,
    );
    const existingFingerprints = new Set<string>([bcpEmail.movement!.dedupFingerprint]);

    const csvContent =
      '\uFEFFFecha Operacion;Descripcion;Nro Operacion;Cargo;Abono\n' +
      '11/12/2026 14:35;INVERSIONES SOL SAC;00982341;;1,250.00\n' + // Duplicado del correo!
      '11/12/2026 15:10;ROSA RAMIREZ;00982400;;89.90\n' + // Abono nuevo
      '11/12/2026 15:30;PAGO PROVEEDOR;00982410;500.00;\n' + // Egreso -> ignorado
      'FECHA_ROTA;INVALIDO;000001;;10.00\n'; // Fila con error

    const preview = await previewBankStatementImport({
      tenantId: TENANT_ID,
      fileName: 'extracto-bcp-dic.csv',
      fileBuffer: Buffer.from(csvContent, 'utf8'),
      preset: 'BCP',
      existingFingerprints,
    });

    expect(preview.fileFormat).toBe('CSV');
    expect(preview.totalRows).toBe(4);
    expect(preview.skippedDuplicates).toBe(1);
    expect(preview.ignoredDebits).toBe(1);
    expect(preview.errors).toHaveLength(1);
    expect(preview.validCredits).toHaveLength(1);
    expect(preview.validCredits[0]).toMatchObject({
      entityCode: 'BCP',
      amount: '89.90',
      operationCodeNorm: '00982400',
    });
  });

  it('imports real XLSX workbook (Interbank signed-amount format) cleanly', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Movimientos');
    sheet.addRow(['Fecha Operacion', 'Descripcion', 'Nro. Operacion', 'Monto', 'Moneda']);
    sheet.addRow(['11/12/2026 10:15', 'TRANSFERENCIA DE ANA LOPEZ', 'IBK1001', '245.50', 'PEN']);
    sheet.addRow(['11/12/2026 10:15', 'TRANSFERENCIA DE ANA LOPEZ', 'IBK1001', '245.50', 'PEN']); // dup intra-archivo
    sheet.addRow(['11/12/2026 11:00', 'RETIRO CAJERO', 'IBK1002', '-100.00', 'PEN']); // débito

    const xlsxBuffer = Buffer.from(await wb.xlsx.writeBuffer());
    const preview = await previewBankStatementImport({
      tenantId: TENANT_ID,
      fileName: 'interbank-dic.xlsx',
      fileBuffer: xlsxBuffer,
      preset: 'INTERBANK',
    });

    expect(preview.fileFormat).toBe('XLSX');
    expect(preview.validCredits).toHaveLength(1);
    expect(preview.skippedDuplicates).toBe(1);
    expect(preview.ignoredDebits).toBe(1);
    expect(preview.validCredits[0]?.amount).toBe('245.50');
  });
});
