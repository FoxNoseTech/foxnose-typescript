import { createHash, createVerify, generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SecureKeyAuth,
  buildSignatureV2Payload,
  canonicalPath,
  canonicalQuery,
} from '../../src/auth/secure.js';
import type { RequestData } from '../../src/auth/types.js';
import { HttpTransport } from '../../src/http.js';
import { ManagementClient } from '../../src/management/client.js';
import { FluxClient } from '../../src/flux/client.js';

const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function keys() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'sec1', format: 'der' },
  });
  return { privateKey: (privateKey as Buffer).toString('base64'), verifyKey: publicKey as string };
}

function request(url: string, extra?: Partial<RequestData>): RequestData {
  const u = new URL(url);
  return {
    method: 'GET',
    url,
    path: u.pathname + u.search,
    body: new Uint8Array(0),
    ...extra,
  };
}

function verifies(verifyKey: string, payload: string, authorization: string): boolean {
  const sig = Buffer.from(authorization.split(':').slice(-1)[0], 'base64');
  const v = createVerify('SHA256');
  v.update(payload);
  v.end();
  return v.verify(verifyKey, sig);
}

describe('Secure-V2 canonicalisation', () => {
  it('matches the golden vector', () => {
    const payload = buildSignatureV2Payload({
      method: 'get',
      path: '/v1/abc123/environments/def456/resources/',
      query: '?limit=2&status=draft&status=published&q=a+b',
      body: new Uint8Array(0),
      timestamp: '2026-12-04T10:15:30Z',
      nonce: 'q1w2e3r4t5y6u7i8o9p0aa',
    });
    expect(payload).toBe(
      'FOXSIG-V2\nGET\n/v1/abc123/environments/def456/resources/\n' +
        `limit=2&q=a%20b&status=draft&status=published\n\n\n${EMPTY_SHA}\n` +
        '2026-12-04T10:15:30Z\nq1w2e3r4t5y6u7i8o9p0aa',
    );
  });

  it("escapes !'()* and non-ASCII in paths, and keeps slashes", () => {
    expect(canonicalPath("/a/!'()*/b")).toBe('/a/%21%27%28%29%2A/b');
    expect(canonicalPath('/caf%C3%A9/%7euser')).toBe('/caf%C3%A9/~user');
    expect(canonicalPath('/café')).toBe('/caf%C3%A9');
    expect(canonicalPath('/a%2Fb')).toBe('/a/b');
    expect(canonicalPath('/100%')).toBe('/100%25');
    expect(canonicalPath('')).toBe('/');
  });

  it("escapes !'()* and unicode in query, keeps blank values and repeated-name order", () => {
    expect(canonicalQuery("q=!'()*")).toBe('q=%21%27%28%29%2A');
    expect(canonicalQuery('n=caf%C3%A9&m=%E2%82%AC')).toBe('m=%E2%82%AC&n=caf%C3%A9');
    expect(canonicalQuery('b&a=&c=1')).toBe('a=&b=&c=1');
    expect(canonicalQuery('t=z&s=1&t=a&t=m&s=0')).toBe('s=1&s=0&t=z&t=a&t=m');
    expect(canonicalQuery('a+b=c+d')).toBe('a%20b=c%20d');
    expect(canonicalQuery('')).toBe('');
    expect(canonicalQuery('?')).toBe('');
  });
});

describe('SecureKeyAuth v2', () => {
  it('sends well-formed headers and a verifiable signature', () => {
    const k = keys();
    const auth = new SecureKeyAuth('pub', k.privateKey, {
      signatureVersion: 'v2',
      clock: () => new Date('2026-12-04T10:15:30.789Z'),
    });
    const body = new TextEncoder().encode('{"a":1}');
    const req = request('https://api.test/v1/x/?b=2&a=1', {
      method: 'post',
      body,
      headers: { 'content-type': ' application/json\t' },
    });
    const h = auth.buildHeaders(req);

    expect(h.Authorization).toMatch(/^Secure-V2 pub:[A-Za-z0-9+/=]+$/);
    expect(h['X-Fox-Date']).toBe('2026-12-04T10:15:30Z');
    expect(h['X-Fox-Nonce']).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
    expect(h.Date).toBeUndefined();

    const payload = [
      'FOXSIG-V2',
      'POST',
      '/v1/x/',
      'a=1&b=2',
      'application/json',
      '',
      createHash('sha256').update(body).digest('hex'),
      '2026-12-04T10:15:30Z',
      h['X-Fox-Nonce'],
    ].join('\n');
    expect(verifies(k.verifyKey, payload, h.Authorization)).toBe(true);
  });

  it('uses a new nonce for every call', () => {
    const k = keys();
    const auth = new SecureKeyAuth('pub', k.privateKey, { signatureVersion: 'v2' });
    const nonces = new Set<string>();
    for (let i = 0; i < 200; i++) {
      nonces.add(auth.buildHeaders(request('https://api.test/v1/x'))['X-Fox-Nonce']);
    }
    expect(nonces.size).toBe(200);
  });

  it('signs the If-Match header and rejects CR/LF', () => {
    const k = keys();
    const auth = new SecureKeyAuth('pub', k.privateKey, { signatureVersion: 'v2' });
    const h = auth.buildHeaders(
      request('https://api.test/v1/x', { method: 'PUT', headers: { 'If-Match': ' "3" ' } }),
    );
    const payload = [
      'FOXSIG-V2',
      'PUT',
      '/v1/x',
      '',
      '',
      '"3"',
      EMPTY_SHA,
      h['X-Fox-Date'],
      h['X-Fox-Nonce'],
    ].join('\n');
    expect(verifies(k.verifyKey, payload, h.Authorization)).toBe(true);
    expect(() =>
      auth.buildHeaders(request('https://api.test/v1/x', { headers: { 'If-Match': 'a\nb' } })),
    ).toThrow(/CR or LF/);
  });

  it('falls back to request.path when the url cannot be parsed', () => {
    const k = keys();
    const auth = new SecureKeyAuth('pub', k.privateKey, { signatureVersion: 'v2' });
    const h = auth.buildHeaders({
      method: 'GET',
      url: 'not-a-url',
      path: '/v1/y?b=1&a=2',
      body: new Uint8Array(0),
    });
    const payload = [
      'FOXSIG-V2',
      'GET',
      '/v1/y',
      'a=2&b=1',
      '',
      '',
      EMPTY_SHA,
      h['X-Fox-Date'],
      h['X-Fox-Nonce'],
    ].join('\n');
    expect(verifies(k.verifyKey, payload, h.Authorization)).toBe(true);
  });

  it('rejects an unknown signatureVersion', () => {
    expect(
      () => new SecureKeyAuth('p', 'k', { signatureVersion: 'v3' as unknown as 'v1' }),
    ).toThrow("signatureVersion must be 'v1' or 'v2'");
  });
});

