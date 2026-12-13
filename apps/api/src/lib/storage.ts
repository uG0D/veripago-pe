import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

export interface ReceiptStorage {
  readonly driverName: string;
  putObject(key: string, data: Buffer, mimeType: string): Promise<void>;
  getObject(key: string): Promise<Buffer | null>;
}

/**
 * Almacenamiento persistente privado en Supabase Storage (1 GB gratis en veripago-pe).
 * Imprescindible en Render Free Tier donde el disco local del contenedor es efímero.
 * Opera exclusivamente desde el backend usando SUPABASE_SECRET_KEY / SUPABASE_SERVICE_ROLE_KEY
 * sobre un bucket con `public = false` (RNF-12).
 */
export class SupabasePrivateReceiptStorage implements ReceiptStorage {
  public readonly driverName = 'supabase-storage-private';
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly bucket: string;

  constructor(opts: { supabaseUrl: string; serviceRoleKey: string; bucket?: string }) {
    this.baseUrl = opts.supabaseUrl.replace(/\/+$/, '');
    this.apiKey = opts.serviceRoleKey.trim();
    this.bucket = opts.bucket ?? 'receipts';
  }

  public async putObject(key: string, data: Buffer, mimeType: string): Promise<void> {
    const cleanKey = key.replace(/\\/g, '/').replace(/^\/+/, '');
    const url = `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucket)}/${cleanKey
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        apikey: this.apiKey,
        'Content-Type': mimeType,
        'x-upsert': 'true',
      },
      body: new Uint8Array(data),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Supabase Storage upload failed (HTTP ${res.status}): ${errText}`);
    }
  }

  public async getObject(key: string): Promise<Buffer | null> {
    const cleanKey = key.replace(/\\/g, '/').replace(/^\/+/, '');
    const url = `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucket)}/${cleanKey
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`;

    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        apikey: this.apiKey,
      },
    });

    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Supabase Storage download failed (HTTP ${res.status}): ${errText}`);
    }
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }
}

/**
 * Almacenamiento privado local para desarrollo sin credenciales de Storage.
 * Protegido contra path traversal y servido únicamente tras autenticación + scoping por tenant.
 */
export class LocalPrivateReceiptStorage implements ReceiptStorage {
  public readonly driverName = 'local-private-disk';
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = resolve(baseDir);
  }

  public async putObject(key: string, data: Buffer): Promise<void> {
    const filePath = this.resolveSafePath(key);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, data);
  }

  public async getObject(key: string): Promise<Buffer | null> {
    const filePath = this.resolveSafePath(key);
    try {
      return await readFile(filePath);
    } catch {
      return null;
    }
  }

  private resolveSafePath(key: string): string {
    const sanitized = key.replace(/\\/g, '/').replace(/^\/+/, '');
    const fullPath = resolve(join(this.baseDir, sanitized));
    if (!fullPath.startsWith(this.baseDir)) {
      throw new Error('Invalid storage key (path traversal blocked)');
    }
    return fullPath;
  }
}

/**
 * Almacenamiento en memoria para pruebas unitarias e integración sin I/O en disco.
 */
export class InMemoryReceiptStorage implements ReceiptStorage {
  public readonly driverName = 'memory-test-storage';
  private readonly objects = new Map<string, Buffer>();

  public async putObject(key: string, data: Buffer): Promise<void> {
    this.objects.set(key, Buffer.from(data));
  }

  public async getObject(key: string): Promise<Buffer | null> {
    const found = this.objects.get(key);
    return found ? Buffer.from(found) : null;
  }
}
