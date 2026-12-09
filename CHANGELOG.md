# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.11.0] - 2026-12-09

### Added

- **`Secure-V2` request signing** for `SecureKeyAuth`. The signature covers the method, path, query string, `Content-Type` and `If-Match` headers, body hash, timestamp and a random nonce, and is sent with `X-Fox-Date` and `X-Fox-Nonce`. A new timestamp, nonce and signature are made for every attempt, retries included. `SecureKeyAuth` takes `signatureVersion: 'v1' | 'v2'`.
- `RequestData.headers`: the headers a request is sent with, so an auth strategy can sign them.

### Changed

- `ManagementClient` signs with `Secure-V2` when it is given a `SecureKeyAuth` without an explicit `signatureVersion`. Pass `signatureVersion: 'v1'` to keep the earlier scheme. `FluxClient` signs with `v1`, and throws when given a `SecureKeyAuth` with `signatureVersion: 'v2'`, which Flux does not accept.
- `SecureKeyAuth` checks the private key when it is created and throws `FoxnoseAuthError` unless it is an ECDSA P-256 key. An unreadable key used to fail only at the first request.
- With `Secure-V2`, a request with an empty `If-Match` header throws `FoxnoseAuthError` before it is sent: the server refuses an empty `If-Match`.
- With `Secure-V2`, a query string with a malformed percent-escape, a query name or value that is not UTF-8 once decoded, and a path that is not UTF-8 once decoded throw `FoxnoseAuthError` before the request is sent, since the server refuses them. A CR or LF in a signed header value also throws `FoxnoseAuthError`.

### Fixed

- Request headers are merged without regard to letter case, so a per-call `content-type` replaces the default `Content-Type` instead of being sent beside it.

## [0.10.0] - 2026-12-07

### Added

- `PlanDetails.file_units_enabled` and `PlanDetails.file_units_allowance`: the file processing terms of the current billing period, on the active plan of `getOrganizationPlan()`. `file_units_allowance` is `null` when file units are unlimited or not enabled.

### Changed

- `FilesQuotaExceededError` thrown by `FluxClient` now carries `axis`, `reason`, `usedUnits`, `includedUnits`, `capUsd`, `windowResetsAt` and `upgradeUrl` or `raiseCapUrl`, as Flux returns them. A refusal to a tenant token still carries the code only.

## [0.9.0] - 2026-12-03

### Added

