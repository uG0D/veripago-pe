# ENT-01: Especificación de Requisitos de Software (SRS)

**Estándares de referencia:** ISO/IEC/IEEE 29148 (Ingeniería de Requisitos) e ISO/IEC 25010 (Calidad de Software)

| Campo | Detalle |
| :--- | :--- |
| **Proyecto** | Sistema de Conciliación y Prevención de Fraude para Comercio Conversacional (v1.0 MVP) |
| **Entregable** | ENT-01 — Especificación de Requisitos de Software (SRS) |
| **Versión** | 1.1 — Línea Base Aprobada (Decisiones de Producto Cerradas) |
| **Documento base** | [01-alcance-proyecto.md](./01-alcance-proyecto.md) (v1.0) |
| **Criterio de aceptación** | Todos los módulos del alcance tienen reglas y estados definidos sin ambigüedades. |

---

## 1. Introducción y Glosario del Dominio

### 1.1 Propósito
Este documento especifica de forma verificable y sin ambigüedades los requisitos funcionales, requisitos no funcionales, reglas de negocio deterministas, máquinas de estado, catálogo de alertas y casos de uso del MVP (Fase 1). Sirve como contrato técnico vinculante para el diseño de arquitectura y modelo de datos (**ENT-02**), la implementación (**ENT-03** a **ENT-05**) y el plan de pruebas (**ENT-06**).

### 1.2 Glosario de Términos Clave

| Término | Definición Operativa |
| :--- | :--- |
| **Comercio (`Tenant`)** | Organización cliente registrada en la plataforma. Constituye el límite estricto de aislamiento de datos, usuarios, cuentas y reglas. |
| **Cuenta Receptora** | Cuenta bancaria o billetera digital (ej. Yape, Plin, BCP, Interbank, BBVA) perteneciente al comercio donde se espera recibir los pagos de clientes. |
| **Pedido (`Order`)** | Venta registrada por un operador o vía webhook que define un monto esperado, cliente, canal de chat y estado financiero/despacho. Un pedido puede recibir uno o múltiples pagos (pagos parciales). |
| **Comprobante / Pago (`PaymentReceipt`)** | Evidencia visual (imagen/PDF) enviada por el comprador para acreditar un abono, junto con sus metadatos, hashes, datos extraídos por OCR y estado de verificación. |
| **Movimiento Real (`BankMovement`)** | Registro objetivo de un abono efectivamente acreditado en una cuenta del comercio, ingerido exclusivamente desde fuentes de solo lectura (correo bancario verificado o extracto CSV/XLSX). Constituye la **única fuente de verdad financiera**. |
| **Conciliación** | Proceso determinista de emparejar un `Comprobante` con un único `Movimiento Real` disponible para certificar que el dinero fue acreditado por el monto exacto. |
| **Revisión Humana (HITL)** | Intervención explícita de un usuario autorizado (`ADMIN` u `OPERADOR` según permisos) para resolver casos `SOSPECHOSO`, `DUPLICADO` o `PENDIENTE_ACREDITACION` con registro de auditoría inmutable. |
| **Ventana de Conciliación** | Rango temporal configurable en el cual el sistema acepta emparejar un comprobante con un abono real y mantiene el reintento diferido antes de marcar alerta. |

---

## 2. Modelo de Estados y Transiciones (Cero Ambigüedad)

Para manejar limpiamente pagos únicos, pagos parciales, abonos retrasados y fraude sin ambigüedad, el sistema separa el ciclo de vida en **tres entidades acopladas**: **Pago/Comprobante**, **Movimiento Real** y **Pedido**.

### 2.1 Máquina de Estados: Pago / Comprobante (`EstadoPago`)

Los cinco estados de negocio definidos en el alcance son: `VERIFICADO`, `PENDIENTE_ACREDITACION`, `DUPLICADO`, `SOSPECHOSO` y `RECHAZADO`. Se incluye `EN_PROCESO` únicamente como estado técnico transitorio (SLA < 10 s) mientras corren hashing, OCR y el motor de reglas.

```mermaid
stateDiagram-v2
    [*] --> EN_PROCESO : Ingesta de comprobante (Web o Webhook)

    EN_PROCESO --> DUPLICADO : Hash SHA-256, pHash o codigo op ya registrado
    EN_PROCESO --> SOSPECHOSO : Anomalia critica (monto alterado, destinatario, ilegible, ambiguedad)
    EN_PROCESO --> VERIFICADO : Emparejamiento valido con MovimientoReal DISPONIBLE
    EN_PROCESO --> PENDIENTE_ACREDITACION : Valido visualmente pero sin abono real aun

    PENDIENTE_ACREDITACION --> VERIFICADO : Llega MovimientoReal coincidente (conciliacion diferida)
    PENDIENTE_ACREDITACION --> SOSPECHOSO : Expira ventana de espera o se detecta anomalia al llegar movimiento
    PENDIENTE_ACREDITACION --> DUPLICADO : Se detecta colision de codigo tras correccion OCR
    PENDIENTE_ACREDITACION --> RECHAZADO : Rechazo manual con motivo (HITL)

    SOSPECHOSO --> VERIFICADO : Aprobacion manual HITL (vinculando movimiento o override Admin)
    SOSPECHOSO --> PENDIENTE_ACREDITACION : Correccion manual de OCR sin movimiento aun
    SOSPECHOSO --> RECHAZADO : Rechazo manual con motivo (HITL)

    DUPLICADO --> VERIFICADO : Override excepcional solo Admin (falso positivo pHash con movimiento distinto)
    DUPLICADO --> RECHAZADO : Confirmacion manual de rechazo (HITL)

    VERIFICADO --> SOSPECHOSO : Desvinculacion manual solo Admin por error humano previo
    RECHAZADO --> EN_PROCESO : Reapertura manual solo Admin (crea traza de auditoria)
```

#### Matriz de Transiciones Permitidas — `EstadoPago`

| Origen | Destino | Disparador | Condición / Guard | Rol Autorizado | Efecto Colateral |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `(nuevo)` | `EN_PROCESO` | Subida web o webhook válido | Archivo válido (formato/tamaño) e idempotencia OK | `ADMIN`, `OPERADOR`, `SISTEMA` | Almacena imagen cifrada, calcula SHA-256/pHash y encola OCR |
| `EN_PROCESO` | `DUPLICADO` | Reglas `RN-03`, `RN-04` o `RN-05` | Coincidencia de SHA-256, pHash ≤ umbral o `(entidad, codigo_op)` existente | `SISTEMA` | Enlaza `comprobante_original_id`, registra alerta `CRITICA`, suma a "fraude bloqueado" |
| `EN_PROCESO` | `SOSPECHOSO` | Reglas `RN-06`, `RN-07`, `RN-08` | Destinatario inválido, monto editado vs movimiento, moneda distinta, ilegible o ≥ 2 movimientos candidatos | `SISTEMA` | Genera código(s) de alerta detallados y notifica al panel |
| `EN_PROCESO` | `VERIFICADO` | Reglas `RN-01` + `RN-08` | Match 1:1 válido (Nivel A o B) con `MovimientoReal.estado == DISPONIBLE` | `SISTEMA` | Bloquea `MovimientoReal` → `CONCILIADO`, recalcula saldo del `Pedido` |
| `EN_PROCESO` | `PENDIENTE_ACREDITACION` | Regla `RN-08` (Nivel C) | Sin duplicado ni anomalía crítica, pero sin `MovimientoReal` disponible aún | `SISTEMA` | Inscribe pago en cola de conciliación diferida con `vence_en` |
| `PENDIENTE_ACREDITACION` | `VERIFICADO` | Nuevo `MovimientoReal` (correo/CSV) | Match válido Nivel A/B antes de resolución manual | `SISTEMA` | `MovimientoReal` → `CONCILIADO`, notifica operador, recalcula `Pedido` |
| `PENDIENTE_ACREDITACION` | `SOSPECHOSO` | Job de expiración (`RN-09`) o discrepancia al llegar abono | `now() > vence_en` sin abono, o llega movimiento con igual `codigo_op` pero distinto monto | `SISTEMA` | Emite alerta `SIN_ABONO_TRAS_VENTANA` o `MONTO_ALTERADO_EN_CAPTURA` |
| `SOSPECHOSO` | `VERIFICADO` | Revisión HITL | (a) Vincula `MovimientoReal` `DISPONIBLE` (`ADMIN` o `OPERADOR` si habilitado), o (b) Override sin movimiento (solo `ADMIN`, motivo obligatorio) | `ADMIN` (y `OPERADOR` solo si vincula movimiento y no es alerta crítica) | Marca `metodo_verificacion = MANUAL_VINCULADO` o `MANUAL_OVERRIDE`, recalcula `Pedido` |
| `SOSPECHOSO` / `PENDIENTE_ACREDITACION` / `DUPLICADO` | `RECHAZADO` | Revisión HITL | Motivo de rechazo obligatorio seleccionado | `ADMIN`, `OPERADOR` | Recalcula `Pedido` y registra en `AuditLog` |
| `DUPLICADO` | `VERIFICADO` | Revisión HITL excepcional | Solo si se vincula un `MovimientoReal` distinto `DISPONIBLE` y con motivo obligatorio (ej. falso positivo de pHash) | Solo `ADMIN` | Vincula movimiento, registra `MANUAL_OVERRIDE`, recalcula `Pedido` |
| `VERIFICADO` | `SOSPECHOSO` | Desvinculación manual | Motivo obligatorio; no permitido si el cierre de caja del día fue bloqueado sin permiso de reapertura | Solo `ADMIN` | Libera `MovimientoReal` → `DISPONIBLE`, recalcula `Pedido` |

