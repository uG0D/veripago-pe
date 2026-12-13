import type { InboundEmailEnvelope } from '../../schemas/domain.js';
import { extractPlainTextFromEmail } from './types.js';

export interface ForwardingVerificationData {
  provider: 'GMAIL' | 'OUTLOOK' | 'OTHER';
  confirmationCode: string | null;
  confirmationUrl: string | null;
}

/**
 * Extrae código o enlace de verificación de reenvío automático de Gmail y Outlook
 * para el asistente de onboarding sin fricción (RF-107).
 */
export function parseForwardingVerificationEmail(
  envelope: InboundEmailEnvelope,
): ForwardingVerificationData | null {
  const body = extractPlainTextFromEmail(envelope);
  const combined = `${envelope.subject}\n${body}`;

  // Gmail forwarding confirmation
  if (
    envelope.fromAddress.includes('forwarding-noreply@google.com') ||
    /gmail\s+forwarding|confirmaci[oó]n\s+de\s+reenv[ií]o\s+de\s+gmail/i.test(combined)
  ) {
    const codeMatch = combined.match(/(?:confirmation\s+code|c[oó]digo\s+de\s+confirmaci[oó]n)\s*[:#]?\s*(\d{6,12})/i);
    const urlMatch = combined.match(/(https:\/\/mail-settings\.google\.com\/mail\/[^\s<>"]+)/i);
    return {
      provider: 'GMAIL',
      confirmationCode: codeMatch?.[1] ?? null,
      confirmationUrl: urlMatch?.[1] ?? null,
    };
  }

  // Outlook / Microsoft forwarding confirmation
  if (
    envelope.fromAddress.includes('microsoft.com') ||
    /outlook|microsoft/i.test(envelope.fromAddress)
  ) {
    const codeMatch = combined.match(/(?:code|c[oó]digo)\s*[:#]?\s*(\d{6,8})/i);
    const urlMatch = combined.match(/(https:\/\/(?:outlook\.live\.com|account\.live\.com)[^\s<>"]+)/i);
    if (codeMatch || urlMatch) {
      return {
        provider: 'OUTLOOK',
        confirmationCode: codeMatch?.[1] ?? null,
        confirmationUrl: urlMatch?.[1] ?? null,
      };
    }
  }

  return null;
}
