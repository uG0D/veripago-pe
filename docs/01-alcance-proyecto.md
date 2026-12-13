# Documento de Constitución y Alcance del Proyecto (Project Scope Statement)

**Estándares de referencia:** PMI (PMBOK) e ISO/IEC/IEEE 29148

| Campo | Detalle |
| :--- | :--- |
| **Nombre provisional del proyecto** | Sistema de Conciliación y Prevención de Fraude para Comercio Conversacional (v1.0 MVP) |
| **Versión del documento** | 1.0 — Línea Base de Alcance |
| **Tipo de solución** | Plataforma SaaS Web (B2B) |
| **Enfoque de desarrollo** | Iterativo / Incremental (MVP orientado a validación rápida) |
| **Horizonte objetivo (Fase 1 - MVP)** | 4 a 6 semanas |

---

## 1. Planteamiento del Problema y Justificación

Los comercios pequeños y medianos que venden a través de canales conversacionales (WhatsApp e Instagram) reciben pagos mayoritariamente mediante transferencias bancarias y billeteras digitales (como Yape, Plin u equivalentes locales). Actualmente, el proceso de validación es manual y presenta tres fallas críticas:

1. **Vulnerabilidad ante fraude documental:** Los comercios confían en capturas de pantalla enviadas por el cliente, las cuales son susceptibles a edición digital (montos, fechas o destinatarios alterados) o reutilización de un mismo comprobante en múltiples pedidos.
2. **Ineficiencia operativa:** El personal invierte entre 1 y 3 horas diarias revisando historiales bancarios, correos de notificación y chats para cuadrar ventas contra hojas de cálculo.
3. **Descontrol de inventario y caja:** Sin una verificación centralizada en tiempo real, se despachan pedidos con pagos no acreditados o se duplican entregas.

**Propuesta de valor:** Automatizar la extracción de datos de comprobantes y cruzarlos en tiempo real contra los registros reales de abono recibidos por el comercio, bloqueando comprobantes falsos o duplicados y consolidando el cierre de caja diario.

---

## 2. Objetivos del Proyecto

### Objetivo General
Diseñar, desarrollar y desplegar un Producto Mínimo Viable (MVP) de plataforma web SaaS que permita a comercios de venta por chat verificar automáticamente la autenticidad de los pagos recibidos, eliminando la validación manual y reduciendo a cero los despachos con comprobantes fraudulentos o duplicados.

### Objetivos Específicos (Criterios SMART)
- **OBJ-01 — Automatización de extracción:** Implementar un motor de extracción de datos (OCR/Visión) capaz de leer monto, fecha, hora, número de operación y emisor desde capturas de pago con una precisión igual o superior al 95% en menos de 8 segundos por comprobante.
- **OBJ-02 — Conciliación contra fuente real:** Integrar al menos dos fuentes de confirmación de ingresos reales del comercio (reenvío/lectura automatizada de correos de notificación bancaria y carga de extractos/notificaciones móviles) para validar abonos de forma objetiva.
- **OBJ-03 — Detección de anomalías y fraude:** Establecer un motor de reglas deterministas que detecte el 100% de los comprobantes duplicados (mismo código de operación o huella de imagen) y marque automáticamente discrepancias de monto, fecha o ausencia de abono real.
- **OBJ-04 — Reducción de tiempo operativo:** Disminuir el tiempo promedio de verificación y cuadre diario de caja de un comercio piloto en al menos un 75% respecto a su flujo manual previo.
- **OBJ-05 — Trazabilidad operativa:** Proveer un panel web centralizado donde el comercio pueda auditar cada pedido, su comprobante asociado, el movimiento bancario emparejado y exportar un reporte de cierre diario en CSV/Excel.

---

## 3. Definición del Alcance (Scope Statement)

### 3.1 Dentro del Alcance (In-Scope — Fase 1 / MVP)

- **Módulo 1: Gestión de Comercios y Seguridad**
  - Registro, autenticación y aislamiento de datos por comercio (arquitectura multi-tenant).
  - Gestión de roles básicos: Administrador (dueño) y Operador (vendedor/despachador).
  - Configuración de cuentas receptoras esperadas (nombre del titular, billeteras y bancos habilitados).