---

### 2.2 Máquina de Estados: Movimiento Real (`EstadoMovimiento`)

```mermaid
stateDiagram-v2
    [*] --> CUARENTENA : Correo falla SPF/DKIM o remitente no autorizado (RN-10)
    [*] --> DISPONIBLE : Abono parseado valido (Correo verificado o CSV/XLSX)

    CUARENTENA --> DISPONIBLE : Aprobacion explicita de Admin tras verificar origen
    CUARENTENA --> IGNORADO : Descarte manual de Admin (correo falso/spam)

    DISPONIBLE --> CONCILIADO : Emparejamiento automatico 1:1 con Pago
    DISPONIBLE --> CONCILIADO_MANUAL : Vinculacion manual HITL con Pago o creacion directa de Pedido
    DISPONIBLE --> IGNORADO : Admin marca movimiento no comercial (ej. transferencia propia)

    CONCILIADO --> DISPONIBLE : Admin desvincula Pago (RN-11)
    CONCILIADO_MANUAL --> DISPONIBLE : Admin desvincula Pago (RN-11)
    IGNORADO --> DISPONIBLE : Admin reactiva movimiento por error
```

---

### 2.3 Máquina de Estados: Pedido (`EstadoPedido`)

El estado del pedido refleja el agregado financiero de sus pagos activos (`EstadoPago`) y su avance logístico de entrega:

```mermaid
stateDiagram-v2
    [*] --> PENDIENTE_PAGO : Creacion del pedido

    PENDIENTE_PAGO --> EN_REVISION : Algun pago asociado en SOSPECHOSO o DUPLICADO
    PENDIENTE_PAGO --> PAGO_PARCIAL : 0 < monto_verificado < monto_esperado
    PENDIENTE_PAGO --> PAGADO : monto_verificado >= monto_esperado (y sin alertas abiertas)

    EN_REVISION --> PENDIENTE_PAGO : Alertas rechazadas y monto_verificado == 0
    EN_REVISION --> PAGO_PARCIAL : Alertas resueltas y 0 < monto_verificado < monto_esperado
    EN_REVISION --> PAGADO : Alertas resueltas y monto_verificado >= monto_esperado

    PAGO_PARCIAL --> EN_REVISION : Nuevo abono parcial marcado SOSPECHOSO o DUPLICADO
    PAGO_PARCIAL --> PAGADO : Nuevo abono verificado completa monto_esperado

    PAGADO --> DESPACHADO : Operador/Admin confirma despacho
    PAGO_PARCIAL --> DESPACHADO : Solo si comercio habilita despacho parcial (con advertencia y auditoria)
    PENDIENTE_PAGO --> DESPACHADO : Solo si comercio habilita contraentrega/credito (bloqueado si hay alerta activa)

    PENDIENTE_PAGO --> CANCELADO : Cancelacion manual
    EN_REVISION --> CANCELADO : Cancelacion manual (fraude confirmado)
    PAGO_PARCIAL --> CANCELADO : Cancelacion manual por Admin (registra saldo a devolver)
    PAGADO --> CANCELADO : Cancelacion manual por Admin (requiere motivo)
```

> [!IMPORTANT]
> **Invariante Financiero del Pedido:** `monto_pagado_verificado` se calcula **exclusivamente** como la suma de `monto_acreditado` de los pagos vinculados en estado `VERIFICADO`. Los pagos en `PENDIENTE_ACREDITACION`, `SOSPECHOSO`, `DUPLICADO` o `RECHAZADO` **nunca** suman al saldo pagado del pedido.

---

## 3. Requisitos Funcionales (RF)

### Módulo 1: Gestión de Comercios, Multi-tenancy y Seguridad

| ID | Requisito Funcional | Prioridad | Criterio de Verificación |
| :--- | :--- | :--- | :--- |
| **RF-101** | **Registro y Onboarding de Comercio:** El sistema debe permitir registrar un nuevo comercio creando simultáneamente su organización (`tenant`), cuenta de usuario `ADMIN`, moneda base (ISO 4217, ej. `PEN`, `MXN`, `COP`, `USD`), zona horaria IANA (ej. `America/Lima`) y una dirección de correo entrante única e impredecible para recepción de alertas bancarias. | Alta | Al completar registro, el tenant queda operativo con casilla inbound única de alta entropía y sesión autenticada. |
| **RF-102** | **Autenticación y Gestión de Sesiones:** El sistema debe autenticar usuarios mediante correo y contraseña robusta (mín. 10 caracteres, hash Argon2id o bcrypt), con sesiones seguras (cookies `HttpOnly`, `Secure`, `SameSite=Lax`), expiración por inactividad, cierre de sesión y flujo de restablecimiento de contraseña mediante token temporal de un solo uso. | Alta | Credenciales inválidas reciben error genérico; tras 5 intentos fallidos se aplica rate limiting/bloqueo temporal. |
| **RF-103** | **Aislamiento Multi-tenant Estricto:** Toda operación de lectura, escritura, búsqueda, descarga de imagen, procesamiento de webhook y exportación debe estar restringida estrictamente al `tenant_id` autenticado. | Crítica | Pruebas de integración verifican que un usuario del Tenant A recibe `403/404` al solicitar IDs, URLs o correos del Tenant B. |
| **RF-104** | **Gestión de Usuarios y Roles (RBAC):** El `ADMIN` debe poder invitar usuarios por correo con rol `ADMIN` u `OPERADOR`, cambiar roles, desactivar/reactivar cuentas y revocar sesiones activas. No se puede eliminar ni degradar al último `ADMIN` activo del comercio. | Alta | Un usuario desactivado pierde acceso de forma inmediata; cada rol respeta estrictamente la matriz RBAC (Sección 3.1). |
| **RF-105** | **Configuración de Cuentas Receptoras:** El `ADMIN` debe poder dar de alta, editar y desactivar las cuentas/billeteras donde cobra el comercio, definiendo: entidad financiera (ej. Yape, Plin, BCP, Interbank, BBVA), tipo (`BILLETERA`, `CUENTA_BANCARIA`), nombre exacto del titular, alias aceptados del titular (ej. razón social o nombre abreviado en apps), últimos 4 dígitos de cuenta o teléfono, y moneda. | Alta | El motor de antifraude utiliza solo cuentas activas del comercio para validar beneficiario (`RN-06`). |
| **RF-106** | **Configuración de Reglas de Conciliación:** El `ADMIN` debe poder configurar por comercio: (a) ventana de tiempo para emparejamiento con código de operación (default ±24 h), (b) ventana estricta sin código de operación (default ±15 min), (c) plazo máximo de espera antes de expirar `PENDIENTE_ACREDITACION` (default 24 h, rango 2–72 h), (d) umbral de similitud de imagen pHash (default distancia Hamming ≤ 5), y (e) política de permiso de despacho en pagos no `PAGADO`. | Media | Los cambios aplican a nuevas evaluaciones y quedan registrados en el `AuditLog` con valores anterior/nuevo. |
| **RF-107** | **Asistente de Verificación de Reenvío Bancario:** El sistema debe proveer instrucciones paso a paso (Gmail/Outlook) y detectar automáticamente el correo de confirmación de reenvío (forwarding verification email) enviado por el proveedor de correo del comercio, mostrándolo en el panel para que el `ADMIN` confirme el enlace sin fricción técnica. | Alta | Al configurar reenvío en Gmail/Outlook hacia la casilla inbound del tenant, el código/enlace de confirmación aparece en el panel en < 30 s. |
| **RF-108** | **Gestión de Llaves Webhook por Comercio:** El `ADMIN` debe poder generar, rotar y revocar secretos de firma (`HMAC-SHA256`) para el canal de ingesta automatizada de comprobantes. | Media | Al rotar un secreto, las peticiones firmadas con el secreto revocado son rechazadas con HTTP `401`. |

#### 3.1 Matriz de Permisos por Rol (RBAC)

| Capacidad / Acción | `ADMIN` (Dueño) | `OPERADOR` (Vendedor/Despachador) |
| :--- | :---: | :---: |
| Configurar cuentas receptoras, casilla inbound y reglas antifraude | Sí | No |
| Gestionar usuarios y roles del comercio | Sí | No |
| Crear y editar pedidos | Sí | Sí |
| Subir comprobantes y consultar estado de verificación | Sí | Sí |
| Ver evidencia lado a lado (comprobante vs movimiento candidato) | Sí | Sí |
| Aprobar manualmente vinculando un `MovimientoReal` `DISPONIBLE` (sin alerta crítica) | Sí | Configurable (default: No) |
| Aprobar manualmente sin respaldo bancario (`MANUAL_OVERRIDE`) o anular alerta `DUPLICADO`/`MONTO_ALTERADO` | Sí | **Nunca** |
| Rechazar comprobante con motivo obligatorio | Sí | Sí |
| Importar extractos bancarios (CSV/XLSX) | Sí | Configurable (default: No) |
| Marcar pedido como `DESPACHADO` (si estado es `PAGADO`) | Sí | Sí |
| Desvincular un pago ya `VERIFICADO` | Sí | No |
| Ver cierre de caja diario y exportar CSV/XLSX | Sí | Solo lectura (configurable) |
| Consultar registro de auditoría completo (`AuditLog`) | Sí | No |

---

### Módulo 2: Ingesta y Procesamiento de Comprobantes

