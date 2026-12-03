/**
 * Tenant tokens: sign `fxt_` tokens for one end user and keep them fresh.
 *
 * Your backend holds the private key of a tenant signing key and signs one token per
 * end user and session. FoxNose stores only the public key. A token reaches only the
 * records under the owner records it names (its anchors) and the shared collections its
 * signing key allows, and reads, creates, updates and uploads there as far as the
 * signing key's actions allow.
 *
 * @module
 */

import {
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
  type KeyObject,
} from 'node:crypto';

import type { AuthStrategy, RequestData } from './auth/types.js';

export const TENANT_TOKEN_PREFIX = 'fxt_';
const MAX_TOKEN_BYTES = 4096;
const MAX_TTL_SECONDS = 86400;
const MAX_ANCHORS = 10;
const SUB_MAX = 128;
const ANCHOR_RECORD_MAX = 64;
const KID_RE = /^tsk_[A-Za-z0-9]{12}$/;
const JTI_RE = /^[A-Za-z0-9_-]{16,64}$/;
// Python's str.isprintable(): no character of the Other or Separator categories,
// except the ASCII space.
const NOT_PRINTABLE_RE = /[\p{C}\p{Z}]/u;

/** A P-256 key pair made locally for a tenant signing key. */
export interface TenantSigningKeyPair {
  /** Base64 PKCS#8 DER. Not enumerable, so it stays out of `JSON.stringify` and logs. */
  readonly privateKey: string;
  /** Base64 SPKI DER: register it with `createTenantSigningKey({ public_key })`. */
  readonly publicKey: string;
}

/**
 * Make a P-256 key pair for a tenant signing key. Register `publicKey` and keep
 * `privateKey` on your backend: it never has to leave it.
 */
export function generateTenantSigningKey(): TenantSigningKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pair = {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  } as TenantSigningKeyPair;
  Object.defineProperty(pair, 'privateKey', {
    value: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    enumerable: false,
    writable: false,
  });
  return pair;
}

/** An anchor: an owner record, by collection key (not alias) and record key. */
export type TenantTokenAnchor =
  | readonly [collection: string, record: string]
  | { readonly collection: string; readonly record: string };

export interface SignTenantTokenOptions {
  /** The signing key id, `tsk_` and 12 characters. */
  kid: string;
  /** Key of the environment; the token's `aud` is `flux:<environmentKey>`. */
  environmentKey: string;
  /** Your id for the end user, 1 to 128 printable characters. */
  sub: string;
  /** The owner records the token reads under, 1 to 10. */
  anchors: readonly TenantTokenAnchor[];
  /** Lifetime in seconds, 1 to 86400 and at most the key's `max_ttl_seconds`. @default 900 */
  ttl?: number;
  /** Narrows the key's `apis`, such as `{ support: ['read'] }`. */
  apis?: Record<string, readonly string[]>;
  /** Narrows the key's `collections` (claim `col`). */
  collections?: readonly string[];
  /** Narrows the key's `shared_read` (claim `shr`). */
  sharedRead?: readonly string[];
  /** Not valid before this time, in seconds since the epoch (claim `nbf`). */
  notBefore?: number;
  /** A unique id for the token, 16 to 64 characters of `A-Z a-z 0-9 - _`. Random by default. */
  jti?: string;
  /** Issue time in seconds since the epoch. The current time by default. */
  now?: number;
}

/** A private key: base64 PKCS#8 DER, PEM, DER bytes, or a `KeyObject`. */
export type TenantPrivateKey = string | Uint8Array | KeyObject;

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function stringList(name: string, value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new Error(`${name} must be an array of strings`);
  }
  return [...value];
}

