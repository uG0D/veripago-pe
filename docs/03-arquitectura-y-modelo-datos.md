# ENT-02: Diseño de Arquitectura y Modelo de Datos

**Estándares de referencia:** C4 Model, ISO/IEC/IEEE 42010 (Descripción de Arquitectura) y OpenAPI 3.1

| Campo | Detalle |
| :--- | :--- |
| **Proyecto** | Sistema de Conciliación y Prevención de Fraude para Comercio Conversacional (v1.0 MVP — Perú) |
| **Entregable** | ENT-02 — Diseño de Arquitectura y Modelo de Datos |
| **Versión** | 1.0 — Especificación Técnica para Implementación |
| **Documentos base** | [01-alcance-proyecto.md](./01-alcance-proyecto.md) (v1.0) · [02-srs-especificacion-requisitos.md](./02-srs-especificacion-requisitos.md) (v1.1) |
| **Criterio de aceptación** | Soporta aislamiento multi-tenant, idempotencia de webhooks y trazabilidad completa. |

---

## 1. Decisiones de Arquitectura (ADRs)

### ADR-01: Monolito Modular + Worker Asíncrono en Monorepo TypeScript
- **Decisión:** Construir un monorepo TypeScript gestionado con **pnpm workspaces + Turborepo**, compuesto por 3 ejecutables desplegables (`apps/web`, `apps/api`, `apps/worker`) y 2 paquetes compartidos (`packages/core`, `packages/db`).
- **Stack seleccionado:**
  - **Frontend (`apps/web`):** Next.js (App Router, TypeScript) + Tailwind CSS + shadcn/ui + TanStack Query.
  - **API (`apps/api`):** Fastify 5 (TypeScript) + Zod (`fastify-type-provider-zod`) + OpenAPI 3.1 autogenerado + Server-Sent Events (SSE) para actualizaciones en tiempo real.
  - **Worker (`apps/worker`):** Node.js (TypeScript) + BullMQ sobre Redis 7 para OCR, parseo de correos, conciliación diferida y jobs de expiración.
  - **Núcleo de Dominio (`packages/core`):** Motor determinista de conciliación, reglas antifraude, normalizadores, hashing (`SHA-256` / `pHash`), parsers bancarios Perú (Yape, Plin, BCP, Interbank, BBVA) y contratos Zod — **sin acoplamiento a frameworks HTTP ni a la UI**, 100% testeable con Vitest.
- **Justificación:** Evita la sobreingeniería de microservicios y los límites de timeout/raw-body de entornos serverless puros, mantiene tipado estricto de punta a punta y permite que un desarrollador (con flujo asistido) entregue el MVP completo en 4–6 semanas con costos fijos de infraestructura muy bajos (USD 20–40/mes en fase piloto).

### ADR-02: PostgreSQL 16 + Drizzle ORM con Defensa en Profundidad Multi-Tenant y Anti-Doble Gasto
- **Decisión:** Usar **PostgreSQL 16** como única base de datos transaccional junto con **Drizzle ORM** y migraciones SQL explícitas.
- **Mecanismos clave:**
  1. **Aislamiento Multi-Tenant en 3 capas:** (a) Middleware/contexto que inyecta `tenant_id` desde sesión/webhook; (b) claves foráneas compuestas `(tenant_id, fk_id)` que impiden referencias cruzadas incluso ante errores de código; y (c) **Row-Level Security (`FORCE ROW LEVEL SECURITY`)** en PostgreSQL bajo un rol no-superusuario (`app_user`), activado por transacción con `SET LOCAL app.current_tenant_id = '...'`.
  2. **Anti-Doble Gasto (`RN-02` / `RF-405`):** Doble barrera mediante bloqueo pesimista de fila (`SELECT ... FOR UPDATE`) durante la conciliación + **índice único parcial** en PostgreSQL impidiendo físicamente que dos pagos en estado `VERIFICADO` apunten al mismo `bank_movement_id`.
  3. **Búsqueda Perceptual (`pHash`) nativa en SQL:** Almacenamiento de `perceptual_hash` como `BIT(64)` usando `bit_count(perceptual_hash # $1::bit(64)) <= $2` directamente en PostgreSQL 16 (sub-milisegundo por comercio).

### ADR-03: Extracción Visión/OCR Estructurada en Dos Niveles (`OcrProviderAdapter`)
- **Decisión:** Desacoplar el proveedor de Visión detrás de la interfaz `OcrProviderAdapter`. La implementación por defecto usa el SDK oficial **`@google/genai`** (Interactions API `v1`) con **`store: false`** obligatorio en cada llamada para evitar retención de PII financiera en servidores de terceros (`RNF-14`).
- **Estrategia de 2 niveles (precisión ≥ 95%, latencia < 8 s, costo mínimo):**
  - **Nivel 1 (Primario — 90%+ de los casos):** `gemini-3.5-flash-lite` con `response_format` JSON Schema estricto. Latencia típica 1.5–3 s y costo mínimo.
  - **Nivel 2 (Escalación selectiva):** Si Nivel 1 clasifica la imagen como comprobante válido pero reporta confianza `< 0.85` en `monto`, `codigo_operacion` o `fecha_hora_operacion`, se re-extrae automáticamente una sola vez con `gemini-4-hydrogen` (`store: false`) antes de degradar a `LEGIBILIDAD_BAJA`.
- **Fallback operativo:** Al ser una interfaz enchufable, permite alternar proveedor o usar un mock determinista en CI/CD sin consumo de API.