| ID | Requisito Funcional | Prioridad | Criterio de Verificación |
| :--- | :--- | :--- | :--- |
| **RF-201** | **Carga Web Rápida de Comprobantes:** La interfaz web debe permitir subir uno o varios comprobantes mediante arrastrar y soltar (drag & drop), selector de archivos, **pegado directo desde portapapeles (`Ctrl+V` / `Cmd+V`)** y cámara/galería en móvil. Formatos permitidos: `JPEG`, `PNG`, `WebP` y `PDF` (primera página rasterizada a imagen); tamaño máximo: `10 MB`. | Alta | El sistema valida tipo MIME real (magic bytes), rechaza archivos corruptos o > 10 MB con mensaje claro y registra el comprobante en < 2 s. |
| **RF-202** | **Ingesta Automatizada vía Webhook:** El sistema debe exponer un endpoint autenticado (`POST /api/v1/webhooks/receipts`) compatible con integraciones de WhatsApp Business / Make / n8n / bots propios que reciba la imagen (URL segura o base64/multipart), referencia de chat, teléfono/nombre del cliente, monto esperado opcional y un `external_message_id`. | Alta | Valida firma `HMAC-SHA256`; si recibe un `external_message_id` ya procesado del mismo tenant, retorna HTTP `200` idempotente sin crear registro duplicado ni disparar falso fraude. |
| **RF-203** | **Almacenamiento Seguro e Inmutable:** Cada comprobante original debe almacenarse cifrado en reposo en almacenamiento de objetos privado (sin acceso público), conservando el archivo inalterado como evidencia forense y entregándose al frontend exclusivamente mediante URLs firmadas temporales (TTL ≤ 15 min) verificadas por `tenant_id`. | Crítica | Un intento de acceso directo a la URL sin firma válida o expirada retorna HTTP `403`. |
| **RF-204** | **Cálculo de Huellas Digitales (Hashing):** Antes o en paralelo a la extracción OCR, el sistema debe calcular y persistir: (a) `sha256_hash` de los bytes originales del archivo, y (b) `perceptual_hash` (`pHash` de 64 bits) sobre la imagen normalizada (escala de grises y redimensionado estándar) para resistir recompresión de WhatsApp/Instagram. | Crítica | Dos versiones recomprimidas por WhatsApp de la misma captura generan una distancia de Hamming ≤ 5 y disparan verificación de duplicado. |
| **RF-205** | **Extracción Estructurada por Visión/OCR:** El sistema debe extraer de forma estructurada los campos clave del comprobante (ver Tabla 3.2) devolviendo un JSON tipado con puntaje de confianza por campo (`0.00–1.00`) y clasificación de calidad (`EXTRAIDO`, `LEGIBILIDAD_BAJA`, `NO_ES_COMPROBANTE`, `ERROR_EXTRACCION`). | Crítica | Precisión ≥ 95% en campos críticos sobre el conjunto de prueba de ≥ 50 comprobantes y latencia p95 < 8 s. |
| **RF-206** | **Normalización Determinista de Campos Extraídos:** Los valores extraídos por OCR deben pasar por normalización determinista antes de almacenarse para conciliación: monto como decimal exacto (sin ambigüedad de separador de miles/decimales), moneda ISO 4217, fecha/hora convertida a UTC y zona horaria del tenant, código de operación en mayúsculas sin espacios ni guiones espurios, y nombres sin tildes ni espacios múltiples. | Alta | Variaciones como `"S/ 1,250.50"` y `"1250,50"` o `"OP-004512"` y `"004512"` se normalizan consistentemente según reglas de entidad. |
| **RF-207** | **Señales Auxiliares de Integridad Visual y Metadatos:** El procesador debe inspeccionar metadatos del archivo (EXIF/XMP) y coherencia básica de campos (ej. fecha futura > 15 min respecto al reloj del servidor, software de edición detectado como Photoshop/Canva/PicsArt, monto negativo o cero) registrándolos como señales auxiliares (`anomaly_signals`) que alimentan el motor antifraude. | Media | Una captura con fecha futura o etiqueta EXIF de editor gráfico genera bandera `FECHA_ANOMALA` o `METADATOS_EDICION` visible para el revisor. |
| **RF-208** | **Corrección Manual de Campos OCR y Re-conciliación:** Si un comprobante tuvo `LEGIBILIDAD_BAJA` o un dígito mal leído por OCR, un usuario autorizado debe poder corregir el campo extraído conservando el valor original extraído por OCR en el historial (`ocr_original` vs `valores_corregidos`) y disparar automáticamente una nueva ejecución del motor de conciliación. | Alta | Tras corregir un dígito erróneo en `codigo_operacion`, el motor re-evalúa contra `MovimientosReales` y concilia si existe coincidencia real. |
| **RF-209** | **Reprocesamiento Seguro ante Fallos de Proveedor OCR:** Si el servicio externo de OCR/Visión falla o excede el timeout, el job debe reintentar automáticamente con backoff exponencial (mín. 3 intentos) y, si persiste el error, marcar el comprobante en `SOSPECHOSO` con causa `ERROR_EXTRACCION` permitiendo reintento manual con un clic. | Alta | Ningún comprobante queda atascado indefinidamente en `EN_PROCESO` (timeout máximo de rescate: 60 s). |

#### 3.2 Contrato de Campos Extraídos del Comprobante

| Campo | Tipo | Obligatorio para Auto-Verificación | Notas de Normalización |
| :--- | :--- | :---: | :--- |
| `monto` | `Decimal(12,2)` | Sí | Valor positivo estricto (`> 0`). |
| `moneda` | `ISO 4217` (ej. `PEN`) | Sí | Inferido del símbolo (`S/` → `PEN`) o moneda base si la plantilla es inequívoca (ej. Yape/Plin siempre `PEN`). |
| `fecha_hora_operacion` | `Timestamp` | Sí | Interpretado en la zona horaria del comercio si no trae offset explícito. |
| `entidad_origen` | `Enum / String` | Sí | Ej.: `YAPE`, `PLIN`, `BCP`, `INTERBANK`, `BBVA`, `SCOTIABANK`, `OTRO`. |
| `codigo_operacion` | `String` | Condicional (Sí en Nivel A; opcional en Nivel B) | Normalizado (uppercase, alfanumérico). |
| `codigo_seguridad` | `String` | Opcional | Ej. código de 3 dígitos de Yape cuando esté presente; fortalece el match Nivel B. |
| `nombre_emisor` | `String` | Condicional (Sí en Nivel B) | Normalizado sin acentos para comparación difusa. |
| `nombre_destinatario` | `String` | Recomendado | Validado contra `CuentasReceptoras` del comercio (`RN-06`). |
| `referencia_cuenta_destino` | `String` | Opcional | Últimos dígitos de cuenta o teléfono si la captura los muestra. |

---

### Módulo 3: Ingesta de Movimientos Reales (Fuente de Verdad)

| ID | Requisito Funcional | Prioridad | Criterio de Verificación |
| :--- | :--- | :--- | :--- |
| **RF-301** | **Recepción Automatizada de Correos Bancarios (Inbound Email):** El sistema debe recibir correos reenviados a la dirección dedicada de cada comercio mediante webhook del proveedor de correo entrante, validar su firma de webhook y asociarlos al `tenant_id` correspondiente de forma asíncrona. | Crítica | Correo recibido se persiste en formato crudo (cabeceras + texto/HTML sanitizado) y se encola para parseo en < 2 s. |
| **RF-302** | **Verificación Antispoofing de Correos Entrantes:** Para cada correo entrante, el sistema debe evaluar los resultados de autenticación (`SPF`, `DKIM`, `DMARC`), la cadena `From` / `Return-Path` / remitente original en caso de reenvío automático (ej. `X-Forwarded-For`, `Delivered-To`, cabeceras de Gmail/Outlook) contra la lista blanca de dominios bancarios soportados. | Crítica | Un correo enviado desde un dominio personal no autorizado simulando ser un banco se envía a `CUARENTENA` (`CORREO_NO_CONFIABLE`) y nunca auto-verifica pagos. |
| **RF-303** | **Registro Modular de Parsers por Entidad Bancaria:** El sistema debe implementar parsers desacoplados y versionados por institución financiera/billetera (ej. `yape_v1`, `plin_v1`, `bcp_v1`, `interbank_v1`, `bbva_v1`), cada uno con selección automática por remitente/asunto y pruebas unitarias sobre plantillas reales. | Crítica | Agregar o actualizar la plantilla de un banco no modifica la lógica de otros bancos ni el motor de conciliación. |
| **RF-304** | **Filtrado Exclusivo de Abonos (Ingresos):** Los parsers deben distinguir explícitamente entre abonos recibidos (créditos) y egresos/compras/transferencias salientes (débitos), ingiriendo como `MovimientoReal` en estado `DISPONIBLE` únicamente los abonos acreditados a favor del comercio. | Crítica | Un correo de notificación de pago realizado *por* el comercio se clasifica como débito ignorado y nunca puede conciliar una venta. |
| **RF-305** | **Deduplicación Idempotente de Movimientos Reales:** El sistema debe impedir la creación de movimientos reales duplicados provenientes de reenvíos repetidos del mismo correo o del solapamiento entre correo bancario y carga de extracto CSV, usando una llave de deduplicación determinista por tenant (`message_id` y/o huella de transacción `(entidad, codigo_operacion, monto, fecha_truncada)`). | Crítica | Importar un CSV que contiene 20 operaciones ya recibidas por correo resulta en 0 movimientos duplicados y reporta exactamente `"20 omitidos por duplicado"`. |
| **RF-306** | **Importación Manual de Extractos Bancarios (CSV/XLSX):** El sistema debe permitir subir archivos `.csv` y `.xlsx` (máx. 5 MB o 5,000 filas), ofrecer plantillas preconfiguradas por banco y un mapeador visual de columnas (fecha, monto/abono, descripción/emisor, código de operación, moneda) para formatos genéricos. | Alta | Antes de confirmar la carga, el usuario visualiza una vista previa con: filas válidas (abonos), débitos excluidos, duplicados omitidos y filas con error. |
| **RF-307** | **Disparo Automático de Conciliación Diferida:** Toda nueva inserción confirmada de uno o más `MovimientoReal` en estado `DISPONIBLE` (sea por correo o por lote CSV/XLSX) debe disparar automáticamente una corrida de conciliación contra los pagos en `PENDIENTE_ACREDITACION` (y opcionalmente `SIN_ABONO_TRAS_VENTANA` no resueltos) del comercio. | Crítica | Al ingresar el abono real, el pago pendiente pasa automáticamente a `VERIFICADO` en < 5 s. |
| **RF-308** | **Cola de Correos No Parseables y Monitoreo de Salud:** Todo correo proveniente de un remitente bancario reconocido cuyo formato no pueda ser parseado debe almacenarse en una cola de revisión (`PENDIENTE_PARSEO`) sin descartarse silenciosamente, y disparar una alerta interna de ingeniería/operación si la tasa de error de un parser supera el 5% en una ventana de 1 hora. | Alta | Ningún correo bancario con cambio de plantilla se pierde; el `ADMIN` recibe aviso de degradación y puede recurrir a carga CSV mientras se actualiza el parser. |

