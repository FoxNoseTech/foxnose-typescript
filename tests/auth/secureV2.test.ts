import { createHash, createVerify, generateKeyPairSync } from 'node:crypto';
import { FoxnoseAuthError } from '../../src/errors.js';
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

function keys(namedCurve = 'prime256v1', type: 'sec1' | 'pkcs8' = 'sec1') {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type, format: 'der' },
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
    expect(canonicalQuery('&&a=b=c&')).toBe('a=b%3Dc');
  });

  it.each(['a=%', 'a=%2', 'a=%GG', '%zz=1'])(
    'refuses the malformed percent-escape in %j, as the server does',
    (query) => {
      expect(() => canonicalQuery(query)).toThrow(FoxnoseAuthError);
      expect(() => canonicalQuery(query)).toThrow('malformed percent-escape');
    },
  );

  it.each(['a=%FF', '%C3=1', 'a=%EF%BF%BD', 'a=\uFFFD'])(
    'refuses %j: not UTF-8 or U+FFFD once decoded, which the server refuses',
    (query) => {
      expect(() => canonicalQuery(query)).toThrow(FoxnoseAuthError);
      expect(() => canonicalQuery(query)).toThrow('not valid UTF-8');
    },
  );

  it('refuses a path that is not UTF-8 once decoded', () => {
    expect(() => canonicalPath('/a/%FF')).toThrow(FoxnoseAuthError);
    expect(() => canonicalPath('/a/%C3')).toThrow('not valid UTF-8');
  });

  it('refuses to sign a request whose query the server would refuse', () => {
    const auth = new SecureKeyAuth('pub', keys().privateKey, { signatureVersion: 'v2' });
    expect(() => auth.buildHeaders(request('https://api.test/v1/x?a=%FF'))).toThrow(
      FoxnoseAuthError,
    );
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
    ).toThrow(FoxnoseAuthError);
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

describe('checks shared with the Python SDK and core', () => {
  let originalFetch: typeof globalThis.fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('makes a nonce core accepts, carrying at least 128 random bits', () => {
    const auth = new SecureKeyAuth('pub', keys().privateKey, { signatureVersion: 'v2' });
    const nonces = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const nonce = auth.buildHeaders(request('https://api.test/v1/x'))['X-Fox-Nonce'];
      expect(nonce).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
      expect(Buffer.from(nonce, 'base64url').length * 8).toBeGreaterThanOrEqual(128);
      nonces.add(nonce);
    }
    expect(nonces.size).toBe(50);
  });

  it('accepts a P-256 key in PKCS#8, the format core issues', () => {
    const k = keys('prime256v1', 'pkcs8');
    const auth = new SecureKeyAuth('pub', k.privateKey, { signatureVersion: 'v2' });
    const h = auth.buildHeaders(request('https://api.test/v1/x'));
    const payload = buildSignatureV2Payload({
      method: 'GET',
      path: '/v1/x',
      query: '',
      body: new Uint8Array(0),
      timestamp: h['X-Fox-Date'],
      nonce: h['X-Fox-Nonce'],
    });
    expect(verifies(k.verifyKey, payload, h.Authorization)).toBe(true);
  });

  it.each([
    ['secp384r1', 'pkcs8'],
    ['secp256k1', 'sec1'],
  ] as const)('refuses a %s key', (curve, type) => {
    const make = () => new SecureKeyAuth('pub', keys(curve, type).privateKey);
    expect(make).toThrow(FoxnoseAuthError);
    expect(make).toThrow('The private key must be an ECDSA P-256 key');
  });

  it('refuses a key that is not EC', () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 1024,
      privateKeyEncoding: { type: 'pkcs1', format: 'der' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    expect(() => new SecureKeyAuth('pub', (privateKey as Buffer).toString('base64'))).toThrow(
      FoxnoseAuthError,
    );
  });

  it.each(['', ' ', ' \t '])('refuses an empty If-Match (%j) with v2', (value) => {
    const auth = new SecureKeyAuth('pub', keys().privateKey, { signatureVersion: 'v2' });
    expect(() =>
      auth.buildHeaders(request('https://api.test/v1/x', { headers: { 'if-match': value } })),
    ).toThrow('An empty If-Match header is refused by the server');
  });

  it('signs a non-empty If-Match and an absent one', () => {
    const auth = new SecureKeyAuth('pub', keys().privateKey, { signatureVersion: 'v2' });
    expect(
      auth.buildHeaders(request('https://api.test/v1/x', { headers: { 'If-Match': ' "3" ' } }))
        .Authorization,
    ).toMatch(/^Secure-V2 /);
    expect(auth.buildHeaders(request('https://api.test/v1/x')).Authorization).toMatch(
      /^Secure-V2 /,
    );
  });

  it('FluxClient refuses an explicit v2 and keeps an explicit v1', () => {
    const k = keys();
    expect(
      () =>
        new FluxClient({
          baseUrl: 'https://flux.test',
          apiPrefix: 'p',
          auth: new SecureKeyAuth('pub', k.privateKey, { signatureVersion: 'v2' }),
        }),
    ).toThrow('Flux does not accept Secure-V2');
    expect(
      () =>
        new FluxClient({
          baseUrl: 'https://flux.test',
          apiPrefix: 'p',
          auth: new SecureKeyAuth('pub', k.privateKey, { signatureVersion: 'v1' }),
        }),
    ).not.toThrow();
  });

  it('signs the one Content-Type it sends when the caller spells it in lower case', async () => {
    const k = keys();
    const seen: Array<{ headers: Headers }> = [];
    globalThis.fetch = vi.fn(async (_url: any, init?: RequestInit) => {
      seen.push({ headers: new Headers(init?.headers) });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const transport = new HttpTransport({
      config: { baseUrl: 'https://api.test', timeout: 1000, userAgent: 'ua' },
      auth: new SecureKeyAuth('pub', k.privateKey, { signatureVersion: 'v2' }),
    });
    await transport.request('PATCH', '/v1/x', {
      jsonBody: { a: 1 },
      headers: { 'content-type': 'application/merge-patch+json', 'if-match': '"4"' },
    });

    const sent = seen[0].headers;
    expect(sent.get('content-type')).toBe('application/merge-patch+json');
    const payload = buildSignatureV2Payload({
      method: 'PATCH',
      path: '/v1/x',
      query: '',
      body: new TextEncoder().encode('{"a":1}'),
      timestamp: sent.get('x-fox-date')!,
      nonce: sent.get('x-fox-nonce')!,
      contentType: sent.get('content-type')!,
      ifMatch: sent.get('if-match')!,
    });
    expect(verifies(k.verifyKey, payload, sent.get('authorization')!)).toBe(true);
  });
});
