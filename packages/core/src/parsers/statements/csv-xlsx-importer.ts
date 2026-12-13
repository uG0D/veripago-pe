import { parse as parseCsvSync } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import type { CurrencyCode, EntityCode, ParsedBankMovement } from '../../schemas/domain.js';
import { computeSha256 } from '../../hashing/fingerprint.js';
import { normalizeCurrency, parseNormalizedMoney } from '../../normalizers/money.js';
import {
  computeMovementDedupFingerprint,
  normalizeOperationCode,
  normalizePersonName,
  normalizeSecurityCode,
} from '../../normalizers/text.js';
import { parsePeruDateTimeToIso } from '../../normalizers/date.js';

export const MAX_STATEMENT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB (RF-306)
export const MAX_STATEMENT_ROWS = 5_000; // 5,000 filas (RF-306)

export type BankStatementPreset = 'BCP' | 'INTERBANK' | 'BBVA' | 'YAPE_PLIN' | 'CUSTOM';

export interface StatementColumnMapping {
  dateColumn: string;
  amountColumn?: string; // Columna única firmada (+ abono / - cargo)
  creditColumn?: string; // Columna exclusiva de abonos (frecuente en BCP/BBVA)
  debitColumn?: string; // Columna exclusiva de cargos
  operationCodeColumn?: string;
  descriptionOrSenderColumn?: string;
  currencyColumn?: string;
  securityCodeColumn?: string;
}

const PRESET_ALIASES: Record<Exclude<BankStatementPreset, 'CUSTOM'>, {
  entityCode: EntityCode;
  dateHeaders: string[];
  amountHeaders: string[];
  creditHeaders: string[];
  debitHeaders: string[];
  opCodeHeaders: string[];
  senderHeaders: string[];
  currencyHeaders: string[];
  securityCodeHeaders: string[];
}> = {
  BCP: {
    entityCode: 'BCP',
    dateHeaders: ['fecha', 'fecha operacion', 'fecha de operacion', 'fecha proc', 'fecha y hora'],
    amountHeaders: ['monto', 'importe'],
    creditHeaders: ['abono', 'abonos', 'credito', 'haber', 'deposito'],
    debitHeaders: ['cargo', 'cargos', 'debito', 'debe', 'retiro'],
    opCodeHeaders: ['operacion', 'numero de operacion', 'nro operacion', 'n° operacion', 'num op'],
    senderHeaders: ['descripcion', 'descripcion operacion', 'remitente', 'ordenante', 'detalle'],
    currencyHeaders: ['moneda'],
    securityCodeHeaders: ['codigo seguridad'],
  },
  INTERBANK: {
    entityCode: 'INTERBANK',
    dateHeaders: ['fecha', 'fecha de proceso', 'fecha operacion', 'fecha y hora'],
    amountHeaders: ['monto', 'importe'],
    creditHeaders: ['abono', 'ingreso', 'credito'],
    debitHeaders: ['cargo', 'egreso', 'debito'],
    opCodeHeaders: ['nro. operacion', 'numero de operacion', 'codigo operacion', 'operacion'],
    senderHeaders: ['descripcion', 'detalle', 'emisor', 'origen'],
    currencyHeaders: ['moneda'],
    securityCodeHeaders: [],
  },
  BBVA: {
    entityCode: 'BBVA',
    dateHeaders: ['fecha', 'f. operacion', 'fecha operacion', 'fecha valor'],
    amountHeaders: ['importe', 'monto'],
    creditHeaders: ['abono', 'haber', 'credito'],
    debitHeaders: ['cargo', 'debe', 'debito'],
    opCodeHeaders: ['n° operacion', 'nro operacion', 'referencia', 'operacion', 'codigo'],
    senderHeaders: ['concepto', 'descripcion', 'ordenante', 'emisor'],
    currencyHeaders: ['moneda', 'divisa'],
    securityCodeHeaders: [],
  },
  YAPE_PLIN: {
    entityCode: 'YAPE',
    dateHeaders: ['fecha', 'fecha y hora', 'fecha operacion'],
    amountHeaders: ['monto', 'importe'],
    creditHeaders: ['abono', 'recibido'],
    debitHeaders: ['enviado', 'cargo'],
    opCodeHeaders: ['operacion', 'nro operacion', 'codigo operacion', 'id transaccion'],
    senderHeaders: ['origen', 'emisor', 'contacto', 'cliente', 'descripcion'],
    currencyHeaders: ['moneda'],
    securityCodeHeaders: ['codigo de seguridad', 'codigo seguridad', 'cod seguridad'],
  },
};