---

### Módulo 4: Motor de Conciliación y Reglas Antifraude

| ID | Requisito Funcional | Prioridad | Criterio de Verificación |
| :--- | :--- | :--- | :--- |
| **RF-401** | **Pipeline Determinista de Evaluación:** Cada comprobante procesado debe evaluarse estrictamente en un orden secuencial e inmutable: (1) Legibilidad/validez del documento, (2) Detección de duplicados (`SHA-256`, `pHash`, `codigo_operacion`), (3) Validación de destinatario y moneda, (4) Búsqueda y emparejamiento contra `MovimientosReales` disponibles, (5) Validación de integridad de monto y anomalías, (6) Asignación de estado final y actualización del pedido. | Crítica | Dado un mismo estado de base de datos, el motor produce el mismo resultado de forma 100% determinista y trazable por regla ejecutada. |
| **RF-402** | **Detección Multicapa de Duplicados:** El motor debe ejecutar tres capas independientes de detección dentro del comercio: (a) Hash exacto `SHA-256`, (b) Distancia de Hamming de `pHash` ≤ umbral configurado, y (c) Coincidencia exacta de `(entidad_origen, codigo_operacion_normalizado)` (y `codigo_seguridad` si aplica). Cualquier coincidencia en (a) o (c) marca `DUPLICADO` inmediatamente enlazando el comprobante y pedido original. | Crítica | 100% de detección sobre comprobantes idénticos, recomprimidos por WhatsApp o con código de operación reutilizado en distinto pedido. |
| **RF-403** | **Emparejamiento por Niveles de Confianza (Nivel A y Nivel B):** El motor debe soportar: (a) **Nivel A (con código de operación):** coincidencia exacta de `moneda`, `monto` (0.00 tolerancia), `codigo_operacion` y diferencia temporal dentro de `ventana_fuerte`; (b) **Nivel B (sin código de operación comparable):** coincidencia exacta de `moneda` y `monto`, similitud de `nombre_emisor` ≥ 0.85 (o coincidencia de `codigo_seguridad` Yape), diferencia temporal dentro de `ventana_estricta` (default ±15 min) y **unicidad estricta** (exactamente 1 movimiento candidato disponible). | Crítica | Si existen 2 abonos disponibles del mismo monto dentro de ±15 min sin código de operación diferenciador, el pago pasa a `SOSPECHOSO` (`AMBIGUEDAD_MULTIPLE`), jamás auto-verifica al azar. |
| **RF-404** | **Detección de Fraude por Edición de Monto:** Si el `codigo_operacion` del comprobante coincide con un `MovimientoReal` del comercio (disponible o ya conciliado), pero el `monto` extraído de la captura difiere del `monto` real acreditado en el banco, el motor debe marcar inmediatamente `SOSPECHOSO` con severidad `CRITICA` y código `MONTO_ALTERADO_EN_CAPTURA`, mostrando ambos montos lado a lado. | Crítica | Comprobante editado de S/ 10.00 a S/ 100.00 con código de operación real es bloqueado con alerta crítica `MONTO_ALTERADO_EN_CAPTURA`. |
| **RF-405** | **Bloqueo Transaccional Anti-Doble Gasto:** Al conciliar un `Comprobante` con un `MovimientoReal`, el sistema debe adquirir un bloqueo transaccional a nivel de fila/BD garantizando que dos comprobantes concurrentes jamás puedan consumir el mismo `MovimientoReal`. | Crítica | Prueba de concurrencia enviando el mismo comprobante simultáneamente en 5 hilos resulta en 1 `VERIFICADO` y 4 `DUPLICADO`. |
| **RF-406** | **Gestión de Conciliación Diferida y Expiración Automática:** Si no existe aún un `MovimientoReal` coincidente y no hay alertas bloqueantes, el pago pasa a `PENDIENTE_ACREDITACION` con marca `vence_en = fecha_creacion + tiempo_espera_acreditacion`. Un proceso programado (cada 5–10 min) debe transicionar a `SOSPECHOSO` (`SIN_ABONO_TRAS_VENTANA`) todos los pagos pendientes vencidos. | Alta | Pago sin correo bancario tras superar la ventana configurada cambia automáticamente a `SOSPECHOSO` y alerta al comercio. |
| **RF-407** | **Soporte a Pagos Parciales y Sobrepagos:** El motor debe permitir vincular múltiples comprobantes a un mismo `Pedido`. Cada comprobante se concilia individualmente 1:1 con su propio `MovimientoReal`, acumulando el total verificado en el `Pedido` (`PAGO_PARCIAL` hasta cubrir `monto_esperado`, luego `PAGADO`). Si el monto verificado supera el saldo pendiente del pedido, el pago queda `VERIFICADO` con bandera informativa `SOBREPAGO`. | Alta | Pedido de S/ 200 pagado con dos Yapes verificados de S/ 100 cada uno pasa de `PENDIENTE_PAGO` → `PAGO_PARCIAL` (saldo S/ 100) → `PAGADO` (saldo S/ 0). |
| **RF-408** | **Trazabilidad Explicable de Decisiones:** Cada evaluación del motor debe almacenar un objeto `evaluation_trace` con: versión de reglas, lista de reglas evaluadas (pasó/falló), códigos de alerta generados, `movimiento_id` emparejado o candidatos evaluados, y puntaje de confianza. | Alta | En la UI de auditoría, el comercio siempre entiende **por qué** un pago fue verificado, detenido o marcado como sospechoso. |
| **RF-409** | **Cálculo de Métrica de Fraude Bloqueado:** El sistema debe contabilizar el monto acumulado de comprobantes bloqueados en estado `DUPLICADO` o `SOSPECHOSO` con alertas de fraude confirmadas/rechazadas (`MONTO_ALTERADO_EN_CAPTURA`, `SIN_ABONO_TRAS_VENTANA`, `DUP_*`, `DESTINATARIO_NO_COINCIDE`) para mostrar el valor protegido en el dashboard. | Media | Al rechazar un comprobante falso de S/ 350, el indicador de "Fraude bloqueado del periodo" se incrementa exactamente en S/ 350. |
| **RF-410** | **Re-evaluación Idempotente:** El motor debe poder re-ejecutarse sobre un pago no finalizado (ej. tras corrección OCR o cambio de configuración de cuentas receptoras) sin duplicar alertas previas ni corromper vínculos bancarios existentes. | Alta | Re-evaluar un pago `PENDIENTE_ACREDITACION` actualiza sus resultados limpiamente y conserva historial de evaluaciones. |

#### Flujo Determinista del Motor de Conciliación y Antifraude

```mermaid
flowchart TD
    A["Comprobante en EN_PROCESO"] --> B{"Archivo legible y es comprobante?"}
    B -- No --> S1["SOSPECHOSO (COMPROBANTE_ILEGIBLE / NO_ES_COMPROBANTE)"]
    B -- Si --> C{"Coincide SHA-256 o codigo_op existente?"}
    C -- Si --> D1["DUPLICADO (DUP_HASH_EXACTO / DUP_CODIGO_OPERACION)"]
    C -- No --> D{"Coincide pHash <= umbral?"}
    D -- Si --> D2["DUPLICADO / SOSPECHOSO (DUP_IMAGEN_SIMILAR)"]
    D -- No --> E{"Moneda y destinatario validos?"}
    E -- No --> S2["SOSPECHOSO (MONEDA_DISTINTA / DESTINATARIO_NO_COINCIDE)"]
    E -- Si --> F{"Existe MovimientoReal con mismo codigo_op?"}
    F -- Si --> G{"Monto exacto y estado DISPONIBLE?"}
    G -- "Monto distinto" --> S3["SOSPECHOSO CRITICO (MONTO_ALTERADO_EN_CAPTURA)"]
    G -- "Ya usado" --> D3["DUPLICADO (DUP_MOVIMIENTO_YA_USADO)"]
    G -- "Exacto y DISPONIBLE" --> V1["VERIFICADO (Match Nivel A) -> Bloquea Movimiento"]
    F -- No --> H{"Candidatos Nivel B (monto + emisor/cod_seg + ventana estricta)?"}
    H -- "Exactamente 1" --> V2["VERIFICADO (Match Nivel B) -> Bloquea Movimiento"]
    H -- "2 o mas" --> S4["SOSPECHOSO (AMBIGUEDAD_MULTIPLE)"]
    H -- "0 candidatos" --> P1["PENDIENTE_ACREDITACION (Cola diferida)"]
    P1 -- "Llega abono valido" --> V1
    P1 -- "Vence ventana sin abono" --> S5["SOSPECHOSO (SIN_ABONO_TRAS_VENTANA)"]
```

