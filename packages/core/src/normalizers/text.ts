import { createHash } from 'node:crypto';
import type { CurrencyCode, EntityCode } from '../schemas/domain.js';

/**
 * Normaliza nombres de titulares, emisores y destinatarios:
 * elimina tildes/diacríticos, caracteres no alfanuméricos, colapsa espacios y pasa a MAYÚSCULAS.
 */
export function normalizePersonName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Normaliza códigos de operación bancaria (RF-206):
 * elimina prefijos frecuentes ("OP-", "NRO", "N°", "#"), espacios y guiones, manteniendo alfanuméricos en MAYÚSCULA.
 * Conserva ceros a la izquierda por defecto salvo opción explícita.
 */
export function normalizeOperationCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();

  // Remover prefijos descriptivos comunes en comprobantes peruanos
  cleaned = cleaned.replace(/^(?:NRO\.?|N[°º]\.?|NUM\.?|OP\.?|OPERACION|CODIGO|COD\.?|REF\.?|#)\s*[-:]?\s*/i, '');
  cleaned = cleaned.replace(/[^A-Z0-9]/g, '');

  return cleaned.length >= 3 ? cleaned : null;
}

/**
 * Normaliza código de seguridad Yape (usualmente 3 dígitos, ej. "482").
 */
export function normalizeSecurityCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 3 && digits.length <= 6 ? digits : null;
}

/**
 * Extrae los últimos 4 dígitos visibles de una cuenta o número de teléfono.
 */
export function normalizeAccountMask(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 4) return null;
  return digits.slice(-4);
}

/**
 * Mapea nombres libres de bancos/billeteras peruanas al enum canónico EntityCode.
 */
export function normalizeEntityCode(raw: string | null | undefined): EntityCode | null {
  if (!raw) return null;
  const s = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();

  if (!s) return null;
  if (s.includes('YAPE')) return 'YAPE';
  if (s.includes('PLIN')) return 'PLIN';
  if (s.includes('BCP') || s.includes('BANCO DE CREDITO')) return 'BCP';
  if (s.includes('INTERBANK') || s.includes('IBK')) return 'INTERBANK';
  if (s.includes('BBVA') || s.includes('CONTINENTAL')) return 'BBVA';
  if (s.includes('SCOTIABANK') || s.includes('SCOTIA')) return 'SCOTIABANK';
  return 'OTRO';
}

/**
 * Similitud Jaro-Winkler entre dos cadenas ya normalizadas (0.0 a 1.0).
 */
export function jaroWinklerSimilarity(a: string, b: string): number {
  if (a === b) return 1.0;
  if (a.length === 0 || b.length === 0) return 0.0;

  const matchDistance = Math.max(Math.floor(Math.max(a.length, b.length) / 2) - 1, 0);
  const aMatches = new Array<boolean>(a.length).fill(false);
  const bMatches = new Array<boolean>(b.length).fill(false);

  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const start = Math.max(0, i - matchDistance);
    const end = Math.min(i + matchDistance + 1, b.length);
    for (let j = start; j < end; j++) {
      if (bMatches[j] || a[i] !== b[j]) continue;
      aMatches[i] = true;
      bMatches[j] = true;
      matches++;
      break;
    }
  }

  if (matches === 0) return 0.0;

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aMatches[i]) continue;
    while (!bMatches[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }

  const jaro =
    (matches / a.length + matches / b.length + (matches - transpositions / 2) / matches) / 3;

  let prefix = 0;
  const maxPrefix = Math.min(4, a.length, b.length);
  for (let i = 0; i < maxPrefix; i++) {
    if (a[i] === b[i]) prefix++;
    else break;
  }

  return jaro + prefix * 0.1 * (1 - jaro);
}

/**
 * Similitud robusta para nombres de personas/empresas en Perú (RN-08 Nivel B >= 0.85).
 * Combina Jaro-Winkler y cobertura de tokens (maneja nombres abreviados en Yape/Plin como
 * "CARLOS A. RUIZ P." vs "CARLOS ALBERTO RUIZ PEREZ").
 */