export interface StatementRowError {
  rowNumber: number;
  reason: string;
}

export interface StatementImportPreviewResult {
  fileSha256: string;
  fileFormat: 'CSV' | 'XLSX';
  detectedHeaders: string[];
  resolvedMapping: StatementColumnMapping;
  totalRows: number;
  validCredits: ParsedBankMovement[];
  ignoredDebits: number;
  skippedDuplicates: number;
  errors: StatementRowError[];
}

export interface ParseStatementOptions {
  tenantId: string;
  fileName: string;
  fileBuffer: Buffer;
  preset: BankStatementPreset;
  entityCodeOverride?: EntityCode;
  defaultCurrency?: CurrencyCode;
  customMapping?: StatementColumnMapping;
  existingFingerprints?: ReadonlySet<string>;
}

function normalizeHeaderName(h: string): string {
  return h
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\w\s°/.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findMatchingHeader(headers: string[], aliases: string[]): string | undefined {
  const normMap = new Map(headers.map((h) => [normalizeHeaderName(h), h]));
  for (const alias of aliases) {
    const exact = normMap.get(normalizeHeaderName(alias));
    if (exact) return exact;
  }
  for (const alias of aliases) {
    const normAlias = normalizeHeaderName(alias);
    for (const [normH, origH] of normMap.entries()) {
      if (normH.includes(normAlias)) return origH;
    }
  }
  return undefined;
}

function detectCsvDelimiter(sample: string): string {
  const firstLine = sample.split(/\r?\n/)[0] ?? '';
  const semicolons = (firstLine.match(/;/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  if (tabs > commas && tabs > semicolons) return '\t';
  return semicolons > commas ? ';' : ',';
}

async function readRowsFromBuffer(
  fileName: string,
  buffer: Buffer,
): Promise<{ fileFormat: 'CSV' | 'XLSX'; headers: string[]; rows: Array<Record<string, string>> }> {
  const isZipXlsx =
    fileName.toLowerCase().endsWith('.xlsx') ||
    (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04);

  if (isZipXlsx) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0];
    if (!sheet) {
      throw new Error('El archivo XLSX no contiene hojas de cálculo.');
    }

    const headers: string[] = [];
    const rows: Array<Record<string, string>> = [];

    sheet.eachRow((row, rowNumber) => {
      const values = row.values as Array<unknown>;
      // ExcelJS row.values es 1-indexado (índice 0 es undefined)
      const cells = values.slice(1).map((cell) => {
        if (cell === null || cell === undefined) return '';
        if (cell instanceof Date) return cell.toISOString();
        if (typeof cell === 'object' && 'result' in cell) {
          return String((cell as { result: unknown }).result ?? '');
        }
        if (typeof cell === 'object' && 'text' in cell) {
          return String((cell as { text: unknown }).text ?? '');
        }
        return String(cell);
      });

      if (rowNumber === 1) {
        headers.push(...cells.map((c) => c.trim()));
      } else {
        const record: Record<string, string> = {};
        let hasAnyValue = false;
        headers.forEach((header, idx) => {
          const val = (cells[idx] ?? '').trim();
          if (val) hasAnyValue = true;
          if (header) record[header] = val;
        });
        if (hasAnyValue) rows.push(record);
      }
    });

    return { fileFormat: 'XLSX', headers: headers.filter(Boolean), rows };
  }

  // CSV con soporte UTF-8 BOM y autodetección de delimitador (, o ;)
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  const delimiter = detectCsvDelimiter(text);
  const rawRecords = parseCsvSync(text, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    delimiter,
    relax_column_count: true,
  }) as Array<Record<string, string>>;

  const headers = rawRecords[0] ? Object.keys(rawRecords[0]) : [];
  return { fileFormat: 'CSV', headers, rows: rawRecords };
}

