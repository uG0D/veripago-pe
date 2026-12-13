# ENT-06: Guía de Despliegue en Producción (HTTPS Gratis) y Operación

Este documento cubre el despliegue productivo 100% gratuito en HTTPS, monitoreo de salud, respaldo diario de base de datos (`RNF-16`) y pruebas E2E automatizadas.

## 1. Arquitectura Productiva (Costo Fijo USD 0/mes en Piloto)

| Capa | Servicio Gratis | URL / Función |
| :--- | :--- | :--- |
| **Base de Datos** | **Supabase** (`veripago-pe`, PostgreSQL 17 + RLS) | Ya aprovisionada (`anithfkuzwrzxibheebe`) con 0 alertas de seguridad. |
| **Backend API** | **Render Web Service (Free)** (`render.yaml`) | HTTPS automático, `/api/v1/health`, cron de expiración de pendientes integrado. |
| **Frontend Web** | **Vercel (Hobby Free)** (`apps/web`) | HTTPS automático, CDN global y proxy `/api/v1/*` hacia Render (`API_INTERNAL_URL`). |
| **Correo Bancario** | **Postmark Inbound** (100/mes) o **Cloudflare Email Worker** (`infra/cloudflare-email-worker`) | Reenvío bancario Perú con verificación SPF/DKIM/DMARC y firma HMAC. |
| **CI y Backup Diario** | **GitHub Actions** (`.github/workflows/`) | CI automático + `pg_dump` diario (3:00 AM Lima) con retención de 14 días. |
| **Monitoreo Uptime** | **UptimeRobot** o **Better Stack** (Free) | Ping HTTPS cada 5 min a `https://<tu-api>.onrender.com/api/v1/health`. |

---

## 2. Pasos de Despliegue (10 minutos)

### Paso 1: Subir el repositorio a GitHub
```bash
git init
git add .
git commit -m "feat: MVP completo VeriPago PE (ENT-01 a ENT-06)"
git branch -M main
git remote add origin https://github.com/<tu-usuario>/veripago-pe.git
git push -u origin main
```

### Paso 2: Desplegar API en Render (HTTPS)
1. Ingresa a https://dashboard.render.com → **New +** → **Blueprint** → selecciona tu repositorio (detectará automáticamente `render.yaml`).
2. Configura las variables secretas:
   - `DATABASE_URL`: Session Pooler URI de Supabase (`postgresql://postgres.anithfkuzwrzxibheebe:...@aws-2-us-east-1.pooler.supabase.com:5432/postgres`).
   - `SUPABASE_SECRET_KEY`: Tu clave secreta (`Secret key` / `service_role`) desde Supabase → **Settings → API Keys** para guardar permanentemente los comprobantes en el bucket privado `receipts` (evita perder archivos en el disco efímero de Render Free).
   - `WEB_ORIGIN`: URL final de Vercel (ej. `https://veripago-pe.vercel.app`).
   - `GEMINI_API_KEY`: Tu API Key gratuita de Google AI Studio (https://aistudio.google.com/apikey) para activar OCR real de 2 niveles con `store: false`.
3. Verifica en navegador: `https://<tu-servicio>.onrender.com/api/v1/health` debe devolver `{"status":"ok","db":{"ok":true,...}}`.

### Paso 3: Desplegar Dashboard Web en Vercel (HTTPS)
1. Ingresa a https://vercel.com/new → importa tu repositorio.
2. En **Root Directory** selecciona `apps/web`.
3. En **Environment Variables** agrega:
   - `API_INTERNAL_URL`: `https://<tu-servicio>.onrender.com` (sin barra final).
4. Haz clic en **Deploy**. Vercel generará tu URL HTTPS automáticamente y actualizarás `WEB_ORIGIN` en Render con esa URL.

### Paso 4: Activar Respaldo Diario de BD y Monitoreo (`RNF-16` / `RNF-17`)
1. En tu repositorio de GitHub → **Settings → Secrets and variables → Actions** → crea el secreto `SUPABASE_DATABASE_URL` con tu Session Pooler URI.
2. El workflow `.github/workflows/daily-db-backup.yml` correrá todos los días a las **03:00 AM hora Lima**, guardando un `.dump` comprimido por 14 días (también puedes probarlo al instante desde la pestaña **Actions → Run workflow**).
3. En **UptimeRobot (Free)** crea un monitor HTTP(s) hacia `https://<tu-servicio>.onrender.com/api/v1/health` cada 5 min: además de alertarte por correo si cae la API o BD, mantiene caliente el contenedor free-tier de Render.

---

## 3. Procedimiento de Restauración ante Desastres (RTO ≤ 4 h / RPO ≤ 24 h)
1. Descarga el último archivo `.dump` desde GitHub Actions → **Daily Database Backup**.
2. Restaura en una base PostgreSQL 16/17 limpia:
   ```bash
   pg_restore --clean --if-exists --no-owner --no-privileges -d "$NEW_DATABASE_URL" veripago_pe_YYYYMMDD_HHMMSS.dump
   ```
3. Verifica con `npm run db:check` y actualiza `DATABASE_URL` en Render.