---

### Módulo 5: Panel de Pedidos, Revisión Humana y Cierre de Caja

| ID | Requisito Funcional | Prioridad | Criterio de Verificación |
| :--- | :--- | :--- | :--- |
| **RF-501** | **Registro Ligero de Pedidos (Flujo 1-Paso):** El operador debe poder registrar un pedido con campos mínimos: nombre del cliente, canal (`WHATSAPP`, `INSTAGRAM`, `OTRO`), identificador/referencia de chat (teléfono o `@usuario`), monto esperado, moneda (default del comercio), resumen opcional de productos y carga inmediata de comprobante en el mismo formulario. | Alta | Un operador completa el registro de pedido + pegado de comprobante en ≤ 30 s. |
| **RF-502** | **Bandeja Operativa de Pedidos y Pagos:** El dashboard principal debe mostrar tarjetas de resumen diario (Total verificado, Pendientes de acreditación, Alertas activas, Fraude bloqueado) y tabla/lista filtrable en tiempo real por estado de pago, estado de pedido, rango de fechas, canal, entidad financiera y búsqueda por nombre de cliente, teléfono o código de operación. | Alta | Las actualizaciones de estado tras terminar el OCR se reflejan automáticamente (polling inteligente o SSE/WebSocket) sin recargar la página. |
| **RF-503** | **Visor de Revisión Lado a Lado (Human-in-the-Loop):** Al abrir un pago en revisión (`SOSPECHOSO`, `DUPLICADO` o `PENDIENTE_ACREDITACION`), el panel debe presentar: (a) izquierda: imagen del comprobante con zoom/rotación, campos extraídos con indicadores de confianza y alertas resaltadas; (b) derecha: movimientos bancarios candidatos sugeridos por monto/fecha o el comprobante original en caso de colisión por duplicado. | Crítica | El revisor puede comparar visualmente evidencia y ejecutar "Aprobar y vincular", "Rechazar" o "Corregir OCR" en 1–2 clics. |
| **RF-504** | **Acciones HITL con Motivo Obligatorio y Auditoría:** Toda aprobación manual excepcional (`MANUAL_OVERRIDE`), desvinculación o rechazo definitivo debe exigir selección de un motivo tipificado (ej. `COMPROBANTE_EDITADO`, `COMPROBANTE_REUTILIZADO`, `SIN_ABONO_EN_BANCO`, `ERROR_CLIENTE`, `VERIFICADO_EN_APP_BANCARIA`) y nota opcional, registrando un evento inmutable en `AuditLog`. | Crítica | La API rechaza con HTTP `400` cualquier transición manual sin motivo válido. |
| **RF-505** | **Gestión de Abonos Huérfanos (Movimientos sin Pedido):** El panel debe ofrecer una vista de `MovimientosReales` en estado `DISPONIBLE` (dinero que sí entró al banco pero aún no tiene comprobante/pedido vinculado) permitiendo: (a) crear un pedido ya `PAGADO` en 1 clic a partir del movimiento, (b) vincularlo manualmente a un pedido/pago existente, o (c) marcarlo como `IGNORADO` (ej. transferencia personal del dueño). | Alta | Permite cuadrar el 100% de los abonos recibidos durante el día incluso si el cliente nunca envió captura. |
| **RF-506** | **Control de Despacho con Guardrails Antifraude:** El operador puede marcar un pedido como `DESPACHADO`. Si el pedido no está `PAGADO`, el sistema debe: (a) bloquear el despacho cuando exista una alerta `DUPLICADO` o `SOSPECHOSO` activa sin resolver, y (b) mostrar advertencia bloqueante en `PENDIENTE_PAGO`/`PAGO_PARCIAL` (solo superable si el `ADMIN` habilitó despachos contraentrega/parciales, dejando registro de auditoría). | Alta | Impide despachos accidentales de pedidos con comprobantes falsos o aún sin acreditar. |
| **RF-507** | **Vista de Cierre de Caja Diario:** El sistema debe generar una vista consolidada por fecha operativa (o rango de fechas) en la zona horaria del comercio, desglosada por entidad/cuenta receptora y separando: (1) Ingresos verificados automáticamente, (2) Ingresos aprobados manualmente con movimiento bancario, (3) Ingresos aprobados por override sin movimiento, (4) Pagos pendientes de acreditación, (5) Alertas rechazadas / fraude bloqueado, y (6) Abonos bancarios huérfanos (`DISPONIBLE`). | Alta | La suma `(1) + (2) + (6)` coincide exactamente con el total de abonos reales acreditados en el periodo, permitiendo cuadre bancario al centavo. |
| **RF-508** | **Exportación de Cierre de Caja (CSV y XLSX):** El usuario autorizado debe poder exportar el cierre de caja de cualquier fecha o rango en formato `.csv` (UTF-8 con BOM para compatibilidad directa con Excel) y `.xlsx` (libro con 3 pestañas: `Resumen`, `Detalle_Pagos_Pedidos`, `Alertas_y_Movimientos_Huerfanos`). | Alta | Archivo descargado abre sin caracteres rotos en Microsoft Excel y Google Sheets y coincide exactamente con los totales de pantalla. |
| **RF-509** | **Notificaciones Operativas en la App:** El panel debe mostrar notificaciones en tiempo real (badge + centro de avisos) ante eventos críticos: alerta `DUPLICADO`, alerta `MONTO_ALTERADO_EN_CAPTURA`, pago diferido que pasó a `VERIFICADO`, expiración `SIN_ABONO_TRAS_VENTANA` y correo en `CUARENTENA`. | Media | El operador recibe aviso inmediato cuando un pago previamente pendiente se acredita para liberar el despacho. |
| **RF-510** | **Visor de Auditoría (Solo Admin):** El `ADMIN` debe poder consultar y filtrar la línea de tiempo inmutable de eventos por pedido, pago, usuario, tipo de acción y rango de fechas. | Media | Todo cambio de estado, override manual, exportación y edición de configuración aparece cronológicamente sin posibilidad de borrado. |

---

## 4. Reglas de Negocio Formales y Catálogo de Alertas

### 4.1 Reglas de Negocio Invariantes (`RN`)

| Código | Nombre | Definición Inequívoca |
| :--- | :--- | :--- |
| **RN-01** | **Regla de Oro (Prohibición de Auto-Verificación Visual)** | Ningún pago puede transicionar automáticamente a `VERIFICADO` únicamente por el análisis visual/OCR del comprobante. Exige obligatoriamente vínculo 1:1 con un `MovimientoReal` confiable en estado `DISPONIBLE`. |
| **RN-02** | **Exclusividad de Movimiento Real (Anti-Doble Gasto)** | Un `MovimientoReal` puede estar asociado como máximo a **un** pago en estado `VERIFICADO` a la vez (restricción de unicidad transaccional en base de datos). |
| **RN-03** | **Bloqueo por Duplicado Exacto (`SHA-256`)** | Si existe otro comprobante previo del mismo comercio con idéntico `sha256_hash` (y distinto `external_message_id`), el nuevo comprobante se clasifica `DUPLICADO` (`DUP_HASH_EXACTO`), independientemente de su pedido asociado. |
| **RN-04** | **Bloqueo por Duplicado Perceptual (`pHash`)** | Si la distancia de Hamming de `pHash` respecto a otro comprobante del comercio es ≤ umbral configurado (default `5`), se clasifica `DUPLICADO` (`DUP_IMAGEN_SIMILAR`) enlazando el original para verificación visual lado a lado. |
| **RN-05** | **Bloqueo por Código de Operación Reutilizado** | Si `(tenant_id, entidad_origen, codigo_operacion_normalizado)` ya existe en otro comprobante no descartado como `NO_ES_COMPROBANTE` del comercio, el nuevo comprobante se clasifica `DUPLICADO` (`DUP_CODIGO_OPERACION`). *(En entidades donde el código se reinicia periódicamente, se restringe a la ventana de unicidad de la entidad, ej. 90 días).* |
| **RN-06** | **Validación de Cuenta Receptora** | Si el OCR extrae destinatario o últimos dígitos de cuenta/teléfono con confianza ≥ 0.75 y no coincide con ninguna `CuentaReceptora` activa del comercio (tras normalización), el pago se clasifica `SOSPECHOSO` (`DESTINATARIO_NO_COINCIDE`). |
| **RN-07** | **Integridad de Moneda y Monto** | (a) `moneda_comprobante != moneda_pedido` → `SOSPECHOSO` (`MONEDA_DISTINTA`). (b) Match de `codigo_operacion` con `MovimientoReal` donde `monto_comprobante != monto_movimiento` → `SOSPECHOSO` severidad `CRITICA` (`MONTO_ALTERADO_EN_CAPTURA`). (c) La tolerancia de monto por defecto para auto-verificación es **0.00** (coincidencia exacta). |
| **RN-08** | **Niveles de Emparejamiento Automático** | **Nivel A:** misma moneda + monto exacto + `codigo_operacion` exacto + `|Δt| ≤ ventana_fuerte` (default ±24 h). **Nivel B (cuando no hay código de operación comparable):** misma moneda + monto exacto + (`similitud_emisor ≥ 0.85` o `codigo_seguridad` exacto) + `|Δt| ≤ ventana_estricta` (default ±15 min) + exactamente **1** candidato `DISPONIBLE`. |
| **RN-09** | **Conciliación Diferida FIFO y Expiración** | Al ingresar un nuevo `MovimientoReal`, los pagos en `PENDIENTE_ACREDITACION` del comercio se evalúan en orden cronológico de creación (FIFO). Todo pago pendiente que supere `tiempo_espera_acreditacion` sin abono pasa automáticamente a `SOSPECHOSO` (`SIN_ABONO_TRAS_VENTANA`). |
| **RN-10** | **Antispoofing de Fuente de Verdad** | Solo correos provenientes de dominios bancarios en lista blanca que aprueben validación de autenticación (SPF/DKIM/DMARC conforme a reenvío legítimo) ingresan como `MovimientoReal` `DISPONIBLE`. Los fallidos van a `CUARENTENA`. |
| **RN-11** | **Prohibición de Auto-Rechazo Definitivo** | El sistema automático jamás marca `RECHAZADO` de forma definitiva. Ante anomalías marca `DUPLICADO` o `SOSPECHOSO` para decisión humana (HITL), evitando pérdida de ventas legítimas por falsos positivos. |
| **RN-12** | **Segregación de Funciones en Override Crítico** | Únicamente el rol `ADMIN` puede aprobar manualmente un pago sin `MovimientoReal` vinculado (`MANUAL_OVERRIDE`) o revertir un `DUPLICADO` / `MONTO_ALTERADO_EN_CAPTURA`, previniendo colusión interna de operadores. |
| **RN-13** | **Inmutabilidad del Registro de Auditoría** | Los registros de `AuditLog` son estrictamente `append-only` (no editables ni eliminables desde la aplicación). |
| **RN-14** | **Operación en Moneda Base del Comercio** | En Fase 1 MVP no se realizan conversiones cambiarias automáticas. Cada pedido, comprobante verificado y cierre de caja opera en la moneda configurada del comercio (o moneda explícita de la cuenta receptora si el comercio maneja cuentas en dos monedas sin conversión cruzada). |
| **RN-15** | **Despacho Seguro** | Un pedido con cualquier comprobante activo en estado `DUPLICADO` o `SOSPECHOSO` no puede marcarse `DESPACHADO` hasta que la alerta sea resuelta explícitamente. |

