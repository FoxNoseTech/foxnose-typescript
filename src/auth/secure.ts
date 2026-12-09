import { createHash, createPrivateKey, createSign, randomBytes } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

import { FoxnoseAuthError } from '../errors.js';
import type { AuthStrategy, RequestData } from './types.js';

type Clock = () => Date;

export type SecureSignatureVersion = 'v1' | 'v2';

const UNRESERVED = /[A-Za-z0-9\-._~]/;
const HEX = '0123456789ABCDEF';

function encodeBytes(bytes: Uint8Array, keepSlash: boolean): string {
  let out = '';
  for (const b of bytes) {
    const ch = String.fromCharCode(b);
    if (b < 0x80 && (UNRESERVED.test(ch) || (keepSlash && ch === '/'))) {
      out += ch;
    } else {
      out += `%${HEX[b >> 4]}${HEX[b & 15]}`;
    }
  }
  return out;
}

const MALFORMED_ESCAPE = /%(?![0-9A-Fa-f]{2})/;

/** Percent-decode `raw` to bytes; a `%` not followed by two hex digits stays as it is. */
function percentDecode(raw: string): Uint8Array {
  const input = new TextEncoder().encode(raw);
  const decoded: number[] = [];
  const isHex = (c: number) =>
    (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
  for (let i = 0; i < input.length; i++) {
    if (input[i] === 0x25 && i + 2 < input.length && isHex(input[i + 1]) && isHex(input[i + 2])) {
      decoded.push(parseInt(String.fromCharCode(input[i + 1], input[i + 2]), 16));
      i += 2;
    } else {
      decoded.push(input[i]);
    }
  }
  return Uint8Array.from(decoded);
}

/**
 * Percent-decode to bytes, then percent-encode every byte but `A-Za-z0-9-._~` and `/`.
 * A path that is not UTF-8 once decoded is refused: the server cannot verify it.
 */
export function canonicalPath(rawPath: string): string {
  const decoded = percentDecode(rawPath || '/');
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(decoded);
  } catch {
    throw new FoxnoseAuthError(
      'The request path is not valid UTF-8 once percent-decoded and cannot be signed with Secure-V2',
    );
  }
  return encodeBytes(decoded, true) || '/';
}

/**
 * Form-decode the query as sent, re-encode names and values, stable-sort by name.
 * Like the server, it refuses a malformed percent-escape and a name or value that is
 * not UTF-8 once decoded (or holds U+FFFD).
 */
export function canonicalQuery(rawQuery: string): string {
  const query = rawQuery.startsWith('?') ? rawQuery.slice(1) : rawQuery;
  if (!query) {
    return '';
  }
  if (MALFORMED_ESCAPE.test(query)) {
    throw new FoxnoseAuthError(
      'The query string has a malformed percent-escape and cannot be signed with Secure-V2',
    );
  }
  const decode = (part: string): Uint8Array => {
    const bytes = percentDecode(part.replace(/\+/g, ' '));
    if (new TextDecoder('utf-8').decode(bytes).includes('\uFFFD')) {
      throw new FoxnoseAuthError(
        'The query string is not valid UTF-8 once percent-decoded and cannot be signed with Secure-V2',
      );
    }
    return bytes;
  };
  const pairs: Array<[string, string]> = [];
  for (const segment of query.split('&')) {
    if (!segment) {
      continue;
    }
    const cut = segment.indexOf('=');
    const name = cut < 0 ? segment : segment.slice(0, cut);
    const value = cut < 0 ? '' : segment.slice(cut + 1);
    pairs.push([encodeBytes(decode(name), false), encodeBytes(decode(value), false)]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return pairs.map(([n, v]) => `${n}=${v}`).join('&');
}

function headerValue(value: string | undefined): string {
  const v = (value ?? '').replace(/^[ \t]+|[ \t]+$/g, '');
  if (/[\r\n]/.test(v)) {
    throw new FoxnoseAuthError('Header values signed by Secure-V2 must not contain CR or LF');
  }
  return v;
}

/** Value of a header by case-insensitive name; `undefined` when absent. */
function findHeader(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) {
    return undefined;
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      return String(value);
    }
  }
  return undefined;
}

/** The nine-line string signed by `Secure-V2`. */
export function buildSignatureV2Payload(parts: {
  method: string;
  path: string;
  query: string;
  body: Uint8Array;
  timestamp: string;
  nonce: string;
  contentType?: string;
  ifMatch?: string;
}): string {
  return [
    'FOXSIG-V2',
    parts.method.toUpperCase(),
    canonicalPath(parts.path),
    canonicalQuery(parts.query),
    headerValue(parts.contentType),
    headerValue(parts.ifMatch),
    createHash('sha256').update(parts.body).digest('hex'),
    parts.timestamp,
    parts.nonce,
  ].join('\n');
}

/**
 * Implements the `Secure <public>:<signature>` (v1) and
 * `Secure-V2 <public>:<signature>` Authorization headers.
 *
 * v1 signs `<path>|<sha256(body)>|<timestamp>`. v2 signs method, path, query, body
 * hash, timestamp and a per-request nonce, and every call of `buildHeaders` uses a
 * fresh timestamp and nonce. `signatureVersion` defaults to `'v1'`; `ManagementClient`
 * uses `'v2'` when none is given; `FluxClient` refuses `'v2'`, which Flux does not
 * accept. The private key must be an ECDSA P-256 key (base64 DER, PKCS#8 or SEC1).
 */
