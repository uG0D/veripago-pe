import { getVercelRuntime, hashSessionToken } from '@conciliador/api';

export const dynamic = 'force-dynamic';

const SESSION_COOKIE_NAME = 'conciliador_session';
// Cerrar stream limpiamente antes del límite de 300s en Hobby para reconexión automática sin 504
const MAX_STREAM_LIFETIME_MS = 240_000;
const HEARTBEAT_INTERVAL_MS = 20_000;

function extractSessionToken(request: Request): string | null {
  const cookieHeader = request.headers.get('cookie');
  if (cookieHeader) {
    for (const part of cookieHeader.split(';')) {
      const [rawKey, ...rest] = part.trim().split('=');
      if (rawKey === SESSION_COOKIE_NAME && rest.length > 0) {
        return decodeURIComponent(rest.join('='));
      }
    }
  }
  const authHeader = request.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice('Bearer '.length).trim();
  }
  return null;
}

export async function GET(request: Request): Promise<Response> {
  const rawToken = extractSessionToken(request);
  if (!rawToken) {
    return Response.json(
      { error: { code: 'UNAUTHENTICATED', message: 'Sesión requerida.' } },
      { status: 401 },
    );
  }

  const runtime = await getVercelRuntime();
  const found = await runtime.repo.findActiveSessionWithUser(hashSessionToken(rawToken));
  if (!found) {
    return Response.json(
      { error: { code: 'SESSION_EXPIRED', message: 'Sesión inválida o expirada.' } },
      { status: 401 },
    );
  }

  const tenantId = found.tenant.id;
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closeStream();
        }
      };

      const unsubscribe = runtime.eventBus.subscribe(tenantId, (ev) => {
        safeEnqueue(`event: ${ev.type}\ndata: ${JSON.stringify(ev.payload)}\n\n`);
      });

      const heartbeat = setInterval(() => {
        safeEnqueue(': keepalive\n\n');
      }, HEARTBEAT_INTERVAL_MS);

      const maxLifetime = setTimeout(() => {
        closeStream();
      }, MAX_STREAM_LIFETIME_MS);

      const closeStream = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        clearTimeout(maxLifetime);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Stream ya cerrado
        }
      };

      cleanup = closeStream;
      request.signal.addEventListener('abort', closeStream, { once: true });

      safeEnqueue(`event: connected\ndata: ${JSON.stringify({ tenantId })}\n\n`);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
