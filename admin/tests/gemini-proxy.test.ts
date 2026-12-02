import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  GEMINI_PROXY_SECRET_HEADER,
  GEMINI_UPSTREAM_ORIGIN,
  forwardGeminiProxyRequest,
  validateGeminiProxyPath,
} from '../src/lib/gemini-proxy';

describe('Gemini US Proxy helper', () => {
  it('accepts valid Gemini API version and upload paths', () => {
    assert.equal(
      validateGeminiProxyPath(['v1beta', 'models', 'gemini-3.5-flash-lite:generateContent']),
      'v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    assert.equal(validateGeminiProxyPath(['upload', 'v1beta', 'files']), 'upload/v1beta/files');
  });

  it('rejects traversal, unknown prefixes, and invalid segments', () => {
    assert.equal(validateGeminiProxyPath([]), null);
    assert.equal(validateGeminiProxyPath(['admin', 'users']), null);
    assert.equal(validateGeminiProxyPath(['v1beta', '..', 'secret']), null);
    assert.equal(validateGeminiProxyPath(['v1beta', 'models@evil.com']), null);
    assert.equal(validateGeminiProxyPath(['v1beta', 'https://evil.com']), null);
  });

  it('rejects requests without a Gemini API key when no proxy secret is set', async () => {
    const req = new Request('https://fit-onus.vercel.app/api/gemini-proxy/v1beta/models', {
      method: 'POST',
    });

    const res = await forwardGeminiProxyRequest(req, ['v1beta', 'models'], {
      proxySecret: '',
    });

    assert.equal(res.status, 401);
  });

  it('enforces x-gemini-proxy-secret when configured', async () => {
    const req = new Request('https://fit-onus.vercel.app/api/gemini-proxy/v1beta/models', {
      method: 'POST',
      headers: {
        'x-goog-api-key': 'AQ.Ab8TestKey',
        [GEMINI_PROXY_SECRET_HEADER]: 'wrong-secret',
      },
    });

    const res = await forwardGeminiProxyRequest(req, ['v1beta', 'models'], {
      proxySecret: 'expected-secret',
    });

    assert.equal(res.status, 401);
  });

  it('forwards valid requests to Google and strips proxy-only/hop-by-hop headers', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify({ candidates: [] }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'content-length': '999',
        },
      });
    };

    const req = new Request(
      'https://fit-onus.vercel.app/api/gemini-proxy/v1beta/models/gemini-3.5-flash-lite:generateContent?alt=sse',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': 'AQ.Ab8TestKey',
          'x-goog-api-client': 'google-genai-sdk/1.0',
          [GEMINI_PROXY_SECRET_HEADER]: 'expected-secret',
          cookie: 'session=secret',
        },
        body: JSON.stringify({ contents: 'Ping' }),
      },
    );

    const res = await forwardGeminiProxyRequest(
      req,
      ['v1beta', 'models', 'gemini-3.5-flash-lite:generateContent'],
      {
        fetchImpl: fakeFetch,
        proxySecret: 'expected-secret',
      },
    );

    assert.equal(res.status, 200);
    assert.equal(
      capturedUrl,
      `${GEMINI_UPSTREAM_ORIGIN}/v1beta/models/gemini-3.5-flash-lite:generateContent?alt=sse`,
    );

    const sentHeaders = new Headers(capturedInit?.headers);
    assert.equal(sentHeaders.get('x-goog-api-key'), 'AQ.Ab8TestKey');
    assert.equal(sentHeaders.get('x-goog-api-client'), 'google-genai-sdk/1.0');
    assert.equal(sentHeaders.get(GEMINI_PROXY_SECRET_HEADER), null);
    assert.equal(sentHeaders.get('cookie'), null);

    assert.equal(res.headers.get('content-type'), 'application/json');
    assert.equal(res.headers.get('content-encoding'), null);
    assert.equal(res.headers.get('content-length'), null);
  });
});