export class SecureKeyAuth implements AuthStrategy {
  private readonly publicKey: string;
  private readonly privateKey: KeyObject;
  private readonly clock: Clock;
  private readonly privateKeyB64: string;
  private readonly explicitVersion: SecureSignatureVersion | undefined;
  readonly signatureVersion: SecureSignatureVersion;

  constructor(
    publicKey: string,
    privateKey: string,
    options?: { clock?: Clock; signatureVersion?: SecureSignatureVersion },
  ) {
    if (!publicKey || !privateKey) {
      throw new Error('publicKey and privateKey are required');
    }
    this.publicKey = publicKey;
    this.clock = options?.clock ?? (() => new Date());
    this.privateKeyB64 = privateKey;
    this.explicitVersion = options?.signatureVersion;
    if (this.explicitVersion !== undefined && !['v1', 'v2'].includes(this.explicitVersion)) {
      throw new Error("signatureVersion must be 'v1' or 'v2'");
    }
    this.signatureVersion = this.explicitVersion ?? 'v1';

    try {
      // The private key comes as base64-encoded DER. Convert to PEM for node:crypto.
      this.privateKey = createPrivateKey(
        `-----BEGIN EC PRIVATE KEY-----\n` +
          privateKey.match(/.{1,64}/g)!.join('\n') +
          `\n-----END EC PRIVATE KEY-----`,
      );
    } catch (err) {
      throw new FoxnoseAuthError(`Failed to load private key: ${err}`);
    }
    if (
      this.privateKey.asymmetricKeyType !== 'ec' ||
      this.privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
    ) {
      throw new FoxnoseAuthError('The private key must be an ECDSA P-256 key');
    }
  }

  /**
   * The strategy a client uses when it prefers `version` unless one was chosen
   * explicitly at construction.
   */
  withDefaultVersion(version: SecureSignatureVersion): SecureKeyAuth {
    if (this.explicitVersion !== undefined || this.signatureVersion === version) {
      return this;
    }
    return new SecureKeyAuth(this.publicKey, this.privateKeyB64, {
      clock: this.clock,
      signatureVersion: version,
    });
  }

  /** The strategy `FluxClient` uses: Flux accepts `v1` only, so `v2` is refused. */
  forFlux(): SecureKeyAuth {
    if (this.signatureVersion === 'v2') {
      throw new Error(
        "Flux does not accept Secure-V2: use signatureVersion 'v1' or leave it unset for FluxClient",
      );
    }
    return this;
  }

  private sign(data: string): string {
    const signer = createSign('SHA256');
    signer.update(data);
    signer.end();
    return signer.sign({ key: this.privateKey, dsaEncoding: 'der' }).toString('base64');
  }

  private buildHeadersV2(request: RequestData): Record<string, string> {
    const body = request.body ?? new Uint8Array(0);
    const timestamp = this.clock()
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z');
    // 43 URL-safe characters carrying 256 random bits; core accepts [A-Za-z0-9_-]{22,64}.
    const nonce = randomBytes(32).toString('base64url');
    const ifMatch = findHeader(request.headers, 'If-Match');
    if (ifMatch !== undefined && !ifMatch.replace(/^[ \t]+|[ \t]+$/g, '')) {
      // Core refuses an empty If-Match: it would sign the same as an absent one.
      throw new FoxnoseAuthError(
        'An empty If-Match header is refused by the server; omit it instead',
      );
    }

    let path: string;
    let query: string;
    try {
      const parsed = new URL(request.url);
      path = parsed.pathname;
      query = parsed.search;
    } catch {
      const raw = request.path || '/';
      const cut = raw.indexOf('?');
      path = cut < 0 ? raw : raw.slice(0, cut);
      query = cut < 0 ? '' : raw.slice(cut);
    }

    const payload = buildSignatureV2Payload({
      method: request.method,
      path,
      query,
      body,
      timestamp,
      nonce,
      contentType: findHeader(request.headers, 'Content-Type'),
      ifMatch,
    });
    return {
      Authorization: `Secure-V2 ${this.publicKey}:${this.sign(payload)}`,
      'X-Fox-Date': timestamp,
      'X-Fox-Nonce': nonce,
    };
  }

  buildHeaders(request: RequestData): Record<string, string> {
    if (this.signatureVersion === 'v2') {
      return this.buildHeadersV2(request);
    }
    const body = request.body ?? new Uint8Array(0);
    const now = this.clock();
    const timestamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z');

    let path: string;
    try {
      const parsed = new URL(request.url);
      // Query parameters are excluded from the signature payload to match
      // server-side verification, which signs only the request path.
      path = parsed.pathname || '/';
    } catch {
      path = request.path || '/';
    }

    const bodyHash = createHash('sha256').update(body).digest('hex');
    const dataToSign = `${path}|${bodyHash}|${timestamp}`;

    const signer = createSign('SHA256');
    signer.update(dataToSign);
    signer.end();

    const signatureBuffer = signer.sign({
      key: this.privateKey,
      dsaEncoding: 'der',
    });
    const signatureB64 = signatureBuffer.toString('base64');

    return {
      Authorization: `Secure ${this.publicKey}:${signatureB64}`,
      Date: timestamp,
    };
  }
}