/**
 * Parsea y valida un extracto bancario CSV o XLSX devolviendo una vista previa completa
 * con clasificación de abonos, exclusión de débitos, deduplicación por huella (Email + CSV)
 * y errores detallados por fila (RF-305 / RF-306).
 */
export async function previewBankStatementImport(
  options: ParseStatementOptions,
): Promise<StatementImportPreviewResult> {
  if (options.fileBuffer.length === 0) {
    throw new Error('El archivo de extracto bancario está vacío.');
  }
  if (options.fileBuffer.length > MAX_STATEMENT_FILE_BYTES) {
    throw new Error(`El extracto excede el límite máximo de 5 MB (${options.fileBuffer.length} bytes).`);
  }

  const fileSha256 = computeSha256(options.fileBuffer);
  const { fileFormat, headers, rows } = await readRowsFromBuffer(options.fileName, options.fileBuffer);

  if (rows.length > MAX_STATEMENT_ROWS) {
    throw new Error(`El extracto supera el límite de ${MAX_STATEMENT_ROWS} filas (${rows.length}).`);
  }

  let resolvedMapping: StatementColumnMapping;
  let entityCode: EntityCode;

  if (options.preset === 'CUSTOM') {
    if (!options.customMapping) {
      throw new Error('customMapping es obligatorio cuando preset = CUSTOM.');
    }
    resolvedMapping = options.customMapping;
    entityCode = options.entityCodeOverride ?? 'OTRO';
  } else {
    const presetDef = PRESET_ALIASES[options.preset];
    entityCode = options.entityCodeOverride ?? presetDef.entityCode;
    resolvedMapping = {
      dateColumn:
        options.customMapping?.dateColumn ??
        findMatchingHeader(headers, presetDef.dateHeaders) ??
        '',
      amountColumn:
        options.customMapping?.amountColumn ??
        findMatchingHeader(headers, presetDef.amountHeaders),
      creditColumn:
        options.customMapping?.creditColumn ??
        findMatchingHeader(headers, presetDef.creditHeaders),
      debitColumn:
        options.customMapping?.debitColumn ??
        findMatchingHeader(headers, presetDef.debitHeaders),
      operationCodeColumn:
        options.customMapping?.operationCodeColumn ??
        findMatchingHeader(headers, presetDef.opCodeHeaders),
      descriptionOrSenderColumn:
        options.customMapping?.descriptionOrSenderColumn ??
        findMatchingHeader(headers, presetDef.senderHeaders),
      currencyColumn:
        options.customMapping?.currencyColumn ??
        findMatchingHeader(headers, presetDef.currencyHeaders),
      securityCodeColumn:
        options.customMapping?.securityCodeColumn ??
        findMatchingHeader(headers, presetDef.securityCodeHeaders),
    };
  }

  if (!resolvedMapping.dateColumn || (!resolvedMapping.amountColumn && !resolvedMapping.creditColumn)) {
    throw new Error(
      `No se pudieron mapear las columnas obligatorias (fecha y monto/abono). Cabeceras detectadas: ${headers.join(', ')}`,
    );
  }

  const defaultCurrency: CurrencyCode = options.defaultCurrency ?? 'PEN';
  const seenFingerprints = new Set<string>(options.existingFingerprints ?? []);
  const validCredits: ParsedBankMovement[] = [];
  const errors: StatementRowError[] = [];
  let ignoredDebits = 0;
  let skippedDuplicates = 0;

  rows.forEach((row, index) => {
    const rowNumber = index + 2; // Fila 1 = cabecera
    const dateRaw = row[resolvedMapping.dateColumn]?.trim();
    const occurredAtIso = parsePeruDateTimeToIso(dateRaw);
    if (!occurredAtIso) {
      errors.push({ rowNumber, reason: `Fecha inválida o vacía: "${dateRaw ?? ''}"` });
      return;
    }

    // Determinar monto y dirección (soporta columnas separadas Abono/Cargo o columna única firmada)
    let creditMoney = null;
    if (resolvedMapping.creditColumn) {
      const creditRaw = row[resolvedMapping.creditColumn]?.trim();
      const debitRaw = resolvedMapping.debitColumn ? row[resolvedMapping.debitColumn]?.trim() : '';
      const parsedCredit = parseNormalizedMoney(creditRaw);
      const parsedDebit = parseNormalizedMoney(debitRaw);

      if (parsedCredit && !parsedCredit.isNegative && parsedCredit.amountCents > 0) {
        creditMoney = parsedCredit;
      } else if (parsedDebit && parsedDebit.amountCents > 0) {
        ignoredDebits++;
        return;
      } else {
        errors.push({ rowNumber, reason: 'La fila no tiene monto válido en Abono ni Cargo.' });
        return;
      }
    } else if (resolvedMapping.amountColumn) {
      const amountRaw = row[resolvedMapping.amountColumn]?.trim();
      const parsed = parseNormalizedMoney(amountRaw);
      if (!parsed || parsed.amountCents === 0) {
        errors.push({ rowNumber, reason: `Monto inválido: "${amountRaw ?? ''}"` });
        return;
      }
      if (parsed.isNegative) {
        ignoredDebits++;
        return;
      }
      creditMoney = parsed;
    }

    if (!creditMoney) {
      errors.push({ rowNumber, reason: 'No se pudo determinar monto de abono.' });
      return;
    }

    const currencyRaw = resolvedMapping.currencyColumn ? row[resolvedMapping.currencyColumn] : undefined;
    const currency: CurrencyCode =
      normalizeCurrency(currencyRaw, creditMoney.detectedCurrency ?? defaultCurrency) ?? defaultCurrency;

    const opRaw = resolvedMapping.operationCodeColumn ? row[resolvedMapping.operationCodeColumn] : undefined;
    const operationCodeNorm = normalizeOperationCode(opRaw);

    const secRaw = resolvedMapping.securityCodeColumn ? row[resolvedMapping.securityCodeColumn] : undefined;
    const securityCode = normalizeSecurityCode(secRaw);

    const senderRaw = resolvedMapping.descriptionOrSenderColumn
      ? row[resolvedMapping.descriptionOrSenderColumn]?.trim() || null
      : null;
    const senderNameNorm = normalizePersonName(senderRaw);

    // Detectar si una fila genérica Yape/Plin indica explícitamente Plin en la descripción
    let rowEntityCode = entityCode;
    if (options.preset === 'YAPE_PLIN' && senderNameNorm?.includes('PLIN') && !options.entityCodeOverride) {
      rowEntityCode = 'PLIN';
    }

    const dedupFingerprint = computeMovementDedupFingerprint({
      tenantId: options.tenantId,
      entityCode: rowEntityCode,
      operationCodeNorm,
      securityCode,
      amountCents: creditMoney.amountCents,
      currency,
      occurredAtIso,
      senderNameNorm,
    });

    if (seenFingerprints.has(dedupFingerprint)) {
      skippedDuplicates++;
      return;
    }
    seenFingerprints.add(dedupFingerprint);

    validCredits.push({
      tenantId: options.tenantId,
      sourceType: 'CSV_IMPORT',
      entityCode: rowEntityCode,
      direction: 'CREDIT',
      amount: creditMoney.amount,
      amountCents: creditMoney.amountCents,
      currency,
      occurredAtIso,
      operationCodeNorm,
      securityCode,
      senderNameRaw: senderRaw,
      senderNameNorm,
      accountMask: null,
      dedupFingerprint,
      parserVersion: `statement_${options.preset.toLowerCase()}_v1`,
      rawMetadata: { rowNumber, fileName: options.fileName },
    });
  });

  return {
    fileSha256,
    fileFormat,
    detectedHeaders: headers,
    resolvedMapping,
    totalRows: rows.length,
    validCredits,
    ignoredDebits,
    skippedDuplicates,
    errors,
  };
}