### ADR-04: Ingesta de Correos Bancarios (Perú v1.0) y Antispoofing
- **Decisión:** No operar servidor SMTP propio. Usar un proveedor de correo entrante por webhook detrás de `InboundEmailAdapter` (recomendado: **Postmark Inbound** o **Cloudflare Email Routing + Worker**), asignando a cada comercio una dirección de alta entropía (`abonos.<slug-16-hex>@ingesta.<dominio>`).
- **Cobertura Perú v1.0 (`packages/core/parsers/pe/`):**
  - `yape` (notificaciones de abono Yape / BCP Yape)
  - `plin` (abonos Plin vía Interbank / BBVA / Scotiabank / BanBif)
  - `bcp` (transferencias y abonos en cuenta BCP)
  - `interbank` (transferencias y abonos Interbank)
  - `bbva` (transferencias y abonos BBVA Perú)
  - `forwarding-verifier` (detector de correos de verificación de reenvío automático de Gmail y Outlook para `RF-107`)
- **Validación Antispoofing (`RN-10`):** El webhook registra resultados `SPF`, `DKIM`, `DMARC` y cadena de reenvío (`Return-Path`, `Authentication-Results`, `From` original). Solo correos cuya autenticación aprueba y cuyo remitente bancario pertenece a la lista blanca oficial por entidad pasan a `DISPONIBLE`; cualquier anomalía pasa a `CUARENTENA`.

### ADR-05: Almacenamiento de Evidencia Forense e Idempotencia de Webhooks
- **Decisión:** Almacenamiento de objetos privado compatible con S3 (**Cloudflare R2** en producción por cero costo de egress, o AWS S3; **MinIO** en desarrollo local) con cifrado en reposo AES-256 y entrega exclusiva por URLs prefirmadas (`TTL = 10 min`).
- **Preprocesamiento local (`sharp` + `pdf-to-img`):** Verificación de magic bytes, rasterización de página 1 de PDF si aplica, cálculo de `SHA-256` del archivo crudo y `pHash` DCT 64-bit sobre imagen normalizada en escala de grises.
- **Idempotencia:** Todos los webhooks (`receipts` e `inbound-email`) exigen firma `HMAC-SHA256` verificada sobre el cuerpo crudo (`rawBody`) y clave única persistida en PostgreSQL (`(tenant_id, external_message_id)` y `provider_message_id`). Los reintentos devuelven HTTP `200` sin duplicar filas ni disparar falsas alertas de fraude.

### ADR-06: Política de Despacho (Evaluación Definitiva)
- **Decisión:** Implementar dos políticas de comercio configurables por el `ADMIN`, siendo **`STRICT` la política por defecto**:
  1. **Bloqueo Duro Incondicional (aplica siempre en ambos modos):** Ningún pedido con un comprobante activo en `DUPLICADO` o `SOSPECHOSO` puede despacharse hasta resolver explícitamente la alerta (`RN-15`).
  2. **Modo `STRICT` (Default recomendado):** Solo permite marcar `DESPACHADO` cuando `order.status == PAGADO`. Neutraliza la táctica de fraude más común en WhatsApp ("el motorizado ya está esperando, despacha mientras llega el correo"), donde la captura es falsa y está en `PENDIENTE_ACREDITACION`.
  3. **Modo `FLEXIBLE_AUDITED` (Opt-in solo `ADMIN`):** Permite despachar pedidos en `PENDIENTE_PAGO`, `PAGO_PARCIAL` o `PENDIENTE_ACREDITACION` (nunca `EN_REVISION`) exigiendo confirmación modal explícita + motivo obligatorio, etiquetando el pedido como `DESPACHADO_SIN_ACREDITACION` en el cierre de caja y `AuditLog`.

### ADR-07: Autenticación Stateful y Revocación Inmediata
- **Decisión:** Hash de contraseñas con **Argon2id** y sesiones **stateful** respaldadas en PostgreSQL (cacheadas en Redis) con cookie `HttpOnly`, `Secure`, `SameSite=Lax`.
- **Justificación:** Permite revocación instantánea al desactivar un operador (`RF-104`) o ante sospecha de compromiso de cuenta, sin las brechas de revocación de JWT stateless.

---

## 2. Diagramas de Arquitectura (C4 y Secuencias)

### 2.1 Diagrama de Contenedores y Componentes

```mermaid
flowchart LR
    subgraph Actores["Actores y Fuentes Externas"]
        U["Admin / Operador (Web Desktop y Movil)"]
        WH["Integraciones Externas (WhatsApp / Make / n8n)"]
        MAIL["Gmail / Outlook del Comercio (Reenvio Bancos Peru)"]
    end

    subgraph Plataforma["Plataforma Conciliador Antifraude (Monorepo TS)"]
        WEB["apps/web (Next.js App Router + Tailwind + shadcn/ui)"]
        API["apps/api (Fastify 5 REST + SSE + RBAC + HMAC)"]
        WRK["apps/worker (BullMQ Workers + Cron Expiracion)"]
        CORE["packages/core (Motor Antifraude + Parsers PE + Hashing)"]
    end

    subgraph Datos["Capa de Datos y Servicios"]
        PG[("PostgreSQL 16 (RLS Multi-Tenant + Transacciones)")]
        RD[("Redis 7 (Colas BullMQ + Rate Limit + Pub/Sub SSE)")]
        S3[("Cloudflare R2 / S3 Privado (Imagenes y Correos AES-256)")]
        GEM["Gemini API (@google/genai, store: false)"]
        INB["Inbound Email Provider (Postmark / CF Email)"]
    end

    U -- "HTTPS + Cookies" --> WEB
    WEB -- "REST / SSE" --> API
    WH -- "HTTPS + HMAC-SHA256" --> API
    MAIL -- "SMTP Forward" --> INB
    INB -- "Webhook Firmado" --> API

    API --> CORE
    WRK --> CORE
    API --> PG
    API --> RD
    API --> S3
    WRK --> PG
    WRK --> RD
    WRK --> S3
    WRK -- "OCR Tier 1 / Tier 2" --> GEM
```

### 2.2 Secuencia 1: Ingesta de Comprobante y Conciliación (< 10 s SLA)

