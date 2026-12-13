# VeriPago PE — Conciliación Antifraude para Comercio Conversacional (MVP v1.0)

Plataforma SaaS B2B para comercios que venden por WhatsApp e Instagram en Perú (`PEN`). Verifica automáticamente capturas de **Yape, Plin, BCP, Interbank y BBVA** contra abonos reales acreditados (correos bancarios verificados y extractos CSV/XLSX), bloqueando comprobantes duplicados o alterados antes del despacho.

## Documentación Formal del Proyecto
- **Alcance (PMI / ISO 29148):** [docs/01-alcance-proyecto.md](./docs/01-alcance-proyecto.md)
- **ENT-01 — Especificación de Requisitos (SRS v1.1):** [docs/02-srs-especificacion-requisitos.md](./docs/02-srs-especificacion-requisitos.md)
- **ENT-02 — Arquitectura y Modelo de Datos:** [docs/03-arquitectura-y-modelo-datos.md](./docs/03-arquitectura-y-modelo-datos.md)
- **ENT-06 — Despliegue en Producción (HTTPS Gratis) y Operación:** [docs/04-despliegue-y-operacion.md](./docs/04-despliegue-y-operacion.md)

## Estado de Entregables del MVP (6/6 Completados)
- [x] **ENT-01:** Especificación de Requisitos (SRS v1.1 aprobada)
- [x] **ENT-02:** Diseño de Arquitectura y Modelo de Datos (PostgreSQL 16/17 + RLS + DDL + Contratos API)
- [x] **ENT-03:** Motor de Ingesta y Extracción (Hashing SHA-256/pHash, OCR 2 niveles `@google/genai` `store: false`, Antispoofing SPF/DKIM, Postmark/Cloudflare, Parsers Perú Yape/Plin/BCP/Interbank/BBVA, Importador CSV/XLSX y benchmark 60 comprobantes)
- [x] **ENT-04:** Motor de Conciliación y Reglas Antifraude (Nivel A/B, 4 capas de duplicados, detección de monto alterado, pagos parciales, concurrencia anti-doble gasto, HITL RBAC, guardrails de despacho, cierre de caja y repositorio PostgreSQL `FOR UPDATE`)
- [x] **ENT-05:** Aplicación Web Full-Stack (`apps/api` Fastify 5 + `apps/web` Next.js Fintech Claro: Auth/RBAC, Bandeja con `Ctrl+V` y SSE, Visor HITL Lado a Lado, Importador CSV/XLSX, Simulador Bancario Perú, Cierre de Caja `.xlsx`/`.csv`, Configuración y Auditoría)
- [x] **ENT-06:** Suite de Pruebas E2E y Despliegue en Producción (Playwright Chromium E2E real sobre Supabase, verificación física RLS/append-only/anti-doble gasto en PostgreSQL 17, healthcheck DB, logs sin PII, cron de expiración, Render/Vercel HTTPS gratis, Cloudflare Email Worker y respaldo diario `pg_dump` en GitHub Actions)

---

## Comandos Principales

```bash
# Arrancar en local conectado a Supabase (2 terminales)
npm run dev:api          # API Fastify en http://localhost:4000
npm run dev:web          # Dashboard Next.js en http://localhost:3000

# Verificación técnica completa
npm run typecheck        # TypeScript estricto en los 4 workspaces
npm test                 # 36 pruebas (Core + Benchmark 60 muestras + Integración API)
npm run test:supabase    # 4 invariantes físicos en vivo sobre Supabase PostgreSQL 17
npm run test:e2e         # Prueba E2E completa en navegador Chromium real (Playwright)
npm run build:web        # Build de producción de Next.js
npm run db:check         # Verifica conexión SSL y estado RLS de Supabase
```