export function computeNameSimilarity(rawA: string | null | undefined, rawB: string | null | undefined): number {
  const a = normalizePersonName(rawA);
  const b = normalizePersonName(rawB);
  if (!a || !b) return 0;
  if (a === b) return 1;

  const jw = jaroWinklerSimilarity(a, b);

  const tokensA = a.split(' ').filter((t) => t.length > 0);
  const tokensB = b.split(' ').filter((t) => t.length > 0);
  const [shorter, longer] = tokensA.length <= tokensB.length ? [tokensA, tokensB] : [tokensB, tokensA];

  let matchedTokens = 0;
  const used = new Set<number>();
  for (const t of shorter) {
    let bestIdx = -1;
    let bestScore = 0;
    for (let idx = 0; idx < longer.length; idx++) {
      if (used.has(idx)) continue;
      const candidate = longer[idx]!;
      let score = 0;
      if (t === candidate) {
        score = 1;
      } else if (t.length === 1 && candidate.startsWith(t)) {
        // Inicial de segundo nombre/apellido (ej. "A" -> "ALBERTO")
        score = 0.92;
      } else if (candidate.length === 1 && t.startsWith(candidate)) {
        score = 0.92;
      } else {
        score = jaroWinklerSimilarity(t, candidate);
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }
    if (bestIdx !== -1 && bestScore >= 0.85) {
      used.add(bestIdx);
      matchedTokens += bestScore;
    }
  }

  const tokenCoverage = shorter.length > 0 ? matchedTokens / shorter.length : 0;
  // Si el nombre corto tiene >= 2 tokens y todos coinciden con iniciales/tokens exactos del largo
  if (shorter.length >= 2 && tokenCoverage >= 0.9) {
    return Math.max(jw, Number(tokenCoverage.toFixed(4)));
  }

  // Si no coincide ningún token de nombre/apellido, penalizar Jaro-Winkler global para evitar falsos matches Nivel B
  if (tokenCoverage === 0 && tokensA.length >= 2 && tokensB.length >= 2) {
    return Number((jw * 0.5).toFixed(4));
  }

  return Number(Math.max(jw * 0.6 + tokenCoverage * 0.4, tokenCoverage * 0.9).toFixed(4));
}

export interface MovementFingerprintInput {
  tenantId: string;
  entityCode: EntityCode;
  operationCodeNorm: string | null;
  securityCode: string | null;
  amountCents: number;
  currency: CurrencyCode;
  occurredAtIso: string;
  senderNameNorm: string | null;
}

/**
 * Calcula huella determinista SHA-256 para deduplicación idempotente de movimientos reales
 * entre correo bancario y extractos CSV/XLSX (RF-305 / ENT-02 Sección 3.3).
 */
export function computeMovementDedupFingerprint(input: MovementFingerprintInput): string {
  // Fecha local en Perú (UTC-5 fijo, sin DST)
  const dateObj = new Date(input.occurredAtIso);
  const limaMs = dateObj.getTime() - 5 * 60 * 60 * 1000;
  const limaDate = new Date(limaMs);
  const localDay = limaDate.toISOString().slice(0, 10);

  let canonical: string;
  if (input.operationCodeNorm) {
    canonical = [
      'OP',
      input.tenantId,
      input.entityCode,
      input.operationCodeNorm,
      String(input.amountCents),
      input.currency,
      localDay,
    ].join('|');
  } else {
    // Sin código único (ej. notificación resumida de Yape): minuto UTC + emisor + código seguridad
    const utcMinute = dateObj.toISOString().slice(0, 16);
    canonical = [
      'NOOP',
      input.tenantId,
      input.entityCode,
      String(input.amountCents),
      input.currency,
      utcMinute,
      input.senderNameNorm ?? '',
      input.securityCode ?? '',
    ].join('|');
  }

  return createHash('sha256').update(canonical).digest('hex');
}