```mermaid
sequenceDiagram
    autonumber
    actor Op as Operador / Webhook
    participant API as Fastify API
    participant S3 as Object Storage (R2/S3)
    participant PG as PostgreSQL (RLS)
    participant Q as Redis / BullMQ
    participant W as Worker (Core Engine)
    participant AI as Gemini API (store:false)

    Op->>API: POST /orders/:id/receipts (o /webhooks/receipts)
    API->>API: Valida Auth/HMAC, magic bytes y tamaño (<=10MB)
    API->>API: Calcula SHA-256 y pHash (sharp)
    API->>S3: PUT archivo original cifrado (bucket privado)
    API->>PG: INSERT payment_receipts (EN_PROCESO, idempotente por external_message_id)
    API->>Q: Encola job receipt.process
    API-->>Op: HTTP 202 Accepted (receiptId, status: EN_PROCESO)

    Q->>W: Consume receipt.process
    W->>S3: GET imagen normalizada
    W->>AI: Tier 1 (gemini-3.5-flash-lite, JSON Schema, store:false)
    AI-->>W: Campos extraidos + confianzas
    opt Confianza < 0.85 en monto o codigo_op
        W->>AI: Tier 2 (gemini-4-hydrogen, store:false)
        AI-->>W: Extraccion refinada
    end
    W->>PG: BEGIN TX + SET LOCAL app.current_tenant_id
    W->>PG: Evalua duplicados (SHA-256, pHash bit_count, codigo_op)
    W->>PG: SELECT ... FROM bank_movements WHERE ... FOR UPDATE
    W->>PG: UPDATE payment_receipts + bank_movements + orders + INSERT evaluation & audit_log
    W->>PG: COMMIT TX
    W->>Q: Publica evento SSE en Redis Pub/Sub (tenant:{id})
    Q-->>API: Fan-out SSE
    API-->>Op: Evento tiempo real (VERIFICADO / DUPLICADO / SOSPECHOSO / PENDIENTE)
```

### 2.3 Secuencia 2: Correo Bancario, Antispoofing y Conciliación Diferida

```mermaid
sequenceDiagram
    autonumber
    participant Bank as Banco Peru (Yape/Plin/BCP/IBK/BBVA)
    participant Prov as Inbound Email Provider
    participant API as Fastify API
    participant PG as PostgreSQL (RLS)
    participant W as Worker (Parsers + Engine)

    Bank->>Prov: Correo de abono reenviado a abonos.{slug}@ingesta
    Prov->>API: POST /api/v1/webhooks/inbound-email (firmado)
    API->>API: Verifica firma webhook y resuelve tenant por slug
    API->>PG: INSERT inbound_emails (ON CONFLICT provider_message_id DO NOTHING)
    API-->>Prov: HTTP 200 OK (idempotente)

    W->>W: Verifica SPF/DKIM/DMARC y whitelist de dominios bancarios
    alt Correo de verificacion de reenvio (Gmail/Outlook)
        W->>PG: Guarda enlace/codigo para asistente RF-107
    else Falla antispoofing (RN-10)
        W->>PG: INSERT bank_movements (CUARENTENA) + Alerta ADMIN
    else Correo bancario legitimo
        W->>W: Ejecuta parser versionado (ej. yape_v1, bcp_v1)
        alt Es egreso / debito
            W->>PG: Marca inbound_email = DEBIT_IGNORED
        else Es abono valido
            W->>PG: INSERT bank_movements (DISPONIBLE, ON CONFLICT dedup_fingerprint DO NOTHING)
            W->>PG: Busca pagos PENDIENTE_ACREDITACION del tenant (orden FIFO)
            W->>PG: TX con FOR UPDATE -> concilia y actualiza Pedido a PAGADO/PAGO_PARCIAL
            W->>API: Push SSE + Notificacion al Operador
        end
    end
```

---

## 3. Modelo de Datos Relacional (PostgreSQL 16)

### 3.1 Diagrama Entidad-Relación (ERD)

```mermaid
erDiagram
    TENANTS ||--o{ USERS : tiene
    TENANTS ||--o{ RECEIVING_ACCOUNTS : configura
    TENANTS ||--o{ WEBHOOK_KEYS : emite
    TENANTS ||--o{ ORDERS : registra
    TENANTS ||--o{ INBOUND_EMAILS : recibe
    TENANTS ||--o{ STATEMENT_IMPORTS : carga
    TENANTS ||--o{ BANK_MOVEMENTS : acredita
    TENANTS ||--o{ PAYMENT_RECEIPTS : procesa
    TENANTS ||--o{ NOTIFICATIONS : notifica
    TENANTS ||--o{ AUDIT_LOGS : audita

    USERS ||--o{ SESSIONS : abre
    ORDERS ||--o{ PAYMENT_RECEIPTS : recibe_pagos
    INBOUND_EMAILS ||--o{ BANK_MOVEMENTS : origina
    STATEMENT_IMPORTS ||--o{ BANK_MOVEMENTS : importa
    RECEIVING_ACCOUNTS ||--o{ BANK_MOVEMENTS : identifica
    BANK_MOVEMENTS ||--o| PAYMENT_RECEIPTS : concilia_1_a_1
    PAYMENT_RECEIPTS ||--o{ RECONCILIATION_EVALUATIONS : registra_traza
    PAYMENT_RECEIPTS ||--o{ PAYMENT_RECEIPTS : duplica_a

    TENANTS {
        uuid id PK
        text name
        text base_currency
        text timezone
        text inbound_email_slug UK
        text dispatch_policy
        jsonb reconciliation_config
        timestamptz created_at
    }

    USERS {
        uuid id PK
        uuid tenant_id FK
        text email
        text password_hash
        text full_name
        text role
        jsonb permissions_override
        boolean is_active
    }

    RECEIVING_ACCOUNTS {
        uuid id PK
        uuid tenant_id FK
        text entity_code
        text account_type
        text holder_name
        text holder_name_norm
        text_arr holder_aliases_norm
        text account_mask
        text currency
        boolean is_active
    }

    ORDERS {
        uuid id PK
        uuid tenant_id FK
        text order_code
        text customer_name
        text channel
        text chat_reference
        numeric expected_amount
        numeric verified_amount
        text currency
        text status
        boolean dispatched_without_full_payment
        timestamptz dispatched_at
        uuid dispatched_by FK
    }

    BANK_MOVEMENTS {
        uuid id PK
        uuid tenant_id FK
        text source_type
        uuid inbound_email_id FK
        uuid statement_import_id FK
        uuid receiving_account_id FK
        text dedup_fingerprint UK
        text entity_code
        text operation_code_norm
        text security_code
        numeric amount
        text currency
        timestamptz occurred_at
        text sender_name_norm
        text status
    }

    PAYMENT_RECEIPTS {
        uuid id PK
        uuid tenant_id FK
        uuid order_id FK
        text source_channel
        text external_message_id
        text storage_key
        char64 sha256_hash
        bit64 perceptual_hash
        text ocr_status
        numeric extracted_amount
        text extracted_currency
        text extracted_entity
        text extracted_op_code_norm
        text status
        text verification_method
        uuid matched_movement_id FK
        uuid duplicate_of_receipt_id FK
        timestamptz expires_at
    }

    RECONCILIATION_EVALUATIONS {
        uuid id PK
        uuid tenant_id FK
        uuid receipt_id FK
        text trigger_type
        text rules_version
        text resulting_status
        jsonb alerts
        jsonb rule_trace
        int duration_ms
        timestamptz created_at
    }

    AUDIT_LOGS {
        bigint id PK
        uuid tenant_id FK
        uuid actor_user_id FK
        text actor_role
        text action
        text entity_type
        uuid entity_id
        jsonb previous_state
        jsonb new_state
        text reason_code
        text correlation_id
        timestamptz created_at
    }
```

