/**
 * Tenant tokens: signing, the shared vectors, the token source, the transport hook
 * and tenantTokenFetch.
 *
 * fixtures/tenant_token_vectors.json is shared with foxnose-python. Every token under
 * `accept` was checked once with FoxNose's canonical token verifier.
 */

import { createPublicKey, generateKeyPairSync, verify as cryptoVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FluxClient } from '../src/flux/client.js';
import { FoxnoseAPIError, FoxnoseTransportError } from '../src/errors.js';
import {
  TenantTokenAuth,
  TenantTokenSource,
  bearerErrors,
  generateTenantSigningKey,
  isInvalidTokenChallenge,
  signTenantToken,
  tenantTokenFetch,
  type SignTenantTokenOptions,
} from '../src/tenantTokens.js';
import * as index from '../src/index.js';

interface Vectors {
  test_only_private_key_pkcs8_b64: string;
  public_key_spki_b64: string;
  accept: Array<{
    name: string;
    args: Record<string, unknown>;
    header: Record<string, unknown>;
    claims: Record<string, unknown>;
    token: string;
    token_bytes: number;
  }>;
  reject: Array<{ name: string; args: Record<string, unknown> }>;
}

const VECTORS: Vectors = JSON.parse(
  readFileSync(new URL('./fixtures/tenant_token_vectors.json', import.meta.url), 'utf8'),
);
const PRIVATE = VECTORS.test_only_private_key_pkcs8_b64;
const PUBLIC = VECTORS.public_key_spki_b64;
const KID = 'tsk_Q7m2xPz9aLwK';
const NOW = 1_800_000_000;

/** The Python argument names of a vector, as options of signTenantToken. */
function options(args: Record<string, unknown>): SignTenantTokenOptions {
  const map: Record<string, string> = {
    environment_key: 'environmentKey',
    shared_read: 'sharedRead',
    not_before: 'notBefore',
  };
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(args)) {
    out[map[name] ?? name] = value;
  }
  return out as unknown as SignTenantTokenOptions;
}

