import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_MAX_SKEW_SECONDS = 300; // ±5 minutos anti-replay (ENT-02 Sección 4.3)

/**
 * Genera firma HMAC-SHA256 estándar `sha256=<hex>` sobre `${timestamp}.${rawBody}`.
 */
export function signWebhookPayload(secret: string, timestampSec: number, rawBody: string | Buffer): string {
  const payload = `${timestampSec}.${typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8')}`;
  const digest = createHmac('sha256', secret).update(payload).digest('hex');
  return `sha256=${digest}`;
}

export interface VerifyWebhookSignatureInput {
  secret: string;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  rawBody: string | Buffer;
  nowEpochSec?: number;
  maxSkewSeconds?: number;
}

export interface VerifyWebhookSignatureResult {
  valid: boolean;
  reason?: string;
}

/**
 * Verifica firma HMAC-SHA256 en tiempo constante con ventana anti-replay (RF-108 / RF-202).
 */
export function verifyWebhookSignature(input: VerifyWebhookSignatureInput): VerifyWebhookSignatureResult {
  const {
    secret,
    signatureHeader,
    timestampHeader,
    rawBody,
    nowEpochSec = Math.floor(Date.now() / 1000),
    maxSkewSeconds = DEFAULT_MAX_SKEW_SECONDS,
  } = input;

  if (!signatureHeader || !timestampHeader) {
    return { valid: false, reason: 'Faltan cabeceras X-Signature-256 o X-Timestamp.' };
  }

  const timestampSec = Number(timestampHeader);
  if (!Number.isFinite(timestampSec) || !Number.isInteger(timestampSec)) {
    return { valid: false, reason: 'X-Timestamp inválido.' };
  }

  if (Math.abs(nowEpochSec - timestampSec) > maxSkewSeconds) {
    return { valid: false, reason: 'Timestamp fuera de la ventana anti-replay (±5 min).' };
  }

  const expected = signWebhookPayload(secret, timestampSec, rawBody);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader.trim(), 'utf8');

  if (expectedBuf.length !== providedBuf.length) {
    return { valid: false, reason: 'Firma HMAC inválida.' };
  }

  const isMatch = timingSafeEqual(expectedBuf, providedBuf);
  return isMatch ? { valid: true } : { valid: false, reason: 'Firma HMAC inválida.' };
}
