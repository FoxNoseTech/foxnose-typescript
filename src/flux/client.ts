import { SecureKeyAuth } from '../auth/secure.js';
import type { AuthStrategy } from '../auth/types.js';
import type { RetryConfig } from '../config.js';
import { createConfig } from '../config.js';
import { HttpTransport } from '../http.js';
import type {
  HybridConfig,
  SearchRequest,
  UploadSignature,
  UploadStatus,
  VectorBoostConfig,
  VectorFieldSearch,
  VectorSearch,
} from './models.js';
import { SearchMode, buildSearchBody, mergeExtra } from './models.js';

function cleanPrefix(prefix: string): string {
  const value = prefix.replace(/^\/+|\/+$/g, '');
  if (!value) {
    throw new Error('apiPrefix cannot be empty');
  }
  return value;
}

function normalizeFolderPath(folderPath: string): string {
  return folderPath.replace(/^\/+|\/+$/g, '');
}

export interface FluxClientOptions {
  baseUrl: string;
  apiPrefix: string;
  auth: AuthStrategy;
  timeout?: number;
  retryConfig?: RetryConfig;
  defaultHeaders?: Record<string, string>;
}

export interface VectorSearchOptions {
  query: string;
  fields?: string[];
  top_k?: number;
  similarity_threshold?: number;
  limit?: number;
  offset?: number;
  /**
   * Query-string parameters for the underlying `search()` call (e.g.
   * `{ truncate_text: 200 }`). Named `queryParams`, not `params`: this
   * options object also carries an index signature that funnels unknown
   * keys into the JSON body, and an explicit `params` field would silently
   * reroute an existing `params` body extra to the query string.
   */
  queryParams?: Record<string, any>;
  [extra: string]: any;
}

export interface VectorFieldSearchOptions {
  field: string;
  query_vector: number[];
  top_k?: number;
  similarity_threshold?: number;
  limit?: number;
  offset?: number;
  /** See {@link VectorSearchOptions.queryParams}. */
  queryParams?: Record<string, any>;
  [extra: string]: any;
}

export interface HybridSearchOptions {
  query: string;
  find_text: Record<string, any>;
  fields?: string[];
  top_k?: number;
  similarity_threshold?: number;
  vector_weight?: number;
  text_weight?: number;
  rerank_results?: boolean;
  limit?: number;
  offset?: number;
  /** See {@link VectorSearchOptions.queryParams}. */
  queryParams?: Record<string, any>;
  [extra: string]: any;
}

export interface BoostedSearchOptions {
  find_text: Record<string, any>;
  query?: string;
  field?: string;
  query_vector?: number[];
  top_k?: number;
  similarity_threshold?: number;
  boost_factor?: number;
  boost_similarity_threshold?: number;
  max_boost_results?: number;
  limit?: number;
  offset?: number;
  /** See {@link VectorSearchOptions.queryParams}. */
  queryParams?: Record<string, any>;
  [extra: string]: any;
}