### 3.2 Catálogo de Tablas, Campos y Restricciones Clave

| Tabla | Propósito | Llaves e Invariantes Críticos |
| :--- | :--- | :--- |
| **`tenants`** | Comercio raíz (`PEN`, `America/Lima` por defecto). | `inbound_email_slug` `UNIQUE` (16 bytes hex/base32); `dispatch_policy` (`STRICT` \| `FLEXIBLE_AUDITED`); `reconciliation_config` con ventanas de tiempo y umbral pHash. |
| **`users`** | Usuarios del comercio (`ADMIN`, `OPERADOR`). | `UNIQUE (tenant_id, lower(email))`; trigger/validación aplicativa impidiendo desactivar al último `ADMIN` activo. |
| **`sessions`** | Sesiones web revocables. | `token_hash` (`SHA-256` del token de cookie) `UNIQUE`; `expires_at`, `revoked_at`. |
| **`receiving_accounts`** | Cuentas/billeteras donde cobra el comercio. | `entity_code` (`YAPE`, `PLIN`, `BCP`, `INTERBANK`, `BBVA`, `SCOTIABANK`, `OTRO`), `holder_name_norm`, `holder_aliases_norm TEXT[]`, `account_mask` (últimos 4 dígitos o teléfono). |
| **`webhook_keys`** | Secretos `HMAC-SHA256` para ingesta externa. | `key_prefix` visible, `secret_encrypted` (AES-256-GCM en app), `is_active`, `revoked_at`. |
| **`orders`** | Pedidos del comercio. | `UNIQUE (tenant_id, order_code)` (ej. `PED-0001`); `expected_amount > 0`; `verified_amount >= 0`; `status` (`PENDIENTE_PAGO`, `PAGO_PARCIAL`, `PAGADO`, `EN_REVISION`, `DESPACHADO`, `CANCELADO`). |
| **`inbound_emails`** | Registro inmutable de correos entrantes recibidos. | `UNIQUE (provider_message_id)` (idempotencia webhook); `auth_verdict JSONB` (`spf`, `dkim`, `dmarc`, `trusted`, `forwarding_chain`); `parse_status` (`PARSED`, `DEBIT_IGNORED`, `QUARANTINED`, `PENDING_PARSE`, `FORWARDING_VERIFICATION`); `raw_storage_key` en R2/S3. |
| **`statement_imports`** | Historial de extractos CSV/XLSX cargados. | `file_sha256`, contadores exactos (`total_rows`, `inserted_credits`, `ignored_debits`, `skipped_duplicates`, `error_rows`), `imported_by`. |
| **`bank_movements`** | **Fuente de verdad** de abonos acreditados. | `UNIQUE (tenant_id, dedup_fingerprint)` impide duplicar el mismo abono al solaparse Email y CSV (`RF-305`); `amount > 0`; índice `(tenant_id, status, entity_code, operation_code_norm)` y `(tenant_id, status, currency, amount, occurred_at)` para matching Nivel A y B. |
| **`payment_receipts`** | Comprobantes de pago y estado de conciliación. | `UNIQUE (tenant_id, external_message_id) WHERE external_message_id IS NOT NULL` (idempotencia webhook); **índice único parcial anti-doble gasto** en `(tenant_id, matched_movement_id) WHERE status = 'VERIFICADO' AND matched_movement_id IS NOT NULL`; `sha256_hash CHAR(64)` indexado; `perceptual_hash BIT(64)`; JSONB separados `ocr_raw_payload`, `ocr_confidence`, `manual_corrections`, `anomaly_signals`. |
| **`reconciliation_evaluations`** | Traza explicable de cada corrida del motor (`RF-408`). | Almacena `trigger_type` (`INITIAL_OCR`, `DEFERRED_MOVEMENT`, `OCR_CORRECTION`, `EXPIRATION_JOB`), `rules_version`, `alerts JSONB`, `candidate_movement_ids UUID[]`, `rule_trace JSONB`, `duration_ms`. |
| **`notifications`** | Avisos en tiempo real para la UI (`RF-509`). | `tenant_id`, `user_id` (nullable = todo el comercio), `type`, `severity`, `entity_type`, `entity_id`, `read_at`. |
| **`audit_logs`** | Bitácora inmutable `append-only` (`RN-13`). | `BIGINT GENERATED ALWAYS AS IDENTITY`; trigger `BEFORE UPDATE OR DELETE` lanza excepción impidiendo alteración; almacena `actor_user_id`, `actor_role`, `action`, `previous_state`, `new_state`, `reason_code`, `note`, `ip_address`, `correlation_id`. |

