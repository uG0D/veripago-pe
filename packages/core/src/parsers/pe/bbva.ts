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

const BBVA_DEBIT_PATTERNS = [
  /\btransferencia\s+enviada\b/i,
  /\brealizaste\s+un\s+pago\b/i,
  /\bcompra\s+con\s+tu\s+tarjeta\b/i,
  /\bcargo\s+realizado\b/i,
];

const BBVA_CREDIT_PATTERNS = [
  /\bhas\s+recibido\s+una\s+transferencia\b/i,
  /\babono\s+en\s+(?:tu\s+)?cuenta\b/i,
  /\btransferencia\s+recibida\b/i,
  /\baviso\s+de\s+abono\b/i,
];

export class BbvaPeruEmailParser implements BankEmailParser {
  public readonly id = 'bbva-pe';
  public readonly version = 'bbva_v1';
  public readonly entityCode = 'BBVA' as const;

  public canParse(envelope: InboundEmailEnvelope, authVerdict: EmailAuthVerdict): boolean {
    if (authVerdict.matchedEntityCode !== 'BBVA') return false;
    return !/\b(?:recibiste\s+un\s+plin|enviaste\s+un\s+plin|plineaste)\b/i.test(
      `${envelope.subject} ${envelope.textBody}`,
    );
  }

  public parse(envelope: InboundEmailEnvelope, tenantId: string): ParsedBankMovement | null {
    const body = extractPlainTextFromEmail(envelope);
    const fullText = `${envelope.subject}\n${body}`;

    const isDebit = BBVA_DEBIT_PATTERNS.some((re) => re.test(fullText));
    const isCredit = BBVA_CREDIT_PATTERNS.some((re) => re.test(fullText));
    if (!isDebit && !isCredit) return null;

    const amountMatch = fullText.match(/(?:importe|monto)\s*:?\s*(S\/\.?|PEN|US\$|USD)\s*(\d[\d,.]*)/i)
      ?? fullText.match(/(S\/\.?|PEN|US\$|USD)\s*(\d[\d,.]*)/i);
    const money = parseNormalizedMoney(amountMatch ? `${amountMatch[1]} ${amountMatch[2]}` : null);
    if (!money || money.amountCents <= 0) return null;

    const currency: CurrencyCode = normalizeCurrency(amountMatch?.[1], 'PEN') ?? 'PEN';

    const opMatch = fullText.match(
      /(?:n[°º.]?\s*de\s*operaci[oó]n|referencia|operaci[oó]n)\s*[:#-]?\s*([A-Z0-9-]{4,24})/i,
    );
    const senderMatch = fullText.match(
      /(?:ordenante|enviado\s+por|remitente|titular\s+origen)\s*:\s*([A-ZÁÉÍÓÚÑa-záéíóúñ.\s]{3,70}?)(?:\n|$)/i,
    );
    const accountMatch = fullText.match(/(?:cuenta\s+destino|cuenta\s+de\s+abono|cuenta)\s*[:#]?\s*([*\d-]{4,24})/i);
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
      entityCode: 'BBVA',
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
      entityCode: 'BBVA',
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