function anchorClaim(anchors: unknown): Array<{ c: string; r: string }> {
  if (!Array.isArray(anchors)) {
    throw new Error('anchors must be an array of [collectionKey, recordKey] pairs');
  }
  if (anchors.length < 1 || anchors.length > MAX_ANCHORS) {
    throw new Error(`anchors must hold 1 to ${MAX_ANCHORS} entries`);
  }
  const seen = new Set<string>();
  return anchors.map((item: unknown) => {
    let collection: unknown;
    let record: unknown;
    if (Array.isArray(item) && item.length === 2) {
      [collection, record] = item;
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const anchor = item as Record<string, unknown>;
      collection = anchor.collection ?? anchor.c;
      record = anchor.record ?? anchor.r;
    } else {
      throw new Error('each anchor must be a [collectionKey, recordKey] pair');
    }
    if (typeof collection !== 'string' || collection.length === 0) {
      throw new Error("an anchor's collection key must be a non-empty string");
    }
    if (
      typeof record !== 'string' ||
      [...record].length < 1 ||
      [...record].length > ANCHOR_RECORD_MAX
    ) {
      throw new Error(
        `an anchor's record key must be a string of 1 to ${ANCHOR_RECORD_MAX} characters`,
      );
    }
    const id = `${collection}\u0000${record}`;
    if (seen.has(id)) {
      throw new Error('anchors must not repeat');
    }
    seen.add(id);
    return { c: collection, r: record };
  });
}

function loadPrivateKey(privateKey: TenantPrivateKey): KeyObject {
  let key: KeyObject;
  try {
    if (typeof privateKey === 'object' && 'asymmetricKeyType' in privateKey) {
      key = privateKey as KeyObject;
    } else if (typeof privateKey === 'string' && privateKey.trimStart().startsWith('-----BEGIN')) {
      key = createPrivateKey(privateKey);
    } else {
      const der =
        typeof privateKey === 'string'
          ? Buffer.from(privateKey, 'base64')
          : Buffer.from(privateKey as Uint8Array);
      try {
        key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
      } catch {
        key = createPrivateKey({ key: der, format: 'der', type: 'sec1' });
      }
    }
  } catch {
    // The message never quotes the key.
    throw new Error(
      'privateKey is not a P-256 private key in PEM, PKCS#8 DER or base64 PKCS#8 DER form',
    );
  }
  if (
    key.type !== 'private' ||
    key.asymmetricKeyType !== 'ec' ||
    key.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
  ) {
    throw new Error('privateKey must be a P-256 (prime256v1) private key');
  }
  return key;
}

function b64url(data: Buffer | string): string {
  return Buffer.from(data).toString('base64url');
}

/**
 * Sign a tenant token for one end user.
 *
 * The checks here are the ones every token must pass. The signing key's own limits
 * (`max_ttl_seconds`, `max_anchors`, its owner collections and ceilings) are checked
 * by Flux, which answers a token that fails them with `401`.
 *
 * @returns The token, `fxt_` followed by a compact JWS (ES256, 64-byte `R || S`
 *   signature). Send it as `Authorization: Bearer <token>`.
 * @throws Error An option breaks a rule every token must follow. The message never
 *   contains the key.
 */