### 3.3 Invariantes SQL Críticos (DDL de Referencia)

Las siguientes restricciones en PostgreSQL 16 garantizan a nivel de motor de base de datos los 3 criterios de aceptación de **ENT-02** (aislamiento multi-tenant, idempotencia y trazabilidad/integridad):

```sql
-- 1. Anti-doble gasto (RN-02 / RF-405): un bank_movement solo puede respaldar UN pago VERIFICADO
CREATE UNIQUE INDEX uq_receipt_verified_movement
  ON payment_receipts (tenant_id, matched_movement_id)
  WHERE status = 'VERIFICADO' AND matched_movement_id IS NOT NULL;

-- 2. Idempotencia de webhook de comprobantes (RF-202)
CREATE UNIQUE INDEX uq_receipt_webhook_idempotency
  ON payment_receipts (tenant_id, external_message_id)
  WHERE external_message_id IS NOT NULL;

-- 3. Deduplicacion idempotente de movimientos reales Email + CSV (RF-305)
CREATE UNIQUE INDEX uq_movement_dedup_fingerprint
  ON bank_movements (tenant_id, dedup_fingerprint);

-- 4. Busqueda rapida de duplicados exactos y codigo de operacion (RN-03 / RN-05)
CREATE INDEX idx_receipts_tenant_sha256
  ON payment_receipts (tenant_id, sha256_hash);

CREATE INDEX idx_receipts_tenant_entity_opcode
  ON payment_receipts (tenant_id, extracted_entity, extracted_op_code_norm)
  WHERE extracted_op_code_norm IS NOT NULL;

-- 5. Busqueda de pagos pendientes para conciliacion diferida FIFO y expiracion (RN-09)
CREATE INDEX idx_receipts_pending_fifo
  ON payment_receipts (tenant_id, created_at ASC)
  WHERE status = 'PENDIENTE_ACREDITACION';

CREATE INDEX idx_receipts_pending_expires
  ON payment_receipts (expires_at ASC)
  WHERE status = 'PENDIENTE_ACREDITACION';

-- 6. Aislamiento Multi-Tenant estricto por Row-Level Security (RF-103 / RNF-11)
ALTER TABLE payment_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_receipts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_receipts ON payment_receipts
  USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true)::uuid);
-- (La misma politica RLS se aplica a todas las tablas con tenant_id)

-- 7. Inmutabilidad de audit_logs (RN-13)
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only and cannot be modified or deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();
```

#### Patrón de Ejecución Transaccional con Scoping RLS
Cada petición autenticada en `apps/api` y cada job en `apps/worker` ejecuta sus consultas dentro de un helper `withTenantTx(tenantId, async (tx) => { ... })` que abre una transacción SQL y ejecuta obligatoriamente `SELECT set_config('app.current_tenant_id', $1, true)` (`is_local = true`, limitado estrictamente a esa transacción, evitando contaminación en el pool de conexiones).

#### Fórmula Determinista de `dedup_fingerprint` en `bank_movements`
Para evitar duplicados entre el correo bancario y la importación posterior de un extracto CSV del mismo banco:
- **Si la entidad expone `operation_code_norm`:** `SHA256(tenant_id | entity_code | operation_code_norm | amount_cents | currency | date_local_yyyy_mm_dd)`
- **Si la entidad no expone código único (ej. notificación resumida de Yape):** `SHA256(tenant_id | entity_code | amount_cents | currency | occurred_at_minute_utc | sender_name_norm | security_code_or_empty)`

---

## 4. Contratos de API REST, Webhooks y Tiempo Real

### 4.1 Convenciones Transversales
- **Prefijo base:** `/api/v1` (documentado en `/api/docs` solo en entornos no productivos o protegido).
- **Trazabilidad:** Toda respuesta incluye cabecera `X-Correlation-Id` (propagada desde request o generada como UUIDv7) registrada en logs y `audit_logs`.
- **Formato estándar de error:**
  ```json
  {
    "error": {
      "code": "DISPATCH_BLOCKED_ACTIVE_ALERT",
      "message": "No se puede despachar el pedido porque tiene un comprobante DUPLICADO o SOSPECHOSO sin resolver.",
      "details": { "orderId": "uuid", "blockingReceiptIds": ["uuid"] },
      "correlationId": "019b1234-..."
    }
  }
  ```
- **Idempotencia en mutaciones críticas:** Cabecera opcional `Idempotency-Key` en creación de pedidos y commits de extractos (TTL 24 h en Redis) + idempotencia persistente obligatoria en PostgreSQL para todos los webhooks externos.

### 4.2 Catálogo de Endpoints por Módulo

