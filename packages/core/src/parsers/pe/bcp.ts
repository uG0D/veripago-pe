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

const BCP_DEBIT_PATTERNS = [
  /\bcargo\s+en\s+cuenta\b/i,
  /\btransferencia\s+realizada\b/i,
  /\brealizaste\s+una\s+transferencia\b/i,
  /\bpago\s+de\s+servicio\b/i,
  /\bconsumo\s+con\s+tarjeta\b/i,
  /\bretiro\s+en\s+cajero\b/i,
];

const BCP_CREDIT_PATTERNS = [
  /\babono\s+en\s+(?:tu\s+)?cuenta\b/i,
  /\btransferencia\s+recibida\b/i,
  /\brecibiste\s+una\s+transferencia\b/i,
  /\bconstancia\s+de\s+abono\b/i,
  /\bdep[oó]sito\s+recibido\b/i,
];

export class BcpPeruEmailParser implements BankEmailParser {
  public readonly id = 'bcp-pe';
  public readonly version = 'bcp_v1';
  public readonly entityCode = 'BCP' as const;

  public canParse(envelope: InboundEmailEnvelope, authVerdict: EmailAuthVerdict): boolean {
    if (authVerdict.matchedEntityCode !== 'BCP') return false;
    // Evitar robar notificaciones de Yape enviadas desde dominio BCP
    return !/\b(?:yapeaste|te\s+yape[oó]|recibiste\s+un\s+yape)\b/i.test(
      `${envelope.subject} ${envelope.textBody}`,
    );
  }

  public parse(envelope: InboundEmailEnvelope, tenantId: string): ParsedBankMovement | null {
    const body = extractPlainTextFromEmail(envelope);
    const fullText = `${envelope.subject}\n${body}`;

    const isDebit = BCP_DEBIT_PATTERNS.some((re) => re.test(fullText));
    const isCredit = BCP_CREDIT_PATTERNS.some((re) => re.test(fullText));
    if (!isDebit && !isCredit) return null;

    const amountMatch = fullText.match(/(?:monto(?:\s+abonado|\s+transferido)?\s*:?\s*)?(S\/\.?|PEN|US\$|USD)\s*(\d[\d,.]*)/i);
    const money = parseNormalizedMoney(amountMatch ? `${amountMatch[1]} ${amountMatch[2]}` : null);
    if (!money || money.amountCents <= 0) return null;

    const currency: CurrencyCode = normalizeCurrency(amountMatch?.[1], 'PEN') ?? 'PEN';

    const opMatch = fullText.match(
      /(?:n[°º.]?\s*de\s*operaci[oó]n|n[uú]mero\s+de\s+operaci[oó]n|operaci[oó]n)\s*[:#-]?\s*([A-Z0-9-]{4,24})/i,
    );
    const senderMatch = fullText.match(
      /(?:ordenante|titular\s+origen|enviado\s+por|remitente|de)\s*:\s*([A-ZÁÉÍÓÚÑa-záéíóúñ.\s]{3,70}?)(?:\n|$)/i,
    );
    const accountMatch = fullText.match(
      /(?:cuenta\s+destino|cuenta\s+abonada|cuenta)\s*[:#]?\s*([*\d-]{4,24})/i,
    );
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
      entityCode: 'BCP',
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
      entityCode: 'BCP',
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