export function signTenantToken(
  privateKey: TenantPrivateKey,
  options: SignTenantTokenOptions,
): string {
  const { kid, environmentKey, sub } = options;
  if (typeof kid !== 'string' || !KID_RE.test(kid)) {
    throw new Error("kid must be 'tsk_' followed by 12 letters or digits");
  }
  if (typeof environmentKey !== 'string' || environmentKey.length === 0) {
    throw new Error('environmentKey must be a non-empty string');
  }
  if (
    typeof sub !== 'string' ||
    [...sub].length < 1 ||
    [...sub].length > SUB_MAX ||
    [...sub].some((ch) => ch !== ' ' && NOT_PRINTABLE_RE.test(ch))
  ) {
    throw new Error(`sub must be 1 to ${SUB_MAX} printable characters`);
  }
  const ttl = options.ttl ?? 900;
  if (!isInt(ttl) || ttl < 1 || ttl > MAX_TTL_SECONDS) {
    throw new Error(`ttl must be an integer from 1 to ${MAX_TTL_SECONDS}`);
  }
  const jti = options.jti ?? randomBytes(24).toString('base64url');
  if (typeof jti !== 'string' || !JTI_RE.test(jti)) {
    throw new Error('jti must be 16 to 64 characters of A-Z a-z 0-9 - _');
  }
  const iat = options.now ?? Math.floor(Date.now() / 1000);
  if (!isInt(iat)) {
    throw new Error('now must be an integer number of seconds');
  }
  const exp = iat + ttl;

  const claims: Record<string, unknown> = {
    aud: `flux:${environmentKey}`,
    sub,
    anc: anchorClaim(options.anchors),
    iat,
    exp,
    jti,
  };
  if (options.notBefore !== undefined) {
    if (!isInt(options.notBefore) || options.notBefore >= exp) {
      throw new Error("notBefore must be an integer before the token's expiry");
    }
    claims.nbf = options.notBefore;
  }
  if (options.apis !== undefined) {
    if (!options.apis || typeof options.apis !== 'object' || Array.isArray(options.apis)) {
      throw new Error('apis must map an API prefix to a list of actions');
    }
    const apis: Record<string, string[]> = {};
    for (const [prefix, actions] of Object.entries(options.apis)) {
      apis[prefix] = stringList('each apis entry', actions);
    }
    claims.apis = apis;
  }
  if (options.collections !== undefined) {
    claims.col = stringList('collections', options.collections);
  }
  if (options.sharedRead !== undefined) {
    claims.shr = stringList('sharedRead', options.sharedRead);
  }

  const key = loadPrivateKey(privateKey);
  const header = { alg: 'ES256', typ: 'fxt+jwt', kid };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = cryptoSign('sha256', Buffer.from(signingInput, 'ascii'), {
    key,
    dsaEncoding: 'ieee-p1363',
  });
  const token = `${TENANT_TOKEN_PREFIX}${signingInput}.${b64url(signature)}`;
  if (Buffer.byteLength(token, 'utf8') > MAX_TOKEN_BYTES) {
    throw new Error(
      `the token is longer than ${MAX_TOKEN_BYTES} bytes; use fewer or shorter claims`,
    );
  }
  return token;
}

// ---------------------------------------------------------------------------
// WWW-Authenticate
// ---------------------------------------------------------------------------

const HTTP_TOKEN = "[!#$%&'*+\\-.^_`|~0-9A-Za-z]+";
const SCHEME_RE = new RegExp(HTTP_TOKEN, 'y');
const PARAM_RE = new RegExp(
  `(${HTTP_TOKEN})[ \\t]*=[ \\t]*(?:"((?:[^"\\\\]|\\\\.)*)"|(${HTTP_TOKEN}))`,
  'y',
);

/** The `error` parameters of the `Bearer` challenges in a `WWW-Authenticate` header. */
export function bearerErrors(wwwAuthenticate: string): string[] {
  const errors: string[] = [];
  let scheme: string | null = null;
  let i = 0;
  while (i < wwwAuthenticate.length) {
    const ch = wwwAuthenticate[i];
    if (ch === ' ' || ch === '\t' || ch === ',') {
      i += 1;
      continue;
    }
    PARAM_RE.lastIndex = i;
    const param = scheme !== null ? PARAM_RE.exec(wwwAuthenticate) : null;
    if (param) {
      const name = param[1].toLowerCase();
      const value = param[2] !== undefined ? param[2].replace(/\\(.)/g, '$1') : param[3];
      if (scheme === 'bearer' && name === 'error') {
        errors.push(value);
      }
      i = PARAM_RE.lastIndex;
      continue;
    }
    SCHEME_RE.lastIndex = i;
    const word = SCHEME_RE.exec(wwwAuthenticate);
    if (word) {
      scheme = word[0].toLowerCase();
      i = SCHEME_RE.lastIndex;
      continue;
    }
    i += 1;
  }
  return errors;
}

/** Whether a response refuses a Bearer token as `invalid_token`. */
export function isInvalidTokenChallenge(
  status: number,
  wwwAuthenticate: string | null | undefined,
): boolean {
  if (status !== 401 || !wwwAuthenticate) {
    return false;
  }
  return bearerErrors(wwwAuthenticate).includes('invalid_token');
}

// ---------------------------------------------------------------------------
// Token source: one cache shared by TenantTokenAuth and tenantTokenFetch
// ---------------------------------------------------------------------------

