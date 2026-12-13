import type { EmailAuthVerdict, InboundEmailEnvelope, ParsedBankMovement } from '../../schemas/domain.js';
import { parseNormalizedMoney } from '../../normalizers/money.js';
import {
  computeMovementDedupFingerprint,
  normalizeOperationCode,
  normalizePersonName,
} from '../../normalizers/text.js';
import { parsePeruDateTimeToIso } from '../../normalizers/date.js';
import { extractPlainTextFromEmail, type BankEmailParser } from './types.js';

const PLIN_DEBIT_PATTERNS = [
  /\benviaste\s+un\s+plin\b/i,
  /\bplineaste\b/i,
  /\bpagaste\s+con\s+plin\b/i,
  /\btransferencia\s+plin\s+enviada\b/i,
];

const PLIN_CREDIT_PATTERNS = [
  /\brecibiste\s+un\s+plin\b/i,
  /\bte\s+pline[oó]\b/i,
  /\bte\s+plinear[oó]n\b/i,
  /\babono\s+plin\b/i,
  /\bplin\s+recibido\b/i,
];

export class PlinPeruEmailParser implements BankEmailParser {
  public readonly id = 'plin-pe';
  public readonly version = 'plin_v1';
  public readonly entityCode = 'PLIN' as const;

  public canParse(envelope: InboundEmailEnvelope, authVerdict: EmailAuthVerdict): boolean {
    if (authVerdict.matchedEntityCode === 'PLIN') return true;
    const text = `${envelope.subject} ${envelope.textBody}`.toLowerCase();
    return (
      (authVerdict.matchedEntityCode === 'INTERBANK' ||
        authVerdict.matchedEntityCode === 'BBVA' ||
        authVerdict.matchedEntityCode === 'SCOTIABANK') &&
      text.includes('plin')
    );
  }

  public parse(envelope: InboundEmailEnvelope, tenantId: string): ParsedBankMovement | null {
    const body = extractPlainTextFromEmail(envelope);
    const fullText = `${envelope.subject}\n${body}`;

    const isDebit = PLIN_DEBIT_PATTERNS.some((re) => re.test(fullText));
    const isCredit = PLIN_CREDIT_PATTERNS.some((re) => re.test(fullText));
    if (!isDebit && !isCredit) return null;

    const amountMatch = fullText.match(/(?:S\/\.?\s*|PEN\s*)(\d[\d,.]*)/i);
    const money = parseNormalizedMoney(amountMatch?.[0]);
    if (!money || money.amountCents <= 0) return null;

    const senderMatch = fullText.match(
      /(?:plin\s+de|enviado\s+por|remitente|emisor)\s*:?\s*([A-ZÁÉÍÓÚÑa-záéíóúñ.\s]{3,60}?)(?:\s+por\s+S\/|\s+el\s+\d|\n|$)/i,
    );
    const senderRaw = senderMatch?.[1]?.trim() || null;

    const opMatch = fullText.match(
      /(?:n[°º.]?\s*de\s*operaci[oó]n|c[oó]digo\s+de\s+operaci[oó]n|operaci[oó]n)\s*[:#-]?\s*([A-Z0-9-]{4,24})/i,
    );
    const dateMatch = fullText.match(
      /(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}(?:\s*(?:-|a\s+las|,)?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:a\.?\s*m\.?|p\.?\s*m\.?)?)?|\d{1,2}\s+(?:de\s+)?[a-záéíóú]{3,10}\.?\s*(?:de\s+)?\d{4}(?:\s*(?:-|,|a\s+las)?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:a\.?\s*m\.?|p\.?\s*m\.?)?)?)/i,
    );

    const occurredAtIso = parsePeruDateTimeToIso(dateMatch?.[1]) ?? envelope.receivedAtIso;
    const operationCodeNorm = normalizeOperationCode(opMatch?.[1]);
    const senderNameNorm = normalizePersonName(senderRaw);

    const dedupFingerprint = computeMovementDedupFingerprint({
      tenantId,
      entityCode: 'PLIN',
      operationCodeNorm,
      securityCode: null,
      amountCents: money.amountCents,
      currency: 'PEN',
      occurredAtIso,
      senderNameNorm,
    });

    return {
      tenantId,
      sourceType: 'EMAIL',
      entityCode: 'PLIN',
      direction: isDebit && !isCredit ? 'DEBIT' : 'CREDIT',
      amount: money.amount,
      amountCents: money.amountCents,
      currency: 'PEN',
      occurredAtIso,
      operationCodeNorm,
      securityCode: null,
      senderNameRaw: senderRaw,
      senderNameNorm,
      accountMask: null,
      dedupFingerprint,
      parserVersion: this.version,
      rawMetadata: { subject: envelope.subject },
    };
  }
}