### 4.2 Catálogo Estándar de Códigos de Alerta

| Código de Alerta | Severidad | Estado Resultante | Descripción | Acción Recomendada en UI |
| :--- | :---: | :---: | :--- | :--- |
| `DUP_HASH_EXACTO` | `CRITICA` | `DUPLICADO` | Archivo idéntico (SHA-256) ya enviado en otro pedido. | Mostrar enlace al pedido original y rechazar. |
| `DUP_CODIGO_OPERACION` | `CRITICA` | `DUPLICADO` | Código de operación ya utilizado en otro comprobante. | Comparar pedidos y rechazar fraude. |
| `DUP_IMAGEN_SIMILAR` | `ALTA` | `DUPLICADO` | Imagen perceptualmente casi idéntica (`pHash`) a otra previa. | Comparar capturas lado a lado; solo Admin puede hacer override. |
| `DUP_MOVIMIENTO_YA_USADO` | `CRITICA` | `DUPLICADO` | El abono real correspondiente ya fue consumido por otro pago verificado. | Revisar pedido original vinculado al movimiento. |
| `MONTO_ALTERADO_EN_CAPTURA` | `CRITICA` | `SOSPECHOSO` | El código de operación coincide con un abono real, pero el monto de la captura difiere del monto acreditado. | **Alerta de edición fraudulenta:** rechazar o ajustar al monto real acreditado. |
| `DESTINATARIO_NO_COINCIDE` | `ALTA` | `SOSPECHOSO` | El titular o cuenta destino del comprobante no coincide con las cuentas del comercio. | Verificar si el cliente transfirió a otra persona o cuenta equivocada. |
| `MONEDA_DISTINTA` | `ALTA` | `SOSPECHOSO` | La moneda del comprobante no coincide con la moneda del pedido. | Revisar monto/moneda con el cliente. |
| `AMBIGUEDAD_MULTIPLE` | `MEDIA` | `SOSPECHOSO` | Existen ≥ 2 abonos disponibles del mismo monto en la ventana sin código único que los distinga. | Seleccionar manualmente el movimiento correcto en el visor lado a lado. |
| `SIN_ABONO_TRAS_VENTANA` | `ALTA` | `SOSPECHOSO` | Expiró el plazo de espera (ej. 24–48 h) sin recibir abono real en el banco. | Confirmar en banca móvil/extracto CSV; si no existe abono, rechazar. |
| `COMPROBANTE_ILEGIBLE` | `MEDIA` | `SOSPECHOSO` | Baja resolución, recorte o desenfoque impide leer campos críticos con confianza suficiente. | Solicitar captura nítida al cliente o corregir campos manualmente. |
| `NO_ES_COMPROBANTE` | `BAJA` | `SOSPECHOSO` | La imagen subida no parece ser un comprobante de pago. | Descartar/rechazar y solicitar comprobante correcto. |
| `METADATOS_EDICION` | `MEDIA` | Señal auxiliar* | Se detectaron metadatos EXIF/XMP de software de edición gráfica. | Revisar minuciosamente y esperar obligatoriamente cruce bancario real. |
| `FECHA_ANOMALA` | `MEDIA` | Señal auxiliar* | Fecha del comprobante en el futuro (> 15 min) o anterior a 30 días. | Validar contra fecha real del abono. |
| `CORREO_NO_CONFIABLE` | `CRITICA` | `CUARENTENA` (Mov.) | Correo bancario entrante falló SPF/DKIM o provino de dominio no autorizado. | Alerta al Admin; nunca concilia automáticamente. |
| `SOBREPAGO` | `INFO` | `VERIFICADO` | Monto real acreditado supera el monto pendiente del pedido. | Notificar operador para coordinar vuelto o saldo a favor. |

*\*Nota: Las señales auxiliares nunca bloquean una conciliación exacta Nivel A verificada contra el banco, pero sí se muestran destacadas para auditoría y refuerzan la alerta si el pago no se acredita.*

---

## 5. Requisitos No Funcionales (RNF — ISO/IEC 25010)

### 5.1 Rendimiento y Latencia
- **RNF-01 (Latencia de Extracción OCR):** El servicio de extracción estructurada debe procesar cada comprobante en **< 8 segundos (p95)**.
- **RNF-02 (Latencia Extremo a Extremo):** El tiempo desde la recepción de un comprobante (web o webhook) hasta su clasificación inicial en el panel debe ser **< 10 segundos (p95)**.
- **RNF-03 (Latencia de Conciliación por Correo):** Desde la recepción del webhook de correo bancario hasta el parseo, persistencia y conciliación diferida de pagos pendientes debe transcurrir **< 5 segundos (p95)**.
- **RNF-04 (Rendimiento de Dashboard e Importación):** La carga paginada del panel operativo (tenant con hasta 500 pedidos/día y 50,000 históricos) debe responder en **< 1.5 segundos (p95)**; la importación CSV/XLSX de 1,000 filas debe completarse en **< 10 segundos**.

### 5.2 Precisión y Confiabilidad
- **RNF-05 (Precisión de Extracción OCR):** Precisión **≥ 95%** en los campos críticos (`monto`, `fecha`, `codigo_operacion`, `entidad_origen`) evaluada sobre un dataset de benchmark de **≥ 50 comprobantes** reales/sintéticos representativos de las entidades soportadas.
- **RNF-06 (Precisión de Conciliación Automática):** **≥ 90%** de los pagos legítimos con notificación real disponible deben conciliarse automáticamente sin intervención humana.
- **RNF-07 (Efectividad Antifraude en Duplicados):** **100%** de los comprobantes duplicados (exactos y por código de operación) deben ser detectados y bloqueados antes de alcanzar estado `VERIFICADO` en la suite de pruebas automatizadas.
- **RNF-08 (Cero Pérdida Silenciosa e Idempotencia):** Todos los webhooks (comprobantes y correos entrantes) deben ser idempotentes y procesarse mediante colas persistentes con reintentos exponenciales y cola *dead-letter* (DLQ).

### 5.3 Seguridad y Privacidad
- **RNF-09 (Cero Credenciales Bancarias):** La arquitectura prohíbe explícitamente solicitar, transitar o almacenar contraseñas, tokens transaccionales o accesos bancarios del comercio.
- **RNF-10 (Cifrado en Tránsito y en Reposo):** Todas las comunicaciones externas deben operar sobre **HTTPS/TLS 1.2+**. Base de datos, respaldos y almacenamiento de comprobantes/correos deben estar cifrados en reposo (**AES-256**).
- **RNF-11 (Aislamiento Multi-tenant Verificado):** El aislamiento de datos por `tenant_id` debe aplicarse de forma sistemática en la capa de datos (consultas parametrizadas con scoping obligatorio y/o Row-Level Security) y validarse con pruebas automatizadas negativas cross-tenant.
- **RNF-12 (Protección de Evidencia Visual):** Los comprobantes nunca deben alojarse en buckets públicos; su acceso se realiza exclusivamente mediante URLs prefirmadas de corta duración (**TTL ≤ 15 min**) generadas previa autorización del tenant.
- **RNF-13 (Protección contra Abuso y OWASP Top 10):** Rate limiting en autenticación y endpoints de ingesta; validación estricta de *magic bytes* en archivos subidos; prevención de XSS, CSRF, SQLi, IDOR y SSRF; verificación obligatoria de firma `HMAC` en webhooks.
- **RNF-14 (Privacidad y Retención de PII):** Los correos crudos y comprobantes contienen datos personales (nombres, cuentas parciales). Los logs técnicos nunca deben imprimir PII sensible en texto plano. Debe soportarse política de retención configurable (default 12–24 meses) y eliminación/anonimización bajo solicitud del comercio.

