# Conector Gratuito de Gmail para Correos Bancarios Perú (USD 0/mes)

Permite conectar cualquier cuenta `@gmail.com` donde recibas notificaciones de **Yape, Plin, BCP, Interbank, BBVA o Scotiabank** directo a VeriPago PE **sin comprar dominio propio ni pagar proveedores de correo**.

## Instalación en 3 pasos (2 minutos)

1. En tu panel de **VeriPago PE → Configuración → Webhooks Firmados**, haz clic en **+ Generar Llave HMAC** (o usa el asistente de **Conectar Gmail gratis** que genera el script listo con tus credenciales).
2. Entra a https://script.google.com con el Gmail de tu negocio → **Nuevo proyecto** → pega el código de `Code.gs` ya completado con tu `VERIPAGO_URL`, `WEBHOOK_KEY_PREFIX` y `WEBHOOK_SECRET`.
3. Selecciona la función `instalarSincronizacionCadaMinuto` en la barra superior y haz clic en **Ejecutar** (Google pedirá permiso de solo lectura en tu Gmail para los correos bancarios).

## Cómo protege tu seguridad
- **Solo lee correos de bancos de Perú** (filtro estricto `from:(bcp.com.pe OR interbank.com.pe OR bbva.pe OR yape.pe OR plin.pe ...)`).
- **Antispoofing real (`RN-10`):** Adjunta las cabeceras `Authentication-Results` originales emitidas por Google (`spf=pass`, `dkim=pass`, `dmarc=pass`).
- **Firma criptográfica HMAC-SHA256 + anti-replay (5 min):** Cada envío lleva `X-Webhook-Key-Prefix`, `X-Timestamp` y `X-Signature-256`.
- **Idempotente:** Etiqueta los hilos procesados con `VeriPago-Procesado` y VeriPago deduplica por `gmail:<messageId>`.
