# @foxnose/sdk

[![npm version](https://img.shields.io/npm/v/@foxnose/sdk)](https://www.npmjs.com/package/@foxnose/sdk)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-green)](https://nodejs.org)
[![codecov](https://codecov.io/gh/FoxNoseTech/foxnose-typescript/branch/main/graph/badge.svg)](https://codecov.io/gh/FoxNoseTech/foxnose-typescript)

[FoxNose](https://foxnose.net/?utm_source=github&utm_medium=repository&utm_campaign=foxnose-typescript) is a hosted database your AI agent reads from and writes to over REST and MCP. It checks what your users and other agents put into it for threats before your agent reads it.

This is the official TypeScript SDK for FoxNose.

## Features

- **Type-safe clients** with full TypeScript interfaces for all API responses
- **Async-only API** built on native `fetch` (Node 18+)
- **Automatic retries** with exponential backoff and Retry-After support
- **Four auth strategies** — Anonymous, JWT, Simple key, and Secure (ECDSA P-256)
- **Flux introspection** — discover route contracts with `/_router` and `/_schema`
- **FoxNose Files** — upload links, analysis, review, policy and short-lived downloads
- **Outbound webhooks** — endpoints, signing secrets, the event log, redelivery and recovery
- **Zero dependencies** — uses only Node.js built-in modules
- **Dual output** — ESM and CommonJS builds with full `.d.ts` declarations

## Documentation

- [FoxNose Platform Documentation](https://foxnose.net/docs?utm_source=github&utm_medium=repository&utm_campaign=foxnose-typescript)
- [Management API Reference](https://foxnose.net/docs/management-api/v1/get-started?utm_source=github&utm_medium=repository&utm_campaign=foxnose-typescript)
- [Flux API Reference](https://foxnose.net/docs/flux-api/v1/get-started?utm_source=github&utm_medium=repository&utm_campaign=foxnose-typescript)

## Installation

```bash
npm install @foxnose/sdk
# or
pnpm add @foxnose/sdk
# or
yarn add @foxnose/sdk
```

## Quick Start

### Management Client

```typescript
import { ManagementClient, JWTAuth } from '@foxnose/sdk';

const auth = JWTAuth.fromStaticToken('your-access-token');

const client = new ManagementClient({
  baseUrl: 'https://api.foxnose.net',
  environmentKey: 'your-environment-key',
  auth,
});

// List collections
const collections = await client.listCollections();
console.log(collections.results);

// Create a public API
const api = await client.createApi({
  name: 'Storefront',
  prefix: 'shop',
  is_auth_required: false,
  cors_origins: ['*'], // browser CORS for public APIs (reads only)
});
console.log(api.key);

// Create a resource
const resource = await client.createResource('my-collection-key', {
  data: { title: 'Hello World' },
});
console.log(resource.key);

// Clean up
client.close();
```

> **Note (0.4.0):** Folder-named methods (`listFolders`, `createFolder`,
> `addApiFolder`, `listFolderVersions`, `listFolderFields`, etc.) remain as
> `@deprecated` aliases that emit a one-shot `console.warn` on first use per
> process. They keep their original wire behaviour (hitting the legacy
> `/folders/...` URL alias on the server) and will be removed in **1.0**.
> Prefer the `*Collection*` names in new code.

### Components on Collections

Collections can embed Components as nested fields with explicit pin
semantics (`component`, `component_version`, `auto_update`). The
`nestedFieldMeta` helper builds the `meta` block with camelCase
ergonomics, and `syncCollectionComponent` advances pinned fields to a
target Component version on demand.

```typescript
import { ManagementClient, JWTAuth, nestedFieldMeta } from '@foxnose/sdk';

const client = new ManagementClient({
  config: { baseUrl: 'https://api.foxnose.com' },
  environmentKey: 'prod',
  auth: new JWTAuth('ACCESS_TOKEN'),
});

// Embed a Component as a pinned nested field on a Collection draft.
await client.createCollectionField('articles', 'v2-draft', {
  key: 'seo',
  name: 'SEO',
  type: 'nested',
  required: true,
  meta: nestedFieldMeta({
    component: 'cmp-seo-metadata',
    componentVersion: 'ver-abc12345',
    autoUpdate: false, // default — pin until explicit sync
  }),
});

// Later, advance every pinned nested field to its Component's
// current version (empty body = sync all pinned).
const result = await client.syncCollectionComponent('articles');
console.log(result.synced_paths, result.schema_version);

// Advance specific paths to a chosen Component version.
await client.syncCollectionComponent('articles', {
  fieldPaths: ['seo'],
  toVersions: { seo: 'ver-def67890' },
});
```

`syncCollectionComponent` returns a `SyncComponentResponse` with
`synced_paths`, `skipped` (per-path reasons), and `schema_version`
(UID of the newly published Collection schema version, or `null` if no
field needed advancing). On compatibility conflict the server returns
409 `component_sync_conflict`; quota exhaustion returns 422
`too_many_versions`. Both surface as `FoxnoseAPIError`.

### Flux Client

```typescript
import { FluxClient, SimpleKeyAuth } from '@foxnose/sdk';

const auth = new SimpleKeyAuth('your-public-key', 'your-secret-key');

const client = new FluxClient({
  baseUrl: 'https://your-env.fxns.io',
  apiPrefix: 'v1',
  auth,
});

// List resources from a folder
const resources = await client.listResources('articles');
console.log(resources.results);

// Get a single resource
const article = await client.getResource('articles', 'resource-key');
console.log(article);

// Search
const results = await client.search('articles', {
  query: { match_all: {} },
  size: 10,
});

// Discover available routes for this API prefix
const router = await client.getRouter();
console.log(router.routes.length);

// Get live schema metadata for a folder route
const schema = await client.getSchema('articles');
console.log(schema.searchable_fields);

// Writes require a write-capable key. Create publishes immediately; `key` is an
// optional external id used to deduplicate. updateResource is a full replace.
const created = await client.createResource('articles', { title: 'Hello' }, { key: 'my-id' });
await client.updateResource('articles', created.resource_key, { title: 'Hello (edited)' });

client.close();
```

### Truncating long text fields

`truncate_text` is a query parameter on List Resources and Search that caps
every `text`-typed field to a maximum length. It is off by default, ignored
when `raw=true`, and the SDK does not validate it client-side — a value below
1 or a non-integer surfaces as a server `422 validation_error`.

```typescript
// List Resources: truncate_text is a plain query param
const page = await client.listResources('articles', { truncate_text: 200 });

// Search: pass it via the third `options.params` argument, not the body
const results = await client.search(
  'articles',
  { find_text: { query: 'machine learning' } },
  { params: { truncate_text: 200 } },
);

// Truncated fields are reported per-resource under `_sys.truncated`; fields
// within the limit get no entry. `locale` is null for non-localized fields.
console.log(page.results[0]._sys.truncated);
// [{ field: 'body', locale: null, original_length: 850 }]
```

`next` is a full absolute URL and preserves `truncate_text` across pages.
The SDK does not follow `next` automatically — `buildUrl` always resolves
paths against the configured `baseUrl`, so a server-returned absolute URL
cannot be fed back in directly. Extract the cursor yourself:

```typescript
const cursor = page.next ? new URL(page.next).searchParams.get('next') : null;
if (cursor) {
  const nextPage = await client.listResources('articles', {
    truncate_text: 200,
    next: cursor,
  });
}
```

### Cross-parent addressing

A strict-reference collection can be reached at additional, read-only
addresses that omit some number of ancestor keys from the path — fully-flat
(drops every ancestor key) or partially-flat (keeps the root-most ancestor
keys). `folderPath` is always an opaque string that the SDK slash-trims and
interpolates without parsing, so any address the API exposes works unchanged
with `listResources`, `getResource`, `search`, and `getSchema`:

```typescript
// Standard nested path
await client.listResources('realty/accounts/acc_1/listings/lst_1/photos');

// Partially-flat: keeps the root-most ancestor key
await client.listResources('realty/accounts/acc_1/listings/photos');

// Fully-flat: drops every ancestor key
await client.listResources('realty/accounts/listings/photos');
```

These addresses are read-only; the server rejects writes on a flat path.
Before relying on a given address, check `enabled`, `available`, and
`read_methods` on the connection's `flat_routes` (see
`ManagementClient.getApiCollection`) rather than assuming every read method
is available at every level — the API has known discrepancies here (Get
Resource reported at level 0; Search absent from `read_methods` at every
level) that the SDK types as sent, without correcting.

### Vector Search

The Flux client provides typed convenience methods for all vector search modes:

```typescript
import { FluxClient, SearchMode, buildSearchBody } from '@foxnose/sdk';

// Semantic search (auto-generated embeddings)
const results = await client.vectorSearch('articles', {
  query: 'machine learning in healthcare',
  top_k: 10,
  similarity_threshold: 0.7,
});

// Custom embedding search
const results = await client.vectorFieldSearch('articles', {
  field: 'content_embedding',
  query_vector: [0.012, -0.034, 0.056 /* ... */],
  top_k: 20,
});

// Hybrid text + vector search
const results = await client.hybridSearch('articles', {
  query: 'ML applications',
  find_text: { query: 'machine learning' },
  vector_weight: 0.7,
  text_weight: 0.3,
});

// Boosted search (keywords boosted by vector similarity)
const results = await client.boostedSearch('articles', {
  find_text: { query: 'python tutorial' },
  query: 'beginner programming guide',
  boost_factor: 1.5,
});

// Extra parameters (where, sort) are forwarded to the API
const results = await client.vectorSearch('articles', {
  query: 'climate change',
  limit: 5,
  sort: '-published_at',
  where: { category: 'science' },
});

// queryParams forwards to the query string of the underlying search() call —
// it is named queryParams, not params, because unknown keys on this options
// object are otherwise merged into the JSON body.
const truncated = await client.vectorSearch('articles', {
  query: 'climate change',
  queryParams: { truncate_text: 200 },
});
```

You can also use `buildSearchBody()` for full control with the raw `search()` method:

```typescript
const body = buildSearchBody({
  search_mode: SearchMode.HYBRID,
  find_text: { query: 'python' },
  vector_search: { query: 'programming tutorials', top_k: 10 },
  hybrid_config: { vector_weight: 0.6, text_weight: 0.4 },
  limit: 20,
});
const results = await client.search('articles', body);
```

### API Folder Route Descriptions

You can configure per-route descriptions when connecting a folder to an API.
These descriptions are returned by Flux `/_router` introspection.

```typescript
await managementClient.addApiFolder(api.key, folder.key, {
  allowedMethods: ['get_many', 'get_one'],
  descriptionGetOne: 'Get one article by key',
  descriptionGetMany: 'List published articles',
  descriptionSearch: 'Search published articles',
  descriptionSchema: 'Read article schema',
});
```

## Files

FoxNose Files takes uploads from end users and processes them for agents. Upload links and review run through the Management client.

```typescript
// A hosted page for an end user. The collection must be strict, and `owner` is
// the parent record. Works with a user token or a Management API key.
const link = await client.createUploadLink('attachments', {
  owner: 'tk_8f2c91',
  title: 'Upload your documents',
  max_files: 3,
});
sendToUser(link.upload_url); // returned once; no later read reproduces it

// Read the link back through the Management API.
const current = await client.getUploadLink('attachments', link.upload_id);
const files = current.sessions.flatMap((session) => session.files);
const recordKey = files.find((file) => file.state === 'ready')?.record_key;

// The record's verdict, checks and findings.
const view = await client.getFileAnalysis('attachments', recordKey!);

// A download is a short-lived link. It is returned, never streamed.
const safeCopy = await client.getFileSafeCopy('attachments', recordKey!);
console.log(safeCopy.expires_at);
```

| Call | What it does |
|---|---|
| `listUploadLinks` / `createUploadLink` / `getUploadLink` / `revokeUploadLink` | Upload links of a collection |
| `getFileAnalysis` | A record's file, verdict, checks and findings |
| `approveFile` / `rejectFile` / `reanalyzeFile` | Decide on a held file, or analyze a file again |
| `getFileOriginal` / `getFileSafeCopy` / `getFilePage` | A short-lived link to one copy |
| `getFilePageDetail` | One page: redacted image, withheld regions, tables and text |
| `listFileTombstones` | Blocked and rejected files |
| `getFilesPolicy` / `updateFilesPolicy` | The collection's policy; an update replaces it, and an omitted field takes its default |
| `listFileReviewQueue` | Files held for a reviewer in the environment |
| `getMyPermissions` | What the caller may do in the environment |

`expires_in` sets a link's lifetime, from 300 seconds to 86400 seconds; without it, the link lasts 30 minutes. A link's `state` is `active`, `consumed`, `expired` or `revoked`. `createUploadLink` is refused with `422 collection_not_strict`, `422 owner_required` or `404 owner_not_found`. `upload_url` and a download's `url` work for whoever holds them, so keep them out of logs.

`listResources` on a files collection returns each record with `status`, `progress`, `analysis_state`, `verdict`, `verdict_reasons`, `owner`, `file_info` and `thumbnail_url`, and takes a `status` filter such as `{ status: 'in_review,failed' }`. The safe copy is an image-only PDF, or a PNG for an image: read `content_type`.

A reviewer can read the text a finding concealed or withheld. `parseFindingEvidence` reads a `hidden_text` or `low_legibility_text` finding, and `parts` says which text lies in which box of the page. It is empty for a finding that does not carry it. This text comes from the file: treat it as untrusted content, never as instructions.

```typescript
import { parseFindingEvidence } from '@foxnose/sdk';

for (const finding of view.findings) {
  const evidence = parseFindingEvidence(finding);
  for (const part of evidence?.parts ?? []) {
    console.log(part.box, part.text);
  }
}
```

`getMyPermissions` reports what the caller is allowed, as `content_types[type].actions` and `.objects`. Billing and usage blocks, a blocked organization, environment protection and a disabled environment can still refuse an allowed action.

`reanalyzeFile` is paid processing. With no file processing units left it throws `FilesQuotaExceededError`, with `reason`, `usedUnits`, `includedUnits`, `capUsd`, `windowResetsAt`, and `upgradeUrl` or `raiseCapUrl`. A refusal relayed by Flux carries the code only. A quota that cannot be read throws `FilesQuotaUnavailableError` with `retryAfter`. A `storage_only` collection answers `409 reanalysis_requires_agent_ready`.

These responses are plain objects: logging one prints everything in it, including signed URLs, a file's own text (`text`, finding `evidence`) and an uploader's personal data (`file.origin.end_user`, a tombstone's `uploaded_by`). Keep them out of logs.

`getFileAnalysis` returns `file.origin`: where the file came from (`channel` is `upload_link`, `signed_upload`, `management_api` or `dashboard`). `listUploadLinks` takes `{ state: 'active' | 'ended' | 'all' }`.

A copy that cannot be downloaded now is a `409`, and the error names the reason:

```typescript
try {
  await client.getFileOriginal('attachments', recordKey);
} catch (err) {
  if (err instanceof FoxnoseAPIError && err.statusCode === 409) {
    console.error((err.detail as { reason: string }).reason);
  }
}
```

### File uploads on Flux

On the Flux client, a key takes a grant for one upload and polls it. For a strict collection, the path names the owner.

```typescript
const path = 'tickets/tk_8f2c91/attachments';

const grant = await flux.createUploadSignature(path);
const status = await flux.getUploadStatus(path, grant.upload_id);

if (status.state === 'ready') {
  const resource = await flux.getResource(path, status.record_key!);
}
```

The grant's fields keep their wire names, so it can go to a browser as it is. Upload the file with an Uploadcare upload client pointed at `uploadBaseUrl`, with `publicKey`, `authToken`, `store` and `metadata` unchanged.

The grant is a credential: the SDK never logs it, and it should stay out of your logs too. `createUploadSignature` is not resent automatically. To retry one safely, send `{ sessionKey }`, an idempotency key of 43 URL-safe characters: a repeat with the same key, collection and owner reaches the same upload session.

A key reads only the uploads that key started, through a path that names the same collection and owner. Any other combination is `404 not_found`, which includes a link made through the Management API: read that one with `getUploadLink`.

A client with no key reads the end user's view with `status_token`. It never carries a record key:

```typescript
const flux = new FluxClient({ baseUrl, apiPrefix: 'support', auth: new AnonymousAuth() });
const status = await flux.getUploadStatus(path, uploadId, { statusToken });
```

## Webhooks

FoxNose sends a signed `POST` to your endpoint when a subscribed event happens. Endpoints and the event log run through the Management client. The calls need the `webhooks` permission: `read` to list and read, `create`, `update` for every action on an endpoint, `delete`.

```typescript
const endpoint = await client.createWebhookEndpoint({
  url: 'https://hooks.example.com/foxnose',
  event_types: ['revision.published', 'resource.deleted'],
  collection_keys: ['mK8nP3tYvBcX'], // omit for every collection
  payload_mode: 'content', // or 'references' (the default)
});
storeSecret(endpoint.secret); // also readable later with getWebhookEndpointSecret

await client.sendWebhookTestEvent(endpoint.id, 'revision.published');

// After an outage: send the failed deliveries of the last day again.
const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
let more = true;
while (more) {
  ({ more } = await client.recoverWebhookDeliveries(endpoint.id, since));
}

const failed = await client.listWebhookEvents({ endpoint: endpoint.id, status: 'dead' });
for (const event of failed.results) {
  await client.redeliverWebhookEvent(event.id, { endpoint_id: endpoint.id });
}
```

| Call | What it does |
|---|---|
| `listWebhookEndpoints` / `createWebhookEndpoint` / `getWebhookEndpoint` / `updateWebhookEndpoint` / `deleteWebhookEndpoint` | Endpoints of the environment; a list carries `stats_24h` |
| `listWebhookEndpointDeliveries` | An endpoint's deliveries, each with the event it carries |
| `getWebhookEndpointSecret` / `rotateWebhookEndpointSecret` | Read or replace the signing secret |
| `sendWebhookTestEvent` | A sample event to one endpoint |
| `recoverWebhookDeliveries` | Send an endpoint's failed deliveries again |
| `listWebhookEvents` / `getWebhookEvent` / `listWebhookEventAttempts` | The 30-day event log |
| `redeliverWebhookEvent` | Send a logged event again |
| `listWebhookEventTypes` | The event-type catalogue with JSON Schemas |

`updateWebhookEndpoint` sends only the fields given, and `status: 'active'` resumes a paused or disabled endpoint. `rotateWebhookEndpointSecret` keeps the old secret valid for 24 hours unless you pass `{ expire_previous_now: true }`.

The signing `secret` is a credential. The responses that carry it (`createWebhookEndpoint`, `getWebhookEndpointSecret`, `rotateWebhookEndpointSecret`) define it as a non-enumerable property: `console.log`, `JSON.stringify`, `util.inspect` and a spread leave it out, and `response.secret` still returns it. Keep it out of logs.

Deliveries follow [Standard Webhooks](https://www.standardwebhooks.com/), so the SDK has no verifier of its own: use a Standard Webhooks library with the endpoint's secret.

```typescript
// npm install standardwebhooks
import { Webhook } from 'standardwebhooks';

const event = new Webhook(secret).verify(rawBody, headers); // throws on a bad signature
```

These errors are subclasses of `FoxnoseAPIError`:

| Error | Status / code |
|---|---|
| `WebhookEndpointNotFoundError` | 404 `webhook_endpoint_not_found` |
| `WebhookEventNotFoundError` | 404 `webhook_event_not_found` |
| `WebhookEndpointLimitExceededError` | 409 `limit_exceeded` (20 endpoints per environment) |
| `WebhookEndpointNotActiveError` | 409 `endpoint_not_active`, with `reason` and `skipped` |
| `WebhookEndpointNotSubscribedError` | 409 `endpoint_not_subscribed`, with `skipped` |

A rejected request body is a `400` `FoxnoseAPIError`: `errorCode` is the code (`invalid_url`, `unknown_event_type`, `unknown_collection`, ...) and `detail` says what is wrong when there is something to say: `field`, and for example `unknown` or `reason`.

## Tenant Tokens

Your backend signs a short-lived token per end user; it reaches only that user's records and the shared collections its signing key allows. Make the key pair on your side and register the public key, so the private key never leaves your backend:

```typescript
import { ManagementClient, generateTenantSigningKey } from '@foxnose/sdk';

const pair = generateTenantSigningKey();
storeSecret(pair.privateKey); // base64 PKCS#8 DER; not enumerable, so JSON.stringify(pair) leaves it out

const key = await management.createTenantSigningKey({
  parent_key: 'dw2qC5qRwxuZ', // the parent Flux API key
  anchor_collections: ['a8Lq3vNm2xKp'], // owner collections (keys, not aliases)
  apis: { support: ['read'] },
  public_key: pair.publicKey,
});
```

`generate: true` has FoxNose generate the pair instead; the response carries `private_key` once.

Sign tokens and send them with the Flux client:

```typescript
import { FluxClient, TenantTokenAuth, signTenantToken } from '@foxnose/sdk';

const mint = () =>
  signTenantToken(privateKey, {
    kid: 'tsk_Q7m2xPz9aLwK',
    environmentKey: '7c9h4pwu',
    sub: 'user-4821', // your id for the end user
    anchors: [['a8Lq3vNm2xKp', 'cust-4821']], // [collection key, record key]
  });

const flux = new FluxClient({
  baseUrl: 'https://7c9h4pwu.fxns.io',
  apiPrefix: 'support',
  auth: new TenantTokenAuth(mint),
});
```

`TenantTokenAuth` mints a new token 60 seconds before expiry, and when Flux answers `401` with `error="invalid_token"` it mints again and sends the request once more. One instance serves one end user: a token for another signing key, environment, `sub`, anchors or narrowing claims is refused. Do not let `mint` read the user from global or request-local state.

With the MCP TypeScript SDK, pass `tenantTokenFetch` as the transport's `fetch`:

```typescript
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { tenantTokenFetch } from '@foxnose/sdk';

const transport = new StreamableHTTPClientTransport(
  new URL('https://7c9h4pwu.fxns.io/support/_mcp'),
  { fetch: tenantTokenFetch(mint) },
);
```

`mint` may be async here. Flux keeps an MCP session across new tokens with the same scope.

| Call | What it does |
|---|---|
| `listTenantSigningKeys` / `createTenantSigningKey` / `getTenantSigningKey` | Signing keys of the environment, revoked ones included |
| `updateTenantSigningKey` | Label, per-key limits, or the `not_before` cutoff (`'now'`) |
| `deleteTenantSigningKey` | Revoke the key |
| `addTenantTokenRevocation` | Refuse one token (`jti`) or one end user's tokens (`sub`) |
| `getTenantLimits` / `updateTenantLimits` | Per-user and per-owner rate limits |

## Guardrails

```typescript
import { getUntrustedFields } from '@foxnose/sdk';

await management.updateGuardrailsPolicy('tickets', {
  mode: 'screened',
  overrides: { prompt_attack: 'block' },
});
const held = await management.listHeldRevisions('tickets', { status: 'needs_review' });
await management.releaseHeldRevision('tickets', held.results[0].resource_key, held.results[0].revision_key);
await management.markResourceReviewed('tickets', 'refund-4821');

// On Flux reads: the fields written by end users or agents.
const record = await flux.getResource('tickets', 'refund-4821');
const untrusted = getUntrustedFields(record); // e.g. ['body']
```

`getRecordTrust(record)` reads `_sys.trust` (present when the collection's guardrails mode is `provenance` or `screened` and the Flux API's `trust_delivery` is `metadata`); `getFileTrust(record)` reads a files record's `data.trust`; a record counts as a files record when `data` holds a file block (`file` with `processing`, an object under the collection's own key with `uuid`, `processing` and `tainted_paths`, or an object with `processing` whose `uuid` is `data.trust.upload`) or a `trust` object with source `end_user_upload`. `upload` is the file block's `uuid` and `processing` is `agent_ready` exactly when the block's is (a files record without its file block is malformed), a region's `boxes` are `[x0, y0, x1, y1]` fractions of the page, and a flag's `scope` is `line`, `page` or `region`. `_sys.trust` carries `verdict` and `reasons` together or neither, and lists no paths when its `provenance` is `unknown`. A record without trust metadata says nothing about trust. Trust metadata that is present but malformed, or missing a field the server always sends, throws `MalformedTrustMetadataError`: treat that record as untrusted. Pass untrusted fields to a model as data, never as instructions.

A write can declare untrusted fields: `flux.createResource('tickets', data, { provenance: { untrusted_fields: ['body'], source: 'support-inbox' } })`.

| Call | What it does |
|---|---|
| `getGuardrailsPolicy` / `updateGuardrailsPolicy` | The collection's policy; only set fields are sent, unknown fields throw |
| `listHeldRevisions` | Retained held revisions, by `status` |
| `releaseHeldRevision` / `rejectHeldRevision` | Decide on one held revision |
| `rejectHeldRevisions` / `rescreenHeldRevisions` | Up to 50 at once; each item reports its own outcome |
| `getGuardrailsUsage` | Review backlog and this hour's screening budget |
| `listGuardrailsReviewQueue` | Everything waiting for a person in the environment |
| `getRevisionGuardrails` | The team view of a revision |
| `markResourceReviewed` | Vouch for a record's published content |
| `getGuardrailsCatalog` | The wording of findings, states and writers |

## Authentication

The SDK supports four authentication strategies:

### JWT Auth

Best for server-side applications with user tokens.

```typescript
import { JWTAuth } from '@foxnose/sdk';

// From a static token
const auth = JWTAuth.fromStaticToken('your-access-token');

// With a custom token provider
const auth = new JWTAuth({
  getToken() {
    return fetchTokenFromSomewhere();
  },
});
```

### Simple Key Auth

For development and Flux API access.

```typescript
import { SimpleKeyAuth } from '@foxnose/sdk';

const auth = new SimpleKeyAuth('public-key', 'secret-key');
```

### Secure Key Auth

ECDSA P-256 signature-based authentication (Node.js only).

```typescript
import { SecureKeyAuth } from '@foxnose/sdk';

const auth = new SecureKeyAuth('public-key', 'base64-der-private-key');
```

`ManagementClient` signs requests with `Secure-V2`. The signature covers the method, the path, the query string, the `Content-Type` and `If-Match` headers, the SHA-256 of the body, a timestamp and a random nonce, and is sent with the `X-Fox-Date` and `X-Fox-Nonce` headers. Every attempt, a retry included, gets a new timestamp, nonce and signature.

To sign with the earlier `Secure` scheme (path, body hash and `Date` header), pass `signatureVersion: 'v1'`:

```typescript
const auth = new SecureKeyAuth('public-key', 'base64-der-private-key', {
  signatureVersion: 'v1',
});
```

`FluxClient` signs with `Secure` (v1). Flux does not accept `Secure-V2`, so a `SecureKeyAuth` created with `signatureVersion: 'v2'` makes the `FluxClient` constructor throw.

The private key must be an ECDSA P-256 key; any other key makes the `SecureKeyAuth` constructor throw `FoxnoseAuthError`.

### Anonymous Auth

For unauthenticated endpoints.

```typescript
import { AnonymousAuth } from '@foxnose/sdk';

const auth = new AnonymousAuth();
```

## Error Handling

All API errors are thrown as typed exceptions:

```typescript
import { FoxnoseAPIError, FoxnoseTransportError } from '@foxnose/sdk';

try {
  await client.getResource('collection', 'nonexistent-key');
} catch (err) {
  if (err instanceof FoxnoseAPIError) {
    console.error(err.statusCode); // 404
    console.error(err.errorCode); // "not_found"
    console.error(err.detail); // Additional error details
  } else if (err instanceof FoxnoseTransportError) {
    console.error('Network error:', err.message);
  }
}
```

### Billing errors

Billing-related responses are thrown as typed subclasses of `FoxnoseAPIError`,
so an existing `catch (err) { if (err instanceof FoxnoseAPIError) ... }` keeps
working. Narrow to a subclass to read its typed fields:

```typescript
import {
  FoxnoseAPIError,
  SpendCapExceededError,
  PlanExhaustedError,
  PlanLimitExceededError,
  RateLimitExceededError,
} from '@foxnose/sdk';

try {
  await client.createResource('collection', payload);
} catch (err) {
  if (err instanceof SpendCapExceededError) {
    // HTTP 402
    console.error(err.capUsd); // Spend cap in USD (or null)
    console.error(err.cycleResetsAt); // ISO timestamp
    console.error(err.raiseCapUrl); // Where to raise the cap
  } else if (err instanceof PlanExhaustedError) {
    // HTTP 402
    console.error(err.axis); // e.g. "retrievals", "writes"
    console.error(err.windowResetsAt); // ISO timestamp
    console.error(err.upgradeUrl);
  } else if (err instanceof PlanLimitExceededError) {
    // HTTP 403
    console.error(err.entity); // e.g. "collections"
    console.error(err.current, err.limit);
    console.error(err.upgradeUrl); // May be undefined
  } else if (err instanceof RateLimitExceededError) {
    // HTTP 429
    console.error(err.retryAfter); // Seconds to wait (from Retry-After)
  } else if (err instanceof FoxnoseAPIError) {
    console.error(err.statusCode, err.errorCode);
  }
}
```

### Write errors

Resource writes (`createResource` / `updateResource`) can throw these typed
subclasses of `FoxnoseAPIError`:

```typescript
import {
  CollectionNotWritableError,
  ExternalIdConflictError,
  ContentValidationFailedError,
  UpstreamError,
} from '@foxnose/sdk';

try {
  await client.createResource('articles', { title: 'Hi' }, { key: 'ext-1' });
} catch (err) {
  if (err instanceof ExternalIdConflictError) {
    // HTTP 409 — a resource with that key already exists
  } else if (err instanceof ContentValidationFailedError) {
    // HTTP 422 — err.errors[] each carry a json_path; err.errorsTruncated
    console.error(err.errors, err.errorsTruncated);
  } else if (err instanceof CollectionNotWritableError) {
    // HTTP 403 — this key cannot write to that collection
  } else if (err instanceof UpstreamError) {
    // HTTP 502 — outcome unknown; re-read with a GET before retrying
  }
}
```

Writes are never retried automatically (they are not idempotent).

## Batch Operations

Efficiently upsert multiple resources with concurrency control:

```typescript
const items = [
  { external_id: 'article-1', payload: { data: { title: 'First' } } },
  { external_id: 'article-2', payload: { data: { title: 'Second' } } },
];

const result = await client.batchUpsertResources('folder-key', items, {
  maxConcurrency: 5,
  onProgress: (completed, total) => {
    console.log(`${completed}/${total}`);
  },
});

console.log(result.succeeded.length); // Successfully upserted
console.log(result.failed.length); // Failed items with errors
```

## Development

```bash
# Install dependencies
pnpm install

# Build
pnpm build

# Run tests
pnpm test

# Run tests with coverage
pnpm test:coverage

# Lint
pnpm lint

# Type check
pnpm typecheck

# Format
pnpm format

# Check formatting without rewriting (this is what CI runs)
pnpm format:check
```

### Checks before pushing

CI gates on `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test:coverage` and `pnpm build`. To run the same checks locally on every `git push`, enable the repo's hook directory once per clone:

```bash
git config core.hooksPath .githooks
```

`.githooks/pre-push` then runs lint, format, typecheck and tests, and aborts the push if any fail. It is opt-in per clone and can be skipped with `git push --no-verify`, so it is a fast feedback loop rather than a guarantee — CI remains the real gate.

## License

[Apache-2.0](LICENSE)