function stripUndefined(obj: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Client for FoxNose Flux delivery APIs.
 *
 * All methods are async and return parsed JSON responses.
 */
/**
 * Declares untrusted content for a collection's guardrails, next to `data` on a write:
 * top-level fields to mark untrusted, and an optional `source` label
 * (`[a-z0-9_-]{1,32}`).
 */
export interface WriteProvenance {
  untrusted_fields: string[];
  source?: string;
}

export class FluxClient {
  readonly apiPrefix: string;
  private readonly transport: HttpTransport;

  constructor(options: FluxClientOptions) {
    this.apiPrefix = cleanPrefix(options.apiPrefix);
    const config = createConfig({
      baseUrl: options.baseUrl,
      timeout: options.timeout ?? 15_000,
      defaultHeaders: options.defaultHeaders,
    });
    this.transport = new HttpTransport({
      config,
      // Flux verifies `Secure` (v1) only: an explicit `signatureVersion: 'v2'` throws.
      auth: options.auth instanceof SecureKeyAuth ? options.auth.forFlux() : options.auth,
      retryConfig: options.retryConfig,
    });
  }

  private buildPath(folderPath: string, suffix = ''): string {
    const folder = normalizeFolderPath(folderPath);
    const base = `/${this.apiPrefix}/${folder}`;
    return suffix ? `${base}${suffix}` : base;
  }

  async listResources<T = any>(folderPath: string, params?: Record<string, any>): Promise<T> {
    const path = this.buildPath(folderPath);
    return this.transport.request('GET', path, { params });
  }

  async getResource<T = any>(
    folderPath: string,
    resourceKey: string,
    params?: Record<string, any>,
  ): Promise<T> {
    const path = this.buildPath(folderPath, `/${resourceKey}`);
    return this.transport.request('GET', path, { params });
  }

  async search<T = any>(
    folderPath: string,
    body: Record<string, any>,
    options?: { params?: Record<string, any> },
  ): Promise<T> {
    const path = this.buildPath(folderPath, '/_search');
    return this.transport.request('POST', path, { jsonBody: body, params: options?.params });
  }

  /**
   * Create a resource in a collection and publish it immediately.
   *
   * `folderPath` is the collection path (e.g. `articles` or a nested path such
   * as `users/usr_1/memories`). `options.key` is an optional external
   * identifier for deduplication — reusing an existing key raises
   * {@link ExternalIdConflictError}. The response carries `resource_key`,
   * `revision_key`, `write_units`, and `published`.
   *
   * Writes require an authenticated key with write access: an anonymous caller
   * gets 401, a key without the `create` grant gets a generic 403
   * (`access_denied`), and a collection whose connection does not allow writes
   * raises {@link CollectionNotWritableError}.
   *
   * Writes are never retried automatically: a failed write's outcome is
   * unknown, so re-read with a GET before retrying.
   *
   * `options.provenance` declares untrusted fields for the collection's guardrails,
   * such as `{ untrusted_fields: ['body'], source: 'support-inbox' }`.
   */
  async createResource<T = any>(
    folderPath: string,
    data: Record<string, any>,
    options?: { key?: string; provenance?: WriteProvenance },
  ): Promise<T> {
    const path = this.buildPath(folderPath, '/');
    const body: Record<string, any> = { data };
    if (options?.key !== undefined) {
      body.key = options.key;
    }
    if (options?.provenance !== undefined) {
      body.provenance = options.provenance;
    }
    return this.transport.request('POST', path, { jsonBody: body, allowRetries: false });
  }

  /**
   * Replace a resource's document and publish a new revision. This is a
   * full-document replace, not a partial merge: fields absent from `data` are
   * removed.
   *
   * Writes require an authenticated key with write access: an anonymous caller
   * gets 401, a key without the `update` grant gets a generic 403
   * (`access_denied`), and a collection whose connection does not allow writes
   * raises {@link CollectionNotWritableError}. Like {@link createResource}, it
   * is never retried automatically.
   */
  async updateResource<T = any>(
    folderPath: string,
    resourceKey: string,
    data: Record<string, any>,
    options?: { provenance?: WriteProvenance },
  ): Promise<T> {
    const path = this.buildPath(folderPath, `/${resourceKey}/`);
    const body: Record<string, any> = { data };
    if (options?.provenance !== undefined) {
      body.provenance = options.provenance;
    }
    return this.transport.request('PUT', path, { jsonBody: body, allowRetries: false });
  }

  /**
   * Get a grant for one upload to a files collection.
   *
   * The grant is a credential: pass it on, do not log it. For a strict collection
   * `folderPath` names the owner, e.g. `support/tickets/tk_1/attachments`. Needs a
   * key with create access to the collection.
   *
   * `options.sessionKey` is an optional idempotency key of 43 URL-safe characters:
   * a repeat with the same key, collection and owner reaches the same upload
   * session. A failed request is never retried automatically, so send one to
   * retry safely.
   */
  async createUploadSignature(
    folderPath: string,
    options?: { sessionKey?: string },
  ): Promise<UploadSignature> {
    const path = this.buildPath(folderPath, '/_upload-signature');
    const sessionKey = options?.sessionKey;
    return this.transport.request('POST', path, {
      jsonBody: sessionKey === undefined ? undefined : { session_key: sessionKey },
      allowRetries: false,
    });
  }

  /**
   * Read the status of an upload.
   *
   * A key reads the uploads that key started, and the path must name the same
   * collection and owner. Any other combination is `404 not_found`, which includes
   * a link made through the Management API: read that one with
   * `ManagementClient.getUploadLink`.
   *
   * `options.statusToken` is the end user's token from the grant, for a client that
   * holds no key (use `AnonymousAuth`). It answers the end user's view, which never
   * carries a record key. A request authenticated by a key ignores it.
   */
  async getUploadStatus(
    folderPath: string,
    uploadId: string,
    options?: { statusToken?: string },
  ): Promise<UploadStatus> {
    const path = this.buildPath(folderPath, `/_uploads/${encodeURIComponent(uploadId)}`);
    const statusToken = options?.statusToken;
    return this.transport.request('GET', path, {
      headers: statusToken === undefined ? undefined : { 'X-Upload-Status-Token': statusToken },
    });
  }

  /** Semantic search using auto-generated embeddings. */
  async vectorSearch<T = any>(folderPath: string, options: VectorSearchOptions): Promise<T> {
    const {
      query,
      fields,
      top_k = 10,
      similarity_threshold,
      limit,
      offset,
      queryParams,
      ...rest
    } = options;
    const extra = stripUndefined(rest);
    const vs: VectorSearch = { query, fields, top_k, similarity_threshold };
    const req: SearchRequest = {
      search_mode: SearchMode.VECTOR,
      vector_search: vs,
      limit,
      offset,
    };
    const body = mergeExtra(buildSearchBody(req), extra);
    return this.search(folderPath, body, { params: queryParams });
  }

  /** Search using custom pre-computed embeddings. */
  async vectorFieldSearch<T = any>(
    folderPath: string,
    options: VectorFieldSearchOptions,
  ): Promise<T> {
    const {
      field,
      query_vector,
      top_k = 10,
      similarity_threshold,
      limit,
      offset,
      queryParams,
      ...rest
    } = options;
    const extra = stripUndefined(rest);
    const vfs: VectorFieldSearch = { field, query_vector, top_k, similarity_threshold };
    const req: SearchRequest = {
      search_mode: SearchMode.VECTOR,
      vector_field_search: vfs,
      limit,
      offset,
    };
    const body = mergeExtra(buildSearchBody(req), extra);
    return this.search(folderPath, body, { params: queryParams });
  }

  /** Blended text + vector search with configurable weights. */
  async hybridSearch<T = any>(folderPath: string, options: HybridSearchOptions): Promise<T> {
    const {
      query,
      find_text,
      fields,
      top_k = 10,
      similarity_threshold,
      vector_weight = 0.6,
      text_weight = 0.4,
      rerank_results = true,
      limit,
      offset,
      queryParams,
      ...rest
    } = options;
    const extra = stripUndefined(rest);
    const vs: VectorSearch = { query, fields, top_k, similarity_threshold };
    const hybrid: HybridConfig = { vector_weight, text_weight, rerank_results };
    const req: SearchRequest = {
      search_mode: SearchMode.HYBRID,
      find_text,
      vector_search: vs,
      hybrid_config: hybrid,
      limit,
      offset,
    };
    const body = mergeExtra(buildSearchBody(req), extra);
    return this.search(folderPath, body, { params: queryParams });
  }

  /** Text search with results boosted by vector similarity. */
  async boostedSearch<T = any>(folderPath: string, options: BoostedSearchOptions): Promise<T> {
    const {
      find_text,
      query,
      field,
      query_vector,
      top_k = 10,
      similarity_threshold,
      boost_factor = 1.5,
      boost_similarity_threshold,
      max_boost_results = 20,
      limit,
      offset,
      queryParams,
      ...rest
    } = options;
    const extra = stripUndefined(rest);

    const hasAuto = query != null;
    const hasCustom = field != null || query_vector != null;

    if (hasAuto && hasCustom) {
      throw new Error(
        "Provide either 'query' for auto-generated embeddings " +
          "or 'field' + 'query_vector' for custom embeddings, not both",
      );
    }

    let vs: VectorSearch | undefined;
    let vfs: VectorFieldSearch | undefined;

    if (hasAuto) {
      vs = { query: query!, top_k, similarity_threshold };
    } else if (field != null && query_vector != null) {
      vfs = { field, query_vector, top_k, similarity_threshold };
    } else {
      throw new Error(
        "Provide either 'query' for auto-generated embeddings " +
          "or 'field' + 'query_vector' for custom embeddings",
      );
    }

    const boostConfig: VectorBoostConfig = {
      boost_factor,
      similarity_threshold: boost_similarity_threshold,
      max_boost_results,
    };

    const req: SearchRequest = {
      search_mode: SearchMode.VECTOR_BOOSTED,
      find_text,
      vector_search: vs,
      vector_field_search: vfs,
      vector_boost_config: boostConfig,
      limit,
      offset,
    };
    const body = mergeExtra(buildSearchBody(req), extra);
    return this.search(folderPath, body, { params: queryParams });
  }

  async getRouter<T = any>(): Promise<T> {
    const path = `/${this.apiPrefix}/_router`;
    return this.transport.request('GET', path);
  }

  async getSchema<T = any>(folderPath: string): Promise<T> {
    const path = this.buildPath(folderPath, '/_schema');
    return this.transport.request('GET', path);
  }

  close(): void {
    this.transport.close();
  }
}