describe('version selection', () => {
  let originalFetch: typeof globalThis.fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function capture() {
    const calls: Array<{ url: string; headers: Headers }> = [];
    globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
      calls.push({ url: String(url), headers: new Headers(init?.headers) });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    return calls;
  }

  it('ManagementClient signs with v2 by default', async () => {
    const k = keys();
    const calls = capture();
    const client = new ManagementClient({
      baseUrl: 'https://api.test',
      environmentKey: 'env',
      auth: new SecureKeyAuth('pub', k.privateKey),
    });
    await client.request('GET', '/v1/ping');
    expect(calls[0].headers.get('authorization')).toMatch(/^Secure-V2 pub:/);
    expect(calls[0].headers.get('x-fox-nonce')).toBeTruthy();
  });

  it('ManagementClient keeps v1 when asked for it', async () => {
    const k = keys();
    const calls = capture();
    const client = new ManagementClient({
      baseUrl: 'https://api.test',
      environmentKey: 'env',
      auth: new SecureKeyAuth('pub', k.privateKey, { signatureVersion: 'v1' }),
    });
    await client.request('GET', '/v1/ping');
    expect(calls[0].headers.get('authorization')).toMatch(/^Secure pub:/);
    expect(calls[0].headers.get('date')).toBeTruthy();
    expect(calls[0].headers.get('x-fox-nonce')).toBeNull();
  });

  it('FluxClient stays on v1', async () => {
    const k = keys();
    const calls = capture();
    const client = new FluxClient({
      baseUrl: 'https://flux.test',
      apiPrefix: 'p',
      auth: new SecureKeyAuth('pub', k.privateKey),
    });
    await client.listResources('items');
    expect(calls[0].headers.get('authorization')).toMatch(/^Secure pub:/);
  });

  it('signs every retry again with a new timestamp, nonce and signature', async () => {
    const k = keys();
    const seen: Array<{ url: string; headers: Headers; body: unknown }> = [];
    let n = 0;
    globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
      seen.push({ url: String(url), headers: new Headers(init?.headers), body: init?.body });
      n++;
      return new Response('{}', { status: n < 3 ? 503 : 200 });
    }) as typeof fetch;

    let tick = 0;
    const auth = new SecureKeyAuth('pub', k.privateKey, {
      signatureVersion: 'v2',
      clock: () => new Date(Date.UTC(2026, 11, 4, 10, 0, tick++)),
    });
    const transport = new HttpTransport({
      config: { baseUrl: 'https://api.test', timeout: 1000, userAgent: 'ua' },
      auth,
      retryConfig: { attempts: 3, backoffFactor: 0, statusCodes: [503], methods: ['POST'] },
    });
    await transport.request('POST', '/v1/a b/', {
      params: { q: 'x y!', s: ['1'] },
      jsonBody: { k: 'é' },
      headers: { 'If-Match': '"7"' },
    });

    expect(seen).toHaveLength(3);
    const nonces = seen.map((s) => s.headers.get('x-fox-nonce'));
    const dates = seen.map((s) => s.headers.get('x-fox-date'));
    const sigs = seen.map((s) => s.headers.get('authorization'));
    expect(new Set(nonces).size).toBe(3);
    expect(new Set(dates).size).toBe(3);
    expect(new Set(sigs).size).toBe(3);

    // Each attempt signs the path, query and body it actually sent.
    const bodyHash = createHash('sha256').update(Buffer.from('{"k":"é"}', 'utf8')).digest('hex');
    seen.forEach((s, i) => {
      const u = new URL(s.url);
      const payload = [
        'FOXSIG-V2',
        'POST',
        '/v1/a%20b/',
        canonicalQuery(u.search),
        'application/json',
        '"7"',
        bodyHash,
        dates[i],
        nonces[i],
      ].join('\n');
      expect(canonicalQuery(u.search)).toBe('q=x%20y%21&s=1');
      expect(verifies(k.verifyKey, payload, sigs[i]!)).toBe(true);
    });
  });
});
