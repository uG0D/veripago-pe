/**
 * VeriPago PE — Conector Gratuito de Correos Bancarios desde Gmail (USD 0/mes, sin dominio propio)
 *
 * Cómo instalarlo en 2 minutos:
 * 1. Abre https://script.google.com con el Gmail donde recibes alertas de BCP, Interbank, BBVA, Yape o Plin.
 * 2. Crea un "Nuevo proyecto", pega este archivo y reemplaza los 3 valores de CONFIG (generados en VeriPago -> Configuración).
 * 3. Ejecuta una vez la función `instalarSincronizacionCadaMinuto` y autoriza el acceso de lectura a Gmail.
 *
 * Seguridad:
 * - Solo consulta correos provenientes de dominios oficiales de bancos/billeteras de Perú.
 * - Incluye los encabezados reales `Authentication-Results` de Google para verificación SPF/DKIM/DMARC (RN-10).
 * - Firma cada petición con HMAC-SHA256 + timestamp anti-replay (`X-Signature-256`).
 */

var CONFIG = {
  VERIPAGO_URL: 'https://veripago-pe.vercel.app/api/v1/webhooks/gmail-inbound/REEMPLAZA_TU_SLUG',
  WEBHOOK_KEY_PREFIX: 'whk_live_REEMPLAZA',
  WEBHOOK_SECRET: 'whsec_REEMPLAZA',
  PROCESSED_LABEL: 'VeriPago-Procesado',
  BANK_QUERY:
    'from:(bcp.com.pe OR viabcp.com OR notificacionesbcp.com.pe OR interbank.com.pe OR interbank.pe OR bbva.pe OR bbva.com.pe OR yape.pe OR plin.pe OR scotiabank.com.pe) newer_than:2d -label:VeriPago-Procesado',
};

function syncBankEmails() {
  var label = GmailApp.getUserLabelByName(CONFIG.PROCESSED_LABEL) || GmailApp.createLabel(CONFIG.PROCESSED_LABEL);
  var threads = GmailApp.search(CONFIG.BANK_QUERY, 0, 25);

  for (var i = 0; i < threads.length; i++) {
    var thread = threads[i];
    var messages = thread.getMessages();
    var allHandled = true;

    for (var j = 0; j < messages.length; j++) {
      var msg = messages[j];
      try {
        var ok = forwardMessageToVeriPago_(msg);
        if (!ok) allHandled = false;
      } catch (err) {
        allHandled = false;
        Logger.log('Error enviando mensaje ' + msg.getId() + ': ' + err);
      }
    }

    if (allHandled) {
      thread.addLabel(label);
    }
  }
}

function forwardMessageToVeriPago_(msg) {
  var headers = {};
  var headerNames = ['Authentication-Results', 'Received-SPF', 'DKIM-Signature', 'Message-ID', 'Reply-To'];
  for (var k = 0; k < headerNames.length; k++) {
    var name = headerNames[k];
    var val = msg.getHeader(name);
    if (val) {
      headers[name.toLowerCase()] = val;
    }
  }

  var payloadObj = {
    messageId: msg.getId(),
    rfcMessageId: headers['message-id'] || null,
    from: msg.getFrom(),
    subject: msg.getSubject() || '',
    textBody: (msg.getPlainBody() || '').slice(0, 150000),
    htmlBody: (msg.getBody() || '').slice(0, 150000),
    headers: headers,
    receivedAt: msg.getDate().toISOString(),
  };

  var rawBody = JSON.stringify(payloadObj);
  var timestampSec = String(Math.floor(Date.now() / 1000));
  var sigBytes = Utilities.computeHmacSha256Signature(
    Utilities.newBlob(timestampSec + '.' + rawBody).getBytes(),
    Utilities.newBlob(CONFIG.WEBHOOK_SECRET).getBytes(),
  );
  var sigHex = bytesToHex_(sigBytes);

  var resp = UrlFetchApp.fetch(CONFIG.VERIPAGO_URL, {
    method: 'post',
    contentType: 'application/json',
    payload: rawBody,
    muteHttpExceptions: true,
    headers: {
      'X-Webhook-Key-Prefix': CONFIG.WEBHOOK_KEY_PREFIX,
      'X-Timestamp': timestampSec,
      'X-Signature-256': 'sha256=' + sigHex,
    },
  });

  var code = resp.getResponseCode();
  Logger.log('VeriPago HTTP ' + code + ' -> ' + resp.getContentText());
  return code >= 200 && code < 300;
}

function bytesToHex_(bytes) {
  var hex = [];
  for (var i = 0; i < bytes.length; i++) {
    var b = (bytes[i] < 0 ? bytes[i] + 256 : bytes[i]).toString(16);
    hex.push(b.length === 1 ? '0' + b : b);
  }
  return hex.join('');
}

function instalarSincronizacionCadaMinuto() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'syncBankEmails') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger('syncBankEmails').timeBased().everyMinutes(1).create();
  syncBankEmails();
  Logger.log('Trigger instalado correctamente: sincronización bancaria activa cada 1 minuto.');
}