### 5.4 Disponibilidad, Respaldos y Observabilidad
- **RNF-15 (Disponibilidad Objetivo MVP):** Disponibilidad objetivo **≥ 99.5%** mensual en el entorno de producción.
- **RNF-16 (Respaldos y Recuperación):** Respaldos automáticos diarios de base de datos con retención mínima de 14 días, objetivo **RPO ≤ 24 horas** y **RTO ≤ 4 horas**, verificados periódicamente.
- **RNF-17 (Observabilidad y Trazabilidad):** Logs estructurados JSON con `correlation_id` y `tenant_id` a través de toda la cadena (ingesta → OCR → motor de conciliación), métricas de latencia p95 y alertas automáticas ante caída de tasa de parseo bancario o errores de cola.

### 5.5 Usabilidad y Compatibilidad
- **RNF-18 (Diseño Web Responsivo Mobile-First):** Interfaz completamente funcional desde pantallas móviles (`360px`) hasta escritorio (`1440px+`) en versiones actuales de Chrome, Safari, Edge y Firefox, sin requerir app móvil nativa.
- **RNF-19 (Eficiencia Operativa):** Reducir el tiempo promedio de validación y cierre de caja diario en al menos **75%** frente al flujo manual; flujo de alta de pedido + comprobante completable en **≤ 30 segundos**.
- **RNF-20 (Localización):** Interfaz en español (LATAM) con formato de moneda, separadores numéricos y fecha/hora presentados en la zona horaria del comercio.

### 5.6 Mantenibilidad y Eficiencia de Costos
- **RNF-21 (Extensibilidad Modular):** Los proveedores de OCR/Visión y los parsers de correo/CSV bancario deben desacoplarse detrás de interfaces/adaptadores bien definidos para sustituir modelos o agregar nuevas entidades financieras sin modificar el motor de conciliación.
- **RNF-22 (Eficiencia Económica — Restricción de Margen):** El costo variable combinado por comprobante procesado (llamada OCR/Visión + almacenamiento de imagen + ingesta de correo + cómputo) debe mantenerse **≤ USD 0.02 por comprobante**, preservando un margen bruto **> 75%** en planes SaaS de USD 25–60/mes.
- **RNF-23 (Cobertura de Pruebas del Núcleo Crítico):** El motor de conciliación, los parsers bancarios y las reglas antifraude deben contar con **100% de escenarios críticos cubiertos por pruebas automatizadas** (válido Nivel A, válido Nivel B, duplicado SHA-256, duplicado pHash, duplicado código op, monto alterado, destinatario inválido, moneda distinta, pago parcial, sobrepago, conciliación diferida, expiración, ambigüedad múltiple, concurrencia anti-doble gasto y correo spoofeado).

---

## 6. Casos de Uso Detallados (CU)

### CU-01: Onboarding del Comercio y Configuración de Fuente de Verdad
- **Actor principal:** Propietario del Comercio (`ADMIN`).
- **Precondiciones:** Usuario sin cuenta registrada; dispone de acceso al correo electrónico donde recibe alertas bancarias.
- **Flujo Principal:**
  1. El `ADMIN` completa el registro (nombre comercial, país/zona horaria, moneda base, correo y contraseña).
  2. El sistema crea el `tenant`, autentica al usuario y genera su casilla inbound única (ej. `abonos-9f3a8c@ingesta.midominio.com`).
  3. El `ADMIN` registra sus cuentas receptoras activas (ej. Yape a nombre de "María López", BCP Cuenta Soles terminada en `4821`).
  4. El sistema muestra la guía de reenvío automático de correos bancarios para Gmail/Outlook.
  5. El `ADMIN` configura la regla de reenvío en su proveedor de correo (filtrada solo a remitentes bancarios).
  6. El sistema recibe el correo de confirmación de reenvío (`RF-107`) y lo muestra en el panel para que el `ADMIN` valide el enlace.
  7. El sistema confirma recepción del primer correo bancario de prueba y marca la fuente de verdad como `ACTIVA`.
- **Flujos Alternativos:**
  - *5a. El comercio prefiere no usar reenvío de correo inicialmente:* El `ADMIN` omite el paso y selecciona operación mediante carga periódica de extractos CSV/XLSX (`CU-07`).
- **Postcondiciones:** Comercio configurado, cuentas receptoras activas y al menos una fuente de verdad operativa.

### CU-02: Registro de Pedido y Conciliación Automática Exitosa (Flujo Feliz 1:1)
- **Actor principal:** Operador de Chat (`OPERADOR`) o Webhook automatizado.
- **Precondiciones:** Comercio configurado; el comprador realizó una transferencia legítima y envió la captura por WhatsApp/Instagram.
- **Flujo Principal:**
  1. El correo de notificación del banco llega a la casilla inbound del comercio; el parser extrae el abono (`S/ 120.00`, código `OP982341`, hora `14:32`) y crea un `MovimientoReal` en estado `DISPONIBLE`.
  2. El `OPERADOR` registra el pedido en el panel (Cliente "Carlos Ruiz", WhatsApp, monto esperado `S/ 120.00`) y pega la captura con `Ctrl+V`.
  3. El sistema guarda la imagen cifrada, calcula `SHA-256` y `pHash`, y crea el pago en estado `EN_PROCESO`.
  4. El motor OCR extrae `monto = 120.00`, `moneda = PEN`, `codigo_operacion = OP982341`, `entidad = BCP`, `destinatario = María López` en ~4 segundos.
  5. El motor de conciliación verifica ausencia de duplicados, valida destinatario/moneda y encuentra coincidencia exacta Nivel A con el `MovimientoReal` `DISPONIBLE`.
  6. Bajo transacción atómica, el pago pasa a `VERIFICADO`, el movimiento pasa a `CONCILIADO` y el pedido pasa a `PAGADO`.
  7. El panel actualiza la insignia a verde (`VERIFICADO`) en < 10 segundos y habilita el botón de `DESPACHADO`.
- **Postcondiciones:** Pago verificado con evidencia vinculada 1:1; pedido listo para despacho; evento registrado en `AuditLog`.

### CU-03: Detección y Bloqueo de Comprobante Duplicado (Fraude por Reutilización)
- **Actor principal:** Operador de Chat (`OPERADOR`).
- **Precondiciones:** Existe un pedido previo (`PED-104`) ya verificado con el comprobante `C-104` (código `OP982341`).
- **Flujo Principal:**
  1. Un comprador intenta usar nuevamente la misma captura (o una captura reenviada/recortada del mismo pago) para un nuevo pedido `PED-129`.
  2. El `OPERADOR` sube la captura a `PED-129`.
  3. El motor detecta coincidencia en `SHA-256` (`RN-03`), `pHash` (`RN-04`) o `codigo_operacion` (`RN-05`) contra `C-104`.
  4. El sistema clasifica el pago inmediatamente como `DUPLICADO` (`DUP_HASH_EXACTO` o `DUP_CODIGO_OPERACION`), marca `PED-129` como `EN_REVISION` y bloquea el despacho (`RN-15`).
  5. El visor lado a lado muestra la captura nueva junto a `C-104`, indicando fecha, cliente y pedido original donde ya fue usada.
  6. El `OPERADOR` confirma el rechazo con motivo `COMPROBANTE_REUTILIZADO`.
- **Flujos Alternativos:**
  - *5a. Falso positivo por pHash en captura muy similar pero con código de operación distinto:* Solo el `ADMIN` puede verificar visualmente, vincular un `MovimientoReal` distinto `DISPONIBLE` y aprobar con motivo registrado (`RN-12`).
- **Postcondiciones:** Estafa bloqueada antes del despacho; monto sumado al KPI de "Fraude bloqueado".

### CU-04: Detección de Comprobante Editado / Fraude Documental
- **Actor principal:** Operador de Chat (`OPERADOR`) / Administrador (`ADMIN`).
- **Precondiciones:** Un atacante transfiere `S/ 10.00` reales (código `OP771122`) y edita la imagen para que muestre `S/ 100.00` (o fabrica una captura inexistente).
- **Flujo Principal (Escenario A — Monto Alterado):**
  1. El banco notifica el abono real de `S/ 10.00` con código `OP771122`.
  2. El `OPERADOR` carga la captura editada que muestra `S/ 100.00` y código `OP771122`.
  3. El motor encuentra el `MovimientoReal` con código `OP771122` pero detecta `100.00 != 10.00`.
  4. El sistema clasifica el pago como `SOSPECHOSO` severidad `CRITICA` con alerta `MONTO_ALTERADO_EN_CAPTURA`, mostrando: `"Captura indica S/ 100.00 | Banco acreditó S/ 10.00"`.
  5. El pedido queda `EN_REVISION` con despacho bloqueado; se notifica en tiempo real al `ADMIN`.