interface MintedToken {
  token: string;
  expiresAt: number;
  scope: string;
}

function notAToken(detail: string): Error {
  return new Error(`mint must return a tenant token (fxt_...): ${detail}`);
}

function decodeSegment(segment: string): unknown {
  if (!/^[A-Za-z0-9_-]*$/.test(segment)) {
    throw notAToken('it cannot be decoded');
  }
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  } catch {
    throw notAToken('it cannot be decoded');
  }
}

/** A narrowing claim's values, sorted and unique; `null` when the claim is absent. */
function sortedStrings(value: unknown, name: string): string[] | null {
  // A claim that is present must be a list of strings: an explicit `null` is refused.
  if (value === undefined) {
    return null;
  }
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw notAToken(`${name} is not a list of strings`);
  }
  return [...new Set(value as string[])].sort();
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Read a minted token's expiry and canonical scope, without verifying it (it is ours). */
function inspectMinted(token: unknown): MintedToken {
  if (typeof token !== 'string' || !token.startsWith(TENANT_TOKEN_PREFIX)) {
    throw notAToken('no fxt_ prefix');
  }
  const parts = token.slice(TENANT_TOKEN_PREFIX.length).split('.');
  if (parts.length !== 3) {
    throw notAToken('it cannot be decoded');
  }
  const header = decodeSegment(parts[0]);
  const claims = decodeSegment(parts[1]);
  if (!isObject(header) || !isObject(claims)) {
    throw notAToken('its header or claims are not objects');
  }
  for (const [name, value] of [
    ['kid', header.kid],
    ['aud', claims.aud],
    ['sub', claims.sub],
  ] as const) {
    if (typeof value !== 'string') {
      throw notAToken(`${name} is not a string`);
    }
  }
  if (!isInt(claims.exp)) {
    throw notAToken('exp is not an integer');
  }
  const anchors = claims.anc;
  if (
    !Array.isArray(anchors) ||
    !anchors.every(
      (a) =>
        isObject(a) &&
        Object.keys(a).sort().join(',') === 'c,r' &&
        typeof a.c === 'string' &&
        typeof a.r === 'string',
    )
  ) {
    throw notAToken('anc is not a list of {c, r} strings');
  }
  let apis: Record<string, string[] | null> | null = null;
  if (claims.apis !== undefined) {
    if (!isObject(claims.apis)) {
      throw notAToken('apis is not an object');
    }
    apis = {};
    for (const prefix of Object.keys(claims.apis).sort()) {
      apis[prefix] = sortedStrings(claims.apis[prefix], 'an apis entry');
    }
  }
  const scope = JSON.stringify([
    header.kid,
    claims.aud,
    claims.sub,
    [
      ...new Set((anchors as Array<{ c: string; r: string }>).map((a) => `${a.c}\u0000${a.r}`)),
    ].sort(),
    apis === null ? null : Object.entries(apis),
    sortedStrings(claims.col, 'col'),
    sortedStrings(claims.shr, 'shr'),
  ]);
  return { token, expiresAt: claims.exp, scope };
}

export interface TenantTokenSourceOptions {
  /** Seconds before `exp` at which a new token is minted. @default 60 */
  refreshBefore?: number;
  /** Returns the current time in milliseconds; for tests. @default Date.now */
  clock?: () => number;
}

/**
 * Caches the token `mint` returns and mints again before it expires.
 *
 * One source serves one end user: every token `mint` returns must name the same
 * signing key, environment, `sub`, anchors and narrowing claims as the first one,
 * or it is refused and not used. Make one source per end user, and do not let `mint`
 * pick the user from global or request-local state. Flux ties an MCP session to that
 * scope; a new `jti` keeps the session.
 */
interface SourceState {
  current: MintedToken | null;
  scope: string | null;
  inFlight: Promise<string> | null;
}

// The cached token lives here, not on the instance, so `console.log`, `util.inspect`,
// `JSON.stringify` and a spread of a source or an auth never show it.
const SOURCE_STATE = new WeakMap<TenantTokenSource, SourceState>();