- **Tenant tokens.** `signTenantToken(privateKey, options)` signs an `fxt_` token for one end user with a tenant signing key's private key (ES256, 64-byte `R || S` signature, the claim set of the Flux API reference). `generateTenantSigningKey()` makes a P-256 key pair locally, so the private key never has to leave your backend; its `privateKey` is not enumerable. Options that break a rule every token must follow throw.
- `TenantTokenSource` caches the token a `mint` function returns, mints a new one 60 seconds before expiry, and shares one in-flight mint between concurrent callers. One source serves one end user: a minted token for another signing key, environment, `sub`, anchors or narrowing claims, or with a narrowing claim that is not a list of strings, is refused and not sent.
- `TenantTokenAuth` sends the token with `FluxClient`; on a `401` with `error="invalid_token"` it mints again and sends the request once more. `tenantTokenFetch(mint)` returns a `fetch` with the same behaviour for HTTP clients that take one, such as the MCP TypeScript SDK's `StreamableHTTPClientTransport`.
- **Tenant signing keys and limits** on `ManagementClient`: `listTenantSigningKeys`, `createTenantSigningKey`, `getTenantSigningKey`, `updateTenantSigningKey`, `deleteTenantSigningKey`, `addTenantTokenRevocation`, `getTenantLimits`, `updateTenantLimits`. The `private_key` of a create response is not enumerable. Each limit must be an integer or `null`, and throws before sending otherwise. `not_before` takes `'now'`, a `Date` or an ISO 8601 date and time with a UTC offset (a calendar date, `T` or a space, then the time), and a revocation's `before` the latter two; any other value, including a date, time or offset that does not exist, throws before sending.
- **Guardrails** on `ManagementClient`: `getGuardrailsPolicy`, `updateGuardrailsPolicy` (unknown fields throw; only set fields are sent), `listHeldRevisions`, `releaseHeldRevision`, `rejectHeldRevision`, `rejectHeldRevisions`, `rescreenHeldRevisions`, `getGuardrailsUsage`, `listGuardrailsReviewQueue`, `getRevisionGuardrails`, `markResourceReviewed` and `getGuardrailsCatalog`, with typed responses.
- `getResourceGuardrailsSummary` and `getRevisionGuardrailsSummary` read the `guardrails` object of records and revisions as typed summaries, and throw `TypeError` when a field, or a field of an `untrusted_fields` entry, has the wrong type, or when a boolean or list field (`untrusted`, `needs_review`, `held`, `untrusted_fields`, and a revision's `tainted_paths` and `reasons`) is missing or `null`. The field itself is unchanged.
- **Trust metadata on Flux reads:** `getRecordTrust` (`_sys.trust`), `getFileTrust` (a files record's `data.trust`, whatever the collection names its file block) and `getUntrustedFields`. Every field the server sends is required: trust metadata that is missing one, or is otherwise malformed, throws `MalformedTrustMetadataError`. An unrecognised version, source, provenance or verdict (or file processing) taints every field of `data`. A files record is known by a file trust object with source `end_user_upload` or by its file block (`file` with `processing`, whatever its `uuid`, another key with `uuid`, `processing` and `tainted_paths`, or an object with `processing` whose `uuid` is `data.trust.upload`); its `upload` must be the `uuid` of a file block in the record, its `processing` `agent_ready` exactly when that block's is, its boxes four ordered page fractions, and a flag's scope `line`, `page` or `region`. `_sys.trust` carries `verdict` and `reasons` together or neither (never `null`), a verdict when `screened` is true, and one writer per tainted path (sources only for tainted paths), and lists no paths when its `provenance` is `unknown`; an unknown verdict is not recognised. A file block's `uuid` binds `upload` only as a non-empty string.
- `provenance` option on `FluxClient.createResource` and `updateResource` declares untrusted fields for the collection's guardrails.
- `APIInfo.trust_delivery`.
- An `AuthStrategy` may implement `refreshAfterUnauthorized(status, headers, failedAuthorization)`, where `failedAuthorization` is the `Authorization` header the strategy sent (its name in any letter case); returning `true` sends the request once more.

## [0.8.0] - 2026-11-17

### Added

- **Outbound webhooks** on `ManagementClient`, with typed responses:
  - Endpoints: `listWebhookEndpoints` (items carry `stats_24h`), `createWebhookEndpoint`, `getWebhookEndpoint`, `updateWebhookEndpoint`, `deleteWebhookEndpoint`, `listWebhookEndpointDeliveries`.
  - Signing secrets: `getWebhookEndpointSecret`, `rotateWebhookEndpointSecret`.
  - Test and recovery: `sendWebhookTestEvent`, `recoverWebhookDeliveries`.
  - Event log: `listWebhookEvents`, `getWebhookEvent`, `listWebhookEventAttempts`, `redeliverWebhookEvent`, and `listWebhookEventTypes` for the catalogue with JSON Schemas.
- `WebhookEndpointNotFoundError` (404 `webhook_endpoint_not_found`), `WebhookEventNotFoundError` (404 `webhook_event_not_found`), `WebhookEndpointLimitExceededError` (409 `limit_exceeded`), `WebhookEndpointNotActiveError` (409 `endpoint_not_active`, with `reason` and `skipped`) and `WebhookEndpointNotSubscribedError` (409 `endpoint_not_subscribed`, with `skipped`), subclasses of `FoxnoseAPIError`.
- The signing `secret` of a response is a non-enumerable property: `console.log`, `JSON.stringify`, `util.inspect` and a spread leave it out, and `response.secret` still returns it. The SDK does not verify signatures: deliveries follow Standard Webhooks, so use a Standard Webhooks library.

## [0.7.0] - 2026-11-17

### Added

- **FoxNose Files** on `ManagementClient`, with typed responses:
  - Upload links: `listUploadLinks`, `createUploadLink`, `getUploadLink`, `revokeUploadLink`.
  - A record's file: `getFileAnalysis`, `approveFile`, `rejectFile`, `reanalyzeFile`.
  - Short-lived download links: `getFileOriginal`, `getFileSafeCopy`, `getFilePage`, and `getFilePageDetail` for one page's image, withheld regions, tables and text.
  - Collection and environment: `listFileTombstones`, `getFilesPolicy`, `updateFilesPolicy`, `listFileReviewQueue`.
- **File uploads** on `FluxClient`: `createUploadSignature` and `getUploadStatus`, with `UploadSignature` and `UploadStatus` types.
- `patchOrganization`, `patchCollection` and `patchComponent` on `ManagementClient` write only the fields they are given.
- `getMyPermissions` on `ManagementClient` reads what the caller may do in the environment, with `MyPermissions`, `ContentTypeAccess` and `EnvironmentAccess` types.
- `RevisionSummary.schema_version_number` and `RevisionSummary.file`.
- `ResourceSummary` types `name_is_auto` and `file`, and on a record of a files collection `owner`, `status`, `progress`, `analysis_state`, `thumbnail_url`, `file_info`, `verdict` and `verdict_reasons`.
- `parseFindingEvidence` reads the text a `hidden_text` or `low_legibility_text` finding holds, with `FileTextEvidence.parts` for the text of each zone.
- `OrganizationSummary.is_verified` and `verification_method`.
- `FilesQuotaExceededError` (HTTP 402 `files_quota_exceeded`), a subclass of `FoxnoseAPIError`, with `axis`, `reason`, `usedUnits`, `includedUnits`, `capUsd`, `windowResetsAt`, `upgradeUrl` and `raiseCapUrl`.
- `FilesQuotaUnavailableError` (HTTP 503 `files_quota_unavailable`) with `retryAfter`.
- `FileDownloadOptions.origin` (`FileOrigin`): where a record's file came from.
- `ResourceSummary.guardrails` and `RevisionSummary.guardrails`: the trust summary where the API computes one.

### Changed

- `RevisionSummary.schema_version` is `string | null`: it is `null` when the schema version is gone.

### Fixed

- An API error whose body carries only `code` (for example a missing upload link) reports it as `errorCode`.

## [0.6.1] - 2026-09-10

### Fixed

- `data_validation_error` (HTTP 422) now raises `ContentValidationFailedError` instead of a bare `FoxnoseAPIError`. This is the code a Flux resource write returns for a schema violation, so the most common way to hit one was not matched by `instanceof ContentValidationFailedError`, and callers had to check `statusCode === 422` instead. The `errors` list and `errorsTruncated` flag are populated from the same detail payload as `content_validation_failed`, and `errorCode` still reports what the server sent.

## [0.6.0] - 2026-08-10

### Added

- `FluxClient.search()` accepts a third `options: { params?: Record<string, any> }`
  argument, forwarded as query-string parameters (e.g. `truncate_text`). Additive:
  `search()` had no escape hatch for query parameters before this.
- `vectorSearch`, `vectorFieldSearch`, `hybridSearch`, and `boostedSearch` accept a
  `queryParams` option, forwarded to the query string of the underlying `search()`
  call. Named `queryParams` rather than `params` because these option objects
  already funnel unknown keys into the JSON body via `mergeExtra` — an explicit
  `params` field would have silently rerouted an existing `params` body extra to
  the query string. `mergeExtra` now throws if handed a `truncate_text` body
  extra, naming `queryParams` as the correct place for it.
- `APIFolderSummary` (and its `APICollectionSummary` alias) now types the
  cross-parent read address fields returned by the Management API for a
  strict-reference collection's connection to an API: `unscoped_levels`,
  `unscoped_ancestors`, `expose_owner`, `flat_route` (undocumented, exported as
  `FlatRouteSummary`), and `flat_routes` (exported as `FlatRoute[]`). The first
  three are required (present on every connection observed); `flat_route` and
  `flat_routes` are optional and nullable, since both were observed `null`.
- `ApiFolderOptions` — and therefore `addApiCollection`, `updateApiCollection`,
  and the deprecated `addApiFolder` / `updateApiFolder` twins, which now share
  one payload serializer — accept `unscopedLevels` / `unscopedAncestors` to
  configure cross-parent read addresses. Not validated client-side: the server
  rejects a level with no corresponding ancestor.

- **Flux API key bearer tokens.** An opaque `fxk_` credential bound to a Flux
  API key, for hosted MCP connectors that accept only a token value and send it
  as `Authorization: Bearer <token>` — the Claude API's `mcp_servers` among
  them. Those clients cannot choose a scheme, so `Simple` and `Secure` are not
  reachable from them and every authentication-required Flux API was out of
  reach, taking MCP writes with it.
  - `ManagementClient.issueFluxApiKeyBearerToken(key)` — issues or replaces the
    token and returns the plaintext. **Returned only here, and only once**: the
    service stores a hash, so a lost token is re-issued, not recovered.
  - `ManagementClient.revokeFluxApiKeyBearerToken(key)` — revokes it. The key,
    its role and its `Simple`/`Secure` credentials are untouched, which is also
    true of a re-issue: that is what makes this a way to cut off a connector
    without recreating a key.
  - `FluxAPIKeyBearerToken` type for the one-time response.
  - `FluxAPIKeySummary` gains optional `bearer_token_prefix` and
    `bearer_token_issued_at`. Optional for compatibility with servers that
    predate the feature; the prefix is the first 12 characters, enough to
    recognise a token in a config file and never enough to use one.

  Requires a server with bearer-token support; against an older one the two new
  methods return 404.

### Changed

- **Potentially breaking for source that builds `APIFolderSummary` /
  `APICollectionSummary` as an object literal**: `unscoped_levels`,
  `unscoped_ancestors`, and `expose_owner` are now required fields on these
  types (matching the server, which always sends them), not optional. Code
  that constructs one of these objects by hand — e.g. in a test fixture or
  mock — will fail to compile until it supplies the three fields; values
  received from the API and merely read are unaffected. The Python SDK is
  not affected: its equivalent fields carry defaults.

### Fixed

- The deprecated `addApiFolder` / `updateApiFolder` no longer risk silently
  discarding new `ApiFolderOptions` fields — all four API-collection-association
  writers now build their request body through one shared serializer instead of
  four independent field allowlists.

## [0.5.1] - 2026-07-24

### Added

- `APIInfo` now types three previously-undocumented fields on the Management API
  "API" object, all optional for forward/backward compatibility with older
  servers:
  - `mcp_enabled?: boolean` — whether the MCP endpoint is exposed (default true)
  - `router_introspection_enabled?: boolean` — whether router introspection is
    exposed (default true)
  - `cors_origins?: string[]` — allowed browser origins for cross-origin reads
    (empty = off, `["*"]` = any origin); server-validated and normalized. Covers
    public read traffic only — writes still require a key.
  Setting these via `createApi` / `updateApi` already worked (the payload is
  passed through); this only adds the types.

## [0.5.0] - 2026-07-22

### Added

- Flux write methods on `FluxClient`:
  - `createResource(folderPath, data, { key })` — create and immediately publish a
    resource; optional `key` is an external deduplication identifier. Returns
    `resource_key`, `revision_key`, `write_units`, `published`.
  - `updateResource(folderPath, resourceKey, data)` — full-document replace that
    publishes a new revision.
  - Both work with nested collection paths (e.g. `users/usr_1/memories`), require a
    write-capable key, and are never retried automatically.
- Typed write errors, all subclasses of `FoxnoseAPIError`:
  `CollectionNotWritableError` (403), `ExternalIdConflictError` (409),
  `ContentValidationFailedError` (422, with `errors` and `errorsTruncated`), and
  `UpstreamError` (502). Exported from the package root.

### Changed

- `UsageBreakdown` now exposes `projects`, `resources`, and `users`.

## [0.4.0] - 2026-07-16

### Added

- Collection API surface: `createCollection`, `listCollections`, `updateCollection`,
  `deleteCollection`, `getCollectionTree`, `getCollectionModel`, `listCollectionVersions`,
  and related methods on `ManagementClient`, plus `Collection`-prefixed types
  (`CollectionSummary`, `CollectionList`, `CollectionRef`, ...).
- Nested fields and Components: `nestedFieldMeta()` helper and `NestedFieldMeta`
  interface for building the `meta` block of a Collection nested field, with
  camelCase inputs mapped to the wire shape.
- `ManagementClient.syncCollectionComponent()` for advancing pinned Component
  versions, with response types `SyncComponentResponse`, `SyncComponentSkippedItem`,
  and `ComponentSyncConflictDetail`.
- Typed billing exceptions, all extending `FoxnoseAPIError`:
  - `SpendCapExceededError` (HTTP 402) — `capUsd`, `cycleResetsAt`, `raiseCapUrl`.
  - `PlanExhaustedError` (HTTP 402) — `axis`, `windowResetsAt`, `upgradeUrl`.
  - `PlanLimitExceededError` (HTTP 403) — `entity`, `limit`, `current`, `upgradeUrl`.
  - `RateLimitExceededError` (HTTP 429) — `retryAfter`.

### Changed

- Renamed the `Folder` concept to `Collection` across the Management API surface.
  Wire payloads are unchanged.

### Deprecated

- `Folder`-prefixed methods and types are retained as aliases for the equivalent
  `Collection` members and log a one-time warning on first use.