- **Flujo Alternativo (Escenario B — Captura Fabricada sin Abono Real):**
  1. No existe ningún abono con ese código ni monto. El pago pasa inicialmente a `PENDIENTE_ACREDITACION` (nunca `VERIFICADO`, por `RN-01`).
  2. Si el archivo tiene EXIF de editor gráfico o fecha anómala, se muestra la señal de alerta inmediatamente en la ficha.
  3. Al vencer la ventana de espera sin abono bancario, pasa a `SOSPECHOSO` (`SIN_ABONO_TRAS_VENTANA`).
- **Postcondiciones:** Ningún comprobante alterado se aprueba automáticamente; evidencia preservada para auditoría.

### CU-05: Conciliación Diferida por Retraso Bancario / Transferencia Interbancaria
- **Actor principal:** Sistema (asíncrono) y Operador de Chat (`OPERADOR`).
- **Precondiciones:** El cliente envía la captura de una transferencia interbancaria antes de que llegue el correo bancario del comercio.
- **Flujo Principal:**
  1. El `OPERADOR` sube la captura; no hay duplicados ni anomalías, pero aún no existe `MovimientoReal` coincidente.
  2. El sistema clasifica el pago en `PENDIENTE_ACREDITACION` y muestra la cuenta regresiva de la ventana de espera (ej. 24 h).
  3. 25 minutos después llega el correo de abono bancario a la casilla inbound del comercio.
  4. El parser crea el `MovimientoReal` `DISPONIBLE` y dispara automáticamente la corrida diferida (`RF-307`).
  5. El motor empareja el movimiento con el pago pendiente en orden FIFO, transiciona el pago a `VERIFICADO` y el pedido a `PAGADO`.
  6. El panel emite una notificación al `OPERADOR`: `"Pedido #PED-140 verificado automáticamente — listo para despacho"`.
- **Flujos Alternativos:**
  - *3a. Pasan 24 h sin llegar el abono:* Job programado marca el pago como `SOSPECHOSO` (`SIN_ABONO_TRAS_VENTANA`).
- **Postcondiciones:** Pago conciliado automáticamente sin intervención manual al acreditarse el dinero.

### CU-06: Pago Parcial / Fraccionado en Múltiples Comprobantes
- **Actor principal:** Operador de Chat (`OPERADOR`).
- **Precondiciones:** Pedido `PED-155` creado por `S/ 600.00` (el comprador paga en dos partes por límite diario de billetera: `S/ 500.00` por Yape + `S/ 100.00` por Plin).
- **Flujo Principal:**
  1. El `OPERADOR` adjunta el primer comprobante de `S/ 500.00` a `PED-155`.
  2. El motor concilia el primer comprobante contra el abono Yape de `S/ 500.00` → Pago 1 queda `VERIFICADO`.
  3. El sistema recalcula el pedido: `monto_verificado = 500.00 < 600.00` → `PED-155` pasa a `PAGO_PARCIAL` mostrando `"Saldo pendiente: S/ 100.00"`.
  4. El `OPERADOR` adjunta el segundo comprobante de `S/ 100.00` al mismo pedido `PED-155`.
  5. El motor concilia el segundo comprobante contra el abono Plin de `S/ 100.00` → Pago 2 queda `VERIFICADO`.
  6. El sistema recalcula `monto_verificado = 600.00 == 600.00` → `PED-155` pasa a `PAGADO`.
- **Postcondiciones:** Ambos comprobantes quedan auditados 1:1 contra sus respectivos movimientos bancarios y el pedido completo se habilita para despacho.

### CU-07: Carga Manual de Extracto Bancario (CSV/XLSX) como Respaldo
- **Actor principal:** Administrador (`ADMIN`).
- **Precondiciones:** El comercio cuenta con un extracto descargado de su banca web (por retraso de correos o preferencia operativa).
- **Flujo Principal:**
  1. El `ADMIN` accede a "Movimientos Bancarios → Importar Extracto", selecciona la cuenta receptora y sube el archivo `.csv` o `.xlsx`.
  2. El sistema aplica la plantilla del banco (o presenta el mapeador de columnas) y genera una vista previa: `45 abonos nuevos`, `18 egresos ignorados`, `12 duplicados omitidos`, `0 errores`.
  3. El `ADMIN` confirma la importación.
  4. El sistema inserta los 45 `MovimientosReales` nuevos de forma idempotente (`RF-305`) y ejecuta automáticamente la conciliación diferida (`RF-307`).
  5. El sistema muestra resumen de resultados: ej. `"9 pagos pendientes fueron verificados automáticamente"`.
- **Postcondiciones:** Base de verdad actualizada sin duplicados y pagos pendientes conciliados en lote.

### CU-08: Revisión Humana (HITL), Cierre de Caja Diario y Exportación
- **Actor principal:** Administrador (`ADMIN`).
- **Precondiciones:** Fin de jornada comercial; existen pagos verificados, algunos casos en revisión y eventualmente abonos bancarios huérfanos.
- **Flujo Principal:**
  1. El `ADMIN` abre la cola de alertas pendientes (`SOSPECHOSO`/`DUPLICADO`) y revisa cada caso en el visor lado a lado (`RF-503`).
  2. En un caso de `AMBIGUEDAD_MULTIPLE`, selecciona el movimiento bancario correcto y hace clic en "Aprobar y vincular" con motivo registrado.
  3. En un caso de `SIN_ABONO_TRAS_VENTANA` sin respaldo real, hace clic en "Rechazar comprobante" (`SIN_ABONO_EN_BANCO`).
  4. El `ADMIN` revisa la pestaña de "Abonos sin pedido" (`RF-505`) y vincula o marca como `IGNORADO` una transferencia personal propia.
  5. El `ADMIN` abre "Cierre de Caja", selecciona la fecha del día, verifica el cuadre total desglosado por banco/billetera y hace clic en "Exportar XLSX" (o "Exportar CSV").
  6. El sistema genera y descarga el archivo completo y registra el evento de exportación en `AuditLog`.
- **Postcondiciones:** Caja diaria cuadrada contra movimientos reales y respaldo descargado para contabilidad/control interno.

---

## 7. Matriz de Trazabilidad

| Objetivo SMART / Módulo del Alcance | Requisitos Funcionales | Reglas de Negocio | Requisitos No Funcionales | Casos de Uso |
| :--- | :--- | :--- | :--- | :--- |
| **Módulo 1:** Comercios, Multi-tenancy y Seguridad | `RF-101` – `RF-108` | `RN-12`, `RN-13`, `RN-14` | `RNF-09` – `RNF-14` | `CU-01` |
| **OBJ-01 / Módulo 2:** Ingesta y Extracción OCR (< 8 s, ≥ 95%) | `RF-201` – `RF-209` | `RN-03`, `RN-04` | `RNF-01`, `RNF-05`, `RNF-08`, `RNF-12`, `RNF-22` | `CU-02`, `CU-03`, `CU-04` |
| **OBJ-02 / Módulo 3:** Ingesta de Movimientos Reales (≥ 2 fuentes) | `RF-301` – `RF-308` | `RN-02`, `RN-10` | `RNF-03`, `RNF-08`, `RNF-17`, `RNF-21` | `CU-01`, `CU-05`, `CU-07` |
| **OBJ-03 / Módulo 4:** Motor de Conciliación y Antifraude (100% dup.) | `RF-401` – `RF-410` | `RN-01` – `RN-11`, `RN-15` | `RNF-02`, `RNF-06`, `RNF-07`, `RNF-23` | `CU-02` – `CU-06` |
| **OBJ-04 y OBJ-05 / Módulo 5:** Panel, HITL y Cierre de Caja (-75% tiempo) | `RF-501` – `RF-510` | `RN-11`, `RN-12`, `RN-13`, `RN-15` | `RNF-04`, `RNF-18`, `RNF-19`, `RNF-20` | `CU-02`, `CU-06`, `CU-08` |

---

## 8. Decisiones de Producto Aprobadas (Cierre de ENT-01)

Las siguientes definiciones quedaron aprobadas como línea base para **ENT-02** y el desarrollo del MVP:

1. **Mercado inicial y entidades financieras prioritarias (v1.0):** **Perú (`PEN`)** con parsers dedicados para **Yape, Plin, BCP, Interbank y BBVA**, sobre una arquitectura desacoplada preparada para extender a otros países LATAM en Fase 2.
2. **Canal automatizado de comprobantes en Fase 1:** **Sin dependencia de aprobación de Meta.** Se prioriza carga web ultrarrápida (arrastrar/soltar + `Ctrl+V` desde WhatsApp Web + cámara/galería móvil) más un **webhook genérico firmado con HMAC (`POST /api/v1/webhooks/receipts/:tenantSlug`)** integrable con WhatsApp Cloud API, Make, n8n o bots propios.
3. **Stack tecnológico objetivo:** Monorepo TypeScript (**Next.js + Fastify + BullMQ/Redis + PostgreSQL 16/Drizzle ORM + Object Storage S3/R2 + Visión/OCR estructurado en 2 niveles con `@google/genai` y `store: false`**), detallado en **ENT-02**.
4. **Política de despacho en pagos `PENDIENTE_ACREDITACION`:** **Modo Estricto por defecto** (bloquea despacho hasta `PAGADO`), con opción configurable por `ADMIN` para habilitar despacho con advertencia y motivo auditado en pedidos sin alertas. Se mantiene **bloqueo duro incondicional** ante cualquier alerta activa `DUPLICADO` o `SOSPECHOSO`.
