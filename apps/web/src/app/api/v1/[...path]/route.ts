import { getVercelRuntime } from '@conciliador/api';
import { metric } from '@vercel/functions';

export const dynamic = 'force-dynamic';

const HOP_BY_HOP_REQ_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
]);

const HOP_BY_HOP_RES_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
]);

function normalizeMetricRoute(pathname: string): string {
  return pathname
    .split('/')
    .map((seg) => {
      if (!seg) return '';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return ':id';
      if (/^\d+$/.test(seg)) return ':id';
      return seg;
    })
    .join('/');
}

async function handleApiRequest(request: Request): Promise<Response> {
  const startedAt = performance.now();
  const url = new URL(request.url);
  const targetUrl = `${url.pathname}${url.search}`;
  const isHealthCheck = url.pathname === '/api/v1/health';
  const metricRoute = normalizeMetricRoute(url.pathname);

  let statusCode = 500;
  try {
    const runtime = await getVercelRuntime();

    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (!HOP_BY_HOP_REQ_HEADERS.has(lower)) {
        headers[lower] = value;
      }
    });

    const method = request.method.toUpperCase();
    let payload: Buffer | undefined;
    if (method !== 'GET' && method !== 'HEAD') {
      const arr = await request.arrayBuffer();
      if (arr.byteLength > 0) {
        payload = Buffer.from(arr);
      }
    }

    const res = await runtime.app.inject({
      method: method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS' | 'HEAD',
      url: targetUrl,
      headers,
      payload,
    });

    statusCode = res.statusCode;

    const outHeaders = new Headers();
    for (const [key, val] of Object.entries(res.headers)) {
      if (val === undefined) continue;
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_RES_HEADERS.has(lower)) continue;
      if (Array.isArray(val)) {
        for (const item of val) {
          outHeaders.append(key, String(item));
        }
      } else {
        outHeaders.set(key, String(val));
      }
    }

    const emptyBody = statusCode === 204 || statusCode === 304 || method === 'HEAD';
    return new Response(emptyBody ? null : new Uint8Array(res.rawPayload), {
      status: statusCode,
      headers: outHeaders,
    });
  } catch (err) {
    console.error('[api-route] Unhandled error proxying request to Fastify runtime:', err);
    return Response.json(
      {
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Error interno al procesar la solicitud.',
        },
      },
      { status: 500 },
    );
  } finally {
    if (!isHealthCheck) {
      const outcome = statusCode >= 500 ? 'error' : statusCode >= 400 ? 'client_error' : 'success';
      metric('veripago.api.requests', 1, {
        method: request.method.toUpperCase(),
        route: metricRoute,
        outcome,
      });
      metric('veripago.api.duration_ms', Math.round(performance.now() - startedAt), {
        route: metricRoute,
      });
    }
  }
}

export const GET = handleApiRequest;
export const POST = handleApiRequest;
export const PUT = handleApiRequest;
export const PATCH = handleApiRequest;
export const DELETE = handleApiRequest;
export const OPTIONS = handleApiRequest;
export const HEAD = handleApiRequest;
