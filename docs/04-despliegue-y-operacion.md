# ENT-06: Guía de Despliegue en Producción (HTTPS Gratis) y Operación

Este documento cubre el despliegue productivo 100% gratuito en HTTPS, monitoreo de salud, respaldo diario de base de datos (`RNF-16`) y pruebas E2E automatizadas.

## 1. Arquitectura Productiva Recomendada (100% Vercel + Supabase, USD 0/mes)

| Capa | Servicio Gratis | Función |
| :--- | :--- | :--- |
| **Base de Datos + Storage** | **Supabase** (`veripago-pe`, PostgreSQL 17 + RLS + bucket privado `receipts`) | Ya aprovisionada (`anithfkuzwrzxibheebe`) en `us-east-1` con 0 alertas de seguridad. |
| **Web + Backend API** | **Vercel (Hobby Free)** (`apps/web`, Fluid Compute región `iad1`) | Un solo dominio HTTPS que sirve Next.js 15 + Fastify API (`/api/v1/*`), SSE (`/api/v1/events/stream`) y **Vercel Schedules** cada 15 min para expirar pendientes (`RF-406`), sin cold-starts de 50 s ni cuentas adicionales. |
| **OCR Real (2 niveles)** | **Google AI Studio / Gemini API (Free Tier)** | `Interactions API` v1 con `store: false` (`gemini-3.5-flash-lite` → `gemini-4-hydrogen`). |
| **Correo Bancario** | **Gmail Apps Script** (`infra/gmail-apps-script/`, sin dominio, USD 0) o **Cloudflare Email Worker** / **Postmark** | Lectura automática de alertas bancarias Perú con verificación SPF/DKIM/DMARC y firma HMAC-SHA256 por comercio. |
| **CI y Backup Diario** | **GitHub Actions** (`.github/workflows/`) | CI automático + `pg_dump` diario (3:00 AM Lima) con retención de 14 días. |
| **Monitoreo Uptime** | **UptimeRobot** o **Better Stack** (Free) + **Vercel Custom Metrics** | Ping HTTPS cada 5 min a `https://<tu-app>.vercel.app/api/v1/health`. |

> **Alternativa opcional (contenedor persistente):** El repositorio también conserva `apps/api/Dockerfile` y `render.yaml` por si más adelante deseas separar el API en Render/Railway/Fly.io configurando `API_INTERNAL_URL` en Vercel.

---

## 2. Despliegue en Vercel Full-Stack (5 minutos)

### Paso 1: Variables de entorno en Vercel (Root Directory: `apps/web`)
| Variable | Tipo | Valor |
| :--- | :--- | :--- |
| `DATABASE_URL` | Sensitive | Session Pooler URI de Supabase (`us-east-1`). |
| `SUPABASE_URL` | Plain | `https://anithfkuzwrzxibheebe.supabase.co` |
| `SUPABASE_SECRET_KEY` | Sensitive | Secret key (`sb_secret_...` o `service_role`) desde Supabase → **Settings → API Keys**. |
| `SUPABASE_STORAGE_BUCKET` | Plain | `receipts` |
| `GEMINI_API_KEY` | Sensitive | API Key gratuita de Google AI Studio (https://aistudio.google.com/apikey). |
| `OCR_TIER1_MODEL` | Plain | `gemini-3.5-flash-lite` |
| `OCR_TIER2_MODEL` | Plain | `gemini-4-hydrogen` |
| `SESSION_SECRET` | Sensitive | Secreto aleatorio ≥ 32 bytes hex. |
| `WEBHOOK_ENCRYPTION_KEY` | Sensitive | Clave AES-256 de 64 caracteres hex. |
| `POSTMARK_INBOUND_WEBHOOK_SECRET` | Sensitive | Secreto compartido con Postmark Inbound. |
| `CLOUDFLARE_EMAIL_WEBHOOK_SECRET` | Sensitive | Secreto HMAC para Cloudflare Email Worker. |
| `INBOUND_EMAIL_DOMAIN` | Plain | Dominio de ingesta de correos (ej. `ingesta.tu-dominio.com`). |
| `WEB_ORIGIN` | Plain | URL HTTPS final de Vercel (ej. `https://veripago-pe.vercel.app`). |

### Paso 2: Verificación Post-Despliegue
1. Abre `https://<tu-app>.vercel.app/api/v1/health` y verifica:
   - `"status": "ok"`
   - `"db": { "ok": true }`
   - `"storageDriver": "supabase-storage-private"`
   - `"geminiEnabled": true`
2. Registra tu primer comercio en `/register`, carga los **Datos de Demo Perú** y prueba una captura real de Yape/Plin/BCP.

### Paso 3: Activar Respaldo Diario de BD y Monitoreo (`RNF-16` / `RNF-17`)
1. En GitHub → **Settings → Secrets and variables → Actions** → crea el secreto `SUPABASE_DATABASE_URL` con tu Session Pooler URI.
2. El workflow `.github/workflows/daily-db-backup.yml` correrá todos los días a las **03:00 AM hora Lima**, guardando un `.dump` comprimido por 14 días (puedes probarlo al instante desde **Actions → Run workflow**).
3. En **UptimeRobot (Free)** crea un monitor HTTP(s) hacia `https://<tu-app>.vercel.app/api/v1/health` cada 5 min.

---

## 3. Procedimiento de Restauración ante Desastres (RTO ≤ 4 h / RPO ≤ 24 h)
1. Descarga el último archivo `.dump` desde GitHub Actions → **Daily Database Backup**.
2. Restaura en una base PostgreSQL 16/17 limpia:
   ```bash
   pg_restore --clean --if-exists --no-owner --no-privileges -d "$NEW_DATABASE_URL" veripago_pe_YYYYMMDD_HHMMSS.dump
   ```
3. Verifica con `npm run db:check` y actualiza `DATABASE_URL` en Vercel.