- **Módulo 2: Ingesta y Procesamiento de Comprobantes**
  - Carga de comprobantes mediante interfaz web (arrastrar/soltar) y canal automatizado vía webhook (por ejemplo, bot de WhatsApp o reenvío directo).
  - Extracción estructurada de campos clave: monto, fecha/hora, banco/billetera de origen, titular emisor y código de operación.
  - Almacenamiento seguro de la imagen original y cálculo de hash criptográfico/perceptual para detección de reutilización.
- **Módulo 3: Ingesta de Movimientos Reales (Fuente de Verdad)**
  - Recepción y parseo automático de correos electrónicos de alerta bancaria y de billeteras digitales hacia una dirección dedicada por comercio.
  - Importación manual rápida de extractos bancarios (CSV/Excel) como canal de respaldo.
- **Módulo 4: Motor de Conciliación y Antifraude**
  - Emparejamiento automático entre comprobantes recibidos y abonos reales acreditados usando reglas de tolerancia configurables (ventana de tiempo, coincidencia exacta de monto y código de operación).
  - Clasificación automática de cada pago en estados estándar: `VERIFICADO`, `PENDIENTE_ACREDITACION`, `DUPLICADO`, `SOSPECHOSO` y `RECHAZADO`.
  - Registro de motivo detallado en caso de alerta (ej. código ya usado en pedido anterior, monto no coincide, sin abono tras ventana de tiempo).
- **Módulo 5: Panel de Pedidos y Cierre de Caja**
  - Registro ligero de pedidos vinculados a un pago (cliente, referencia de chat, monto esperado, estado de entrega).
  - Flujo de revisión manual (human-in-the-loop) para aprobar o rechazar pagos marcados como dudosos con registro de auditoría.
  - Vista de resumen diario y exportación de cierre de caja (CSV/XLSX).

### 3.2 Fuera del Alcance (Out-of-Scope — Fase 1 / MVP)

Para evitar desviaciones de alcance (scope creep), quedan explícitamente excluidos de la Fase 1:
- Integración directa con APIs privadas de Open Banking que requieran certificaciones regulatorias bancarias complejas.
- Emisión de comprobantes fiscales o facturación electrónica tributaria (ej. conexión directa con entes fiscales).
- Pasarela de pagos propia o procesamiento directo de tarjetas de crédito/débito.
- Chatbot de inteligencia artificial para atención al cliente o toma autónoma de pedidos en WhatsApp/Instagram.
- Gestión avanzada de inventario multialmacén, compras a proveedores o contabilidad completa.
- Aplicaciones móviles nativas (iOS/Android); el acceso en Fase 1 será web responsivo (mobile-first).
- Conciliación multimoneda compleja con conversión cambiaria automática en tiempo real.

---

## 4. Entregables Principales (Deliverables)

| ID | Entregable | Descripción | Criterio de Aceptación |
| :--- | :--- | :--- | :--- |
| **ENT-01** | Especificación de Requisitos (SRS) | Requisitos funcionales, no funcionales, reglas de negocio y casos de uso. | Todos los módulos del alcance tienen reglas y estados definidos sin ambigüedades. |
| **ENT-02** | Diseño de Arquitectura y Modelo de Datos | Diagramas de componentes, esquema de base de datos relacional y contratos de API. | Soporta aislamiento multi-tenant, idempotencia de webhooks y trazabilidad completa. |
| **ENT-03** | Motor de Ingesta y Extracción (OCR + Parser de Correos) | Servicios backend que transforman capturas y correos bancarios en registros estructurados. | Precisión de extracción mayor o igual al 95% sobre un conjunto de prueba de al menos 50 comprobantes reales/sintéticos. |
| **ENT-04** | Motor de Conciliación y Reglas Antifraude | Lógica de emparejamiento, detección de duplicados y generación de alertas. | 100% de pruebas automatizadas pasando para escenarios válidos, duplicados, montos alterados y pagos parciales. |
| **ENT-05** | Aplicación Web (Dashboard de Operación) | Interfaz para gestionar pedidos, revisar alertas, aprobar excepciones y exportar cierres. | Flujo completo usable desde navegador de escritorio y móvil sin errores bloqueantes. |
| **ENT-06** | Suite de Pruebas y Despliegue en Producción | Entorno productivo con monitoreo básico, respaldos y pruebas E2E automatizadas. | Sistema accesible en HTTPS, con logs de auditoría activos y respaldo diario de base de datos. |

---

## 5. Interesados (Stakeholders) y Roles del Sistema