#### Módulo 1 — Autenticación, Comercio y Configuración
| Método | Endpoint | Roles | Descripción |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/auth/register` | Público | Crea `tenant` (`PEN`, `America/Lima`), primer `ADMIN`, casilla inbound única y sesión. |
| `POST` | `/api/v1/auth/login` | Público | Autentica con Argon2id, emite cookie `HttpOnly` (rate limit: 5 intentos / 15 min). |
| `POST` | `/api/v1/auth/logout` | Autenticado | Revoca sesión activa en BD/Redis. |
| `GET` | `/api/v1/auth/me` | Autenticado | Retorna perfil, rol, permisos efectivos y datos básicos del comercio. |
| `POST` | `/api/v1/auth/password-reset/request` | Público | Genera token de un solo uso (TTL 30 min) para restablecer contraseña. |
| `POST` | `/api/v1/auth/password-reset/confirm` | Público | Aplica nueva contraseña y revoca todas las sesiones previas del usuario. |
| `GET` / `PATCH` | `/api/v1/tenant/settings` | `ADMIN` (GET: todos) | Consulta o actualiza reglas de conciliación, ventanas de tiempo y `dispatch_policy`. |
| `GET` | `/api/v1/tenant/inbound-email/status` | `ADMIN` | Muestra casilla inbound dedicada, último correo recibido y código/enlace de verificación Gmail/Outlook (`RF-107`). |
| `GET` / `POST` / `PATCH` | `/api/v1/users` y `/api/v1/users/:id` | `ADMIN` | Alta/invitación, cambio de rol/permisos y desactivación con revocación inmediata. |
| `GET` / `POST` / `PATCH` | `/api/v1/receiving-accounts` y `/:id` | `ADMIN` (GET: todos) | CRUD lógico de cuentas/billeteras receptoras (`YAPE`, `PLIN`, `BCP`, `INTERBANK`, `BBVA`). |
| `GET` / `POST` / `DELETE` | `/api/v1/webhook-keys` y `/:id` | `ADMIN` | Genera, rota y revoca llaves `HMAC-SHA256` del comercio (`RF-108`). |

#### Módulo 2 y 4 — Pedidos, Comprobantes y Revisión HITL
| Método | Endpoint | Roles | Descripción |
| :--- | :--- | :--- | :--- |
| `GET` / `POST` | `/api/v1/orders` | `ADMIN`, `OPERADOR` | Lista filtrable/paginada de pedidos; creación rápida 1-paso (acepta `multipart/form-data` para adjuntar comprobante en el mismo request). |
| `GET` / `PATCH` | `/api/v1/orders/:id` | `ADMIN`, `OPERADOR` | Detalle del pedido con todos sus pagos, alertas y saldo pendiente; edición de metadatos. |
| `POST` | `/api/v1/orders/:id/dispatch` | `ADMIN`, `OPERADOR` | Marca pedido como `DESPACHADO` aplicando `RN-15` y `dispatch_policy` (`ADR-06`). |
| `POST` | `/api/v1/orders/:id/cancel` | `ADMIN`, `OPERADOR`* | Cancela pedido (si tiene pagos verificados, restringido a `ADMIN` con motivo obligatorio). |
| `POST` | `/api/v1/orders/:orderId/receipts` | `ADMIN`, `OPERADOR` | Sube uno o más comprobantes a un pedido existente (retorna `202 Accepted` y encola OCR). |
| `GET` | `/api/v1/receipts/:id` | `ADMIN`, `OPERADOR` | Detalle completo para visor lado a lado: datos OCR, señales, alertas, `evaluation_trace`, comprobante original (si duplicado) y movimientos candidatos sugeridos. |
| `GET` | `/api/v1/receipts/:id/image-url` | `ADMIN`, `OPERADOR` | Genera URL prefirmada R2/S3 temporal (`TTL = 10 min`) validando pertenencia al tenant. |
| `PATCH` | `/api/v1/receipts/:id/ocr-correction` | `ADMIN`, `OPERADOR` | Corrige campos OCR mal leídos preservando `ocr_raw_payload` y dispara re-conciliación (`RF-208`). |
| `POST` | `/api/v1/receipts/:id/reprocess` | `ADMIN`, `OPERADOR` | Re-encola extracción OCR ante fallo temporal (`RF-209`). |
| `POST` | `/api/v1/receipts/:id/resolve` | `ADMIN` / `OPERADOR`* | Ejecuta acción HITL discriminada: `APPROVE_LINK`, `MANUAL_OVERRIDE` (solo `ADMIN`), `REJECT`, `UNLINK` (solo `ADMIN`). |

#### Módulo 3 — Movimientos Reales y Extractos CSV/XLSX
| Método | Endpoint | Roles | Descripción |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/movements` | `ADMIN`, `OPERADOR` | Lista movimientos reales filtrables por estado (`DISPONIBLE`, `CONCILIADO`, `CUARENTENA`, `IGNORADO`), entidad, monto y fecha. |
| `POST` | `/api/v1/movements/:id/create-order` | `ADMIN`, `OPERADOR` | Crea pedido ya `PAGADO` en 1 clic a partir de un abono huérfano `DISPONIBLE` (`RF-505`). |
| `POST` | `/api/v1/movements/:id/ignore` | `ADMIN` | Marca movimiento no comercial como `IGNORADO` (o lo reactiva a `DISPONIBLE`). |
| `POST` | `/api/v1/movements/:id/approve-quarantine` | `ADMIN` | Aprueba o descarta un movimiento retenido en `CUARENTENA` por `RN-10`. |
| `POST` | `/api/v1/statements/preview` | `ADMIN` (o perm.) | Sube CSV/XLSX y devuelve vista previa de abonos válidos, egresos ignorados, duplicados estimados y errores por fila (`RF-306`). |
| `POST` | `/api/v1/statements/commit` | `ADMIN` (o perm.) | Confirma importación idempotente de un preview y dispara conciliación diferida automática (`RF-307`). |

