import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { AnomalySignal } from '../schemas/domain.js';

export const MAX_RECEIPT_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB (RF-201)

export type SupportedReceiptMimeType = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

const EDITING_SOFTWARE_SIGNATURES = [
  'photoshop',
  'adobe photoshop',
  'canva',
  'picsart',
  'gimp',
  'snapseed',
  'lightroom',
  'illustrator',
  'affinity photo',
  'pixlr',
  'photopea',
  'paint.net',
  'figma',
  'coreldraw',
  'meitu',
  'facetune',
];

/**
 * Valida el tipo MIME real mediante inspección de magic bytes (RF-201 / RNF-13).
 * No confía en la extensión del nombre de archivo ni en el header Content-Type.
 */
export function detectMagicMimeType(buffer: Buffer): SupportedReceiptMimeType | null {
  if (buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  // PDF: %PDF-
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }

  return null;
}

/**
 * Calcula hash criptográfico SHA-256 en hexadecimal (64 chars) sobre bytes originales (RF-204 / RN-03).
 */
export function computeSha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

// Precomputación de tabla de cosenos para DCT-II 32x32 (ejecución < 0.3 ms)
const DCT_SIZE = 32;
const LOW_FREQ_SIZE = 8;

const COS_TABLE: number[][] = Array.from({ length: LOW_FREQ_SIZE }, (_, u) =>
  Array.from({ length: DCT_SIZE }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / (2 * DCT_SIZE))),
);

const ALPHA: number[] = Array.from({ length: LOW_FREQ_SIZE }, (_, u) =>
  u === 0 ? Math.sqrt(1 / DCT_SIZE) : Math.sqrt(2 / DCT_SIZE),
);

/**
 * Calcula Perceptual Hash (pHash DCT 64-bit) en formato cadena binaria de 64 bits
 * compatible directamente con el tipo PostgreSQL BIT(64) (RF-204 / RN-04).
 * Resistente a recompresión JPEG de WhatsApp, reescalado y cambios leves de brillo.
 */
