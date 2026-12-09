/**
 * Immutable view of the outbound request used when applying auth.
 */
export interface RequestData {
  method: string;
  url: string;
  path: string;
  body: Uint8Array;
  /** Headers the request is sent with, before auth headers are added. */
  headers?: Record<string, string>;
}

/**
 * Interface implemented by every authentication strategy.
 */
export interface AuthStrategy {
  buildHeaders(request: RequestData): Record<string, string>;
  /**
   * Optional. Called on a `401`: `true` sends the request once more with headers
   * built again. `failedAuthorization` is the `Authorization` header the refused
   * request carried.
   */
  refreshAfterUnauthorized?(
    status: number,
    headers: Headers,
    failedAuthorization: string | undefined,
  ): boolean;
}

/**
 * Provides access tokens for JWT auth.
 */
export interface TokenProvider {
  getToken(): string;
}
