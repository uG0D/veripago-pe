import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export function loadRootEnv(): void {
  const rootEnv = join(__dirname, '..', '..', '..', '..', '.env');
  if (!existsSync(rootEnv)) return;
  const content = readFileSync(rootEnv, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

export interface ApiConfig {
  port: number;
  host: string;
  nodeEnv: string;
  databaseUrl: string | null;
  supabaseUrl: string | null;
  supabaseServiceRoleKey: string | null;
  supabaseStorageBucket: string;
  webOrigin: string;
  inboundEmailDomain: string;
  geminiApiKey: string | null;
  postmarkWebhookSecret: string | null;
  cloudflareEmailWebhookSecret: string | null;
  webhookEncryptionKeyHex: string;
  receiptsDir: string;
}

export function loadApiConfig(): ApiConfig {
  loadRootEnv();
  return {
    port: Number(process.env.API_PORT ?? process.env.PORT ?? '4000'),
    host: process.env.API_HOST ?? '0.0.0.0',
    nodeEnv: process.env.NODE_ENV ?? 'development',
    databaseUrl: process.env.DATABASE_URL?.trim() || null,
    supabaseUrl: process.env.SUPABASE_URL?.trim() || null,
    supabaseServiceRoleKey:
      process.env.SUPABASE_SECRET_KEY?.trim() ||
      process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
      null,
    supabaseStorageBucket: process.env.SUPABASE_STORAGE_BUCKET?.trim() || 'receipts',
    webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
    inboundEmailDomain: process.env.INBOUND_EMAIL_DOMAIN ?? 'ingesta.conciliador.pe',
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || null,
    postmarkWebhookSecret: process.env.POSTMARK_INBOUND_WEBHOOK_SECRET?.trim() || null,
    cloudflareEmailWebhookSecret: process.env.CLOUDFLARE_EMAIL_WEBHOOK_SECRET?.trim() || null,
    webhookEncryptionKeyHex:
      process.env.WEBHOOK_ENCRYPTION_KEY?.trim() ||
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    receiptsDir:
      process.env.RECEIPTS_DIR ??
      join(__dirname, '..', '..', '..', '..', '.data', 'receipts'),
  };
}
