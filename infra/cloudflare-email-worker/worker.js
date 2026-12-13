/**
 * Cloudflare Email Routing Worker (Gratis)
 * Recibe correos reenviados a abonos.<slug>@ingesta.tu-dominio.com, firma el cuerpo
 * con HMAC-SHA256 y lo entrega al endpoint de VeriPago API.
 */
async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export default {
  async email(message, env) {
    const rawStream = await new Response(message.raw).text();
    const headersObj = {};
    for (const [k, v] of message.headers.entries()) {
      headersObj[k.toLowerCase()] = v;
    }

    // Separar cuerpo de cabeceras RFC 5322 de forma sencilla para parsers de texto
    const bodySplitIdx = rawStream.indexOf('\r\n\r\n');
    const bodyText = bodySplitIdx !== -1 ? rawStream.slice(bodySplitIdx + 4) : rawStream;

    const payload = JSON.stringify({
      messageId: headersObj['message-id'] || crypto.randomUUID(),
      rfcMessageId: headersObj['message-id'] || null,
      from: message.from,
      to: message.to,
      subject: headersObj['subject'] || '',
      textBody: bodyText,
      htmlBody: '',
      headers: headersObj,
      receivedAt: new Date().toISOString(),
    });

    const timestamp = Math.floor(Date.now() / 1000);
    const signature = `sha256=${await hmacSha256Hex(env.CLOUDFLARE_EMAIL_WEBHOOK_SECRET, `${timestamp}.${payload}`)}`;

    const res = await fetch(`${env.VERIPAGO_API_URL}/api/v1/webhooks/inbound-email?provider=cloudflare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Timestamp': String(timestamp),
        'X-Signature-256': signature,
      },
      body: payload,
    });

    if (!res.ok) {
      message.setReject(`VeriPago ingestion error: HTTP ${res.status}`);
    }
  },
};
