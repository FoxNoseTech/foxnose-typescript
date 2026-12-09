import { AnonymousAuth } from './auth/anonymous.js';
import type { AuthStrategy, RequestData } from './auth/types.js';
import type { FoxnoseConfig, RetryConfig } from './config.js';
import { DEFAULT_RETRY_CONFIG } from './config.js';
import { buildAPIError, FoxnoseTransportError } from './errors.js';

/**
 * Shared HTTP transport with retry logic built on native `fetch`.
 */
export class HttpTransport {
  private readonly config: FoxnoseConfig;
  private readonly auth: AuthStrategy;
  private readonly retry: RetryConfig;

  constructor(options: { config: FoxnoseConfig; auth?: AuthStrategy; retryConfig?: RetryConfig }) {
    this.config = options.config;
    this.auth = options.auth ?? new AnonymousAuth();
    this.retry = options.retryConfig ?? { ...DEFAULT_RETRY_CONFIG };
  }

  async request(
    method: string,
    path: string,
    options?: {
      params?: Record<string, any>;
      jsonBody?: any;
      content?: Uint8Array;
      headers?: Record<string, string>;
      parseJson?: boolean;
      allowRetries?: boolean;
    },
  ): Promise<any> {
    const parseJson = options?.parseJson ?? true;
    const response = await this.sendWithRetries(method, path, options);
    return this.maybeDecodeResponse(response, parseJson);
  }

  // eslint-disable-next-line @typescript-eslint/no-empty-function
  close(): void {}