function stateOf(source: TenantTokenSource): SourceState {
  return SOURCE_STATE.get(source)!;
}

const INSPECT = Symbol.for('nodejs.util.inspect.custom');

export class TenantTokenSource {
  private readonly mint: () => string | Promise<string>;
  private readonly refreshBefore: number;
  private readonly clock: () => number;

  constructor(mint: () => string | Promise<string>, options?: TenantTokenSourceOptions) {
    if (typeof mint !== 'function') {
      throw new TypeError('mint must be a function that returns a token');
    }
    const refreshBefore = options?.refreshBefore ?? 60;
    if (!isInt(refreshBefore) || refreshBefore < 0) {
      throw new Error('refreshBefore must be a non-negative integer');
    }
    this.mint = mint;
    this.refreshBefore = refreshBefore;
    this.clock = options?.clock ?? Date.now;
    SOURCE_STATE.set(this, { current: null, scope: null, inFlight: null });
  }

  toJSON(): { refreshBefore: number } {
    return { refreshBefore: this.refreshBefore };
  }

  [INSPECT](): string {
    return `TenantTokenSource { refreshBefore: ${this.refreshBefore} }`;
  }

  private fresh(): string | null {
    const current = stateOf(this).current;
    if (current && this.clock() / 1000 < current.expiresAt - this.refreshBefore) {
      return current.token;
    }
    return null;
  }

  private accept(raw: unknown): string {
    const minted = inspectMinted(raw);
    const state = stateOf(this);
    if (state.scope === null) {
      state.scope = minted.scope;
    } else if (minted.scope !== state.scope) {
      throw new Error(
        'mint returned a token for another scope (signing key, environment, sub, anchors ' +
          'or narrowing claims); use one TenantTokenSource per end user',
      );
    }
    state.current = minted;
    return minted.token;
  }

  /** The current token, minted again when close to expiry. `mint` must be synchronous. */
  tokenSync(): string {
    const fresh = this.fresh();
    if (fresh !== null) {
      return fresh;
    }
    const raw = this.mint();
    if (raw && typeof (raw as Promise<string>).then === 'function') {
      (raw as Promise<string>).then(undefined, () => undefined);
      throw new TypeError('mint returned a Promise; use token() or tenantTokenFetch');
    }
    return this.accept(raw);
  }

  /** The current token, minted again when close to expiry. Concurrent callers share one mint. */
  async token(): Promise<string> {
    const fresh = this.fresh();
    if (fresh !== null) {
      return fresh;
    }
    const state = stateOf(this);
    if (state.inFlight === null) {
      state.inFlight = (async () => {
        try {
          return this.accept(await this.mint());
        } finally {
          state.inFlight = null;
        }
      })();
    }
    return state.inFlight;
  }

  /**
   * Mint a new token on the next request. With `token`, only if the cached token is
   * still that one, so a refusal of an older token leaves a newer one in place.
   */
  invalidate(token?: string): void {
    const state = stateOf(this);
    if (token === undefined || (state.current !== null && state.current.token === token)) {
      state.current = null;
    }
  }
}

function sourceOf(
  mint: (() => string | Promise<string>) | TenantTokenSource,
  options?: TenantTokenSourceOptions,
): TenantTokenSource {
  return mint instanceof TenantTokenSource ? mint : new TenantTokenSource(mint, options);
}

/** If a failed request carried one of our tokens and Flux refused it as `invalid_token`. */
function refusedToken(
  status: number,
  wwwAuthenticate: string | null | undefined,
  failedAuthorization: string | null | undefined,
): string | null {
  if (!isInvalidTokenChallenge(status, wwwAuthenticate)) {
    return null;
  }
  const prefix = `Bearer ${TENANT_TOKEN_PREFIX}`;
  if (!failedAuthorization || !failedAuthorization.startsWith(prefix)) {
    return null;
  }
  return failedAuthorization.slice('Bearer '.length);
}

