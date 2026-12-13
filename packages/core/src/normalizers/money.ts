import type { CurrencyCode } from '../schemas/domain.js';

export interface NormalizedMoney {
  amount: string; // Decimal exacto con 2 decimales, ej. "1250.50"
  amountCents: number; // Entero exacto, ej. 125050
  isNegative: boolean;
  detectedCurrency: CurrencyCode | null;
}

/**
 * Detecta código ISO 4217 desde prefijos/símbolos comunes en bancos de Perú y LATAM.
 */
export function normalizeCurrency(raw: string | null | undefined, fallback: CurrencyCode | null = null): CurrencyCode | null {
  if (!raw) return fallback;
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, '');

  if (
    cleaned.includes('PEN') ||
    cleaned.includes('SOLES') ||
    cleaned.includes('SOL') ||
    cleaned.startsWith('S/') ||
    cleaned.includes('S/.') ||
    cleaned.includes('S/')
  ) {
    return 'PEN';
  }
  if (cleaned.includes('USD') || cleaned.includes('US$') || cleaned.includes('DOLARES') || cleaned.includes('DÓLARES') || cleaned === '$') {
    return 'USD';
  }
  if (cleaned.includes('MXN')) return 'MXN';
  if (cleaned.includes('COP')) return 'COP';
  if (cleaned.includes('CLP')) return 'CLP';
  if (cleaned.includes('ARS')) return 'ARS';

  return fallback;
}

/**
 * Normaliza montos textuales de comprobantes y bancos peruanos sin errores de punto flotante.
 * Soporta formatos:
 * - "S/ 1,250.50" -> "1250.50" (125050 cents)
 * - "S/. 45.00"   -> "45.00"
 * - "1.250,50"    -> "1250.50"
 * - "1250,50"     -> "1250.50"
 * - "1,250"       -> "1250.00"
 * - "-50.00"      -> isNegative: true, amount: "50.00"
 * - "(50.00)"     -> isNegative: true, amount: "50.00"
 */
export function parseNormalizedMoney(raw: string | number | null | undefined): NormalizedMoney | null {
  if (raw === null || raw === undefined) return null;

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    const isNegative = raw < 0;
    const cents = Math.round(Math.abs(raw) * 100);
    return {
      amount: formatCentsToDecimal(cents),
      amountCents: cents,
      isNegative,
      detectedCurrency: null,
    };
  }

  const trimmed = raw.trim();
  if (!trimmed) return null;

  const detectedCurrency = normalizeCurrency(trimmed, null);
  const isNegative =
    trimmed.startsWith('-') ||
    trimmed.includes(' -') ||
    (trimmed.startsWith('(') && trimmed.endsWith(')'));

  // Extraer secuencia numérica con separadores . o ,
  const numericMatch = trimmed.match(/\d[\d.,\s]*\d|\d/);
  if (!numericMatch) return null;

  let numStr = numericMatch[0].replace(/\s+/g, '');

  const lastDot = numStr.lastIndexOf('.');
  const lastComma = numStr.lastIndexOf(',');

  if (lastDot !== -1 && lastComma !== -1) {
    // Ambos separadores presentes: el último es el separador decimal
    if (lastComma > lastDot) {
      // Formato europeo/latam: 1.250,50
      numStr = numStr.replace(/\./g, '').replace(',', '.');
    } else {
      // Formato peruano/US: 1,250.50
      numStr = numStr.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    const decimalsLen = numStr.length - lastComma - 1;
    const commaCount = (numStr.match(/,/g) ?? []).length;
    if (commaCount === 1 && (decimalsLen === 1 || decimalsLen === 2)) {
      // Coma decimal: 45,50 o 45,5
      numStr = numStr.replace(',', '.');
    } else {
      // Separador de miles: 1,250 o 1,250,000
      numStr = numStr.replace(/,/g, '');
    }
  } else if (lastDot !== -1) {
    const decimalsLen = numStr.length - lastDot - 1;
    const dotCount = (numStr.match(/\./g) ?? []).length;
    if (dotCount > 1) {
      // Múltiples puntos -> separador de miles: 1.250.000
      numStr = numStr.replace(/\./g, '');
    } else if (decimalsLen === 3 && numStr.length > 4) {
      // Ej. "1.250" -> miles (en montos bancarios nunca hay 3 decimales)
      numStr = numStr.replace('.', '');
    }
  }

  if (!/^\d+(\.\d+)?$/.test(numStr)) return null;

  const [wholePart = '0', fracPart = ''] = numStr.split('.');
  if (fracPart.length > 2 && Number(fracPart.slice(2)) !== 0) {
    // Redondeo exacto a 2 decimales si existiera ruido de 3er dígito
    const parsed = Number(numStr);
    if (!Number.isFinite(parsed)) return null;
    const cents = Math.round(parsed * 100);
    return {
      amount: formatCentsToDecimal(cents),
      amountCents: cents,
      isNegative,
      detectedCurrency,
    };
  }

  const wholeNum = Number.parseInt(wholePart, 10);
  if (!Number.isSafeInteger(wholeNum)) return null;
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const cents = wholeNum * 100 + Number.parseInt(paddedFrac, 10);

  return {
    amount: formatCentsToDecimal(cents),
    amountCents: cents,
    isNegative,
    detectedCurrency,
  };
}

export function formatCentsToDecimal(cents: number): string {
  const abs = Math.abs(Math.trunc(cents));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}
