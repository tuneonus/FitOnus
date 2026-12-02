import { createHash, timingSafeEqual } from 'node:crypto';

export const GEMINI_UPSTREAM_ORIGIN = 'https://generativelanguage.googleapis.com';
export const GEMINI_PROXY_SECRET_HEADER = 'x-gemini-proxy-secret';

const ALLOWED_TOP_SEGMENTS = new Set(['v1', 'v1beta', 'v1alpha', 'upload']);
const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const SAFE_FORWARD_HEADERS = new Set([
  'accept',
  'content-type',
  'user-agent',
  'x-server-timeout',
]);

/**
 * Validates catch-all path segments for the Gemini upstream API so the proxy
 * cannot be used to reach unintended paths or perform path traversal.
 */
export function validateGeminiProxyPath(segments: readonly string[] | undefined): string | null {
  if (!segments || segments.length === 0) {
    return null;
  }

  const first = segments[0];
  if (!first || !ALLOWED_TOP_SEGMENTS.has(first)) {
    return null;
  }

  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      return null;
    }
    // Note: Gemini resource paths use colons (e.g. `models/gemini-3.5-flash-lite:generateContent`),
    // so only reject protocol schemes, backslashes, userinfo `@`, query/fragment markers, and control chars.
    if (
      segment.includes('\\') ||
      segment.includes('@') ||
      segment.includes('?') ||
      segment.includes('#') ||
      segment.includes('://') ||
      /[\s\u0000-\u001f\u007f]/.test(segment)
    ) {
      return null;
    }
  }

  return segments.join('/');
}

function constantTimeMatch(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a).digest();
  const hashB = createHash('sha256').update(b).digest();
  return timingSafeEqual(hashA, hashB);
}

/**
 * Enforces the shared proxy secret (when configured) and verifies a Gemini API
 * credential is attached before forwarding traffic to Google.
 */
export function isGeminiProxyAuthorized(
  request: Request,
  configuredSecret: string | undefined = process.env.GEMINI_PROXY_SECRET,
): boolean {
  const secret = configuredSecret?.trim();
  if (secret) {
    const provided = request.headers.get(GEMINI_PROXY_SECRET_HEADER)?.trim() ?? '';
    if (!provided || !constantTimeMatch(provided, secret)) {
      return false;
    }
  }

  const headerKey = request.headers.get('x-goog-api-key')?.trim();
  if (headerKey) {
    return true;
  }

  const url = new URL(request.url);
  return Boolean(url.searchParams.get('key')?.trim());
}

/** Builds upstream headers without leaking cookies, proxy secrets, or Vercel edge metadata. */
export function buildUpstreamHeaders(incoming: Headers): Headers {
  const headers = new Headers();
  incoming.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === GEMINI_PROXY_SECRET_HEADER) {
      return;
    }
    if (SAFE_FORWARD_HEADERS.has(lower) || lower.startsWith('x-goog-')) {
      headers.set(key, value);
    }
  });
  return headers;
}

/** Copies upstream response headers while dropping hop-by-hop and encoding headers decoded by fetch. */
export function buildDownstreamHeaders(upstream: Headers): Headers {
  const headers = new Headers();
  upstream.forEach((value, key) => {
    if (!HOP_BY_HOP_RESPONSE_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  });
  return headers;
}

/**
 * Forwards a Gemini SDK HTTP request through the Vercel US function to
 * `https://generativelanguage.googleapis.com`.
 */
export async function forwardGeminiProxyRequest(
  request: Request,
  segments: readonly string[] | undefined,
  options: {
    fetchImpl?: typeof fetch;
    proxySecret?: string | undefined;
  } = {},
): Promise<Response> {
  const validatedPath = validateGeminiProxyPath(segments);
  if (!validatedPath) {
    return Response.json(
      { error: { code: 400, message: 'Invalid Gemini proxy path.', status: 'INVALID_ARGUMENT' } },
      { status: 400 },
    );
  }

  const proxySecret = options.proxySecret !== undefined ? options.proxySecret : process.env.GEMINI_PROXY_SECRET;
  if (!isGeminiProxyAuthorized(request, proxySecret)) {
    return Response.json(
      { error: { code: 401, message: 'Unauthorized Gemini proxy request.', status: 'UNAUTHENTICATED' } },
      { status: 401 },
    );
  }

  const incomingUrl = new URL(request.url);
  const upstreamUrl = `${GEMINI_UPSTREAM_ORIGIN}/${validatedPath}${incomingUrl.search}`;
  const method = request.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const bodyBuffer = hasBody ? await request.arrayBuffer() : undefined;

  const fetchImpl = options.fetchImpl ?? fetch;

  try {
    const upstreamResponse = await fetchImpl(upstreamUrl, {
      method,
      headers: buildUpstreamHeaders(request.headers),
      body: bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer : undefined,
      cache: 'no-store',
    });

    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      headers: buildDownstreamHeaders(upstreamResponse.headers),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Upstream Gemini proxy request failed.';
    return Response.json(
      { error: { code: 502, message, status: 'BAD_GATEWAY' } },
      { status: 502 },
    );
  }
}