  private buildUrl(path: string, params?: Record<string, any>): string {
    const base = this.config.baseUrl + path;
    if (!params || Object.keys(params).length === 0) {
      return base;
    }
    const searchParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        searchParams.append(key, String(value));
      }
    }
    const qs = searchParams.toString();
    return qs ? `${base}?${qs}` : base;
  }

  private buildRequest(
    method: string,
    path: string,
    options?: {
      params?: Record<string, any>;
      jsonBody?: any;
      content?: Uint8Array;
      headers?: Record<string, string>;
    },
  ): { url: string; init: RequestInit; body: Uint8Array } {
    // Header names are case-insensitive: `content-type` from the caller must replace
    // the default `Content-Type`, not be sent beside it (fetch would join the two
    // values, and a signature would cover a value that differs from the one sent).
    const headers: Record<string, string> = {};
    mergeHeaders(headers, this.config.defaultHeaders);
    if (getHeader(headers, 'User-Agent') === undefined) {
      headers['User-Agent'] = this.config.userAgent;
    }
    mergeHeaders(headers, options?.headers);

    let body: Uint8Array = new Uint8Array(0);
    let bodyInit: string | Uint8Array | undefined;

    if (options?.jsonBody !== undefined) {
      const jsonStr = JSON.stringify(options.jsonBody);
      body = new TextEncoder().encode(jsonStr);
      bodyInit = jsonStr;
      if (getHeader(headers, 'Content-Type') === undefined) {
        headers['Content-Type'] = 'application/json';
      }
    } else if (options?.content) {
      body = options.content;
      bodyInit = options.content;
    }

    const url = this.buildUrl(path, options?.params);

    const requestData: RequestData = {
      method: method.toUpperCase(),
      url,
      path: this.buildSigningPath(path, options?.params),
      body,
      headers: { ...headers },
    };

    mergeHeaders(headers, this.auth.buildHeaders(requestData));

    const init: RequestInit = {
      method: method.toUpperCase(),
      headers,
      body: bodyInit,
    };

    return { url, init, body };
  }

  private buildSigningPath(path: string, params?: Record<string, any>): string {
    if (!params || Object.keys(params).length === 0) {
      return path;
    }
    const searchParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        searchParams.append(key, String(value));
      }
    }
    const qs = searchParams.toString();
    return qs ? `${path}?${qs}` : path;
  }

  private shouldRetry(method: string, statusCode: number): boolean {
    if (!this.retry.methods.includes(method.toUpperCase())) {
      return false;
    }
    return this.retry.statusCodes.includes(statusCode);
  }

  private computeDelay(attempt: number, retryAfter?: string | null): number {
    if (retryAfter) {
      const parsed = parseFloat(retryAfter);
      if (!isNaN(parsed)) {
        return parsed * 1000;
      }
      return 0;
    }
    const base = this.retry.backoffFactor * Math.pow(2, Math.max(attempt - 1, 0)) * 1000;
    return base * (0.5 + Math.random() * 0.5);
  }

  private async maybeDecodeResponse(response: Response, parseJson: boolean): Promise<any> {
    if (!parseJson) {
      return response;
    }
    const text = await response.text();
    if (!text) {
      return null;
    }
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  private async sendWithRetries(
    method: string,
    path: string,
    options?: {
      params?: Record<string, any>;
      jsonBody?: any;
      content?: Uint8Array;
      headers?: Record<string, string>;
      allowRetries?: boolean;
    },
  ): Promise<Response> {
    const allowRetries = options?.allowRetries !== false;
    let replayed = false;
    for (let attempt = 1; attempt <= this.retry.attempts; attempt++) {
      // Built outside the try: an error from the auth strategy (a tenant token mint,
      // a refused scope) is not a network failure, so it escapes as it is.
      const request = this.buildRequest(method, path, options);
      let response: Response;
      try {
        response = await this.send(request);
      } catch (err) {
        const delay = this.handleTransportError(err, method, attempt, !allowRetries);
        if (delay > 0) {
          await this.sleep(delay);
        }
        continue;
      }
      if (!replayed && this.refreshAuthAfter(response)) {
        // Flux authenticates before it processes a request, so a refused request,
        // a write included, was not applied: send it once more, outside the
        // ordinary retries.
        replayed = true;
        await response.body?.cancel().catch(() => undefined);
        const again = this.buildRequest(method, path, options);
        try {
          response = await this.send(again);
        } catch (err) {
          const delay = this.handleTransportError(err, method, attempt, !allowRetries);
          if (delay > 0) {
            await this.sleep(delay);
          }
          continue;
        }
      }

      if (response.status >= 400) {
        if (
          allowRetries &&
          this.shouldRetry(method, response.status) &&
          attempt < this.retry.attempts
        ) {
          const delay = this.computeDelay(attempt, response.headers.get('Retry-After'));
          if (delay > 0) {
            await this.sleep(delay);
          }
          continue;
        }
        await this.raiseAPIError(response);
      }

      return response;
    }

    throw new FoxnoseTransportError('All retry attempts exhausted');
  }

  /** Send one built request; the `Authorization` it carried is kept for the 401 hook. */
  private async send(request: { url: string; init: RequestInit }): Promise<Response> {
    const { url, init } = request;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.config.timeout);
    init.signal = controller.signal;
    try {
      const response = await fetch(url, init);
      // Header names are case-insensitive: a strategy may send `authorization`.
      const sent = new Headers(init.headers).get('authorization');
      this.sentAuthorization.set(response, sent ?? undefined);
      return response;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private readonly sentAuthorization = new WeakMap<Response, string | undefined>();

  /** Whether the auth strategy wants a `401` sent once more with new credentials. */
  private refreshAuthAfter(response: Response): boolean {
    if (response.status !== 401 || typeof this.auth.refreshAfterUnauthorized !== 'function') {
      return false;
    }
    return this.auth.refreshAfterUnauthorized(
      response.status,
      response.headers,
      this.sentAuthorization.get(response),
    );
  }

  private handleTransportError(
    err: unknown,
    method: string,
    attempt: number,
    forbidRetry = false,
  ): number {
    const canRetry =
      !forbidRetry &&
      this.retry.methods.includes(method.toUpperCase()) &&
      attempt < this.retry.attempts;
    if (!canRetry) {
      const message = err instanceof Error ? err.message : String(err);
      throw new FoxnoseTransportError(message);
    }
    return this.computeDelay(attempt);
  }

  private async raiseAPIError(response: Response): Promise<never> {
    let message = '';
    let errorCode: string | undefined;
    let detail: unknown;
    let body: unknown;

    try {
      const text = await response.text();
      message = text;
      if (text) {
        try {
          const payload = JSON.parse(text);
          body = payload;
          if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
            message = payload.message ?? message;
            errorCode = payload.error_code ?? payload.code;
            detail = payload.detail;
          }
        } catch {
          body = text;
        }
      }
    } catch {
      // ignore read errors
    }

    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });

    throw buildAPIError({
      message: message || 'API request failed',
      statusCode: response.status,
      errorCode,
      detail,
      responseHeaders,
      responseBody: body,
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/** Value of the header `name` in any letter case; `undefined` when absent. */
function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      return value;
    }
  }
  return undefined;
}

/** Copy `extra` into `headers`; a name already present in another letter case is replaced. */
function mergeHeaders(
  headers: Record<string, string>,
  extra: Record<string, string> | undefined,
): void {
  if (!extra) {
    return;
  }
  for (const [name, value] of Object.entries(extra)) {
    const lower = name.toLowerCase();
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === lower) {
        delete headers[key];
      }
    }
    headers[name] = value;
  }
}
