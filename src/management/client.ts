import { SecureKeyAuth } from '../auth/secure.js';
import type { AuthStrategy } from '../auth/types.js';
import type { RetryConfig } from '../config.js';
import { createConfig } from '../config.js';
import { HttpTransport } from '../http.js';
import { warnDeprecatedMethod } from '../_deprecation.js';
import type {
  GuardrailsBatchResult,
  GuardrailsCatalog,
  GuardrailsPolicy,
  GuardrailsPolicyBody,
  GuardrailsReviewQueue,
  GuardrailsUsage,
  HeldRevisionDecision,
  HeldRevisionList,
  HeldRevisionRef,
  HeldRevisionStatus,
  MarkReviewedResult,
  RevisionGuardrails,
  TenantLimitValues,
  TenantLimits,
  TenantSigningKey,
  TenantSigningKeyCreateRequest,
  TenantSigningKeyCreated,
  TenantSigningKeyList,
  TenantSigningKeyUpdateRequest,
  TenantTokenRevocation,
  APICollectionList,
  APICollectionSummary,
  APIFolderList,
  APIFolderSummary,
  APIInfo,
  APIList,
  APIRef,
  BatchItemError,
  BatchUpsertItem,
  BatchUpsertResult,
  CollectionList,
  CollectionRef,
  CollectionSummary,
  ComponentList,
  ComponentRef,
  ComponentSummary,
  EnvironmentList,
  EnvironmentRef,
  EnvironmentSummary,
  FieldList,
  FieldSummary,
  FileDownload,
  FilePageDetail,
  FileRecordView,
  FileReviewQueue,
  FilesPolicy,
  FilesPolicyBody,
  FileTombstoneList,
  FluxAPIKeyList,
  FluxAPIKeyRef,
  FluxAPIKeyBearerToken,
  FluxAPIKeySummary,
  FluxRoleList,
  FluxRoleRef,
  FluxRoleSummary,
  FolderList,
  FolderRef,
  FolderSummary,
  LocaleList,
  LocaleSummary,
  ManagementAPIKeyList,
  ManagementAPIKeyRef,
  ManagementAPIKeySummary,
  ManagementRoleList,
  ManagementRoleRef,
  ManagementRoleSummary,
  MyPermissions,
  OrgRef,
  OrganizationList,
  OrganizationPlanStatus,
  OrganizationSummary,
  OrganizationUsage,
  ProjectList,
  ProjectRef,
  ProjectSummary,
  RegionInfo,
  ResourceList,
  ResourceRef,
  ResourceSummary,
  RevisionList,
  RevisionRef,
  RevisionSummary,
  RolePermission,
  RolePermissionObject,
  SchemaVersionList,
  SchemaVersionRef,
  SchemaVersionSummary,
  SyncComponentResponse,
  UploadLink,
  UploadLinkCreated,
  UploadLinkCreateRequest,
  UploadLinkList,
  WebhookAttemptList,
  WebhookEndpoint,
  WebhookEndpointCreateRequest,
  WebhookEndpointCreated,
  WebhookEndpointDeliveryList,
  WebhookEndpointList,
  WebhookEndpointUpdateRequest,
  WebhookEventDetail,
  WebhookEventList,
  WebhookEventListParams,
  WebhookEventTypeList,
  WebhookRecovery,
  WebhookRedeliveryResult,
  WebhookSecret,
  WebhookSecretRotation,
  WebhookTestEvent,
} from './models.js';
import { GUARDRAILS_POLICY_FIELDS, resolveKey } from './models.js';
import { managementPaths } from './paths.js';
import type { ManagementPaths } from './paths.js';

export interface ManagementClientOptions {
  baseUrl?: string;
  environmentKey: string;
  auth: AuthStrategy;
  timeout?: number;
  retryConfig?: RetryConfig;
  defaultHeaders?: Record<string, string>;
}

export interface ApiFolderRouteDescriptionOptions {
  descriptionGetOne?: string;
  descriptionGetMany?: string;
  descriptionSearch?: string;
  descriptionSchema?: string;
}

export interface ApiFolderOptions extends ApiFolderRouteDescriptionOptions {
  allowedMethods?: string[];
  /**
   * Ancestor levels (0 = fully flat) to expose as cross-parent read
   * addresses. Wire field `unscoped_levels`. Must be sent together with
   * `unscopedAncestors` — the server rejects a level with no corresponding
   * ancestor; not enforced client-side.
   */
  unscopedLevels?: number[];
  /**
   * Ancestor UUIDs (not collection keys) to leave unscoped at the
   * corresponding `unscopedLevels`. Wire field `unscoped_ancestors`.
   */
  unscopedAncestors?: string[];
}

/**
 * Make the signing secret of a response non-enumerable: `console.log`,
 * `JSON.stringify`, `util.inspect` and a spread leave it out, and a direct read,
 * `response.secret`, still returns it.
 */
function hideSecret<T extends { secret?: string | null }>(response: T): T {
  if (response && typeof response === 'object' && 'secret' in response) {
    Object.defineProperty(response, 'secret', {
      value: response.secret,
      enumerable: false,
      writable: false,
      configurable: true,
    });
  }
  return response;
}

// ---------------------------------------------------------------------------
// Tenant signing keys and guardrails: request bodies
// ---------------------------------------------------------------------------

function isInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/** Per-key or environment limits, each an integer or `null`. */
function limitValues(limits: Record<string, unknown>, name: string): Record<string, unknown> {
  for (const [key, value] of Object.entries(limits)) {
    if (value !== null && value !== undefined && !isInteger(value)) {
      throw new Error(`${name}.${key} must be an integer or null`);
    }
  }
  return limits;
}

// An ISO 8601 timestamp with a UTC offset (`Z` or `+hh:mm`), extended or basic form.
// An ISO 8601 calendar date and time with a UTC offset, extended or basic form.
const TIMESTAMP_WITH_OFFSET =
  /^(\d{4})(-?)(\d{2})\2(\d{2})[Tt ](\d{2})(?:(:?)(\d{2})(?:\6(\d{2})(?:[.,](\d+))?)?)?(?:[Zz]|[+-](\d{2})(?::?(\d{2}))?)$/;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * An ISO 8601 date and time with a UTC offset that core's parser reads: a calendar
 * date (`YYYY-MM-DD` or `YYYYMMDD`), `T`, `t` or a space, a time, and `Z`,
 * `+HH[[:]MM]` or `-HH[[:]MM]`. The date, the time and the offset must exist: no
 * month 13, no 30 February, no hour 25, no offset +24:00. `24:00` is accepted as
 * the end of the day, as core accepts it.
 */
function isTimestampWithOffset(value: string): boolean {
  const match = TIMESTAMP_WITH_OFFSET.exec(value);
  if (match === null) return false;
  const n = (i: number) => Number(match[i] ?? 0);
  const [year, month, day, hour, minute, second] = [1, 3, 4, 5, 7, 8].map(n);
  const fraction = match[9] ?? '';
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (year < 1 || month < 1 || month > 12) return false;
  const days = month === 2 && leap ? 29 : DAYS_IN_MONTH[month - 1];
  if (day < 1 || day > days) return false;
  if (hour === 24) {
    // midnight at the end of the day, which does not exist after 9999-12-31
    const lastDay = year === 9999 && month === 12 && day === 31;
    if (minute || second || /[1-9]/.test(fraction) || lastDay) return false;
  } else if (hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  if (match[10] !== undefined && (n(10) > 23 || n(11) > 59)) return false;
  return true;
}

/** A cutoff time: a `Date`, an ISO 8601 string with a UTC offset, or `'now'` where allowed. */
function cutoff(value: Date | string, name: string, allowNow: boolean): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error(`${name} is an invalid Date`);
    }
    return value.toISOString();
  }
  if (typeof value !== 'string') {
    throw new TypeError(`${name} must be a Date or a string`);
  }
  if (allowNow && value === 'now') {
    return value;
  }
  if (!isTimestampWithOffset(value)) {
    const expected = allowNow ? '"now" or ' : '';
    throw new Error(`${name} must be ${expected}an ISO 8601 timestamp with a UTC offset`);
  }
  return value;
}

function signingKeyBody(request: TenantSigningKeyCreateRequest): Record<string, unknown> {
  const hasPublic = request.public_key !== undefined;
  const generate = request.generate === true;
  if (hasPublic === generate) {
    throw new Error('Pass exactly one of public_key and generate: true');
  }
  const body: Record<string, unknown> = {
    parent_key: resolveKey(request.parent_key),
    anchor_collections: request.anchor_collections.map((c) => resolveKey(c)),
    apis: request.apis,
  };
  if (hasPublic) {
    body.public_key = request.public_key;
  } else {
    body.generate = true;
  }
  if (request.collections !== undefined) {
    body.collections = request.collections.map((c) => resolveKey(c));
  }
  if (request.shared_read !== undefined) {
    body.shared_read = request.shared_read.map((c) => resolveKey(c));
  }
  for (const name of ['max_ttl_seconds', 'max_anchors'] as const) {
    if (request[name] !== undefined) {
      if (!isInteger(request[name])) {
        throw new Error(`${name} must be an integer`);
      }
      body[name] = request[name];
    }
  }
  if (request.limits !== undefined) {
    body.limits = limitValues(request.limits, 'limits');
  }
  if (request.description !== undefined) {
    body.description = request.description;
  }
  return body;
}

function signingKeyPatchBody(changes: TenantSigningKeyUpdateRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (changes.description !== undefined) {
    body.description = changes.description;
  }
  if (changes.limits !== undefined) {
    body.limits = changes.limits === null ? null : limitValues(changes.limits, 'limits');
  }
  if (changes.not_before !== undefined) {
    body.not_before = cutoff(changes.not_before, 'not_before', true);
  }
  if (Object.keys(body).length === 0) {
    throw new Error('Pass at least one of description, limits and not_before');
  }
  return body;
}

function revocationBody(entry: {
  jti?: string;
  sub?: string;
  before?: Date | string;
}): Record<string, unknown> {
  if ((entry.jti === undefined) === (entry.sub === undefined)) {
    throw new Error('Pass exactly one of jti and sub');
  }
  if (entry.jti !== undefined) {
    if (entry.before !== undefined) {
      throw new Error('before applies to a sub revocation only');
    }
    return { jti: entry.jti };
  }
  const body: Record<string, unknown> = { sub: entry.sub };
  if (entry.before !== undefined) {
    if (typeof entry.before === 'string' && entry.before.trim().toLowerCase() === 'now') {
      throw new Error('before must be a time; leave it out for 60 seconds from now');
    }
    body.before = cutoff(entry.before, 'before', false);
  }
  return body;
}

const POLICY_FIELDS = new Set<string>(GUARDRAILS_POLICY_FIELDS);

function guardrailsPolicyBody(payload: GuardrailsPolicyBody): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('payload must be an object');
  }
  const unknown = Object.keys(payload).filter((name) => !POLICY_FIELDS.has(name));
  if (unknown.length > 0) {
    throw new Error(`Unknown guardrails policy field(s): ${unknown.sort().join(', ')}`);
  }
  const body: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(payload)) {
    if (value !== undefined) {
      body[name] = value;
    }
  }
  return body;
}

function heldItems(
  items: readonly HeldRevisionRef[],
): Array<{ resource_key: string; revision_key: string }> {
  const seen = new Set<string>();
  const result = items.map((item) => {
    const pair = Array.isArray(item)
      ? { resource_key: resolveKey(item[0]), revision_key: resolveKey(item[1]) }
      : {
          resource_key: (item as { resource_key: string }).resource_key,
          revision_key: (item as { revision_key: string }).revision_key,
        };
    const id = `${pair.resource_key}\u0000${pair.revision_key}`;
    if (seen.has(id)) {
      throw new Error('Each held revision may appear once');
    }
    seen.add(id);
    return pair;
  });
  if (result.length < 1 || result.length > 50) {
    throw new Error('Pass 1 to 50 held revisions');
  }
  return result;
}

/** Make `private_key` non-enumerable, like a webhook secret. */
function hidePrivateKey<T extends { private_key?: string | null }>(response: T): T {
  if (response && typeof response === 'object' && 'private_key' in response) {
    Object.defineProperty(response, 'private_key', {
      value: response.private_key,
      enumerable: false,
      writable: false,
      configurable: true,
    });
  }
  return response;
}