#### Módulo 5 — Cierre de Caja, Auditoría y Tiempo Real
| Método | Endpoint | Roles | Descripción |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/cash-close/summary` | `ADMIN`, `OPERADOR`* | Resumen financiero consolidado por rango de fechas en zona horaria del comercio y desglose por entidad/cuenta (`RF-507`). |
| `GET` | `/api/v1/cash-close/export` | `ADMIN`, `OPERADOR`* | Descarga cierre en `format=csv` (UTF-8 BOM) o `format=xlsx` (3 pestañas) y registra evento en `audit_logs` (`RF-508`). |
| `GET` | `/api/v1/notifications` y `PATCH /:id/read` | Autenticado | Centro de notificaciones operativas y marcado de lectura (`RF-509`). |
| `GET` | `/api/v1/audit-logs` | `ADMIN` | Consulta filtrable de bitácora inmutable (`RF-510`). |
| `GET` | `/api/v1/events/stream` | Autenticado | Flujo **Server-Sent Events (SSE)** scoped por `tenant_id` que empuja cambios de estado de comprobantes/pedidos y nuevas alertas. |

#### Webhooks Externos (Sin Sesión de Usuario)
| Método | Endpoint | Autenticación | Descripción |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/webhooks/receipts/:tenantSlug` | `X-Signature-256` (HMAC) + `X-Timestamp` (±5 min anti-replay) | Ingesta automatizada de comprobantes desde Make, n8n, WhatsApp Cloud API o bots propios (`RF-202`). |
| `POST` | `/api/v1/webhooks/inbound-email` | Firma/Token del proveedor inbound | Recepción de correos bancarios reenviados hacia `abonos.<slug>@ingesta.<dominio>` (`RF-301`). |

---

### 4.3 Contratos JSON de Endpoints Críticos

#### A. Webhook Externo de Comprobantes (`POST /api/v1/webhooks/receipts/:tenantSlug`)
- **Cabeceras requeridas:**
  - `X-Webhook-Key-Prefix: whk_live_a1b2`
  - `X-Timestamp: 1797021600` (rechazado si `|now - timestamp| > 300s`)
  - `X-Signature-256: sha256=<HMAC_SHA256(secret, timestamp + "." + rawBody)>`
- **Request JSON:**
  ```json
  {
    "externalMessageId": "wamid.HBgLNTE5OTk4ODc3NjYVAgARGBI1...",
    "channel": "WHATSAPP",
    "chatReference": "+51999887766",
    "customerName": "Carlos Ruiz",
    "expectedAmount": "120.00",
    "currency": "PEN",
    "orderId": null,
    "notes": "2 polos talla M",
    "image": {
      "mimeType": "image/jpeg",
      "base64": "<opcional si no se envia imageUrl>",
      "url": "https://cdn.ejemplo.com/media/..."
    }
  }
  ```
- **Response (`202 Accepted` primera vez · `200 OK` si `externalMessageId` ya existía):**
  ```json
  {
    "idempotentReplay": false,
    "orderId": "019b12a0-...",
    "orderCode": "PED-0142",
    "receiptId": "019b12a0-...",
    "status": "EN_PROCESO"
  }
  ```

#### B. Resolución Humana HITL (`POST /api/v1/receipts/:id/resolve`)
```json
{
  "action": "APPROVE_LINK",
  "movementId": "019b11f8-...",
  "reasonCode": "AMBIGUEDAD_RESUELTA_MANUAL",
  "note": "Confirmado nombre del emisor en chat de WhatsApp."
}
```
*Acciones válidas:*
- `APPROVE_LINK` (requiere `movementId` en estado `DISPONIBLE`; permitido a `ADMIN` y opcionalmente `OPERADOR` si no hay alerta crítica).
- `MANUAL_OVERRIDE` (solo `ADMIN`; aprueba sin `movementId` o anula `DUPLICADO` con `reasonCode` obligatorio).
- `REJECT` (requiere `reasonCode` del catálogo: `COMPROBANTE_EDITADO`, `COMPROBANTE_REUTILIZADO`, `SIN_ABONO_EN_BANCO`, `ERROR_CLIENTE`, `IMAGEN_NO_VALIDA`).
- `UNLINK` (solo `ADMIN`; revierte un `VERIFICADO` a `SOSPECHOSO` y libera su `bank_movement` a `DISPONIBLE`).

#### C. Resumen de Cierre de Caja (`GET /api/v1/cash-close/summary?from=2026-12-11&to=2026-12-11`)
```json
{
  "period": { "from": "2026-12-11", "to": "2026-12-11", "timezone": "America/Lima" },
  "currency": "PEN",
  "totals": {
    "autoVerifiedAmount": "3420.00",
    "manualLinkedAmount": "240.00",
    "manualOverrideWithoutMovementAmount": "50.00",
    "pendingAccreditationAmount": "180.00",
    "orphanBankMovementsAmount": "110.00",
    "totalRealBankCreditsAmount": "3770.00",
    "blockedFraudAmount": "450.00",
    "blockedFraudCount": 3
  },
  "reconciliationCheck": {
    "formula": "autoVerified + manualLinked + orphanBankMovements == totalRealBankCredits",
    "balanced": true,
    "difference": "0.00"
  },
  "byEntity": [
    { "entityCode": "YAPE", "verifiedCount": 24, "verifiedAmount": "1850.00", "orphanAmount": "60.00" },
    { "entityCode": "PLIN", "verifiedCount": 9, "verifiedAmount": "790.00", "orphanAmount": "50.00" },
    { "entityCode": "BCP", "verifiedCount": 5, "verifiedAmount": "1020.00", "orphanAmount": "0.00" }
  ]
}
```

---

## 5. Colas Asíncronas, Seguridad y Economía Unitaria

### 5.1 Topología de Colas (BullMQ / Redis 7)

| Cola | Productor | Concurrencia | Política de Reintentos / Timeout | Propósito |
| :--- | :--- | :---: | :--- | :--- |
| **`receipt.process`** | API (Upload / Webhook / Reprocess) | 10 | 3 intentos, backoff exponencial (`2s, 8s, 20s`), timeout `25s`, DLQ | Descarga imagen, ejecuta OCR Nivel 1/2, normaliza y corre motor antifraude. |
| **`email.ingest`** | API (Inbound Email Webhook) | 10 | 5 intentos, backoff exponencial, DLQ | Verifica SPF/DKIM, ejecuta parser bancario Perú, inserta `bank_movement` y encola conciliación diferida. |
| **`reconciliation.deferred`** | Worker (`email.ingest`) / API (`statements/commit`) | 5 (serializado por `tenant_id` usando group/lock) | 3 intentos, backoff `3s` | Evalúa pagos `PENDIENTE_ACREDITACION` en orden FIFO tras nuevos abonos reales. |
| **`reconciliation.expire`** | BullMQ Repeatable Job (cada 5 min) | 1 | 2 intentos | Transiciona a `SOSPECHOSO` (`SIN_ABONO_TRAS_VENTANA`) pagos cuya ventana `expires_at < now()` venció. |
| **`ops.parser-health`** | BullMQ Repeatable Job (cada 15 min) | 1 | 1 intento | Verifica tasa de `PENDING_PARSE` por banco; alerta a operaciones si supera 5% en 1 hora (`RF-308`). |