export async function computePerceptualHash64(imageBuffer: Buffer): Promise<string> {
  // Suavizado leve antes de reducir a 32x32 elimina artefactos de cuantización JPEG (WhatsApp)
  const { data } = await sharp(imageBuffer)
    .rotate() // Respeta orientación EXIF antes de normalizar
    .grayscale()
    .blur(1.0)
    .resize(DCT_SIZE, DCT_SIZE, { fit: 'fill', kernel: 'cubic' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Paso 1: 1D DCT en filas (solo necesitamos las primeras 8 frecuencias u = 0..7)
  const rowDct: number[][] = Array.from({ length: DCT_SIZE }, () => new Array<number>(LOW_FREQ_SIZE).fill(0));
  for (let y = 0; y < DCT_SIZE; y++) {
    const rowOffset = y * DCT_SIZE;
    for (let u = 0; u < LOW_FREQ_SIZE; u++) {
      let sum = 0;
      const cosU = COS_TABLE[u]!;
      for (let x = 0; x < DCT_SIZE; x++) {
        sum += (data[rowOffset + x] ?? 0) * cosU[x]!;
      }
      rowDct[y]![u] = ALPHA[u]! * sum;
    }
  }

  // Paso 2: 1D DCT en columnas (v = 0..7) -> bloque 8x8 de baja frecuencia
  const dctBlock: number[] = new Array<number>(LOW_FREQ_SIZE * LOW_FREQ_SIZE).fill(0);
  for (let v = 0; v < LOW_FREQ_SIZE; v++) {
    const cosV = COS_TABLE[v]!;
    for (let u = 0; u < LOW_FREQ_SIZE; u++) {
      let sum = 0;
      for (let y = 0; y < DCT_SIZE; y++) {
        sum += rowDct[y]![u]! * cosV[y]!;
      }
      dctBlock[v * LOW_FREQ_SIZE + u] = ALPHA[v]! * sum;
    }
  }

  // Media aritmética sobre los 63 coeficientes AC (excluyendo DC en índice 0)
  // Más estable que la mediana en comprobantes digitales con fondos planos
  let acSum = 0;
  for (let i = 1; i < dctBlock.length; i++) {
    acSum += dctBlock[i] ?? 0;
  }
  const mean = acSum / (dctBlock.length - 1);

  let bits = '0'; // bit 0 fijo para DC
  for (let i = 1; i < dctBlock.length; i++) {
    bits += (dctBlock[i] ?? 0) > mean ? '1' : '0';
  }
  return bits;
}

/**
 * Calcula la distancia de Hamming exacta entre dos cadenas pHash de 64 bits.
 */
export function hammingDistance64(hashA: string, hashB: string): number {
  if (hashA.length !== 64 || hashB.length !== 64) {
    throw new Error('Perceptual hashes must be 64-bit binary strings');
  }
  let distance = 0;
  for (let i = 0; i < 64; i++) {
    if (hashA[i] !== hashB[i]) distance++;
  }
  return distance;
}

/**
 * Inspecciona metadatos EXIF/XMP/IPTC e indicadores en bytes del archivo para detectar
 * huellas de software de edición gráfica (RF-207 / METADATOS_EDICION).
 * Nunca aprueba un pago; únicamente genera señales auxiliares para auditoría y antifraude.
 */
export async function inspectMetadataAnomalies(buffer: Buffer, mimeType: SupportedReceiptMimeType): Promise<AnomalySignal[]> {
  const signals: AnomalySignal[] = [];

  // Inspeccionar bloques textuales de metadatos (EXIF, XMP, PNG tEXt/iTXt, PDF Producer/Creator)
  let metadataHaystack = '';
  if (mimeType !== 'application/pdf') {
    try {
      const meta = await sharp(buffer).metadata();
      if (meta.exif) metadataHaystack += ' ' + meta.exif.toString('latin1');
      if (meta.xmp) metadataHaystack += ' ' + meta.xmp.toString('utf8');
      if (meta.iptc) metadataHaystack += ' ' + meta.iptc.toString('latin1');
    } catch {
      // Si sharp no puede leer metadatos auxiliares, continuamos con escaneo seguro de cabecera
    }
  }

  // También revisamos primeros y últimos 32 KB (ej. chunks PNG tEXt o header/trailer PDF)
  const headSlice = buffer.subarray(0, Math.min(buffer.length, 32_768)).toString('latin1');
  const tailSlice =
    buffer.length > 32_768
      ? buffer.subarray(Math.max(0, buffer.length - 16_384)).toString('latin1')
      : '';
  const combinedLower = `${metadataHaystack} ${headSlice} ${tailSlice}`.toLowerCase();

  const detectedTools = EDITING_SOFTWARE_SIGNATURES.filter((sig) => combinedLower.includes(sig));
  if (detectedTools.length > 0) {
    signals.push({
      code: 'METADATOS_EDICION',
      severity: 'MEDIA',
      message: `Se detectaron rastros de software de edición gráfica en los metadatos del archivo: ${detectedTools.join(', ')}.`,
      evidence: { detectedTools },
    });
  }

  return signals;
}

export interface ReceiptFingerprintResult {
  mimeType: SupportedReceiptMimeType;
  fileSizeBytes: number;
  sha256Hash: string;
  perceptualHash: string | null; // null para PDF hasta rasterización si no se provee rasterizador
  width: number | null;
  height: number | null;
  metadataAnomalies: AnomalySignal[];
}

/**
 * Ejecuta validación física completa del comprobante (magic bytes, tamaño, SHA-256, pHash, metadatos).
 */
export async function fingerprintReceiptBuffer(buffer: Buffer): Promise<ReceiptFingerprintResult> {
  if (buffer.length === 0) {
    throw new Error('Archivo de comprobante vacío.');
  }
  if (buffer.length > MAX_RECEIPT_SIZE_BYTES) {
    throw new Error(`El archivo excede el tamaño máximo permitido de 10 MB (${buffer.length} bytes).`);
  }

  const mimeType = detectMagicMimeType(buffer);
  if (!mimeType) {
    throw new Error('Formato de archivo no soportado o corrupto. Formatos válidos: JPEG, PNG, WebP, PDF.');
  }

  const sha256Hash = computeSha256(buffer);
  const metadataAnomalies = await inspectMetadataAnomalies(buffer, mimeType);

  let perceptualHash: string | null = null;
  let width: number | null = null;
  let height: number | null = null;

  if (mimeType !== 'application/pdf') {
    const meta = await sharp(buffer).metadata();
    width = meta.width ?? null;
    height = meta.height ?? null;
    perceptualHash = await computePerceptualHash64(buffer);
  }

  return {
    mimeType,
    fileSizeBytes: buffer.length,
    sha256Hash,
    perceptualHash,
    width,
    height,
    metadataAnomalies,
  };
}