function segment(value: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

function decode(token: string) {
  expect(token.startsWith('fxt_')).toBe(true);
  const [header, claims, signature] = token.slice(4).split('.');
  for (const part of [header, claims, signature]) {
    expect(part).toMatch(/^[A-Za-z0-9_-]+$/);
  }
  return {
    header: segment(header),
    claims: segment(claims),
    signingInput: Buffer.from(`${header}.${claims}`, 'ascii'),
    signature: Buffer.from(signature, 'base64url'),
  };
}

function verifies(token: string, publicKeyB64 = PUBLIC): boolean {
  const { signingInput, signature } = decode(token);
  expect(signature.length).toBe(64);
  const key = createPublicKey({
    key: Buffer.from(publicKeyB64, 'base64'),
    format: 'der',
    type: 'spki',
  });
  return cryptoVerify('sha256', signingInput, { key, dsaEncoding: 'ieee-p1363' }, signature);
}

const BASE: SignTenantTokenOptions = {
  kid: KID,
  environmentKey: '7c9h4pwu',
  sub: 'user-4821',
  anchors: [['a8Lq3vNm2xKp', 'cust-4821']],
  now: NOW,
};

// ---------------------------------------------------------------------------
// vectors
// ---------------------------------------------------------------------------

describe('shared vectors', () => {
  it.each(VECTORS.accept.map((c) => [c.name, c] as const))(
    'accept %s: exact header and claims, valid signature',
    (_name, c) => {
      const token = signTenantToken(PRIVATE, options(c.args));
      const { header, claims } = decode(token);
      expect(header).toEqual(c.header);
      expect(claims).toEqual(c.claims);
      expect(Buffer.byteLength(token)).toBe(c.token_bytes);
      expect(verifies(token)).toBe(true);
    },
  );

  it.each(VECTORS.accept.map((c) => [c.name, c] as const))(
    'accept %s: the recorded token verifies',
    (_name, c) => {
      expect(verifies(c.token)).toBe(true);
    },
  );

  it.each(VECTORS.reject.map((c) => [c.name, c] as const))('reject %s', (_name, c) => {
    let caught: unknown;
    try {
      signTenantToken(PRIVATE, options(c.args));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(String((caught as Error).message)).not.toContain(PRIVATE.slice(0, 24));
  });

  it('a tampered token does not verify', () => {
    const token = signTenantToken(PRIVATE, BASE);
    const [header, , signature] = token.slice(4).split('.');
    const forged = Buffer.from(JSON.stringify({ ...decode(token).claims, sub: 'other' })).toString(
      'base64url',
    );
    expect(verifies(`fxt_${header}.${forged}.${signature}`)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// signing
// ---------------------------------------------------------------------------

describe('signTenantToken', () => {
  it('defaults ttl to 900 and a random jti', () => {
    const first = decode(signTenantToken(PRIVATE, BASE)).claims;
    const second = decode(signTenantToken(PRIVATE, BASE)).claims;
    expect((first.exp as number) - (first.iat as number)).toBe(900);
    expect(first.jti).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(first.jti).not.toBe(second.jti);
    expect(Object.keys(first).sort()).toEqual(['anc', 'aud', 'exp', 'iat', 'jti', 'sub']);
  });

  it('accepts anchor objects', () => {
    const claims = decode(
      signTenantToken(PRIVATE, {
        ...BASE,
        anchors: [{ collection: 'a8Lq3vNm2xKp', record: 'c1' }],
      }),
    ).claims;
    expect(claims.anc).toEqual([{ c: 'a8Lq3vNm2xKp', r: 'c1' }]);
  });

  it('takes PEM, DER bytes and KeyObject keys', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const pub = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const forms = [
      privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
      privateKey.export({ format: 'pem', type: 'sec1' }) as string,
      new Uint8Array(privateKey.export({ format: 'der', type: 'pkcs8' })),
      privateKey,
    ];
    for (const key of forms) {
      expect(verifies(signTenantToken(key, BASE), pub)).toBe(true);
    }
  });

  it('refuses a key of another curve and garbage without quoting it', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-384' });
    expect(() => signTenantToken(privateKey, BASE)).toThrow(/P-256/);
    const garbage = 'bm90IGEga2V5IGF0IGFsbA==';
    expect(() => signTenantToken(garbage, BASE)).toThrow(/P-256/);
    try {
      signTenantToken(garbage, BASE);
    } catch (err) {
      expect((err as Error).message).not.toContain('bm90IGEga2V5');
    }
  });

  it('generateTenantSigningKey hides the private key', () => {
    const pair = generateTenantSigningKey();
    expect(verifies(signTenantToken(pair.privateKey, BASE), pair.publicKey)).toBe(true);
    expect(JSON.stringify(pair)).not.toContain(pair.privateKey);
    expect(inspect(pair)).not.toContain(pair.privateKey);
    expect({ ...pair }).not.toHaveProperty('privateKey');
  });

  it('is exported from the package root', () => {
    expect(index.signTenantToken).toBe(signTenantToken);
    expect(index.TenantTokenAuth).toBe(TenantTokenAuth);
    expect(index.tenantTokenFetch).toBe(tenantTokenFetch);
  });
});

// ---------------------------------------------------------------------------
// TenantTokenSource
// ---------------------------------------------------------------------------

function minter(clock: { now: number }, overrides: Partial<SignTenantTokenOptions> = {}) {
  const mint = vi.fn(() =>
    signTenantToken(PRIVATE, { ...BASE, now: Math.floor(clock.now / 1000), ...overrides }),
  );
  return mint;
}

describe('TenantTokenSource', () => {
  it('caches until refreshBefore seconds before expiry', () => {
    const clock = { now: NOW * 1000 };
    const mint = minter(clock);
    const source = new TenantTokenSource(mint, { clock: () => clock.now });
    const first = source.tokenSync();
    clock.now = (NOW + 839) * 1000;
    expect(source.tokenSync()).toBe(first);
    expect(mint).toHaveBeenCalledTimes(1);
    clock.now = (NOW + 840) * 1000;
    expect(source.tokenSync()).not.toBe(first);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('refuses a token for another scope and keeps the cached one', () => {
    const scopes: Array<Partial<SignTenantTokenOptions>> = [
      { sub: 'user-2' },
      { anchors: [['a8Lq3vNm2xKp', 'other']] },
      { kid: 'tsk_AAAAAAAAAAAA' },
      { environmentKey: 'otherenv' },
      { apis: { support: ['read'] } },
      { collections: ['a8Lq3vNm2xKp'] },
      { sharedRead: ['r4'] },
    ];
    for (const change of scopes) {
      const clock = { now: NOW * 1000 };
      const other = signTenantToken(PRIVATE, { ...BASE, ...change });
      const results = [signTenantToken(PRIVATE, BASE), other];
      const mint = vi.fn(() => results.shift()!);
      const source = new TenantTokenSource(mint, { clock: () => clock.now });
      const first = source.tokenSync();
      clock.now = (NOW + 899) * 1000; // stale: the next call mints
      expect(() => source.tokenSync()).toThrow(/another scope/);
      clock.now = NOW * 1000; // fresh again: the first token is still the cached one
      expect(source.tokenSync()).toBe(first);
      expect(mint).toHaveBeenCalledTimes(2);
    }
  });

  it('treats reordered claims as the same scope', () => {
    const a1 = ['a8Lq3vNm2xKp', 'c1'] as const;
    const a2 = ['a8Lq3vNm2xKp', 'c2'] as const;
    const results = [
      signTenantToken(PRIVATE, {
        ...BASE,
        anchors: [a1, a2],
        apis: { a: ['read', 'update'], b: ['read'] },
        collections: ['x', 'y'],
      }),
      signTenantToken(PRIVATE, {
        ...BASE,
        anchors: [a2, a1],
        apis: { b: ['read'], a: ['update', 'read'] },
        collections: ['y', 'x'],
      }),
    ];
    const source = new TenantTokenSource(() => results.shift()!);
    source.tokenSync();
    source.invalidate();
    expect(() => source.tokenSync()).not.toThrow();
  });

  it.each(['', 'Bearer x', 'fxt_abc', 'fxt_a.b.c', 42, null])(
    'refuses a mint that returns %j and keeps the valid token',
    (bad) => {
      const clock = { now: NOW * 1000 };
      const good = signTenantToken(PRIVATE, BASE);
      const results: unknown[] = [good, bad];
      const source = new TenantTokenSource(() => results.shift() as string, {
        clock: () => clock.now,
      });
      expect(source.tokenSync()).toBe(good);
      clock.now = (NOW + 899) * 1000;
      expect(() => source.tokenSync()).toThrow();
      clock.now = NOW * 1000;
      expect(source.tokenSync()).toBe(good);
    },
  );

  it('invalidate with an old token keeps a newer one', () => {
    const clock = { now: NOW * 1000 };
    const mint = minter(clock);
    const source = new TenantTokenSource(mint, { clock: () => clock.now });
    const old = source.tokenSync();
    source.invalidate();
    const newer = source.tokenSync();
    source.invalidate(old);
    expect(source.tokenSync()).toBe(newer);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('shares one in-flight async mint', async () => {
    let resolve!: (value: string) => void;
    const mint = vi.fn(() => new Promise<string>((r) => (resolve = r)));
    const source = new TenantTokenSource(mint);
    const all = Promise.all([source.token(), source.token(), source.token()]);
    resolve(signTenantToken(PRIVATE, { ...BASE, now: Math.floor(Date.now() / 1000) }));
    const tokens = await all;
    expect(new Set(tokens).size).toBe(1);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('tokenSync leaves no unhandled rejection behind', async () => {
    const source = new TenantTokenSource(() => Promise.reject(new Error('later')));
    expect(() => source.tokenSync()).toThrow(/Promise/);
    await new Promise((r) => setTimeout(r, 10));
  });

  it('tokenSync refuses an async mint', () => {
    const source = new TenantTokenSource(async () => signTenantToken(PRIVATE, BASE));
    expect(() => source.tokenSync()).toThrow(/Promise/);
  });

  it('checks its options', () => {
    expect(() => new TenantTokenSource('x' as unknown as () => string)).toThrow(TypeError);
    expect(() => new TenantTokenSource(() => '', { refreshBefore: -1 })).toThrow();
    expect(() => new TenantTokenSource(() => '', { refreshBefore: 1.5 })).toThrow();
  });
});

// ---------------------------------------------------------------------------
// WWW-Authenticate
// ---------------------------------------------------------------------------

describe('isInvalidTokenChallenge', () => {
  it.each([
    ['Bearer error="invalid_token"', true],
    ['Bearer realm="x", error="invalid_token"', true],
    ['Bearer error=invalid_token', true],
    ['BEARER Error = "invalid_token"', true],
    ['Simple realm="flux-api", Bearer error="invalid_token"', true],
    ['Simple realm="flux-api", Secure realm="flux-api"', false],
    ['Simple error="invalid_token"', false],
    ['Bearer error="insufficient_scope"', false],
    ['Negotiate abc==, Bearer realm="a,b", error="invalid_token"', true],
    ['', false],
    [null, false],
  ])('%j -> %s', (header, expected) => {
    expect(isInvalidTokenChallenge(401, header)).toBe(expected);
  });

  it('only a 401 is a challenge, and escaped quotes are read', () => {
    expect(isInvalidTokenChallenge(403, 'Bearer error="invalid_token"')).toBe(false);
    expect(bearerErrors('Bearer error_description="a \\"b\\"", error="invalid_token"')).toEqual([
      'invalid_token',
    ]);
  });
});

// ---------------------------------------------------------------------------
// TenantTokenAuth with FluxClient
// ---------------------------------------------------------------------------

const CHALLENGE = { 'WWW-Authenticate': 'Bearer error="invalid_token"' };
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function respond(status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(status < 300 ? { results: [] } : {}), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function flux(auth: TenantTokenAuth, attempts = 1) {
  return new FluxClient({
    baseUrl: 'https://env.fxns.io',
    apiPrefix: 'support',
    auth,
    retryConfig: { attempts, backoffFactor: 0, statusCodes: [503], methods: ['GET'] },
  });
}

function stubFetch(statuses: number[]) {
  const seen: Array<{ authorization: string; body: unknown }> = [];
  globalThis.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    seen.push({
      authorization: (init?.headers as Record<string, string>).Authorization,
      body: init?.body,
    });
    const status = statuses.shift()!;
    return respond(status, status === 401 ? CHALLENGE : {});
  }) as unknown as typeof fetch;
  return seen;
}

describe('TenantTokenAuth', () => {
  function auth() {
    const clock = { now: NOW * 1000 };
    const mint = minter(clock);
    return { auth: new TenantTokenAuth(mint, { clock: () => clock.now }), mint };
  }

  it('sends the token as Bearer', async () => {
    const { auth: a } = auth();
    const seen = stubFetch([200]);
    await flux(a).listResources('tickets');
    expect(seen[0].authorization).toBe(`Bearer ${a.source.tokenSync()}`);
  });

  it('replays an invalid_token 401 once with a new token', async () => {
    const { auth: a, mint } = auth();
    const seen = stubFetch([401, 200]);
    await flux(a).listResources('tickets');
    expect(seen).toHaveLength(2);
    expect(seen[0].authorization).not.toBe(seen[1].authorization);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('does not replay a second time', async () => {
    const { auth: a } = auth();
    const seen = stubFetch([401, 401, 401]);
    await expect(flux(a, 3).listResources('t')).rejects.toBeInstanceOf(FoxnoseAPIError);
    expect(seen).toHaveLength(2);
  });

  it('replays once per call across ordinary retries', async () => {
    const { auth: a } = auth();
    const seen = stubFetch([401, 503, 401, 200]);
    await expect(flux(a, 3).listResources('t')).rejects.toMatchObject({ statusCode: 401 });
    expect(seen).toHaveLength(3);
  });

  it('does not replay other 401s', async () => {
    const { auth: a, mint } = auth();
    globalThis.fetch = vi.fn(async () =>
      respond(401, { 'WWW-Authenticate': 'Simple realm="flux-api"' }),
    ) as unknown as typeof fetch;
    await expect(flux(a).listResources('t')).rejects.toBeInstanceOf(FoxnoseAPIError);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('replays a refused write with the same body', async () => {
    const { auth: a } = auth();
    const seen = stubFetch([401, 201]);
    await flux(a).createResource('t', { a: 1 });
    expect(seen).toHaveLength(2);
    expect(seen[0].body).toBe(seen[1].body);
  });

  it('a stale 401 does not drop a newer token', () => {
    const { auth: a, mint } = auth();
    const old = a.source.tokenSync();
    a.source.invalidate();
    const newer = a.source.tokenSync();
    const headers = new Headers(CHALLENGE);
    expect(a.refreshAfterUnauthorized(401, headers, `Bearer ${old}`)).toBe(true);
    expect(a.source.tokenSync()).toBe(newer);
    expect(mint).toHaveBeenCalledTimes(2);
    expect(a.refreshAfterUnauthorized(401, headers, 'Simple a:b')).toBe(false);
  });

  it('never shows the token when logged', () => {
    const { auth: a } = auth();
    const token = a.source.tokenSync();
    for (const shown of [
      JSON.stringify(a),
      JSON.stringify(a.source),
      inspect(a),
      inspect(a.source),
      inspect(a, { showHidden: true, depth: 5 }),
      JSON.stringify({ ...a.source }),
      String(Object.values(a.source)),
    ]) {
      expect(shown).not.toContain(token);
    }
  });

  it('a refused scope escapes at once, not as a transport error', async () => {
    const tokens = [
      signTenantToken(PRIVATE, { ...BASE, now: NOW }),
      signTenantToken(PRIVATE, { ...BASE, sub: 'someone-else', now: NOW }),
    ];
    const mint = vi.fn(() => tokens.shift()!);
    const a = new TenantTokenAuth(mint, { clock: () => NOW * 1000 });
    const seen = stubFetch([401]);
    const error = await flux(a, 3)
      .listResources('t')
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(FoxnoseTransportError);
    expect((error as Error).message).toMatch(/another scope/);
    expect(seen).toHaveLength(1);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('a throwing mint is not retried', async () => {
    const mint = vi.fn(() => {
      throw new Error('key service down');
    });
    const seen = stubFetch([200]);
    await expect(flux(new TenantTokenAuth(mint), 3).listResources('t')).rejects.toThrow(
      'key service down',
    );
    expect(mint).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(0);
  });
});

describe('a minted token with a null narrowing claim', () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ apis: { support: null } }, /apis/],
    [{ apis: null }, /apis/],
    [{ col: null }, /col/],
    [{ shr: null }, /shr/],
  ];

  function forge(claim: Record<string, unknown>): string {
    const good = signTenantToken(PRIVATE, BASE);
    const [header, , signature] = good.slice(4).split('.');
    const claims = Buffer.from(JSON.stringify({ ...decode(good).claims, ...claim })).toString(
      'base64url',
    );
    return `fxt_${header}.${claims}.${signature}`;
  }

  it.each(cases)('%j is refused by TenantTokenAuth and not sent', async (claim, message) => {
    const seen = stubFetch([200]);
    const a = new TenantTokenAuth(() => forge(claim), { clock: () => NOW * 1000 });
    await expect(flux(a).listResources('t')).rejects.toThrow(message);
    expect(seen).toHaveLength(0);
  });

  it.each(cases)('%j is refused by tenantTokenFetch and not sent', async (claim, message) => {
    const base = vi.fn(async () => respond(200, {}));
    const wrapped = tenantTokenFetch(() => forge(claim), {
      fetch: base as unknown as typeof fetch,
      clock: () => NOW * 1000,
    });
    await expect(wrapped('https://x/mcp')).rejects.toThrow(message);
    expect(base).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// tenantTokenFetch
// ---------------------------------------------------------------------------

describe('tenantTokenFetch', () => {
  function setup(statuses: number[]) {
    const seen: Array<{ authorization: string | null; body: string | null; method: string }> = [];
    const base = vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
      const request = new Request(input as Request, init);
      seen.push({
        authorization: request.headers.get('authorization'),
        body: request.body ? await request.text() : null,
        method: request.method,
      });
      const status = statuses.shift()!;
      return respond(status, status === 401 ? CHALLENGE : {});
    });
    const clock = { now: NOW * 1000 };
    const mint = minter(clock);
    const wrapped = tenantTokenFetch(mint, {
      fetch: base as unknown as typeof fetch,
      clock: () => clock.now,
    });
    return { wrapped, seen, mint };
  }

  it('sets Authorization over an existing one, in every header form', async () => {
    for (const headers of [
      { Authorization: 'Basic x', 'X-A': '1' },
      [
        ['Authorization', 'Basic x'],
        ['X-A', '1'],
      ] as [string, string][],
      new Headers({ Authorization: 'Basic x', 'X-A': '1' }),
    ]) {
      const { wrapped, seen } = setup([200]);
      await wrapped('https://x/mcp', { headers });
      expect(seen[0].authorization).toMatch(/^Bearer fxt_/);
    }
  });

  it('does not change the caller init', async () => {
    const { wrapped } = setup([401, 200]);
    const init = { method: 'POST', body: '{"a":1}', headers: { 'X-A': '1' } };
    await wrapped('https://x/mcp', init);
    expect(init).toEqual({ method: 'POST', body: '{"a":1}', headers: { 'X-A': '1' } });
  });

  it.each([
    ['GET (no body)', undefined],
    ['a JSON string', '{"jsonrpc":"2.0"}'],
    ['a typed array', new TextEncoder().encode('bytes')],
    ['URLSearchParams', new URLSearchParams({ a: '1' })],
  ])('replays %s once', async (_name, body) => {
    const { wrapped, seen, mint } = setup([401, 200]);
    const response = await wrapped('https://x/mcp', {
      method: body === undefined ? 'GET' : 'POST',
      body: body as BodyInit | undefined,
    });
    expect(response.status).toBe(200);
    expect(seen).toHaveLength(2);
    expect(seen[0].authorization).not.toBe(seen[1].authorization);
    expect(seen[0].body).toBe(seen[1].body);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('does not replay a stream body', async () => {
    const { wrapped, seen } = setup([401, 200]);
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('x'));
        c.close();
      },
    });
    const response = await wrapped('https://x/mcp', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(response.status).toBe(401);
    expect(seen).toHaveLength(1);
  });

  it.each([null, '{"b":2}', new TextEncoder().encode('{"b":2}')])(
    'sends a Request with a body once whatever init.body is (%#)',
    async (body) => {
      const ctx = setup([401, 200]);
      const request = new Request('https://x/mcp', { method: 'POST', body: '{"a":1}' });
      expect((await ctx.wrapped(request, { body })).status).toBe(401);
      expect(ctx.seen).toHaveLength(1);
    },
  );

  it('replays a Request without a body, not one with a body', async () => {
    let ctx = setup([401, 200]);
    expect((await ctx.wrapped(new Request('https://x/mcp'))).status).toBe(200);
    expect(ctx.seen).toHaveLength(2);

    ctx = setup([401, 200]);
    const withBody = new Request('https://x/mcp', { method: 'POST', body: '{"a":1}' });
    expect((await ctx.wrapped(withBody)).status).toBe(401);
    expect(ctx.seen).toHaveLength(1);
    expect(ctx.seen[0].body).toBe('{"a":1}');
  });

  it('does not replay an aborted request', async () => {
    const { wrapped, seen } = setup([401, 200]);
    const controller = new AbortController();
    const response = wrapped('https://x/mcp', { signal: controller.signal });
    controller.abort();
    // the base fetch ignores the signal; the wrapper must not replay
    expect((await response).status).toBe(401);
    expect(seen).toHaveLength(1);
  });

  it('does not replay other 401s and replays at most once', async () => {
    const ctx = setup([401, 401, 200]);
    expect((await ctx.wrapped('https://x/mcp')).status).toBe(401);
    expect(ctx.seen).toHaveLength(2);

    const seen: unknown[] = [];
    const base = vi.fn(async () => {
      seen.push(1);
      return respond(401, { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' });
    });
    const wrapped = tenantTokenFetch(
      () => signTenantToken(PRIVATE, { ...BASE, now: Math.floor(Date.now() / 1000) }),
      {
        fetch: base as unknown as typeof fetch,
      },
    );
    expect((await wrapped('https://x/mcp')).status).toBe(401);
    expect(seen).toHaveLength(1);
  });

  it('shares one source with TenantTokenAuth', async () => {
    const source = new TenantTokenSource(() =>
      signTenantToken(PRIVATE, { ...BASE, now: Math.floor(Date.now() / 1000) }),
    );
    const auth = new TenantTokenAuth(source);
    const seen: string[] = [];
    const wrapped = tenantTokenFetch(source, {
      fetch: (async (_u: unknown, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get('authorization')!);
        return respond(200);
      }) as unknown as typeof fetch,
    });
    await wrapped('https://x/mcp');
    expect(seen[0]).toBe(`Bearer ${auth.source.tokenSync()}`);
  });
});