### 5.2 Seguridad y Aislamiento (Checklist OWASP + Multi-Tenant)
- **Protección SSRF en Webhook de Imágenes (`image.url`):** Si un webhook envía URL externa, el descargador valida esquema `https://`, resuelve DNS y bloquea rangos IP privados/loopback/link-local (`10.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`), limitando redirecciones y tamaño máximo a `10 MB`.
- **Sanitización de Archivos:** Validación de *magic bytes* reales (`file-type`), recodificación vía `sharp` para derivadas/pHash y headers `Content-Disposition: attachment` / `X-Content-Type-Options: nosniff` al servir evidencia.
- **Zero-PII en Logs:** Redacción automática de `password`, `authorization`, `cookie`, `secret`, `customerName`, `senderName` y payloads crudos en Pino (`apps/api` y `apps/worker`).
- **Defensa Multi-Tenant:** Todo `SELECT/INSERT/UPDATE` se ejecuta bajo `withTenantTx` con rol `app_user` sujeto a RLS; la suite de pruebas de integración incluye tests negativos automáticos Tenant A vs Tenant B sobre todos los endpoints.

### 5.3 Validación de Economía Unitaria (`RNF-22`)

Escenario de referencia: comercio promedio procesando **800 comprobantes/mes** en un plan de **USD 39/mes**.

| Componente Variable | Costo Unitario Estimado | Costo Mensual (800 comp.) |
| :--- | :---: | :---: |
| OCR Nivel 1 (`gemini-3.5-flash-lite`, ~90% casos) + Nivel 2 (`gemini-4-hydrogen`, ~10%) | ~USD 0.0015 – 0.0035 | USD 1.20 – 2.80 |
| Inbound Email (Postmark / Cloudflare Email Routing) | ~USD 0.0002 – 0.0010 | USD 0.16 – 0.80 |
| Object Storage R2 (~250 KB/imagen, retención 12 meses, egress USD 0) | ~USD 0.0001 | USD 0.08 |
| Cómputo incremental / Base de datos prorrateado | ~USD 0.0005 | USD 0.40 |
| **Total Variable por Comprobante** | **USD 0.0023 – 0.0051** | **USD 1.84 – 4.08 / mes** |

- **Cumplimiento `RNF-22`:** Costo variable **4x a 8x por debajo** del límite máximo de USD 0.02/comprobante, dejando un **margen bruto proyectado de ~89% – 95%** (muy por encima del objetivo > 75%).

---

## 6. Estructura del Monorepo (`d:\Ojalaseamillonario`)

Estructura propuesta lista para inicializar en **ENT-03**:

```text
d:\Ojalaseamillonario\
├── docs/
│   ├── 01-alcance-proyecto.md
│   ├── 02-srs-especificacion-requisitos.md
│   └── 03-arquitectura-y-modelo-datos.md
├── apps/
│   ├── web/                      # Next.js App Router (Dashboard Operativo + HITL + Cierre)
│   ├── api/                      # Fastify 5 REST API + Webhooks HMAC + SSE
│   └── worker/                   # BullMQ Workers (OCR, Email, Conciliacion, Cron Expiracion)
├── packages/
│   ├── core/                     # Dominio puro (0 dependencias HTTP/UI)
│   │   ├── src/
│   │   │   ├── schemas/          # Contratos Zod compartidos (API, OCR, Estados, Alertas)
│   │   │   ├── hashing/          # SHA-256 + pHash (64-bit DCT) + magic bytes + EXIF
│   │   │   ├── normalizers/      # Montos, monedas, codigos de op, nombres sin tildes
│   │   │   ├── ocr/              # OcrProviderAdapter + GeminiTwoTierAdapter + MockAdapter
│   │   │   ├── parsers/          # Parsers versionados Peru (yape, plin, bcp, ibk, bbva, csv)
│   │   │   └── reconciliation/   # Motor determinista RN-01..RN-15 + maquinas de estado
│   │   └── test/                 # Fixtures anonimizados (50+ comprobantes) y suites Vitest
│   └── db/                       # Esquema Drizzle, migraciones SQL (RLS + indices), seed
├── docker-compose.yml            # PostgreSQL 16 + Redis 7 + MinIO (desarrollo local)
├── turbo.json
└── pnpm-workspace.yaml
```

---

## 7. Verificación del Criterio de Aceptación de ENT-02

| Criterio de Aceptación (Alcance) | Cómo queda garantizado en esta arquitectura |
| :--- | :--- |
| **Aislamiento multi-tenant** | `tenant_id` obligatorio + FK compuestas + PostgreSQL **RLS (`FORCE ROW LEVEL SECURITY`)** con `SET LOCAL` por transacción + URLs prefirmadas scoped por tenant + tests negativos cross-tenant. |
| **Idempotencia de webhooks** | Firma `HMAC-SHA256` con ventana anti-replay + índices únicos en PostgreSQL (`(tenant_id, external_message_id)` en comprobantes, `provider_message_id` en correos y `(tenant_id, dedup_fingerprint)` en movimientos reales). |
| **Trazabilidad completa** | Tablas `reconciliation_evaluations` (traza regla por regla), `inbound_emails` (correo crudo + veredicto SPF/DKIM), `audit_logs` inmutable con trigger SQL `append-only`, evidencia visual original inalterada en R2/S3 y `correlation_id` de extremo a extremo. |
