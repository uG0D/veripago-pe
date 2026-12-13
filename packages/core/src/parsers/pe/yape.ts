import type { EmailAuthVerdict, InboundEmailEnvelope, ParsedBankMovement } from '../../schemas/domain.js';
import { parseNormalizedMoney } from '../../normalizers/money.js';
import {
  computeMovementDedupFingerprint,
  normalizeOperationCode,
  normalizePersonName,
  normalizeSecurityCode,
} from '../../normalizers/text.js';
import { parsePeruDateTimeToIso } from '../../normalizers/date.js';
import { extractPlainTextFromEmail, type BankEmailParser } from './types.js';

const YAPE_DEBIT_PATTERNS = [
  /\byapeaste\b/i,
  /\benviaste\s+un\s+yape\b/i,
  /\bpagaste\s+con\s+yape\b/i,
  /\brealizado\s+un\s+yape\b/i,
  /\bcompra\s+con\s+yape\b/i,
];

const YAPE_CREDIT_PATTERNS = [
  /\bte\s+yape[oó]\b/i,
  /\bte\s+yapearon\b/i,
  /\brecibiste\s+un\s+yape\b/i,
  /\babono\s+yape\b/i,
  /\byape\s+recibido\b/i,
];

export class YapePeruEmailParser implements BankEmailParser {
  public readonly id = 'yape-pe';
  public readonly version = 'yape_v1';
  public readonly entityCode = 'YAPE' as const;

  public canParse(envelope: InboundEmailEnvelope, authVerdict: EmailAuthVerdict): boolean {
    if (authVerdict.matchedEntityCode === 'YAPE') return true;
    const text = `${envelope.subject} ${envelope.textBody}`.toLowerCase();
    return authVerdict.matchedEntityCode === 'BCP' && text.includes('yape');
  }

  public parse(envelope: InboundEmailEnvelope, tenantId: string): ParsedBankMovement | null {
    const body = extractPlainTextFromEmail(envelope);
    const fullText = `${envelope.subject}\n${body}`;

    const isDebit = YAPE_DEBIT_PATTERNS.some((re) => re.test(fullText));
    const isCredit = YAPE_CREDIT_PATTERNS.some((re) => re.test(fullText));
    if (!isDebit && !isCredit) return null;

    // Monto: "S/ 45.00" o "S/. 120.50"
    const amountMatch = fullText.match(/(?:S\/\.?\s*|PEN\s*)(\d[\d,.]*)/i);
    const money = parseNormalizedMoney(amountMatch?.[0]);
    if (!money || money.amountCents <= 0) return null;

    // Emisor: "te yapeó" -> "<Nombre> te yapeó" o "de <Nombre> por S/"
    let senderRaw: string | null = null;
    const senderPattern1 = fullText.match(
      /(?:de\s+parte\s+de|recibiste\s+un\s+yape\s+de|yape\s+de|emisor|remitente)\s*:?\s*([A-ZÁÉÍÓÚÑa-záéíóúñ.\s]{3,60}?)(?:\s+por\s+S\/|\s+el\s+\d|\n|$)/i,
    );
    const senderPattern2 = fullText.match(
      /([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑa-záéíóúñ.\s]{2,55}?)\s+te\s+yape[oó]/i,
    );
    senderRaw = (senderPattern1?.[1] ?? senderPattern2?.[1] ?? '').trim() || null;

    const opMatch = fullText.match(
      /(?:n[°º.]?\s*de\s*operaci[oó]n|operaci[oó]n|c[oó]digo\s+de\s+operaci[oó]n)\s*[:#-]?\s*([A-Z0-9-]{4,24})/i,
    );
    const secMatch = fullText.match(/(?:c[oó]digo\s+de\s+seguridad|cod\.?\s*seguridad)\s*[:#-]?\s*(\d{3,6})/i);
    const dateMatch = fullText.match(
      /(?:fecha(?:\s+y\s+hora)?\s*:?\s*)?(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}(?:\s*(?:-|a\s+las|,)?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:a\.?\s*m\.?|p\.?\s*m\.?)?)?|\d{1,2}\s+(?:de\s+)?[a-záéíóú]{3,10}\.?\s*(?:de\s+)?\d{4}(?:\s*(?:-|,|a\s+las)?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:a\.?\s*m\.?|p\.?\s*m\.?)?)?)/i,
    );

    const occurredAtIso = parsePeruDateTimeToIso(dateMatch?.[1]) ?? envelope.receivedAtIso;
    const operationCodeNorm = normalizeOperationCode(opMatch?.[1]);
    const securityCode = normalizeSecurityCode(secMatch?.[1]);
    const senderNameNorm = normalizePersonName(senderRaw);

    const dedupFingerprint = computeMovementDedupFingerprint({
      tenantId,
      entityCode: 'YAPE',
      operationCodeNorm,
      securityCode,
      amountCents: money.amountCents,
      currency: 'PEN',
      occurredAtIso,
      senderNameNorm,
    });

    return {
      tenantId,
      sourceType: 'EMAIL',
      entityCode: 'YAPE',
      direction: isDebit && !isCredit ? 'DEBIT' : 'CREDIT',
      amount: money.amount,
      amountCents: money.amountCents,
      currency: 'PEN',
      occurredAtIso,
      operationCodeNorm,
      securityCode,
      senderNameRaw: senderRaw,
      senderNameNorm,
      accountMask: null,
      dedupFingerprint,
      parserVersion: this.version,
      rawMetadata: { subject: envelope.subject },
    };
  }
}