/** The body of an endpoint create or update, with collection keys resolved. */
function webhookEndpointBody(
  request: WebhookEndpointCreateRequest | WebhookEndpointUpdateRequest,
): Record<string, unknown> {
  const { collection_keys, ...rest } = request;
  return collection_keys === undefined
    ? rest
    : { ...rest, collection_keys: collection_keys.map((key) => resolveKey(key)) };
}

/**
 * Client for the FoxNose Management API.
 *
 * All methods are async and return parsed response objects.
 */
export class ManagementClient {
  readonly environmentKey: string;
  private readonly transport: HttpTransport;
  private readonly paths: ManagementPaths;

  constructor(options: ManagementClientOptions) {
    if (!options.environmentKey) {
      throw new Error('environmentKey must be provided');
    }
    this.environmentKey = options.environmentKey;
    const config = createConfig({
      baseUrl: options.baseUrl ?? 'https://api.foxnose.net',
      timeout: options.timeout,
      defaultHeaders: options.defaultHeaders,
    });
    this.transport = new HttpTransport({
      config,
      auth:
        options.auth instanceof SecureKeyAuth
          ? options.auth.withDefaultVersion('v2')
          : options.auth,
      retryConfig: options.retryConfig,
    });
    this.paths = managementPaths(options.environmentKey);
  }

  /**
   * Low-level escape hatch for calling arbitrary endpoints.
   */
  async request(
    method: string,
    path: string,
    options?: {
      params?: Record<string, any>;
      jsonBody?: any;
      headers?: Record<string, string>;
      parseJson?: boolean;
    },
  ): Promise<any> {
    return this.transport.request(method, path, options);
  }

  close(): void {
    this.transport.close();
  }

  private normalizeListPayload<T>(payload: unknown): T[] {
    if (Array.isArray(payload)) {
      return payload as T[];
    }
    if (payload && typeof payload === 'object') {
      const results = (payload as { results?: unknown }).results;
      if (Array.isArray(results)) {
        return results as T[];
      }
      return [payload as T];
    }
    return [];
  }

  private normalizePermissionObjectPayload(
    payload: unknown,
    requestPayload: Record<string, any>,
  ): RolePermissionObject {
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const data = { ...(payload as Record<string, any>) };
      if (!('object_key' in data) && 'object' in data) {
        data.object_key = data.object;
        delete data.object;
      }
      return data as RolePermissionObject;
    }

