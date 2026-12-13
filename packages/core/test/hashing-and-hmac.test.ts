import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import {
  detectMagicMimeType,
  computeSha256,
  computePerceptualHash64,
  hammingDistance64,
  fingerprintReceiptBuffer,
  signWebhookPayload,
  verifyWebhookSignature,
} from '../src/index.js';

async function renderReceiptPng(opts: {
  bg: string;
  accent: string;
  title: string;
  amount: string;
  opCode: string;
  recipient: string;
  withExtraBox?: boolean;
}): Promise<Buffer> {
  const svg = `
    <svg width="420" height="720" xmlns="http://www.w3.org/2000/svg">
      <rect width="420" height="720" fill="${opts.bg}"/>
      <rect x="24" y="40" width="372" height="120" rx="18" fill="${opts.accent}"/>
      <text x="210" y="108" font-size="34" font-family="Arial" fill="#ffffff" text-anchor="middle">${opts.title}</text>
      <rect x="24" y="190" width="372" height="440" rx="18" fill="#ffffff"/>
      <text x="210" y="275" font-size="44" font-weight="bold" font-family="Arial" fill="#111827" text-anchor="middle">${opts.amount}</text>
      <text x="210" y="340" font-size="22" font-family="Arial" fill="#374151" text-anchor="middle">${opts.recipient}</text>
      <text x="210" y="400" font-size="20" font-family="Arial" fill="#6b7280" text-anchor="middle">N° Op: ${opts.opCode}</text>
      ${opts.withExtraBox ? '<rect x="50" y="460" width="320" height="120" fill="#0f172a"/><circle cx="110" cy="520" r="38" fill="#f59e0b"/>' : ''}
    </svg>
  `;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

describe('Hashing, Magic Bytes, pHash & Webhook HMAC (RF-201, RF-202, RF-204, RF-207)', () => {
  it('validates magic bytes and rejects disguised non-image payloads', async () => {
    const png = await renderReceiptPng({
      bg: '#f3e8ff',
      accent: '#742284',
      title: '¡Yapeaste!',
      amount: 'S/ 85.00',
      opCode: '09841221',
      recipient: 'Tienda Demo SAC',
    });
    const jpeg = await sharp(png).jpeg({ quality: 85 }).toBuffer();
    const webp = await sharp(png).webp({ quality: 80 }).toBuffer();
    const fakePdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
    const maliciousScript = Buffer.from('<html><script>alert(1)</script></html>');

    expect(detectMagicMimeType(png)).toBe('image/png');
    expect(detectMagicMimeType(jpeg)).toBe('image/jpeg');
    expect(detectMagicMimeType(webp)).toBe('image/webp');
    expect(detectMagicMimeType(fakePdf)).toBe('application/pdf');
    expect(detectMagicMimeType(maliciousScript)).toBeNull();
    await expect(fingerprintReceiptBuffer(maliciousScript)).rejects.toThrow(/no soportado/i);
  });

  it('detects WhatsApp-recompressed duplicate receipts via 64-bit DCT pHash (RN-04)', async () => {
    const originalPng = await renderReceiptPng({
      bg: '#f3e8ff',
      accent: '#742284',
      title: 'YAPE',
      amount: 'S/ 150.00',
      opCode: '44556677',
      recipient: 'Comercio Lima',
    });

    // Simula reenvío por WhatsApp: conversión PNG -> JPEG calidad 55 y reescalado al 82%
    const whatsappRecompressed = await sharp(originalPng)
      .resize(344, 590)
      .jpeg({ quality: 55 })
      .toBuffer();

    // Comprobante visualmente distinto (BCP azul con layout diferente)
    const differentReceipt = await renderReceiptPng({
      bg: '#002a8d',
      accent: '#ff7800',
      title: 'BCP Transferencia',
      amount: 'S/ 420.00',
      opCode: '99112233',
      recipient: 'Otro Proveedor',
      withExtraBox: true,
    });

    expect(computeSha256(originalPng)).not.toBe(computeSha256(whatsappRecompressed));

    const phashOrig = await computePerceptualHash64(originalPng);
    const phashWa = await computePerceptualHash64(whatsappRecompressed);
    const phashDiff = await computePerceptualHash64(differentReceipt);

    expect(phashOrig).toMatch(/^[01]{64}$/);
    expect(hammingDistance64(phashOrig, phashWa)).toBeLessThanOrEqual(5);
    expect(hammingDistance64(phashOrig, phashDiff)).toBeGreaterThan(8);
  });

  it('flags editing software traces in EXIF/XMP metadata (RF-207 / METADATOS_EDICION)', async () => {
    const basePng = await renderReceiptPng({
      bg: '#eef2ff',
      accent: '#0033a0',
      title: 'BCP',
      amount: 'S/ 500.00',
      opCode: '123456',
      recipient: 'Comercio Lima',
    });
    const editedJpeg = await sharp(basePng)
      .jpeg({ quality: 90 })
      .withExif({
        IFD0: { Software: 'Adobe Photoshop 2026 (Windows)' },
      })
      .toBuffer();

    const fp = await fingerprintReceiptBuffer(editedJpeg);
    expect(fp.metadataAnomalies.some((a) => a.code === 'METADATOS_EDICION')).toBe(true);
  });

  it('signs and verifies webhook HMAC-SHA256 with anti-replay protection (RF-108 / RF-202)', () => {
    const secret = 'whsec_test_super_secret_key';
    const rawBody = JSON.stringify({ externalMessageId: 'wamid.123', customerName: 'Ana' });
    const now = 1797021600;
    const sig = signWebhookPayload(secret, now, rawBody);

    expect(
      verifyWebhookSignature({
        secret,
        signatureHeader: sig,
        timestampHeader: String(now),
        rawBody,
        nowEpochSec: now + 30,
      }),
    ).toEqual({ valid: true });

    // Body alterado
    expect(
      verifyWebhookSignature({
        secret,
        signatureHeader: sig,
        timestampHeader: String(now),
        rawBody: rawBody.replace('Ana', 'Eva'),
        nowEpochSec: now + 30,
      }).valid,
    ).toBe(false);

    // Ataque replay fuera de ventana (±5 min)
    expect(
      verifyWebhookSignature({
        secret,
        signatureHeader: sig,
        timestampHeader: String(now - 600),
        rawBody,
        nowEpochSec: now,
      }).valid,
    ).toBe(false);
  });
});