- **Propietario del Comercio (Decisor / Admin):** Configura las cuentas bancarias y fuentes de notificación, supervisa alertas de fraude y audita el cierre de caja diario.
- **Vendedor / Operador de Chat:** Registra pedidos, carga o reenvía los comprobantes enviados por el comprador y consulta el estado (`VERIFICADO` / `SOSPECHOSO`) antes de autorizar el despacho.
- **Comprador Final (Actor indirecto):** Envía el comprobante de pago por WhatsApp o Instagram; no requiere crear cuenta ni cambiar su hábito de compra.
- **Equipo de Producto e Ingeniería:** Responsable del diseño, desarrollo, mantenimiento de parsers y soporte inicial.

---

## 6. Supuestos, Restricciones y Dependencias

### Supuestos
- Los comercios objetivo reciben notificaciones electrónicas verificables de sus abonos (correos de bancos/billeteras o extractos descargables) con latencia baja (< 5 minutos).
- El comercio está dispuesto a configurar una regla de reenvío automático de correos bancarios hacia la casilla segura asignada por la plataforma.
- Los comprobantes enviados por los clientes presentan legibilidad estándar (no completamente borrosos ni recortados en los campos críticos).

### Restricciones
- **Seguridad y privacidad:** La plataforma nunca debe solicitar ni almacenar contraseñas bancarias ni claves de acceso a cuentas financieras del comercio; la validación opera exclusivamente con notificaciones de solo lectura.
- **Presupuesto operativo:** El costo variable por comprobante procesado (OCR + almacenamiento + cómputo) debe mantenerse suficientemente bajo para preservar un margen bruto superior al 75% en suscripciones de USD 25–60 mensuales.
- **Cumplimiento de datos:** Las imágenes de comprobantes y correos contienen datos personales (nombres, números de cuenta parciales); deben cifrarse en tránsito y en reposo con políticas claras de retención.

### Dependencias Críticas
- Estabilidad en las plantillas de correo de notificación emitidas por los principales bancos y billeteras digitales del mercado objetivo.
- Disponibilidad y latencia de los servicios externos de visión/OCR y procesamiento de correo entrante (inbound email webhook).
- Políticas de la API oficial de WhatsApp Business (si se integra recepción directa de imágenes desde el chat en el MVP).

---

## 7. Matriz Inicial de Riesgos

| Riesgo | Prob. | Impacto | Estrategia de Mitigación |
| :--- | :--- | :--- | :--- |
| Cambio de formato en correos bancarios o diseño de capturas | Alta | Alto | Separar parsers por entidad bancaria con pruebas unitarias sobre muestras reales y activar alertas automáticas cuando caiga la tasa de parseo. |
| Falso positivo en fraude (rechazar un pago legítimo) | Media | Alto | No rechazar automáticamente de forma definitiva; marcar como `SOSPECHOSO` o `PENDIENTE_ACREDITACION` con evidencia lado a lado para resolución humana en un clic. |
| Falso negativo (aprobar un comprobante editado) | Baja | Crítico | Nunca aprobar un pago solo por el análisis visual de la captura; el estado `VERIFICADO` exige obligatoriamente cruce positivo contra un movimiento real acreditado. |
| Retrasos en correos bancarios o transferencias interbancarias | Media | Medio | Implementar cola de conciliación diferida que reintenta el emparejamiento automáticamente cuando llegue la notificación real dentro de una ventana configurable (ej. 24–48 horas). |
| Desconfianza del comercio al reenviar correos bancarios | Media | Alto | Permitir filtros estrictos en el cliente de correo (solo correos de abonos recibidos), documentar la política de solo lectura y ofrecer carga manual de extractos como alternativa. |

---

## 8. Criterios de Éxito del Proyecto (KPIs del MVP)

El MVP se considerará exitoso al finalizar su piloto inicial (primeros 5 a 10 comercios) si cumple simultáneamente:
- **Precisión de conciliación automática:** ≥ 90% de los pagos legítimos conciliados sin intervención manual.
- **Tasa de detección de duplicados:** 100% de los comprobantes reutilizados bloqueados antes del despacho.
- **Tiempo de respuesta extremo a extremo:** < 10 segundos desde la recepción del comprobante hasta su clasificación inicial en el panel.
- **Adopción operativa:** Al menos el 70% de los comercios piloto procesa sus ventas diarias en la plataforma durante 4 semanas consecutivas.