    return {
      content_type: requestPayload.content_type,
      object_key: requestPayload.object_key ?? requestPayload.object,
    };
  }

  private normalizePermissionObjectListPayload(payload: unknown): RolePermissionObject[] {
    return this.normalizeListPayload<Record<string, any>>(payload).map((item) =>
      this.normalizePermissionObjectPayload(item, item),
    );
  }

  // ------------------------------------------------------------------ //
  // Organization operations
  // ------------------------------------------------------------------ //

  async listOrganizations(): Promise<OrganizationList> {
    const payload = (await this.request('GET', '/organizations/')) ?? [];
    return Array.isArray(payload) ? payload : [payload];
  }

  async getOrganization(orgKey: OrgRef): Promise<OrganizationSummary> {
    const key = resolveKey(orgKey);
    return this.request('GET', `${this.paths.orgRoot(key)}/`);
  }

  async updateOrganization(
    orgKey: OrgRef,
    payload: Record<string, any>,
  ): Promise<OrganizationSummary> {
    const key = resolveKey(orgKey);
    return this.request('PUT', `${this.paths.orgRoot(key)}/`, { jsonBody: payload });
  }

  /**
   * Write the given fields of an organization and leave the rest alone. The
   * response is the whole organization as stored.
   */
  async patchOrganization(
    orgKey: OrgRef,
    payload: Record<string, any>,
  ): Promise<OrganizationSummary> {
    const key = resolveKey(orgKey);
    return this.request('PATCH', `${this.paths.orgRoot(key)}/`, { jsonBody: payload });
  }

  async listRegions(): Promise<RegionInfo[]> {
    const payload = (await this.request('GET', '/regions/')) ?? [];
    return Array.isArray(payload) ? payload : [payload];
  }

  async getAvailablePlans(): Promise<OrganizationPlanStatus> {
    return this.request('GET', '/plans/');
  }

  async getOrganizationPlan(orgKey: OrgRef): Promise<OrganizationPlanStatus> {
    const key = resolveKey(orgKey);
    return this.request('GET', `${this.paths.orgRoot(key)}/plan/`);
  }

  async setOrganizationPlan(orgKey: OrgRef, planCode: string): Promise<OrganizationPlanStatus> {
    const key = resolveKey(orgKey);
    return this.request('POST', `${this.paths.orgRoot(key)}/plan/${planCode}/`);
  }

  async getOrganizationUsage(orgKey: OrgRef): Promise<OrganizationUsage> {
    const key = resolveKey(orgKey);
    return this.request('GET', `${this.paths.orgRoot(key)}/usage/`);
  }

  // ------------------------------------------------------------------ //
  // Management API key operations
  // ------------------------------------------------------------------ //

  async listManagementApiKeys(params?: Record<string, any>): Promise<ManagementAPIKeyList> {
    return this.request('GET', `${this.paths.managementApiKeysRoot()}/`, { params });
  }

  async createManagementApiKey(payload: Record<string, any>): Promise<ManagementAPIKeySummary> {
    return this.request('POST', `${this.paths.managementApiKeysRoot()}/`, {
      jsonBody: payload,
    });
  }

  async getManagementApiKey(key: ManagementAPIKeyRef): Promise<ManagementAPIKeySummary> {
    const k = resolveKey(key);
    return this.request('GET', `${this.paths.managementApiKeyRoot(k)}/`);
  }

  async updateManagementApiKey(
    key: ManagementAPIKeyRef,
    payload: Record<string, any>,
  ): Promise<ManagementAPIKeySummary> {
    const k = resolveKey(key);
    return this.request('PUT', `${this.paths.managementApiKeyRoot(k)}/`, {
      jsonBody: payload,
    });
  }

  async deleteManagementApiKey(key: ManagementAPIKeyRef): Promise<void> {
    const k = resolveKey(key);
    await this.request('DELETE', `${this.paths.managementApiKeyRoot(k)}/`, {
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // Flux API key operations
  // ------------------------------------------------------------------ //

  async listFluxApiKeys(params?: Record<string, any>): Promise<FluxAPIKeyList> {
    return this.request('GET', `${this.paths.fluxApiKeysRoot()}/`, { params });
  }

  async createFluxApiKey(payload: Record<string, any>): Promise<FluxAPIKeySummary> {
    return this.request('POST', `${this.paths.fluxApiKeysRoot()}/`, { jsonBody: payload });
  }

  async getFluxApiKey(key: FluxAPIKeyRef): Promise<FluxAPIKeySummary> {
    const k = resolveKey(key);
    return this.request('GET', `${this.paths.fluxApiKeyRoot(k)}/`);
  }

  async updateFluxApiKey(
    key: FluxAPIKeyRef,
    payload: Record<string, any>,
  ): Promise<FluxAPIKeySummary> {
    const k = resolveKey(key);
    return this.request('PUT', `${this.paths.fluxApiKeyRoot(k)}/`, { jsonBody: payload });
  }

  async deleteFluxApiKey(key: FluxAPIKeyRef): Promise<void> {
    const k = resolveKey(key);
    await this.request('DELETE', `${this.paths.fluxApiKeyRoot(k)}/`, { parseJson: false });
  }

  /**
   * Issue a bearer token for a Flux API key, or replace the existing one.
   *
   * A bearer token exists for clients that accept a single token value and send
   * it as `Authorization: Bearer <token>` with no way to choose the scheme —
   * hosted MCP connectors, notably the Claude API's `mcp_servers`. Those clients
   * cannot send `Simple` or `Secure` at all.
   *
   * THE PLAINTEXT IS RETURNED ONLY HERE, AND ONLY ONCE. The service stores a
   * hash, exactly as it does for `secret_key`, so a lost token is re-issued
   * rather than recovered. Subsequent key reads expose only
   * `bearer_token_prefix`.
   *
   * The key itself is untouched: `public_key`, `secret_key`, `role` and grants
   * all survive, so `Simple` and `Secure` integrations keep working across a
   * re-issue. That is what makes this the way to cut off a connector without
   * recreating a key and reconfiguring everything that uses it.
   *
   * There is at most one token per key; calling this again replaces it.
   */
  async issueFluxApiKeyBearerToken(key: FluxAPIKeyRef): Promise<FluxAPIKeyBearerToken> {
    const k = resolveKey(key);
    return this.request('POST', `${this.paths.fluxApiKeyBearerTokenRoot(k)}/`);
  }

  /**
   * Revoke a Flux API key's bearer token. The key and its role keep working.
   *
   * Idempotent: succeeds whether or not a token was issued.
   */
  async revokeFluxApiKeyBearerToken(key: FluxAPIKeyRef): Promise<void> {
    const k = resolveKey(key);
    await this.request('DELETE', `${this.paths.fluxApiKeyBearerTokenRoot(k)}/`, {
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // API management operations
  // ------------------------------------------------------------------ //

  async listApis(params?: Record<string, any>): Promise<APIList> {
    return this.request('GET', `${this.paths.apisRoot()}/`, { params });
  }

  async createApi(payload: Record<string, any>): Promise<APIInfo> {
    return this.request('POST', `${this.paths.apisRoot()}/`, { jsonBody: payload });
  }

  async getApi(apiKey: APIRef): Promise<APIInfo> {
    const key = resolveKey(apiKey);
    return this.request('GET', `${this.paths.apiRoot(key)}/`);
  }

  async updateApi(apiKey: APIRef, payload: Record<string, any>): Promise<APIInfo> {
    const key = resolveKey(apiKey);
    return this.request('PUT', `${this.paths.apiRoot(key)}/`, { jsonBody: payload });
  }

  async deleteApi(apiKey: APIRef): Promise<void> {
    const key = resolveKey(apiKey);
    await this.request('DELETE', `${this.paths.apiRoot(key)}/`, { parseJson: false });
  }

  /**
   * Build the request body shared by all four API-collection-association
   * writers: {@link addApiCollection}, {@link updateApiCollection}, and
   * their deprecated `*ApiFolder*` twins. All four accept {@link
   * ApiFolderOptions}, so this is the one place that maps its camelCase
   * fields to wire snake_case — adding a field here, rather than to each
   * method separately, is what keeps the deprecated twins from silently
   * swallowing a field the type says they accept.
   */
  private buildApiFolderPayload(options?: ApiFolderOptions): Record<string, any> {
    const body: Record<string, any> = {};
    if (options?.allowedMethods !== undefined) {
      body.allowed_methods = options.allowedMethods;
    }
    if (options?.descriptionGetOne !== undefined) {
      body.description_get_one = options.descriptionGetOne;
    }
    if (options?.descriptionGetMany !== undefined) {
      body.description_get_many = options.descriptionGetMany;
    }
    if (options?.descriptionSearch !== undefined) {
      body.description_search = options.descriptionSearch;
    }
    if (options?.descriptionSchema !== undefined) {
      body.description_schema = options.descriptionSchema;
    }
    if (options?.unscopedLevels !== undefined) {
      body.unscoped_levels = options.unscopedLevels;
    }
    if (options?.unscopedAncestors !== undefined) {
      body.unscoped_ancestors = options.unscopedAncestors;
    }
    return body;
  }

  // ------------------------------------------------------------------ //
  // API ↔ Collection association (canonical)
  // ------------------------------------------------------------------ //

  async listApiCollections(
    apiKey: APIRef,
    params?: Record<string, any>,
  ): Promise<APICollectionList> {
    const key = resolveKey(apiKey);
    return this.request('GET', `${this.paths.apiCollectionsRoot(key)}/`, { params });
  }

  async addApiCollection(
    apiKey: APIRef,
    collectionKey: CollectionRef,
    options?: ApiFolderOptions,
  ): Promise<APICollectionSummary> {
    const aKey = resolveKey(apiKey);
    const cKey = resolveKey(collectionKey);
    // Wire field name `folder` is preserved for backwards compat.
    const body: Record<string, any> = { folder: cKey, ...this.buildApiFolderPayload(options) };
    return this.request('POST', `${this.paths.apiCollectionsRoot(aKey)}/`, {
      jsonBody: body,
    });
  }

  async getApiCollection(
    apiKey: APIRef,
    collectionKey: CollectionRef,
  ): Promise<APICollectionSummary> {
    const aKey = resolveKey(apiKey);
    const cKey = resolveKey(collectionKey);
    return this.request('GET', `${this.paths.apiCollectionsRoot(aKey)}/${cKey}/`);
  }

  async updateApiCollection(
    apiKey: APIRef,
    collectionKey: CollectionRef,
    options?: ApiFolderOptions,
  ): Promise<APICollectionSummary> {
    const aKey = resolveKey(apiKey);
    const cKey = resolveKey(collectionKey);
    const body = this.buildApiFolderPayload(options);
    return this.request('PUT', `${this.paths.apiCollectionsRoot(aKey)}/${cKey}/`, {
      jsonBody: body,
    });
  }

  async removeApiCollection(apiKey: APIRef, collectionKey: CollectionRef): Promise<void> {
    const aKey = resolveKey(apiKey);
    const cKey = resolveKey(collectionKey);
    await this.request('DELETE', `${this.paths.apiCollectionsRoot(aKey)}/${cKey}/`, {
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // API ↔ Folder association (deprecated; hits legacy /folders/ URL)
  // ------------------------------------------------------------------ //

  /** @deprecated Use {@link listApiCollections} instead. */
  async listApiFolders(apiKey: APIRef, params?: Record<string, any>): Promise<APIFolderList> {
    warnDeprecatedMethod('listApiFolders', 'listApiCollections');
    const key = resolveKey(apiKey);
    return this.request('GET', `${this.paths.apiFoldersRoot(key)}/`, { params });
  }

  /** @deprecated Use {@link addApiCollection} instead. */
  async addApiFolder(
    apiKey: APIRef,
    folderKey: FolderRef,
    options?: ApiFolderOptions,
  ): Promise<APIFolderSummary> {
    warnDeprecatedMethod('addApiFolder', 'addApiCollection');
    const aKey = resolveKey(apiKey);
    const fKey = resolveKey(folderKey);
    const body: Record<string, any> = { folder: fKey, ...this.buildApiFolderPayload(options) };
    return this.request('POST', `${this.paths.apiFoldersRoot(aKey)}/`, { jsonBody: body });
  }

  /** @deprecated Use {@link getApiCollection} instead. */
  async getApiFolder(apiKey: APIRef, folderKey: FolderRef): Promise<APIFolderSummary> {
    warnDeprecatedMethod('getApiFolder', 'getApiCollection');
    const aKey = resolveKey(apiKey);
    const fKey = resolveKey(folderKey);
    return this.request('GET', `${this.paths.apiFoldersRoot(aKey)}/${fKey}/`);
  }

  /** @deprecated Use {@link updateApiCollection} instead. */
  async updateApiFolder(
    apiKey: APIRef,
    folderKey: FolderRef,
    options?: ApiFolderOptions,
  ): Promise<APIFolderSummary> {
    warnDeprecatedMethod('updateApiFolder', 'updateApiCollection');
    const aKey = resolveKey(apiKey);
    const fKey = resolveKey(folderKey);
    const body = this.buildApiFolderPayload(options);
    return this.request('PUT', `${this.paths.apiFoldersRoot(aKey)}/${fKey}/`, {
      jsonBody: body,
    });
  }

  /** @deprecated Use {@link removeApiCollection} instead. */
  async removeApiFolder(apiKey: APIRef, folderKey: FolderRef): Promise<void> {
    warnDeprecatedMethod('removeApiFolder', 'removeApiCollection');
    const aKey = resolveKey(apiKey);
    const fKey = resolveKey(folderKey);
    await this.request('DELETE', `${this.paths.apiFoldersRoot(aKey)}/${fKey}/`, {
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // Management role operations
  // ------------------------------------------------------------------ //

  async listManagementRoles(params?: Record<string, any>): Promise<ManagementRoleList> {
    return this.request('GET', `${this.paths.managementRolesRoot()}/`, { params });
  }

  async createManagementRole(payload: Record<string, any>): Promise<ManagementRoleSummary> {
    return this.request('POST', `${this.paths.managementRolesRoot()}/`, {
      jsonBody: payload,
    });
  }

  async getManagementRole(roleKey: ManagementRoleRef): Promise<ManagementRoleSummary> {
    const key = resolveKey(roleKey);
    return this.request('GET', `${this.paths.managementRoleRoot(key)}/`);
  }

  async updateManagementRole(
    roleKey: ManagementRoleRef,
    payload: Record<string, any>,
  ): Promise<ManagementRoleSummary> {
    const key = resolveKey(roleKey);
    return this.request('PUT', `${this.paths.managementRoleRoot(key)}/`, {
      jsonBody: payload,
    });
  }

  async deleteManagementRole(roleKey: ManagementRoleRef): Promise<void> {
    const key = resolveKey(roleKey);
    await this.request('DELETE', `${this.paths.managementRoleRoot(key)}/`, {
      parseJson: false,
    });
  }

  // Management role permissions

  async listManagementRolePermissions(roleKey: ManagementRoleRef): Promise<RolePermission[]> {
    const key = resolveKey(roleKey);
    const payload = (await this.request('GET', `${this.paths.rolePermissionsRoot(key)}/`)) ?? [];
    return Array.isArray(payload) ? payload : [payload];
  }

  async upsertManagementRolePermission(
    roleKey: ManagementRoleRef,
    payload: Record<string, any>,
  ): Promise<RolePermission> {
    const key = resolveKey(roleKey);
    return this.request('POST', `${this.paths.rolePermissionsRoot(key)}/`, {
      jsonBody: payload,
    });
  }

  async deleteManagementRolePermission(
    roleKey: ManagementRoleRef,
    contentType: string,
  ): Promise<void> {
    const key = resolveKey(roleKey);
    await this.request('DELETE', `${this.paths.rolePermissionsRoot(key)}/`, {
      params: { content_type: contentType },
      parseJson: false,
    });
  }

  async replaceManagementRolePermissions(
    roleKey: ManagementRoleRef,
    permissions: Array<Record<string, any>>,
  ): Promise<RolePermission[]> {
    const key = resolveKey(roleKey);
    const payload = await this.request('POST', `${this.paths.rolePermissionsBatch(key)}/`, {
      jsonBody: permissions,
    });
    return Array.isArray(payload) ? payload : [];
  }

  // Management permission objects

  async listManagementPermissionObjects(
    roleKey: ManagementRoleRef,
    contentType: string,
  ): Promise<RolePermissionObject[]> {
    const key = resolveKey(roleKey);
    const payload = await this.request('GET', `${this.paths.rolePermissionObjectsRoot(key)}/`, {
      params: { content_type: contentType },
    });
    return this.normalizePermissionObjectListPayload(payload);
  }

  async addManagementPermissionObject(
    roleKey: ManagementRoleRef,
    payload: Record<string, any>,
  ): Promise<RolePermissionObject> {
    const key = resolveKey(roleKey);
    const data = await this.request('POST', `${this.paths.rolePermissionObjectsRoot(key)}/`, {
      jsonBody: payload,
    });
    return this.normalizePermissionObjectPayload(data, payload);
  }

  async deleteManagementPermissionObject(
    roleKey: ManagementRoleRef,
    payload: Record<string, any>,
  ): Promise<void> {
    const key = resolveKey(roleKey);
    await this.request('DELETE', `${this.paths.rolePermissionObjectsRoot(key)}/`, {
      jsonBody: payload,
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // Flux role operations
  // ------------------------------------------------------------------ //

  async listFluxRoles(params?: Record<string, any>): Promise<FluxRoleList> {
    return this.request('GET', `${this.paths.fluxRolesRoot()}/`, { params });
  }

  async createFluxRole(payload: Record<string, any>): Promise<FluxRoleSummary> {
    return this.request('POST', `${this.paths.fluxRolesRoot()}/`, { jsonBody: payload });
  }

  async getFluxRole(roleKey: FluxRoleRef): Promise<FluxRoleSummary> {
    const key = resolveKey(roleKey);
    return this.request('GET', `${this.paths.fluxRoleRoot(key)}/`);
  }

  async updateFluxRole(
    roleKey: FluxRoleRef,
    payload: Record<string, any>,
  ): Promise<FluxRoleSummary> {
    const key = resolveKey(roleKey);
    return this.request('PUT', `${this.paths.fluxRoleRoot(key)}/`, { jsonBody: payload });
  }

  async deleteFluxRole(roleKey: FluxRoleRef): Promise<void> {
    const key = resolveKey(roleKey);
    await this.request('DELETE', `${this.paths.fluxRoleRoot(key)}/`, { parseJson: false });
  }

  // Flux role permissions

  async listFluxRolePermissions(roleKey: FluxRoleRef): Promise<RolePermission[]> {
    const key = resolveKey(roleKey);
    const payload =
      (await this.request('GET', `${this.paths.fluxRolePermissionsRoot(key)}/`)) ?? [];
    return Array.isArray(payload) ? payload : [payload];
  }

  async upsertFluxRolePermission(
    roleKey: FluxRoleRef,
    payload: Record<string, any>,
  ): Promise<RolePermission> {
    const key = resolveKey(roleKey);
    return this.request('POST', `${this.paths.fluxRolePermissionsRoot(key)}/`, {
      jsonBody: payload,
    });
  }

  async deleteFluxRolePermission(roleKey: FluxRoleRef, contentType: string): Promise<void> {
    const key = resolveKey(roleKey);
    await this.request('DELETE', `${this.paths.fluxRolePermissionsRoot(key)}/`, {
      params: { content_type: contentType },
      parseJson: false,
    });
  }

  async replaceFluxRolePermissions(
    roleKey: FluxRoleRef,
    permissions: Array<Record<string, any>>,
  ): Promise<RolePermission[]> {
    const key = resolveKey(roleKey);
    const payload = await this.request('POST', `${this.paths.fluxRolePermissionsBatch(key)}/`, {
      jsonBody: permissions,
    });
    return Array.isArray(payload) ? payload : [];
  }

  // Flux permission objects

  async listFluxPermissionObjects(
    roleKey: FluxRoleRef,
    contentType: string,
  ): Promise<RolePermissionObject[]> {
    const key = resolveKey(roleKey);
    const payload = await this.request('GET', `${this.paths.fluxRolePermissionObjectsRoot(key)}/`, {
      params: { content_type: contentType },
    });
    return this.normalizePermissionObjectListPayload(payload);
  }

  async addFluxPermissionObject(
    roleKey: FluxRoleRef,
    payload: Record<string, any>,
  ): Promise<RolePermissionObject> {
    const key = resolveKey(roleKey);
    const data = await this.request('POST', `${this.paths.fluxRolePermissionObjectsRoot(key)}/`, {
      jsonBody: payload,
    });
    return this.normalizePermissionObjectPayload(data, payload);
  }

  async deleteFluxPermissionObject(
    roleKey: FluxRoleRef,
    payload: Record<string, any>,
  ): Promise<void> {
    const key = resolveKey(roleKey);
    await this.request('DELETE', `${this.paths.fluxRolePermissionObjectsRoot(key)}/`, {
      jsonBody: payload,
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // Collection operations (canonical)
  // ------------------------------------------------------------------ //

  async listCollections(params?: Record<string, any>): Promise<CollectionList> {
    return this.request('GET', `${this.paths.collectionsTreeRoot()}/`, { params });
  }

  async getCollection(collectionKey: CollectionRef): Promise<CollectionSummary> {
    const key = resolveKey(collectionKey);
    return this.request('GET', `${this.paths.collectionsTreeItem()}/`, {
      params: { key },
    });
  }

  async getCollectionByPath(path: string): Promise<CollectionSummary> {
    return this.request('GET', `${this.paths.collectionsTreeItem()}/`, {
      params: { path },
    });
  }

  async listCollectionTree(options?: { key?: string; mode?: string }): Promise<CollectionList> {
    const params: Record<string, any> = {};
    if (options?.key) params.key = options.key;
    if (options?.mode) params.mode = options.mode;
    return this.request('GET', `${this.paths.collectionsTreeRoot()}/`, { params });
  }

  async createCollection(payload: Record<string, any>): Promise<CollectionSummary> {
    return this.request('POST', `${this.paths.collectionsTreeRoot()}/`, {
      jsonBody: payload,
    });
  }

  async updateCollection(
    collectionKey: CollectionRef,
    payload: Record<string, any>,
  ): Promise<CollectionSummary> {
    const key = resolveKey(collectionKey);
    return this.request('PUT', `${this.paths.collectionsTreeItem()}/`, {
      params: { key },
      jsonBody: payload,
    });
  }

  /**
   * Write the given fields of a collection and leave the rest alone.
   *
   * `updateCollection` replaces the whole record; this does not. An omitted
   * `parent` keeps the collection where it is, and `{ parent: null }` moves it
   * to the root. The response is the whole collection as stored.
   */
  async patchCollection(
    collectionKey: CollectionRef,
    payload: Record<string, any>,
  ): Promise<CollectionSummary> {
    const key = resolveKey(collectionKey);
    return this.request('PATCH', `${this.paths.collectionsTreeItem()}/`, {
      params: { key },
      jsonBody: payload,
    });
  }

  async deleteCollection(collectionKey: CollectionRef): Promise<void> {
    const key = resolveKey(collectionKey);
    await this.request('DELETE', `${this.paths.collectionsTreeItem()}/`, {
      params: { key },
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // Collection schema version operations (canonical)
  // ------------------------------------------------------------------ //

  async listCollectionVersions(
    collectionKey: CollectionRef,
    params?: Record<string, any>,
  ): Promise<SchemaVersionList> {
    const key = resolveKey(collectionKey);
    return this.request('GET', `${this.paths.collectionVersionsBase(key)}/`, {
      params,
    });
  }

  async createCollectionVersion(
    collectionKey: CollectionRef,
    payload: Record<string, any>,
    options?: { copyFrom?: SchemaVersionRef },
  ): Promise<SchemaVersionSummary> {
    const key = resolveKey(collectionKey);
    const params: Record<string, any> = {};
    if (options?.copyFrom) {
      params.copy_from = resolveKey(options.copyFrom);
    }
    return this.request('POST', `${this.paths.collectionVersionsBase(key)}/`, {
      jsonBody: payload,
      params: Object.keys(params).length > 0 ? params : undefined,
    });
  }

  async getCollectionVersion(
    collectionKey: CollectionRef,
    versionKey: SchemaVersionRef,
    options?: { includeSchema?: boolean },
  ): Promise<SchemaVersionSummary> {
    const cKey = resolveKey(collectionKey);
    const vKey = resolveKey(versionKey);
    const params: Record<string, any> = {};
    if (options?.includeSchema !== undefined) {
      params.include_schema = options.includeSchema;
    }
    return this.request('GET', `${this.paths.collectionVersionsBase(cKey)}/${vKey}/`, {
      params: Object.keys(params).length > 0 ? params : undefined,
    });
  }

  async updateCollectionVersion(
    collectionKey: CollectionRef,
    versionKey: SchemaVersionRef,
    payload: Record<string, any>,
  ): Promise<SchemaVersionSummary> {
    const cKey = resolveKey(collectionKey);
    const vKey = resolveKey(versionKey);
    return this.request('PUT', `${this.paths.collectionVersionsBase(cKey)}/${vKey}/`, {
      jsonBody: payload,
    });
  }

  async deleteCollectionVersion(
    collectionKey: CollectionRef,
    versionKey: SchemaVersionRef,
  ): Promise<void> {
    const cKey = resolveKey(collectionKey);
    const vKey = resolveKey(versionKey);
    await this.request('DELETE', `${this.paths.collectionVersionsBase(cKey)}/${vKey}/`, {
      parseJson: false,
    });
  }

  async publishCollectionVersion(
    collectionKey: CollectionRef,
    versionKey: SchemaVersionRef,
  ): Promise<SchemaVersionSummary> {
    const cKey = resolveKey(collectionKey);
    const vKey = resolveKey(versionKey);
    return this.request('POST', `${this.paths.collectionVersionsBase(cKey)}/${vKey}/publish/`);
  }

  /**
   * Advance pinned nested fields on a Collection to a target Component version.
   *
   * Creates a new published Collection schema version with the affected
   * `meta.component_version` pins advanced. Fields with `auto_update=true`
   * and fields already at the requested target version are reported in
   * `skipped` rather than advanced.
   *
   * @param collectionKey The Collection to sync.
   * @param options.fieldPaths Optional list of nested field paths to advance.
   *   When omitted, every pinned (`auto_update=false`) nested field on the
   *   Collection's current version is considered.
   * @param options.toVersions Optional per-path override mapping field path
   *   to target Component Version UID. Paths not in this mapping advance to
   *   the referenced Component's `current_version`. When both `fieldPaths`
   *   and `toVersions` are supplied, every key in `toVersions` must also
   *   appear in `fieldPaths`.
   *
   * @returns Summary of synced and skipped paths, plus the new
   *   `schema_version` UID (`null` if no paths were advanced).
   *
   * @throws `Error` locally (before any HTTP request) when both `fieldPaths`
   *   and `toVersions` are supplied AND `toVersions` contains a key that is
   *   not in `fieldPaths` (mirrors the server-side validator so the misuse
   *   surfaces at the call-site).
   * @throws `FoxnoseApiError` on:
   *   - 409 `component_sync_conflict` — target version would break existing resources
   *   - 422 `too_many_versions` — Collection schema quota exhausted
   *   - 422 `validation_error` — request body invalid
   *   - 404 — Collection or specified target version missing
   *
   * @example
   * ```ts
   * // Advance every pinned nested field to its Component's current version.
   * await client.syncCollectionComponent('articles');
   *
   * // Advance a specific path to a chosen Component version.
   * await client.syncCollectionComponent('articles', {
   *   fieldPaths: ['seo'],
   *   toVersions: { seo: 'ver-def67890' },
   * });
   * ```
   */
  async syncCollectionComponent(
    collectionKey: CollectionRef,
    options: {
      fieldPaths?: string[];
      toVersions?: Record<string, string>;
    } = {},
  ): Promise<SyncComponentResponse> {
    const cKey = resolveKey(collectionKey);
    // Client-side invariant (mirrors the server validator): every key in
    // toVersions must also appear in fieldPaths when both are supplied.
    // Catch the misuse locally instead of round-tripping a 422.
    if (options.fieldPaths !== undefined && options.toVersions !== undefined) {
      const fieldPathSet = new Set(options.fieldPaths);
      const extras = Object.keys(options.toVersions)
        .filter((k) => !fieldPathSet.has(k))
        .sort();
      if (extras.length > 0) {
        throw new Error(
          `toVersions includes paths not present in fieldPaths: [${extras.join(', ')}]`,
        );
      }
    }
    const body: Record<string, unknown> = {};
    if (options.fieldPaths !== undefined) {
      body.field_paths = options.fieldPaths;
    }
    if (options.toVersions !== undefined) {
      body.to_versions = options.toVersions;
    }
    return this.request('POST', `${this.paths.collectionSyncComponent(cKey)}/`, { jsonBody: body });
  }

  // ------------------------------------------------------------------ //
  // Collection schema field operations (canonical)
  // ------------------------------------------------------------------ //

  async listCollectionFields(
    collectionKey: CollectionRef,
    versionKey: SchemaVersionRef,
    params?: Record<string, any>,
  ): Promise<FieldList> {
    const cKey = resolveKey(collectionKey);
    const vKey = resolveKey(versionKey);
    return this.request('GET', `${this.paths.collectionSchemaTree(cKey, vKey)}/`, { params });
  }

  async createCollectionField(
    collectionKey: CollectionRef,
    versionKey: SchemaVersionRef,
    payload: Record<string, any>,
  ): Promise<FieldSummary> {
    const cKey = resolveKey(collectionKey);
    const vKey = resolveKey(versionKey);
    return this.request('POST', `${this.paths.collectionSchemaTree(cKey, vKey)}/`, {
      jsonBody: payload,
    });
  }

  async getCollectionField(
    collectionKey: CollectionRef,
    versionKey: SchemaVersionRef,
    fieldPath: string,
  ): Promise<FieldSummary> {
    const cKey = resolveKey(collectionKey);
    const vKey = resolveKey(versionKey);
    return this.request('GET', `${this.paths.collectionSchemaTree(cKey, vKey)}/field/`, {
      params: { path: fieldPath },
    });
  }

  async updateCollectionField(
    collectionKey: CollectionRef,
    versionKey: SchemaVersionRef,
    fieldPath: string,
    payload: Record<string, any>,
  ): Promise<FieldSummary> {
    const cKey = resolveKey(collectionKey);
    const vKey = resolveKey(versionKey);
    return this.request('PUT', `${this.paths.collectionSchemaTree(cKey, vKey)}/field/`, {
      params: { path: fieldPath },
      jsonBody: payload,
    });
  }

  async deleteCollectionField(
    collectionKey: CollectionRef,
    versionKey: SchemaVersionRef,
    fieldPath: string,
  ): Promise<void> {
    const cKey = resolveKey(collectionKey);
    const vKey = resolveKey(versionKey);
    await this.request('DELETE', `${this.paths.collectionSchemaTree(cKey, vKey)}/field/`, {
      params: { path: fieldPath },
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // Folder operations (deprecated; hit legacy /folders/ URL)
  // ------------------------------------------------------------------ //

  /** @deprecated Use {@link listCollections} instead. */
  async listFolders(params?: Record<string, any>): Promise<FolderList> {
    warnDeprecatedMethod('listFolders', 'listCollections');
    return this.request('GET', `${this.paths.foldersTreeRoot()}/`, { params });
  }

  /** @deprecated Use {@link getCollection} instead. */
  async getFolder(folderKey: FolderRef): Promise<FolderSummary> {
    warnDeprecatedMethod('getFolder', 'getCollection');
    const key = resolveKey(folderKey);
    return this.request('GET', `${this.paths.foldersTreeItem()}/`, {
      params: { key },
    });
  }

  /** @deprecated Use {@link getCollectionByPath} instead. */
  async getFolderByPath(path: string): Promise<FolderSummary> {
    warnDeprecatedMethod('getFolderByPath', 'getCollectionByPath');
    return this.request('GET', `${this.paths.foldersTreeItem()}/`, {
      params: { path },
    });
  }

  /** @deprecated Use {@link listCollectionTree} instead. */
  async listFolderTree(options?: { key?: string; mode?: string }): Promise<FolderList> {
    warnDeprecatedMethod('listFolderTree', 'listCollectionTree');
    const params: Record<string, any> = {};
    if (options?.key) params.key = options.key;
    if (options?.mode) params.mode = options.mode;
    return this.request('GET', `${this.paths.foldersTreeRoot()}/`, { params });
  }

  /** @deprecated Use {@link createCollection} instead. */
  async createFolder(payload: Record<string, any>): Promise<FolderSummary> {
    warnDeprecatedMethod('createFolder', 'createCollection');
    return this.request('POST', `${this.paths.foldersTreeRoot()}/`, { jsonBody: payload });
  }

  /** @deprecated Use {@link updateCollection} instead. */
  async updateFolder(folderKey: FolderRef, payload: Record<string, any>): Promise<FolderSummary> {
    warnDeprecatedMethod('updateFolder', 'updateCollection');
    const key = resolveKey(folderKey);
    return this.request('PUT', `${this.paths.foldersTreeItem()}/`, {
      params: { key },
      jsonBody: payload,
    });
  }

  /** @deprecated Use {@link deleteCollection} instead. */
  async deleteFolder(folderKey: FolderRef): Promise<void> {
    warnDeprecatedMethod('deleteFolder', 'deleteCollection');
    const key = resolveKey(folderKey);
    await this.request('DELETE', `${this.paths.foldersTreeItem()}/`, {
      params: { key },
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // Folder version operations (deprecated)
  // ------------------------------------------------------------------ //

  /** @deprecated Use {@link listCollectionVersions} instead. */
  async listFolderVersions(
    folderKey: FolderRef,
    params?: Record<string, any>,
  ): Promise<SchemaVersionList> {
    warnDeprecatedMethod('listFolderVersions', 'listCollectionVersions');
    const key = resolveKey(folderKey);
    return this.request('GET', `${this.paths.folderVersionsBase(key)}/`, { params });
  }

  /** @deprecated Use {@link createCollectionVersion} instead. */
  async createFolderVersion(
    folderKey: FolderRef,
    payload: Record<string, any>,
    options?: { copyFrom?: SchemaVersionRef },
  ): Promise<SchemaVersionSummary> {
    warnDeprecatedMethod('createFolderVersion', 'createCollectionVersion');
    const key = resolveKey(folderKey);
    const params: Record<string, any> = {};
    if (options?.copyFrom) {
      params.copy_from = resolveKey(options.copyFrom);
    }
    return this.request('POST', `${this.paths.folderVersionsBase(key)}/`, {
      jsonBody: payload,
      params: Object.keys(params).length > 0 ? params : undefined,
    });
  }

  /** @deprecated Use {@link getCollectionVersion} instead. */
  async getFolderVersion(
    folderKey: FolderRef,
    versionKey: SchemaVersionRef,
    options?: { includeSchema?: boolean },
  ): Promise<SchemaVersionSummary> {
    warnDeprecatedMethod('getFolderVersion', 'getCollectionVersion');
    const fKey = resolveKey(folderKey);
    const vKey = resolveKey(versionKey);
    const params: Record<string, any> = {};
    if (options?.includeSchema !== undefined) {
      params.include_schema = options.includeSchema;
    }
    return this.request('GET', `${this.paths.folderVersionsBase(fKey)}/${vKey}/`, {
      params: Object.keys(params).length > 0 ? params : undefined,
    });
  }

  /** @deprecated Use {@link updateCollectionVersion} instead. */
  async updateFolderVersion(
    folderKey: FolderRef,
    versionKey: SchemaVersionRef,
    payload: Record<string, any>,
  ): Promise<SchemaVersionSummary> {
    warnDeprecatedMethod('updateFolderVersion', 'updateCollectionVersion');
    const fKey = resolveKey(folderKey);
    const vKey = resolveKey(versionKey);
    return this.request('PUT', `${this.paths.folderVersionsBase(fKey)}/${vKey}/`, {
      jsonBody: payload,
    });
  }

  /** @deprecated Use {@link deleteCollectionVersion} instead. */
  async deleteFolderVersion(folderKey: FolderRef, versionKey: SchemaVersionRef): Promise<void> {
    warnDeprecatedMethod('deleteFolderVersion', 'deleteCollectionVersion');
    const fKey = resolveKey(folderKey);
    const vKey = resolveKey(versionKey);
    await this.request('DELETE', `${this.paths.folderVersionsBase(fKey)}/${vKey}/`, {
      parseJson: false,
    });
  }

  /** @deprecated Use {@link publishCollectionVersion} instead. */
  async publishFolderVersion(
    folderKey: FolderRef,
    versionKey: SchemaVersionRef,
  ): Promise<SchemaVersionSummary> {
    warnDeprecatedMethod('publishFolderVersion', 'publishCollectionVersion');
    const fKey = resolveKey(folderKey);
    const vKey = resolveKey(versionKey);
    return this.request('POST', `${this.paths.folderVersionsBase(fKey)}/${vKey}/publish/`);
  }

  // ------------------------------------------------------------------ //
  // Folder field operations (deprecated)
  // ------------------------------------------------------------------ //

  /** @deprecated Use {@link listCollectionFields} instead. */
  async listFolderFields(
    folderKey: FolderRef,
    versionKey: SchemaVersionRef,
    params?: Record<string, any>,
  ): Promise<FieldList> {
    warnDeprecatedMethod('listFolderFields', 'listCollectionFields');
    const fKey = resolveKey(folderKey);
    const vKey = resolveKey(versionKey);
    return this.request('GET', `${this.paths.folderSchemaTree(fKey, vKey)}/`, { params });
  }

  /** @deprecated Use {@link createCollectionField} instead. */
  async createFolderField(
    folderKey: FolderRef,
    versionKey: SchemaVersionRef,
    payload: Record<string, any>,
  ): Promise<FieldSummary> {
    warnDeprecatedMethod('createFolderField', 'createCollectionField');
    const fKey = resolveKey(folderKey);
    const vKey = resolveKey(versionKey);
    return this.request('POST', `${this.paths.folderSchemaTree(fKey, vKey)}/`, {
      jsonBody: payload,
    });
  }

  /** @deprecated Use {@link getCollectionField} instead. */
  async getFolderField(
    folderKey: FolderRef,
    versionKey: SchemaVersionRef,
    fieldPath: string,
  ): Promise<FieldSummary> {
    warnDeprecatedMethod('getFolderField', 'getCollectionField');
    const fKey = resolveKey(folderKey);
    const vKey = resolveKey(versionKey);
    return this.request('GET', `${this.paths.folderSchemaTree(fKey, vKey)}/field/`, {
      params: { path: fieldPath },
    });
  }

  /** @deprecated Use {@link updateCollectionField} instead. */
  async updateFolderField(
    folderKey: FolderRef,
    versionKey: SchemaVersionRef,
    fieldPath: string,
    payload: Record<string, any>,
  ): Promise<FieldSummary> {
    warnDeprecatedMethod('updateFolderField', 'updateCollectionField');
    const fKey = resolveKey(folderKey);
    const vKey = resolveKey(versionKey);
    return this.request('PUT', `${this.paths.folderSchemaTree(fKey, vKey)}/field/`, {
      params: { path: fieldPath },
      jsonBody: payload,
    });
  }

  /** @deprecated Use {@link deleteCollectionField} instead. */
  async deleteFolderField(
    folderKey: FolderRef,
    versionKey: SchemaVersionRef,
    fieldPath: string,
  ): Promise<void> {
    warnDeprecatedMethod('deleteFolderField', 'deleteCollectionField');
    const fKey = resolveKey(folderKey);
    const vKey = resolveKey(versionKey);
    await this.request('DELETE', `${this.paths.folderSchemaTree(fKey, vKey)}/field/`, {
      params: { path: fieldPath },
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // Component operations
  // ------------------------------------------------------------------ //

  async listComponents(params?: Record<string, any>): Promise<ComponentList> {
    return this.request('GET', `${this.paths.componentsRoot()}/`, { params });
  }

  async getComponent(componentKey: ComponentRef): Promise<ComponentSummary> {
    const key = resolveKey(componentKey);
    return this.request('GET', `${this.paths.componentRoot(key)}/`);
  }

  async createComponent(payload: Record<string, any>): Promise<ComponentSummary> {
    return this.request('POST', `${this.paths.componentsRoot()}/`, { jsonBody: payload });
  }

  async updateComponent(
    componentKey: ComponentRef,
    payload: Record<string, any>,
  ): Promise<ComponentSummary> {
    const key = resolveKey(componentKey);
    return this.request('PUT', `${this.paths.componentRoot(key)}/`, { jsonBody: payload });
  }

  /**
   * Write the given fields of a component and leave the rest alone. The response
   * is the whole component as stored.
   */
  async patchComponent(
    componentKey: ComponentRef,
    payload: Record<string, any>,
  ): Promise<ComponentSummary> {
    const key = resolveKey(componentKey);
    return this.request('PATCH', `${this.paths.componentRoot(key)}/`, { jsonBody: payload });
  }

  async deleteComponent(componentKey: ComponentRef): Promise<void> {
    const key = resolveKey(componentKey);
    await this.request('DELETE', `${this.paths.componentRoot(key)}/`, { parseJson: false });
  }

  // ------------------------------------------------------------------ //
  // Component version operations
  // ------------------------------------------------------------------ //

  async listComponentVersions(
    componentKey: ComponentRef,
    params?: Record<string, any>,
  ): Promise<SchemaVersionList> {
    const key = resolveKey(componentKey);
    return this.request('GET', `${this.paths.componentVersionsBase(key)}/`, { params });
  }

  async createComponentVersion(
    componentKey: ComponentRef,
    payload: Record<string, any>,
    options?: { copyFrom?: SchemaVersionRef },
  ): Promise<SchemaVersionSummary> {
    const key = resolveKey(componentKey);
    const params: Record<string, any> = {};
    if (options?.copyFrom) {
      params.copy_from = resolveKey(options.copyFrom);
    }
    return this.request('POST', `${this.paths.componentVersionsBase(key)}/`, {
      jsonBody: payload,
      params: Object.keys(params).length > 0 ? params : undefined,
    });
  }

  async getComponentVersion(
    componentKey: ComponentRef,
    versionKey: SchemaVersionRef,
    options?: { includeSchema?: boolean },
  ): Promise<SchemaVersionSummary> {
    const cKey = resolveKey(componentKey);
    const vKey = resolveKey(versionKey);
    const params: Record<string, any> = {};
    if (options?.includeSchema !== undefined) {
      params.include_schema = options.includeSchema;
    }
    return this.request('GET', `${this.paths.componentVersionsBase(cKey)}/${vKey}/`, {
      params: Object.keys(params).length > 0 ? params : undefined,
    });
  }

  async publishComponentVersion(
    componentKey: ComponentRef,
    versionKey: SchemaVersionRef,
  ): Promise<SchemaVersionSummary> {
    const cKey = resolveKey(componentKey);
    const vKey = resolveKey(versionKey);
    return this.request('POST', `${this.paths.componentVersionsBase(cKey)}/${vKey}/publish/`);
  }

  async updateComponentVersion(
    componentKey: ComponentRef,
    versionKey: SchemaVersionRef,
    payload: Record<string, any>,
  ): Promise<SchemaVersionSummary> {
    const cKey = resolveKey(componentKey);
    const vKey = resolveKey(versionKey);
    return this.request('PUT', `${this.paths.componentVersionsBase(cKey)}/${vKey}/`, {
      jsonBody: payload,
    });
  }

  async deleteComponentVersion(
    componentKey: ComponentRef,
    versionKey: SchemaVersionRef,
  ): Promise<void> {
    const cKey = resolveKey(componentKey);
    const vKey = resolveKey(versionKey);
    await this.request('DELETE', `${this.paths.componentVersionsBase(cKey)}/${vKey}/`, {
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // Component field operations
  // ------------------------------------------------------------------ //

  async listComponentFields(
    componentKey: ComponentRef,
    versionKey: SchemaVersionRef,
    params?: Record<string, any>,
  ): Promise<FieldList> {
    const cKey = resolveKey(componentKey);
    const vKey = resolveKey(versionKey);
    return this.request('GET', `${this.paths.componentSchemaTree(cKey, vKey)}/`, { params });
  }

  async createComponentField(
    componentKey: ComponentRef,
    versionKey: SchemaVersionRef,
    payload: Record<string, any>,
  ): Promise<FieldSummary> {
    const cKey = resolveKey(componentKey);
    const vKey = resolveKey(versionKey);
    return this.request('POST', `${this.paths.componentSchemaTree(cKey, vKey)}/`, {
      jsonBody: payload,
    });
  }

  async getComponentField(
    componentKey: ComponentRef,
    versionKey: SchemaVersionRef,
    fieldPath: string,
  ): Promise<FieldSummary> {
    const cKey = resolveKey(componentKey);
    const vKey = resolveKey(versionKey);
    return this.request('GET', `${this.paths.componentSchemaTree(cKey, vKey)}/field/`, {
      params: { path: fieldPath },
    });
  }

  async updateComponentField(
    componentKey: ComponentRef,
    versionKey: SchemaVersionRef,
    fieldPath: string,
    payload: Record<string, any>,
  ): Promise<FieldSummary> {
    const cKey = resolveKey(componentKey);
    const vKey = resolveKey(versionKey);
    return this.request('PUT', `${this.paths.componentSchemaTree(cKey, vKey)}/field/`, {
      params: { path: fieldPath },
      jsonBody: payload,
    });
  }

  async deleteComponentField(
    componentKey: ComponentRef,
    versionKey: SchemaVersionRef,
    fieldPath: string,
  ): Promise<void> {
    const cKey = resolveKey(componentKey);
    const vKey = resolveKey(versionKey);
    await this.request('DELETE', `${this.paths.componentSchemaTree(cKey, vKey)}/field/`, {
      params: { path: fieldPath },
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // Resource operations
  // ------------------------------------------------------------------ //

  async listResources(folderKey: FolderRef, params?: Record<string, any>): Promise<ResourceList> {
    const key = resolveKey(folderKey);
    return this.request('GET', `${this.paths.resourceBase(key)}/`, { params });
  }

  async getResource(folderKey: FolderRef, resourceKey: ResourceRef): Promise<ResourceSummary> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    return this.request('GET', `${this.paths.resourceBase(fKey)}/${rKey}/`);
  }

  async createResource(
    folderKey: FolderRef,
    payload: Record<string, any>,
    options?: { externalId?: string },
  ): Promise<ResourceSummary> {
    // Defensive runtime check: TypeScript callers are protected by the interface
    // but JS callers (or TS callers using `as any`) can still pass `component`.
    // Fail loudly so the migration is obvious.
    if (options && typeof options === 'object' && 'component' in options) {
      throw new TypeError(
        'The `component` option has been removed. Resources now derive their ' +
          "schema from the folder's model. Remove the `component` field from " +
          'your call site.',
      );
    }
    const key = resolveKey(folderKey);
    const body = { ...payload };
    if (options?.externalId) {
      body.external_id = options.externalId;
    }
    return this.request('POST', `${this.paths.resourceBase(key)}/`, {
      jsonBody: body,
    });
  }

  async upsertResource(
    folderKey: FolderRef,
    payload: Record<string, any>,
    options: { externalId: string },
  ): Promise<ResourceSummary> {
    // Defensive runtime check: TypeScript callers are protected by the interface
    // but JS callers (or TS callers using `as any`) can still pass `component`.
    // Fail loudly so the migration is obvious.
    if (options && typeof options === 'object' && 'component' in options) {
      throw new TypeError(
        'The `component` option has been removed. Resources now derive their ' +
          "schema from the folder's model. Remove the `component` field from " +
          'your call site.',
      );
    }
    const key = resolveKey(folderKey);
    const params: Record<string, string> = { external_id: options.externalId };
    return this.request('PUT', `${this.paths.resourceBase(key)}/`, {
      params,
      jsonBody: payload,
    });
  }

  async batchUpsertResources(
    folderKey: FolderRef,
    items: BatchUpsertItem[],
    options?: {
      maxConcurrency?: number;
      failFast?: boolean;
      onProgress?: (completed: number, total: number) => void;
    },
  ): Promise<BatchUpsertResult> {
    // Defensive runtime check: TypeScript callers are protected by the interface
    // but JS callers (or TS callers using `as any`) can still pass `component`
    // on individual items. Fail loudly so the migration is obvious.
    for (const item of items) {
      if (item && typeof item === 'object' && 'component' in item) {
        throw new TypeError(
          'BatchUpsertItem.component has been removed. Resources now derive ' +
            "their schema from the folder's model. Remove the `component` " +
            'field from your batch items.',
        );
      }
    }
    const fKey = resolveKey(folderKey);
    const maxConcurrency = options?.maxConcurrency ?? 5;
    if (maxConcurrency < 1) {
      throw new Error('maxConcurrency must be at least 1');
    }
    if (items.length === 0) {
      return { succeeded: [], failed: [] };
    }
    const failFast = options?.failFast ?? false;
    const onProgress = options?.onProgress;

    const succeeded: ResourceSummary[] = [];
    const failed: BatchItemError[] = [];
    let completed = 0;

    const queue = [...items.entries()];

    const processItem = async (index: number, item: BatchUpsertItem): Promise<void> => {
      try {
        const params: Record<string, string> = { external_id: item.external_id };
        const result: ResourceSummary = await this.request(
          'PUT',
          `${this.paths.resourceBase(fKey)}/`,
          { params, jsonBody: item.payload },
        );
        succeeded.push(result);
      } catch (err) {
        failed.push({
          index,
          external_id: item.external_id,
          error: err instanceof Error ? err : new Error(String(err)),
        });
        if (failFast) {
          throw err;
        }
      } finally {
        completed++;
        onProgress?.(completed, items.length);
      }
    };

    // Process in batches of maxConcurrency
    let i = 0;
    while (i < queue.length) {
      const batch = queue.slice(i, i + maxConcurrency);
      try {
        await Promise.all(batch.map(([index, item]) => processItem(index, item)));
      } catch (err) {
        if (failFast) throw err;
      }
      i += maxConcurrency;
    }

    return { succeeded, failed };
  }

  async updateResource(
    folderKey: FolderRef,
    resourceKey: ResourceRef,
    payload: Record<string, any>,
  ): Promise<ResourceSummary> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    await this.request('PUT', `${this.paths.resourceBase(fKey)}/${rKey}/`, {
      jsonBody: payload,
      parseJson: false,
    });
    return this.getResource(fKey, rKey);
  }

  async deleteResource(folderKey: FolderRef, resourceKey: ResourceRef): Promise<void> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    await this.request('DELETE', `${this.paths.resourceBase(fKey)}/${rKey}/`, {
      parseJson: false,
    });
  }

  async getResourceData(
    folderKey: FolderRef,
    resourceKey: ResourceRef,
  ): Promise<Record<string, any>> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    return this.request('GET', `${this.paths.resourceBase(fKey)}/${rKey}/data/`);
  }

  // ------------------------------------------------------------------ //
  // Revision operations
  // ------------------------------------------------------------------ //

  async listRevisions(
    folderKey: FolderRef,
    resourceKey: ResourceRef,
    params?: Record<string, any>,
  ): Promise<RevisionList> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    return this.request('GET', `${this.paths.revisionBase(fKey, rKey)}/`, { params });
  }

  async createRevision(
    folderKey: FolderRef,
    resourceKey: ResourceRef,
    payload: Record<string, any>,
  ): Promise<RevisionSummary> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    return this.request('POST', `${this.paths.revisionBase(fKey, rKey)}/`, {
      jsonBody: payload,
    });
  }

  async getRevision(
    folderKey: FolderRef,
    resourceKey: ResourceRef,
    revisionKey: RevisionRef,
  ): Promise<RevisionSummary> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    const rvKey = resolveKey(revisionKey);
    return this.request('GET', `${this.paths.revisionBase(fKey, rKey)}/${rvKey}/`);
  }

  async updateRevision(
    folderKey: FolderRef,
    resourceKey: ResourceRef,
    revisionKey: RevisionRef,
    payload: Record<string, any>,
  ): Promise<RevisionSummary> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    const rvKey = resolveKey(revisionKey);
    return this.request('PUT', `${this.paths.revisionBase(fKey, rKey)}/${rvKey}/`, {
      jsonBody: payload,
    });
  }

  async deleteRevision(
    folderKey: FolderRef,
    resourceKey: ResourceRef,
    revisionKey: RevisionRef,
  ): Promise<void> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    const rvKey = resolveKey(revisionKey);
    await this.request('DELETE', `${this.paths.revisionBase(fKey, rKey)}/${rvKey}/`, {
      parseJson: false,
    });
  }

  async publishRevision(
    folderKey: FolderRef,
    resourceKey: ResourceRef,
    revisionKey: RevisionRef,
    payload?: Record<string, any>,
  ): Promise<RevisionSummary> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    const rvKey = resolveKey(revisionKey);
    return this.request(
      'POST',
      `${this.paths.revisionBase(fKey, rKey)}/${rvKey}/publish/`,
      payload ? { jsonBody: payload } : undefined,
    );
  }

  async validateRevision(
    folderKey: FolderRef,
    resourceKey: ResourceRef,
    revisionKey: RevisionRef,
  ): Promise<Record<string, any>> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    const rvKey = resolveKey(revisionKey);
    return this.request('POST', `${this.paths.revisionBase(fKey, rKey)}/${rvKey}/validate/`);
  }

  async getRevisionData(
    folderKey: FolderRef,
    resourceKey: ResourceRef,
    revisionKey: RevisionRef,
  ): Promise<Record<string, any>> {
    const fKey = resolveKey(folderKey);
    const rKey = resolveKey(resourceKey);
    const rvKey = resolveKey(revisionKey);
    return this.request('GET', `${this.paths.revisionBase(fKey, rKey)}/${rvKey}/data/`);
  }

  // ------------------------------------------------------------------ //
  // Locale operations
  // ------------------------------------------------------------------ //

  async listLocales(): Promise<LocaleList> {
    const payload = (await this.request('GET', `${this.paths.localesRoot()}/`)) ?? [];
    return Array.isArray(payload) ? payload : [payload];
  }

  async createLocale(payload: Record<string, any>): Promise<LocaleSummary> {
    return this.request('POST', `${this.paths.localesRoot()}/`, { jsonBody: payload });
  }

  async getLocale(code: string): Promise<LocaleSummary> {
    return this.request('GET', `${this.paths.localeRoot(code)}/`);
  }

  async updateLocale(code: string, payload: Record<string, any>): Promise<LocaleSummary> {
    return this.request('PUT', `${this.paths.localeRoot(code)}/`, { jsonBody: payload });
  }

  async deleteLocale(code: string): Promise<void> {
    await this.request('DELETE', `${this.paths.localeRoot(code)}/`, { parseJson: false });
  }

  // ------------------------------------------------------------------ //
  // Project operations
  // ------------------------------------------------------------------ //

  async listProjects(orgKey: OrgRef, params?: Record<string, any>): Promise<ProjectList> {
    const key = resolveKey(orgKey);
    return this.request('GET', `${this.paths.projectsBase(key)}/`, { params });
  }

  async getProject(orgKey: OrgRef, projectKey: ProjectRef): Promise<ProjectSummary> {
    const oKey = resolveKey(orgKey);
    const pKey = resolveKey(projectKey);
    return this.request('GET', `${this.paths.projectRoot(oKey, pKey)}/`);
  }

  async createProject(orgKey: OrgRef, payload: Record<string, any>): Promise<ProjectSummary> {
    const key = resolveKey(orgKey);
    return this.request('POST', `${this.paths.projectsBase(key)}/`, { jsonBody: payload });
  }

  async updateProject(
    orgKey: OrgRef,
    projectKey: ProjectRef,
    payload: Record<string, any>,
  ): Promise<ProjectSummary> {
    const oKey = resolveKey(orgKey);
    const pKey = resolveKey(projectKey);
    return this.request('PUT', `${this.paths.projectRoot(oKey, pKey)}/`, {
      jsonBody: payload,
    });
  }

  async deleteProject(orgKey: OrgRef, projectKey: ProjectRef): Promise<void> {
    const oKey = resolveKey(orgKey);
    const pKey = resolveKey(projectKey);
    await this.request('DELETE', `${this.paths.projectRoot(oKey, pKey)}/`, {
      parseJson: false,
    });
  }

  // ------------------------------------------------------------------ //
  // Environment operations
  // ------------------------------------------------------------------ //

  async listEnvironments(orgKey: OrgRef, projectKey: ProjectRef): Promise<EnvironmentList> {
    const oKey = resolveKey(orgKey);
    const pKey = resolveKey(projectKey);
    const payload =
      (await this.request('GET', `${this.paths.environmentsBase(oKey, pKey)}/`)) ?? [];
    if (Array.isArray(payload)) {
      return payload;
    }
    if (payload && typeof payload === 'object' && 'results' in payload) {
      return (payload as { results: EnvironmentSummary[] }).results;
    }
    return [payload];
  }

  async getEnvironment(
    orgKey: OrgRef,
    projectKey: ProjectRef,
    envKey: EnvironmentRef,
  ): Promise<EnvironmentSummary> {
    const oKey = resolveKey(orgKey);
    const pKey = resolveKey(projectKey);
    const eKey = resolveKey(envKey);
    return this.request('GET', `${this.paths.environmentRoot(oKey, pKey, eKey)}/`);
  }

  async createEnvironment(
    orgKey: OrgRef,
    projectKey: ProjectRef,
    payload: Record<string, any>,
  ): Promise<EnvironmentSummary> {
    const oKey = resolveKey(orgKey);
    const pKey = resolveKey(projectKey);
    return this.request('POST', `${this.paths.environmentsBase(oKey, pKey)}/`, {
      jsonBody: payload,
    });
  }

  async updateEnvironment(
    orgKey: OrgRef,
    projectKey: ProjectRef,
    envKey: EnvironmentRef,
    payload: Record<string, any>,
  ): Promise<EnvironmentSummary> {
    const oKey = resolveKey(orgKey);
    const pKey = resolveKey(projectKey);
    const eKey = resolveKey(envKey);
    return this.request('PUT', `${this.paths.environmentRoot(oKey, pKey, eKey)}/`, {
      jsonBody: payload,
    });
  }

  async deleteEnvironment(
    orgKey: OrgRef,
    projectKey: ProjectRef,
    envKey: EnvironmentRef,
  ): Promise<void> {
    const oKey = resolveKey(orgKey);
    const pKey = resolveKey(projectKey);
    const eKey = resolveKey(envKey);
    await this.request('DELETE', `${this.paths.environmentRoot(oKey, pKey, eKey)}/`, {
      parseJson: false,
    });
  }

  async toggleEnvironment(
    orgKey: OrgRef,
    projectKey: ProjectRef,
    envKey: EnvironmentRef,
    isEnabled: boolean,
  ): Promise<void> {
    const oKey = resolveKey(orgKey);
    const pKey = resolveKey(projectKey);
    const eKey = resolveKey(envKey);
    await this.request('POST', `${this.paths.environmentRoot(oKey, pKey, eKey)}/toggle/`, {
      jsonBody: { is_enabled: isEnabled },
    });
  }

  async updateEnvironmentProtection(
    orgKey: OrgRef,
    projectKey: ProjectRef,
    envKey: EnvironmentRef,
    options: { protectionLevel: string; protectionReason?: string },
  ): Promise<EnvironmentSummary> {
    const oKey = resolveKey(orgKey);
    const pKey = resolveKey(projectKey);
    const eKey = resolveKey(envKey);
    const body: Record<string, any> = { protection_level: options.protectionLevel };
    if (options.protectionReason) {
      body.protection_reason = options.protectionReason;
    }
    return this.request('PATCH', `${this.paths.environmentRoot(oKey, pKey, eKey)}/protection/`, {
      jsonBody: body,
    });
  }

  async clearEnvironmentProtection(
    orgKey: OrgRef,
    projectKey: ProjectRef,
    envKey: EnvironmentRef,
  ): Promise<EnvironmentSummary> {
    return this.updateEnvironmentProtection(orgKey, projectKey, envKey, {
      protectionLevel: 'none',
    });
  }

  // ------------------------------------------------------------------ //
  // Files
  // ------------------------------------------------------------------ //

  /**
   * List a files collection's upload links, newest first. `params` carries `limit` (at
   * most 100), `offset` and `state`: `active`, `ended` or `all` (the default).
   */
  async listUploadLinks(
    collectionKey: CollectionRef,
    params?: Record<string, any>,
  ): Promise<UploadLinkList> {
    const key = resolveKey(collectionKey);
    return this.request('GET', `${this.paths.uploadLinksRoot(key)}/`, { params });
  }

  /**
   * Create an upload link: a hosted page where an end user adds files.
   *
   * The collection must be strict. Works with a user token or a Management API
   * key of this environment. Read the link back with {@link getUploadLink}; the
   * Flux upload status answers only the Flux key that started an upload, never
   * a link made here.
   *
   * `upload_url` carries the link's token and is returned only by this call.
   */
  async createUploadLink(
    collectionKey: CollectionRef,
    request: UploadLinkCreateRequest,
  ): Promise<UploadLinkCreated> {
    const key = resolveKey(collectionKey);
    return this.transport.request('POST', `${this.paths.uploadLinksRoot(key)}/`, {
      jsonBody: { ...request, owner: resolveKey(request.owner) },
      allowRetries: false,
    });
  }

  /** Read one upload link with its sessions and the status of each file. */
  async getUploadLink(collectionKey: CollectionRef, uploadId: string): Promise<UploadLink> {
    const key = resolveKey(collectionKey);
    return this.request('GET', `${this.paths.uploadLinkRoot(key, uploadId)}/`);
  }

  /**
   * Revoke an upload link. Revoking a revoked link returns the same state. Files
   * already uploaded through the link are not affected.
   */
  async revokeUploadLink(collectionKey: CollectionRef, uploadId: string): Promise<UploadLink> {
    const key = resolveKey(collectionKey);
    return this.request('POST', `${this.paths.uploadLinkRoot(key, uploadId)}/revoke/`);
  }

  /** Read a record's file: its verdict, the checks that ran and every finding. */
  async getFileAnalysis(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
  ): Promise<FileRecordView> {
    const root = this.fileRoot(collectionKey, resourceKey);
    return this.request('GET', `${root}/analysis/`);
  }

  /**
   * Release a file held for a reviewer.
   *
   * The answer's `outcome` says what happened; a publish that goes back through
   * processing completes on its own. A file no reviewer holds is
   * `409 file_not_in_review`, `file_not_ready` or `file_erased`.
   */
  async approveFile(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
  ): Promise<FileRecordView> {
    const root = this.fileRoot(collectionKey, resourceKey);
    return this.transport.request('POST', `${root}/approve/`, { allowRetries: false });
  }

  /** Reject a file held for a reviewer. Repeating it returns the same state. */
  async rejectFile(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
  ): Promise<FileRecordView> {
    const root = this.fileRoot(collectionKey, resourceKey);
    return this.request('POST', `${root}/reject/`);
  }

  /**
   * Analyze a file again under the collection's live policy.
   *
   * Accepted work runs in the background; a published generation keeps serving
   * until the new one publishes. A `storage_only` collection answers
   * `409 reanalysis_requires_agent_ready`. This is paid processing: a refusal over
   * the plan throws {@link FilesQuotaExceededError}, a quota that cannot be read
   * throws {@link FilesQuotaUnavailableError}, and over a budget is `429`.
   */
  async reanalyzeFile(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
  ): Promise<FileRecordView> {
    const root = this.fileRoot(collectionKey, resourceKey);
    return this.transport.request('POST', `${root}/reanalyze/`, { allowRetries: false });
  }

  /**
   * Get a short-lived link to a record's original file.
   *
   * A state that cannot be downloaded now is a `409`: `detail.reason` of the
   * thrown error names it. Check `warnings` before opening the file.
   */
  async getFileOriginal(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
  ): Promise<FileDownload> {
    const root = this.fileRoot(collectionKey, resourceKey);
    return this.request('GET', `${root}/file/original/`);
  }

  /**
   * Get a short-lived link to a record's safe copy. It is an image-only PDF, or a PNG
   * for an image: read `content_type`.
   */
  async getFileSafeCopy(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
  ): Promise<FileDownload> {
    const root = this.fileRoot(collectionKey, resourceKey);
    return this.request('GET', `${root}/file/safe-copy/`);
  }

  /** Get a short-lived link to the redacted PNG of one page. */
  async getFilePage(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
    page: number,
  ): Promise<FileDownload> {
    const root = this.fileRoot(collectionKey, resourceKey);
    return this.request('GET', `${root}/file/pages/${page}/`);
  }

  /**
   * Read one page: its redacted image, what was withheld, its tables and the
   * text an agent receives.
   */
  async getFilePageDetail(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
    page: number,
  ): Promise<FilePageDetail> {
    const root = this.fileRoot(collectionKey, resourceKey);
    return this.request('GET', `${root}/file/pages/${page}/detail/`);
  }

  /** List a collection's blocked and rejected files, newest first. */
  async listFileTombstones(
    collectionKey: CollectionRef,
    params?: Record<string, any>,
  ): Promise<FileTombstoneList> {
    const key = resolveKey(collectionKey);
    return this.request('GET', `${this.paths.fileTombstonesRoot(key)}/`, { params });
  }

  /** Read a collection's live files policy. */
  async getFilesPolicy(collectionKey: CollectionRef): Promise<FilesPolicy> {
    const key = resolveKey(collectionKey);
    return this.request('GET', `${this.paths.filesPolicyRoot(key)}/`);
  }

  /**
   * Replace a collection's files policy with a new version.
   *
   * A full replacement: an omitted field takes its default. Sending the live
   * body again creates no version.
   */
  async updateFilesPolicy(
    collectionKey: CollectionRef,
    payload: FilesPolicyBody,
  ): Promise<FilesPolicy> {
    const key = resolveKey(collectionKey);
    return this.request('PUT', `${this.paths.filesPolicyRoot(key)}/`, { jsonBody: payload });
  }

  /**
   * List the files held for a reviewer in this environment, newest first.
   *
   * `collection` narrows the queue to one collection; one the caller cannot read,
   * or that does not exist, is an empty page. `params` carries `limit` (at most
   * 100) and `offset`.
   */
  async listFileReviewQueue(options?: {
    collection?: CollectionRef;
    params?: Record<string, any>;
  }): Promise<FileReviewQueue> {
    const params = { ...options?.params };
    if (options?.collection !== undefined) {
      params.collection = resolveKey(options.collection);
    }
    return this.request('GET', `${this.paths.filesReviewRoot()}/`, { params });
  }

  /**
   * Read what the authenticated caller may do in this environment.
   *
   * Works for a user token and for a Management API key of this environment. A caller
   * with no grants at all is a `403`; a key of another environment is a
   * `404 environment_not_found`.
   */
  async getMyPermissions(): Promise<MyPermissions> {
    return this.request('GET', `${this.paths.myPermissionsRoot()}/`);
  }

  // ------------------------------------------------------------------ //
  // Tenant signing keys and tenant limits
  // ------------------------------------------------------------------ //

  /**
   * List the environment's tenant signing keys, revoked ones included, oldest first.
   * Keys the caller cannot read are left out. `params` carries `limit` and `offset`.
   */
  async listTenantSigningKeys(options?: {
    parentKey?: FluxAPIKeyRef;
    params?: Record<string, any>;
  }): Promise<TenantSigningKeyList> {
    const params = { ...options?.params };
    if (options?.parentKey !== undefined) {
      params.parent_key = resolveKey(options.parentKey);
    }
    return this.request('GET', `${this.paths.tenantSigningKeysRoot()}/`, { params });
  }

  /**
   * Register a tenant signing key, or have FoxNose generate the key pair.
   *
   * Send exactly one of `public_key` and `generate: true`. With `generate` the answer
   * carries `private_key` once (not enumerable; it is not stored). To keep the private
   * key on your side only, make the pair with {@link generateTenantSigningKey} and send
   * its `publicKey`. Never retried automatically.
   */
  async createTenantSigningKey(
    request: TenantSigningKeyCreateRequest,
  ): Promise<TenantSigningKeyCreated> {
    const created = await this.transport.request('POST', `${this.paths.tenantSigningKeysRoot()}/`, {
      jsonBody: signingKeyBody(request),
      allowRetries: false,
    });
    return hidePrivateKey(created);
  }

  /** Read one tenant signing key. */
  async getTenantSigningKey(kid: string): Promise<TenantSigningKey> {
    return this.request('GET', `${this.paths.tenantSigningKeyRoot(kid)}/`);
  }

  /**
   * Change a signing key's label, per-key limits or cutoff for older tokens.
   *
   * `not_before: 'now'` means 60 seconds from now; an explicit time must be at least
   * that far ahead. Tokens with `iat` before it are refused. It only moves forward.
   */
  async updateTenantSigningKey(
    kid: string,
    changes: TenantSigningKeyUpdateRequest,
  ): Promise<TenantSigningKey> {
    return this.request('PATCH', `${this.paths.tenantSigningKeyRoot(kid)}/`, {
      jsonBody: signingKeyPatchBody(changes),
    });
  }

  /** Revoke a signing key. Repeating the call also succeeds. */
  async deleteTenantSigningKey(kid: string): Promise<void> {
    await this.request('DELETE', `${this.paths.tenantSigningKeyRoot(kid)}/`, {
      parseJson: false,
    });
  }

  /**
   * Refuse one token (`jti`) or one end user's tokens (`sub`, those with `iat` at or
   * before `before`, 60 seconds from now by default). Send exactly one of `jti` and
   * `sub`. Neither value is stored, only its hash. Never retried automatically.
   */
  async addTenantTokenRevocation(
    kid: string,
    entry: { jti?: string; sub?: string; before?: Date | string },
  ): Promise<TenantTokenRevocation> {
    return this.transport.request('POST', `${this.paths.tenantSigningKeyRoot(kid)}/revocations/`, {
      jsonBody: revocationBody(entry),
      allowRetries: false,
    });
  }

  /** Read the environment's tenant-token rate limits, with defaults and ceilings. */
  async getTenantLimits(): Promise<TenantLimits> {
    return this.request('GET', `${this.paths.tenantLimitsRoot()}/`);
  }

  /** Replace the environment's tenant-token rate limits. A field left out returns to its default. */
  async updateTenantLimits(limits: Partial<TenantLimitValues>): Promise<TenantLimits> {
    return this.request('PUT', `${this.paths.tenantLimitsRoot()}/`, {
      jsonBody: limitValues(
        {
          rpm_per_subject: limits.rpm_per_subject ?? null,
          rpm_per_anchor: limits.rpm_per_anchor ?? null,
          uploads_per_subject_per_hour: limits.uploads_per_subject_per_hour ?? null,
        },
        'limits',
      ),
    });
  }

  // ------------------------------------------------------------------ //
  // Guardrails
  // ------------------------------------------------------------------ //

  /** Read a collection's guardrails policy. Without one, mode is `off` and `version` is `null`. */
  async getGuardrailsPolicy(collectionKey: CollectionRef): Promise<GuardrailsPolicy> {
    return this.request('GET', `${this.paths.guardrailsPolicyRoot(resolveKey(collectionKey))}/`);
  }

  /**
   * Replace a collection's guardrails policy with a new version. Only the fields that
   * are set are sent; a `mode` left out keeps the collection's mode. An unknown field
   * throws before anything is sent.
   */
  async updateGuardrailsPolicy(
    collectionKey: CollectionRef,
    payload: GuardrailsPolicyBody,
  ): Promise<GuardrailsPolicy> {
    return this.request('PUT', `${this.paths.guardrailsPolicyRoot(resolveKey(collectionKey))}/`, {
      jsonBody: guardrailsPolicyBody(payload),
    });
  }

  /** List a collection's retained held revisions, newest first. `params` carries `limit` (at most 200) and `offset`. */
  async listHeldRevisions(
    collectionKey: CollectionRef,
    options?: { status?: HeldRevisionStatus; params?: Record<string, any> },
  ): Promise<HeldRevisionList> {
    const params = { ...options?.params };
    if (options?.status !== undefined) {
      params.status = options.status;
    }
    return this.request('GET', `${this.paths.guardrailsHeldRoot(resolveKey(collectionKey))}/`, {
      params,
    });
  }

  /** Publish a held revision; it is re-evaluated under the live policy first. Never retried automatically. */
  async releaseHeldRevision(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
    revisionKey: RevisionRef,
  ): Promise<HeldRevisionDecision> {
    const root = this.paths.revisionGuardrailsRoot(
      resolveKey(collectionKey),
      resolveKey(resourceKey),
      resolveKey(revisionKey),
    );
    return this.transport.request('POST', `${root}/release/`, { allowRetries: false });
  }

  /** Reject a held revision; it is never published. `reason` is at most 500 characters. */
  async rejectHeldRevision(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
    revisionKey: RevisionRef,
    options?: { reason?: string },
  ): Promise<HeldRevisionDecision> {
    const root = this.paths.revisionGuardrailsRoot(
      resolveKey(collectionKey),
      resolveKey(resourceKey),
      resolveKey(revisionKey),
    );
    return this.transport.request('POST', `${root}/reject/`, {
      jsonBody: options?.reason === undefined ? undefined : { reason: options.reason },
      allowRetries: false,
    });
  }

  /** Reject up to 50 held revisions. Each item succeeds or fails on its own. */
  async rejectHeldRevisions(
    collectionKey: CollectionRef,
    items: readonly HeldRevisionRef[],
    options?: { reason?: string },
  ): Promise<GuardrailsBatchResult> {
    const body: Record<string, unknown> = { items: heldItems(items) };
    if (options?.reason !== undefined) {
      body.reason = options.reason;
    }
    return this.transport.request(
      'POST',
      `${this.paths.guardrailsHeldRoot(resolveKey(collectionKey))}/reject/`,
      { jsonBody: body, allowRetries: false },
    );
  }

  /** Screen up to 50 held revisions again; each is published only if `clean`. */
  async rescreenHeldRevisions(
    collectionKey: CollectionRef,
    items: readonly HeldRevisionRef[],
  ): Promise<GuardrailsBatchResult> {
    return this.transport.request(
      'POST',
      `${this.paths.guardrailsHeldRoot(resolveKey(collectionKey))}/rescreen/`,
      { jsonBody: { items: heldItems(items) }, allowRetries: false },
    );
  }

  /** Read a collection's review backlog and this hour's screening budget. */
  async getGuardrailsUsage(collectionKey: CollectionRef): Promise<GuardrailsUsage> {
    return this.request('GET', `${this.paths.guardrailsUsageRoot(resolveKey(collectionKey))}/`);
  }

  /**
   * List what the environment holds for a person to review, newest first. `kind` is
   * `held` (the default) or `needs_review`; `status` applies to `held` only.
   * `params` carries `limit` (at most 100) and `offset`.
   */
  async listGuardrailsReviewQueue(options?: {
    kind?: 'held' | 'needs_review';
    collection?: CollectionRef;
    status?: HeldRevisionStatus;
    params?: Record<string, any>;
  }): Promise<GuardrailsReviewQueue> {
    const params = { ...options?.params };
    if (options?.kind !== undefined) params.kind = options.kind;
    if (options?.collection !== undefined) params.collection = resolveKey(options.collection);
    if (options?.status !== undefined) params.status = options.status;
    return this.request('GET', `${this.paths.guardrailsReviewRoot()}/`, { params });
  }

  /** Read the team view of a revision: provenance, findings and review state. */
  async getRevisionGuardrails(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
    revisionKey: RevisionRef,
  ): Promise<RevisionGuardrails> {
    const root = this.paths.revisionGuardrailsRoot(
      resolveKey(collectionKey),
      resolveKey(resourceKey),
      resolveKey(revisionKey),
    );
    return this.request('GET', `${root}/`);
  }

  /**
   * Vouch for a record's published content: a revision with the same data is created
   * and published, with the caller as its origin. Never retried automatically.
   */
  async markResourceReviewed(
    collectionKey: CollectionRef,
    resourceKey: ResourceRef,
  ): Promise<MarkReviewedResult> {
    const root = this.paths.resourceGuardrailsRoot(
      resolveKey(collectionKey),
      resolveKey(resourceKey),
    );
    return this.transport.request('POST', `${root}/mark-reviewed/`, { allowRetries: false });
  }

  /** Read the wording the API uses for findings, states and writers. */
  async getGuardrailsCatalog(): Promise<GuardrailsCatalog> {
    return this.request('GET', `${this.paths.guardrailsCatalogRoot()}/`);
  }

  // ------------------------------------------------------------------ //
  // Webhooks
  // ------------------------------------------------------------------ //

  /**
   * List the environment's webhook endpoints, newest first. Each item carries
   * `stats_24h`; secrets are never included. `params` carries `status` (`active`,
   * `paused` or `disabled`), `limit` (at most 200) and `offset`.
   */
  async listWebhookEndpoints(params?: Record<string, any>): Promise<WebhookEndpointList> {
    return this.request('GET', `${this.paths.webhooksRoot()}/endpoints/`, { params });
  }

  /**
   * Create a webhook endpoint.
   *
   * The answer carries the signing `secret`, which is not enumerable: read it as
   * `created.secret`, and read it again later with {@link getWebhookEndpointSecret}.
   * An environment holds at most 20 endpoints ({@link WebhookEndpointLimitExceededError}).
   * A `content` endpoint also needs read access to the content it will deliver.
   */
  async createWebhookEndpoint(
    request: WebhookEndpointCreateRequest,
  ): Promise<WebhookEndpointCreated> {
    const created = await this.transport.request(
      'POST',
      `${this.paths.webhooksRoot()}/endpoints/`,
      {
        jsonBody: webhookEndpointBody(request),
        allowRetries: false,
      },
    );
    return hideSecret(created);
  }

  /** Read one webhook endpoint. It carries neither the secret nor `stats_24h`. */
  async getWebhookEndpoint(endpointId: string): Promise<WebhookEndpoint> {
    return this.request('GET', `${this.paths.webhookEndpointRoot(endpointId)}/`);
  }

  /**
   * Change the given fields of an endpoint and leave the rest alone.
   *
   * `status: 'active'` resumes a paused or disabled endpoint and clears its failure
   * streak; events that happened meanwhile are not sent, but failed deliveries can be
   * sent again with {@link recoverWebhookDeliveries}.
   */
  async updateWebhookEndpoint(
    endpointId: string,
    changes: WebhookEndpointUpdateRequest,
  ): Promise<WebhookEndpoint> {
    return this.request('PATCH', `${this.paths.webhookEndpointRoot(endpointId)}/`, {
      jsonBody: webhookEndpointBody(changes),
    });
  }

  /**
   * Delete an endpoint and its pending deliveries. Its finished deliveries and
   * attempts stay in the event log for 30 days, with `endpoint.deleted` true.
   */
  async deleteWebhookEndpoint(endpointId: string): Promise<void> {
    await this.request('DELETE', `${this.paths.webhookEndpointRoot(endpointId)}/`, {
      parseJson: false,
    });
  }

  /**
   * List an endpoint's deliveries, newest first, each with the event it carries.
   * `params` carries `limit` (at most 200) and `offset`.
   */
  async listWebhookEndpointDeliveries(
    endpointId: string,
    params?: Record<string, any>,
  ): Promise<WebhookEndpointDeliveryList> {
    return this.request('GET', `${this.paths.webhookEndpointRoot(endpointId)}/deliveries/`, {
      params,
    });
  }

  /**
   * Read the endpoint's current signing secret: the newest, during a rotation. Needs
   * `webhooks:update`. `secret` is not enumerable: read it as `response.secret`.
   */
  async getWebhookEndpointSecret(endpointId: string): Promise<WebhookSecret> {
    const response = await this.request(
      'GET',
      `${this.paths.webhookEndpointRoot(endpointId)}/secret/`,
    );
    return hideSecret(response);
  }

  /**
   * Create a new signing secret and return it.
   *
   * The previous secret stays valid for 24 hours, and deliveries carry a signature for
   * each valid secret; with `expire_previous_now` it stops at once. Needs
   * `webhooks:update`. `secret` is not enumerable: read it as `rotation.secret`.
   */
  async rotateWebhookEndpointSecret(
    endpointId: string,
    options?: { expire_previous_now?: boolean },
  ): Promise<WebhookSecretRotation> {
    const response = await this.transport.request(
      'POST',
      `${this.paths.webhookEndpointRoot(endpointId)}/secret/rotate/`,
      {
        jsonBody: { expire_previous_now: options?.expire_previous_now ?? false },
        allowRetries: false,
      },
    );
    return hideSecret(response);
  }

  /**
   * Send a sample event of `eventType` to this endpoint only, with `test` true in the
   * envelope. It is sent whatever the endpoint's event types and collection filter,
   * but the endpoint must be active ({@link WebhookEndpointNotActiveError}).
   */
  async sendWebhookTestEvent(endpointId: string, eventType: string): Promise<WebhookTestEvent> {
    return this.transport.request('POST', `${this.paths.webhookEndpointRoot(endpointId)}/test/`, {
      jsonBody: { event_type: eventType },
      allowRetries: false,
    });
  }

  /**
   * Send again the endpoint's failed deliveries created at or after `since`.
   *
   * Each becomes a new pending delivery of the same event. One call queues at most
   * 10,000 deliveries; when `more` is true, call again with the same `since`. `since`
   * is an ISO 8601 time within the last 30 days; a time without a zone is read as UTC.
   */
  async recoverWebhookDeliveries(
    endpointId: string,
    since: string | Date,
  ): Promise<WebhookRecovery> {
    return this.transport.request(
      'POST',
      `${this.paths.webhookEndpointRoot(endpointId)}/recover/`,
      {
        jsonBody: { since: since instanceof Date ? since.toISOString() : since },
        allowRetries: false,
      },
    );
  }

  /**
   * List the events of the last 30 days, newest first, with `delivery_counts`.
   * `params` carries `type`, `endpoint` (an endpoint `id`), `status` (`pending`,
   * `succeeded` or `dead`), `test`, `after`, `before` (ISO 8601), `limit` (at most 200)
   * and `offset`.
   */
  async listWebhookEvents(params?: WebhookEventListParams): Promise<WebhookEventList> {
    return this.request('GET', `${this.paths.webhooksRoot()}/events/`, { params });
  }

  /** Read one event with its envelope and all its deliveries, oldest first. */
  async getWebhookEvent(eventId: string): Promise<WebhookEventDetail> {
    return this.request('GET', `${this.paths.webhookEventRoot(eventId)}/`);
  }

  /**
   * List every attempt to deliver the event, across endpoints, oldest first. `params`
   * carries `limit` (at most 200) and `offset`.
   */
  async listWebhookEventAttempts(
    eventId: string,
    params?: Record<string, any>,
  ): Promise<WebhookAttemptList> {
    return this.request('GET', `${this.paths.webhookEventRoot(eventId)}/attempts/`, { params });
  }

  /**
   * Send the event again as a new delivery, with the same event `id`.
   *
   * With `endpoint_id` the event goes to that endpoint. Without it, the event goes to
   * every endpoint that had a delivery of it and is active and subscribed to it now;
   * the others are listed in `skipped`.
   */
  async redeliverWebhookEvent(
    eventId: string,
    options?: { endpoint_id?: string },
  ): Promise<WebhookRedeliveryResult> {
    return this.transport.request('POST', `${this.paths.webhookEventRoot(eventId)}/redeliver/`, {
      jsonBody: options?.endpoint_id !== undefined ? { endpoint_id: options.endpoint_id } : {},
      allowRetries: false,
    });
  }

  /** List the event-type catalogue with the JSON Schema of each payload mode. */
  async listWebhookEventTypes(): Promise<WebhookEventTypeList> {
    return this.request('GET', `${this.paths.webhooksRoot()}/event-types/`);
  }

  private fileRoot(collectionKey: CollectionRef, resourceKey: ResourceRef): string {
    return this.paths.fileRoot(resolveKey(collectionKey), resolveKey(resourceKey));
  }
}