/**
 * Sends a tenant token with {@link FluxClient}, and mints a new one before it expires.
 *
 * A `401` whose `WWW-Authenticate` carries a `Bearer` challenge with
 * `error="invalid_token"` makes it mint a new token and send the request once more.
 * Flux checks a token before it processes the request, so a refused write was not
 * applied and is sent again too. `mint` must be synchronous here, as
 * {@link signTenantToken} is; for an asynchronous mint use {@link tenantTokenFetch}.
 *
 * One instance serves one end user; see {@link TenantTokenSource}.
 */
export class TenantTokenAuth implements AuthStrategy {
  readonly source: TenantTokenSource;

  constructor(mint: (() => string) | TenantTokenSource, options?: TenantTokenSourceOptions) {
    this.source = sourceOf(mint, options);
  }

  buildHeaders(_request: RequestData): Record<string, string> {
    return { Authorization: `Bearer ${this.source.tokenSync()}` };
  }

  refreshAfterUnauthorized(
    status: number,
    headers: Headers,
    failedAuthorization: string | undefined,
  ): boolean {
    const refused = refusedToken(status, headers.get('www-authenticate'), failedAuthorization);
    if (refused === null) {
      return false;
    }
    this.source.invalidate(refused);
    return true;
  }

  toJSON(): { refreshBefore: number } {
    return this.source.toJSON();
  }

  [INSPECT](): string {
    return `TenantTokenAuth { source: ${this.source[INSPECT]()} }`;
  }
}

export interface TenantTokenFetchOptions extends TenantTokenSourceOptions {
  /** The fetch to wrap. @default globalThis.fetch */
  fetch?: typeof fetch;
}

function replayableBody(body: unknown): boolean {
  if (body === undefined || body === null || typeof body === 'string') {
    return true;
  }
  if (body instanceof URLSearchParams || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    return true;
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    return true;
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    return true;
  }
  return false;
}

/**
 * A `fetch` that sends a tenant token, for HTTP clients that take a `fetch`, such as
 * `new StreamableHTTPClientTransport(url, { fetch: tenantTokenFetch(mint) })` of the
 * MCP TypeScript SDK.
 *
 * It mints a new token before expiry (concurrent requests share one mint), and on a
 * `401` with `error="invalid_token"` mints again and sends the request once more when
 * its body can be sent again: no body, a string, `URLSearchParams`, `Blob`,
 * `FormData` or bytes. A stream body, a `Request` with a body, and an aborted request
 * are sent once. The caller's `Request` and `init` are not changed.
 *
 * One instance serves one end user; see {@link TenantTokenSource}.
 */
export function tenantTokenFetch(
  mint: (() => string | Promise<string>) | TenantTokenSource,
  options?: TenantTokenFetchOptions,
): typeof fetch {
  const source = sourceOf(mint, options);
  const wrapped = async (input: Request | string | URL, init?: RequestInit): Promise<Response> => {
    const baseFetch = options?.fetch ?? globalThis.fetch;
    const isRequest = typeof Request !== 'undefined' && input instanceof Request;
    const signal = init?.signal ?? (isRequest ? (input as Request).signal : undefined);
    // A Request that carries a body is sent once, whatever body init supplies.
    const canReplay =
      replayableBody(init?.body) && !(isRequest && (input as Request).body !== null);

    const send = async (): Promise<{ response: Response; authorization: string }> => {
      const authorization = `Bearer ${await source.token()}`;
      const headers = new Headers(isRequest ? (input as Request).headers : undefined);
      if (init?.headers !== undefined) {
        new Headers(init.headers).forEach((value, name) => headers.set(name, value));
      }
      headers.set('Authorization', authorization);
      const response = isRequest
        ? await baseFetch(new Request(input as Request, { ...init, headers }))
        : await baseFetch(input, { ...init, headers });
      return { response, authorization };
    };

    const first = await send();
    if (!canReplay || signal?.aborted) {
      return first.response;
    }
    const refused = refusedToken(
      first.response.status,
      first.response.headers.get('www-authenticate'),
      first.authorization,
    );
    if (refused === null) {
      return first.response;
    }
    source.invalidate(refused);
    await first.response.body?.cancel().catch(() => undefined);
    return (await send()).response;
  };
  return wrapped as typeof fetch;
}
