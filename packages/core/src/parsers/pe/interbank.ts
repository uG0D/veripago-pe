import type { CurrencyCode, EmailAuthVerdict, InboundEmailEnvelope, ParsedBankMovement } from '../../schemas/domain.js';
import { normalizeCurrency, parseNormalizedMoney } from '../../normalizers/money.js';
import {
  computeMovementDedupFingerprint,
  normalizeAccountMask,
  normalizeOperationCode,
  normalizePersonName,
} from '../../normalizers/text.js';
import { parsePeruDateTimeToIso } from '../../normalizers/date.js';
import { extractPlainTextFromEmail, type BankEmailParser } from './types.js';

const IBK_DEBIT_PATTERNS = [
  /\brealizaste\s+una\s+transferencia\b/i,
  /\bconsumo\s+aprobado\b/i,
  /\bpago\s+realizado\b/i,
  /\bretiro\s+realizado\b/i,
];

const IBK_CREDIT_PATTERNS = [
  /\brecibiste\s+una\s+transferencia\b/i,
  /\babono\s+en\s+tu\s+cuenta\b/i,
  /\btransferencia\s+interbancaria\s+recibida\b/i,
  /\bconstancia\s+de\s+transferencia\s+recibida\b/i,
];

export class InterbankPeruEmailParser implements BankEmailParser {
  public readonly id = 'interbank-pe';
  public readonly version = 'interbank_v1';
  public readonly entityCode = 'INTERBANK' as const;

  public canParse(envelope: InboundEmailEnvelope, authVerdict: EmailAuthVerdict): boolean {
    if (authVerdict.matchedEntityCode !== 'INTERBANK') return false;
    return !/\b(?:recibiste\s+un\s+plin|enviaste\s+un\s+plin|plineaste)\b/i.test(
      `${envelope.subject} ${envelope.textBody}`,
    );
  }

  public parse(envelope: InboundEmailEnvelope, tenantId: string): ParsedBankMovement | null {
    const body = extractPlainTextFromEmail(envelope);
    const fullText = `${envelope.subject}\n${body}`;

    const isDebit = IBK_DEBIT_PATTERNS.some((re) => re.test(fullText));
    const isCredit = IBK_CREDIT_PATTERNS.some((re) => re.test(fullText));
    if (!isDebit && !isCredit) return null;

    const amountMatch = fullText.match(/(?:monto\s*:?\s*)?(S\/\.?|PEN|US\$|USD)\s*(\d[\d,.]*)/i);
    const money = parseNormalizedMoney(amountMatch ? `${amountMatch[1]} ${amountMatch[2]}` : null);
    if (!money || money.amountCents <= 0) return null;

    const currency: CurrencyCode = normalizeCurrency(amountMatch?.[1], 'PEN') ?? 'PEN';

    const opMatch = fullText.match(
      /(?:c[oó]digo\s+de\s+operaci[oó]n|n[°º.]?\s*de\s*operaci[oó]n|operaci[oó]n)\s*[:#-]?\s*([A-Z0-9-]{4,24})/i,
    );
    const senderMatch = fullText.match(
      /(?:enviado\s+por|ordenante|emisor|remitente|de)\s*:\s*([A-ZÁÉÍÓÚÑa-záéíóúñ.\s]{3,70}?)(?:\n|$)/i,
    );
    const accountMatch = fullText.match(/(?:cuenta\s+destino|cuenta)\s*[:#]?\s*([*\d-]{4,24})/i);
    const dateMatch = fullText.match(
      /(?:fecha(?:\s+y\s+hora)?\s*:?\s*)(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}(?:\s*(?:-|a\s+las|,)?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:a\.?\s*m\.?|p\.?\s*m\.?)?)?|\d{1,2}\s+(?:de\s+)?[a-záéíóú]{3,10}\.?\s*(?:de\s+)?\d{4}(?:\s*(?:-|,|a\s+las)?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:a\.?\s*m\.?|p\.?\s*m\.?)?)?)/i,
    );

    const occurredAtIso = parsePeruDateTimeToIso(dateMatch?.[1]) ?? envelope.receivedAtIso;
    const operationCodeNorm = normalizeOperationCode(opMatch?.[1]);
    const senderRaw = senderMatch?.[1]?.trim() || null;
    const senderNameNorm = normalizePersonName(senderRaw);
    const accountMask = normalizeAccountMask(accountMatch?.[1]);

    const dedupFingerprint = computeMovementDedupFingerprint({
      tenantId,
      entityCode: 'INTERBANK',
      operationCodeNorm,
      securityCode: null,
      amountCents: money.amountCents,
      currency,
      occurredAtIso,
      senderNameNorm,
    });

    return {
      tenantId,
      sourceType: 'EMAIL',
      entityCode: 'INTERBANK',
      direction: isDebit && !isCredit ? 'DEBIT' : 'CREDIT',
      amount: money.amount,
      amountCents: money.amountCents,
      currency,
      occurredAtIso,
      operationCodeNorm,
      securityCode: null,
      senderNameRaw: senderRaw,
      senderNameNorm,
      accountMask,
      dedupFingerprint,
      parserVersion: this.version,
      rawMetadata: { subject: envelope.subject },
    };
  }
}
