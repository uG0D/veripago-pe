import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { InboundEmailEnvelopeSchema, type InboundEmailEnvelope } from '../../schemas/domain.js';
import { verifyWebhookSignature } from '../../hashing/hmac.js';

export interface InboundEmailAdapter {
  readonly providerName: 'POSTMARK' | 'CLOUDFLARE';
  parseWebhook(
    rawBody: string,
    headers: Record<string, string | undefined>,
  ): InboundEmailEnvelope;
}

/**
 * Extrae el slug de alta entropía del comercio desde la dirección receptora:
 * ej. "abonos.9f3a8c12ab34cd56@ingesta.midominio.com" -> "9f3a8c12ab34cd56"
 */
export function extractTenantSlugFromRecipient(toAddress: string): string | null {
  const emailMatch = toAddress.match(/([a-zA-Z0-9._%+-]+)@/);
  if (!emailMatch?.[1]) return null;
  const localPart = emailMatch[1].toLowerCase();
  const slugMatch = localPart.match(/^(?:abonos[.+_-])([a-z0-9]{8,64})$/);
  return slugMatch?.[1] ?? null;
}

// =============================================================================
// 1. Adaptador Postmark Inbound (Free developer tier: 100 correos/mes gratis)
// =============================================================================

const PostmarkPayloadSchema = z.object({
  MessageID: z.string().min(1),
  From: z.string().optional(),
  FromFull: z.object({ Email: z.string().email(), Name: z.string().optional() }).optional(),
  OriginalRecipient: z.string().email().optional(),
  To: z.string().optional(),
  ToFull: z.array(z.object({ Email: z.string().email() })).optional(),
  Subject: z.string().default(''),
  TextBody: z.string().default(''),
  HtmlBody: z.string().default(''),
  Date: z.string().optional(),
  Headers: z.array(z.object({ Name: z.string(), Value: z.string() })).default([]),
});

export class PostmarkInboundAdapter implements InboundEmailAdapter {
  public readonly providerName = 'POSTMARK' as const;

  constructor(private readonly expectedWebhookToken?: string) {}

  public parseWebhook(
    rawBody: string,
    headers: Record<string, string | undefined>,
  ): InboundEmailEnvelope {
    if (this.expectedWebhookToken) {
      const provided = headers['x-postmark-webhook-token'] ?? headers['X-Postmark-Webhook-Token'];
      if (!provided) {
        throw new Error('Missing X-Postmark-Webhook-Token header');
      }
      const a = Buffer.from(provided, 'utf8');
      const b = Buffer.from(this.expectedWebhookToken, 'utf8');
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        throw new Error('Invalid Postmark inbound webhook token');
      }
    }

    const parsed = PostmarkPayloadSchema.parse(JSON.parse(rawBody));
    const headerMap: Record<string, string> = {};
    for (const h of parsed.Headers) {
      const key = h.Name.toLowerCase();
      headerMap[key] = headerMap[key] ? `${headerMap[key]}; ${h.Value}` : h.Value;
    }

    const fromAddress = parsed.FromFull?.Email ?? parsed.From ?? '';
    const toAddress = parsed.OriginalRecipient ?? parsed.ToFull?.[0]?.Email ?? parsed.To ?? '';
    const receivedDate = parsed.Date ? new Date(parsed.Date) : new Date();

    return InboundEmailEnvelopeSchema.parse({
      provider: 'POSTMARK',
      providerMessageId: parsed.MessageID,
      rfcMessageId: headerMap['message-id'] ?? null,
      fromAddress: fromAddress.trim().toLowerCase(),
      fromName: parsed.FromFull?.Name ?? null,
      toAddress: toAddress.trim().toLowerCase(),
      subject: parsed.Subject,
      textBody: parsed.TextBody,
      htmlBody: parsed.HtmlBody,
      headers: headerMap,
      receivedAtIso: Number.isNaN(receivedDate.getTime())
        ? new Date().toISOString()
        : receivedDate.toISOString(),
    });
  }
}

// =============================================================================
// 2. Adaptador Cloudflare Email Routing + Worker (Gratis con dominio propio)
// =============================================================================

const CloudflareEmailPayloadSchema = z.object({
  messageId: z.string().min(1),
  rfcMessageId: z.string().nullable().optional(),
  from: z.string().email(),
  fromName: z.string().nullable().optional(),
  to: z.string().email(),
  subject: z.string().default(''),
  textBody: z.string().default(''),
  htmlBody: z.string().default(''),
  headers: z.record(z.string()).default({}),
  receivedAt: z.string().optional(),
});

export class CloudflareEmailWorkerAdapter implements InboundEmailAdapter {
  public readonly providerName = 'CLOUDFLARE' as const;

  constructor(private readonly hmacSecret?: string) {}

  public parseWebhook(
    rawBody: string,
    headers: Record<string, string | undefined>,
    nowEpochSec?: number,
  ): InboundEmailEnvelope {
    if (this.hmacSecret) {
      const check = verifyWebhookSignature({
        secret: this.hmacSecret,
        signatureHeader: headers['x-signature-256'] ?? headers['X-Signature-256'],
        timestampHeader: headers['x-timestamp'] ?? headers['X-Timestamp'],
        rawBody,
        nowEpochSec,
      });
      if (!check.valid) {
        throw new Error(`Invalid Cloudflare Email Worker signature: ${check.reason}`);
      }
    }

    const parsed = CloudflareEmailPayloadSchema.parse(JSON.parse(rawBody));
    const lowerHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.headers)) {
      lowerHeaders[k.toLowerCase()] = v;
    }

    return InboundEmailEnvelopeSchema.parse({
      provider: 'CLOUDFLARE',
      providerMessageId: parsed.messageId,
      rfcMessageId: parsed.rfcMessageId ?? lowerHeaders['message-id'] ?? null,
      fromAddress: parsed.from.trim().toLowerCase(),
      fromName: parsed.fromName ?? null,
      toAddress: parsed.to.trim().toLowerCase(),
      subject: parsed.subject,
      textBody: parsed.textBody,
      htmlBody: parsed.htmlBody,
      headers: lowerHeaders,
      receivedAtIso: parsed.receivedAt ?? new Date().toISOString(),
    });
  }
}
