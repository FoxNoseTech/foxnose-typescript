/**
 * Tenant signing keys, tenant limits and guardrails on the Management client.
 *
 * The payloads follow the Management API reference pages "Tenant Signing Keys" and
 * "Guardrails".
 */

import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AuthStrategy } from '../../src/auth/types.js';
import { FoxnoseTransportError } from '../../src/errors.js';
import { ManagementClient } from '../../src/management/client.js';
import {
  getResourceGuardrailsSummary,
  getRevisionGuardrailsSummary,
} from '../../src/management/models.js';

const auth: AuthStrategy = { buildHeaders: () => ({ Authorization: 'Bearer test' }) };
const ENV = '7c9h4pwu';
const BASE = 'https://api.test.com';
const KID = 'tsk_Q7m2xPz9aLwK';
const COL = 'a8Lq3vNm2xKp';
const RES = 'refund-4821';
const REV = 'c47a1e';
const TSK = `/v1/${ENV}/tenant-signing-keys`;
const COL_ROOT = `/v1/${ENV}/collections/${COL}`;
const REV_ROOT = `${COL_ROOT}/resources/${RES}/revisions/${REV}/guardrails`;
const PRIVATE = 'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgSECRETSECRET';

const KEY = {
  kid: KID,
  status: 'active',
  parent_key: 'dw2qC5qRwxuZ',
  public_key: 'MFkw',
  anchor_collections: [COL],
  collections: [COL],
  shared_read: [],
  apis: { support: ['read'] },
  max_ttl_seconds: 900,
  max_anchors: 1,
  limits: null,
  oauth: null,
  oauth_state: 'none',
  not_before: null,
  revocation_generation: 0,
  description: '',
  created_at: '2026-11-29T10:00:00Z',
  revoked_at: null,
  revoked_by: null,
  last_used_at: null,
};

const UNTRUSTED_FIELD = {
  path: '/body',
  field_label: 'Body',
  writer_type: 'mcp_agent',
  cause: 'writer',
  reviewed: false,
  principal_key: null,
};

/** Shaped like a timestamp, but no such date, time or offset (core refuses them). */
const IMPOSSIBLE_TIMESTAMPS = [
  '2026-13-01T10:00:00Z',
  '2026-00-01T10:00:00Z',
  '2026-02-30T10:00:00Z',
  '2025-02-29T10:00Z',
  '2026-04-31T10:00Z',
  '2026-12-01T25:00Z',
  '2026-12-01T10:60Z',
  '2026-12-01T10:00:60Z',
  '2026-12-01T24:00:01Z',
  '9999-12-31T24:00Z',
  '2026-12-01T10:00+24:00',
  '2026-12-01T10:00+05:60',
  '2026-99-99T99:99:99+99:99',
  '2026-1201T10:00Z',
  '2026-12-01T10:0000Z',
  '\u0662\u0660\u0662\u0666-12-01T10:00Z',
  '2026-12-01T10:00Z ',
];

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function setup(payload: unknown = {}, status = 200) {
  const calls: Array<{
    method: string;
    path: string;
    query: Record<string, string>;
    body: unknown;
  }> = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    calls.push({
      method: init?.method ?? 'GET',
      path: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return new Response(status === 204 ? null : JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  const client = new ManagementClient({
    baseUrl: BASE,
    environmentKey: ENV,
    auth,
    retryConfig: {
      attempts: 3,
      backoffFactor: 0,
      statusCodes: [],
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    },
  });
  return { client, calls };
}

type Case = [
  name: string,
  call: (c: ManagementClient) => Promise<unknown>,
  method: string,
  path: string,
  query: Record<string, string>,
  body: unknown,
];

const CASES: Case[] = [
  [
    'list keys',
    (c) => c.listTenantSigningKeys({ parentKey: 'dw2qC5qRwxuZ', params: { limit: 5 } }),
    'GET',
    `${TSK}/`,
    { parent_key: 'dw2qC5qRwxuZ', limit: '5' },
    undefined,
  ],
  [
    'create key (generate)',
    (c) =>
      c.createTenantSigningKey({
        parent_key: 'dw2qC5qRwxuZ',
        anchor_collections: [COL],
        apis: { support: ['read'] },
        generate: true,
        shared_read: ['r4'],
        max_ttl_seconds: 900,
        description: 'd',
      }),
    'POST',
    `${TSK}/`,
    {},
    {
      parent_key: 'dw2qC5qRwxuZ',
      anchor_collections: [COL],
      apis: { support: ['read'] },
      generate: true,
      shared_read: ['r4'],
      max_ttl_seconds: 900,
      description: 'd',
    },
  ],
  [
    'create key (public)',
    (c) =>
      c.createTenantSigningKey({
        parent_key: 'p',
        anchor_collections: [COL],
        apis: { a: ['read'] },
        public_key: 'MFkw',
        collections: [COL],
        max_anchors: 2,
        limits: { rpm_per_subject: 100 },
      }),
    'POST',
    `${TSK}/`,
    {},
    {
      parent_key: 'p',
      anchor_collections: [COL],
      apis: { a: ['read'] },
      public_key: 'MFkw',
      collections: [COL],
      max_anchors: 2,
      limits: { rpm_per_subject: 100 },
    },
  ],
  ['get key', (c) => c.getTenantSigningKey(KID), 'GET', `${TSK}/${KID}/`, {}, undefined],
  [
    'patch now',
    (c) => c.updateTenantSigningKey(KID, { not_before: 'now' }),
    'PATCH',
    `${TSK}/${KID}/`,
    {},
    { not_before: 'now' },
  ],
  [
    'patch clear limits',
    (c) => c.updateTenantSigningKey(KID, { limits: null, description: 'x' }),
    'PATCH',
    `${TSK}/${KID}/`,
    {},
    { description: 'x', limits: null },
  ],
  [
    'patch date',
    (c) => c.updateTenantSigningKey(KID, { not_before: new Date('2026-12-01T10:00:00Z') }),
    'PATCH',
    `${TSK}/${KID}/`,
    {},
    { not_before: '2026-12-01T10:00:00.000Z' },
  ],
  [
    'revoke sub',
    (c) => c.addTenantTokenRevocation(KID, { sub: 'user-4821' }),
    'POST',
    `${TSK}/${KID}/revocations/`,
    {},
    { sub: 'user-4821' },
  ],
  [
    'revoke sub before',
    (c) => c.addTenantTokenRevocation(KID, { sub: 'u', before: '2026-12-01T10:00:00Z' }),
    'POST',
    `${TSK}/${KID}/revocations/`,
    {},
    { sub: 'u', before: '2026-12-01T10:00:00Z' },
  ],
  [
    'revoke jti',
    (c) => c.addTenantTokenRevocation(KID, { jti: 'jti_0123456789abcdef' }),
    'POST',
    `${TSK}/${KID}/revocations/`,
    {},
    { jti: 'jti_0123456789abcdef' },
  ],
  ['get limits', (c) => c.getTenantLimits(), 'GET', `/v1/${ENV}/tenant-limits/`, {}, undefined],
  [
    'put limits',
    (c) => c.updateTenantLimits({ rpm_per_subject: 300 }),
    'PUT',
    `/v1/${ENV}/tenant-limits/`,
    {},
    { rpm_per_subject: 300, rpm_per_anchor: null, uploads_per_subject_per_hour: null },
  ],
  [
    'get policy',
    (c) => c.getGuardrailsPolicy(COL),
    'GET',
    `${COL_ROOT}/guardrails-policy/`,
    {},
    undefined,
  ],
  [
    'put policy',
    (c) => c.updateGuardrailsPolicy(COL, { mode: 'provenance', hold: undefined }),
    'PUT',
    `${COL_ROOT}/guardrails-policy/`,
    {},
    { mode: 'provenance' },
  ],
  [
    'list held',
    (c) => c.listHeldRevisions(COL, { status: 'needs_review', params: { limit: 10 } }),
    'GET',
    `${COL_ROOT}/guardrails/held/`,
    { status: 'needs_review', limit: '10' },
    undefined,
  ],
  [
    'release',
    (c) => c.releaseHeldRevision(COL, RES, REV),
    'POST',
    `${REV_ROOT}/release/`,
    {},
    undefined,
  ],
  [
    'reject',
    (c) => c.rejectHeldRevision(COL, RES, REV, { reason: 'Prompt text' }),
    'POST',
    `${REV_ROOT}/reject/`,
    {},
    { reason: 'Prompt text' },
  ],
  [
    'reject without reason',
    (c) => c.rejectHeldRevision(COL, RES, REV),
    'POST',
    `${REV_ROOT}/reject/`,
    {},
    undefined,
  ],
  [
    'batch reject',
    (c) =>
      c.rejectHeldRevisions(COL, [[RES, REV], { resource_key: RES, revision_key: 'x1' }], {
        reason: 'r',
      }),
    'POST',
    `${COL_ROOT}/guardrails/held/reject/`,
    {},
    {
      items: [
        { resource_key: RES, revision_key: REV },
        { resource_key: RES, revision_key: 'x1' },
      ],
      reason: 'r',
    },
  ],
  [
    'rescreen',
    (c) => c.rescreenHeldRevisions(COL, [[RES, REV]]),
    'POST',
    `${COL_ROOT}/guardrails/held/rescreen/`,
    {},
    { items: [{ resource_key: RES, revision_key: REV }] },
  ],
  [
    'usage',
    (c) => c.getGuardrailsUsage(COL),
    'GET',
    `${COL_ROOT}/guardrails/usage/`,
    {},
    undefined,
  ],
  [
    'review queue',
    (c) => c.listGuardrailsReviewQueue({ kind: 'held', collection: COL, status: 'blocked' }),
    'GET',
    `/v1/${ENV}/guardrails/review/`,
    { kind: 'held', collection: COL, status: 'blocked' },
    undefined,
  ],
  [
    'team view',
    (c) => c.getRevisionGuardrails(COL, RES, REV),
    'GET',
    `${REV_ROOT}/`,
    {},
    undefined,
  ],
  [
    'mark reviewed',
    (c) => c.markResourceReviewed(COL, RES),
    'POST',
    `${COL_ROOT}/resources/${RES}/guardrails/mark-reviewed/`,
    {},
    undefined,
  ],
  [
    'catalog',
    (c) => c.getGuardrailsCatalog(),
    'GET',
    `/v1/${ENV}/guardrails/catalog/`,
    {},
    undefined,
  ],
];

describe('wire calls', () => {
  it.each(CASES)('%s', async (_name, call, method, path, query, body) => {
    const { client, calls } = setup(KEY);
    await call(client);
    expect(calls).toEqual([{ method, path, query, body }]);
  });

  it.each([
    '2026-12-01T10:00:00Z',
    '2026-12-01 10:00:00+00:00',
    '2026-12-01t10:00z',
    '20261201T100000-0300',
    '2026-12-01T10+05',
    '2026-12-01T10:00:00,5+05:30',
    '2024-02-29T10:00:00.123456789Z',
    '2026-12-01T24:00:00.000Z',
  ])('sends the ISO 8601 form %s as given', async (before) => {
    const { client, calls } = setup(KEY);
    await client.addTenantTokenRevocation(KID, { sub: 'u', before });
    expect(calls[0].body).toEqual({ sub: 'u', before });
  });

  it('delete sends DELETE and returns nothing', async () => {
    const { client, calls } = setup(undefined, 204);
    await expect(client.deleteTenantSigningKey(KID)).resolves.toBeUndefined();
    expect(calls[0]).toMatchObject({ method: 'DELETE', path: `${TSK}/${KID}/` });
  });

  it('quotes the kid in the path', async () => {
    const { client } = setup(KEY);
    await client.getTenantSigningKey('tsk_a/../b');
    const url = (globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls[0][0];
    expect(url).toBe(`${BASE}${TSK}/tsk_a%2F..%2Fb/`);
  });

  it.each<[string, (c: ManagementClient) => Promise<unknown>]>([
    [
      'create key',
      (c) =>
        c.createTenantSigningKey({
          parent_key: 'p',
          anchor_collections: [COL],
          apis: { a: ['read'] },
          generate: true,
        }),
    ],
    ['revocation', (c) => c.addTenantTokenRevocation(KID, { sub: 'u' })],
    ['release', (c) => c.releaseHeldRevision(COL, RES, REV)],
    ['reject', (c) => c.rejectHeldRevision(COL, RES, REV)],
    ['batch reject', (c) => c.rejectHeldRevisions(COL, [[RES, REV]])],
    ['rescreen', (c) => c.rescreenHeldRevisions(COL, [[RES, REV]])],
    ['mark reviewed', (c) => c.markResourceReviewed(COL, RES)],
  ])('%s is not retried after a lost connection', async (_name, call) => {
    const { client } = setup();
    globalThis.fetch = vi.fn(async () => {
      throw new Error('lost');
    }) as unknown as typeof fetch;
    await expect(call(client)).rejects.toBeInstanceOf(FoxnoseTransportError);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('client-side refusals', () => {
  it.each<[string, (c: ManagementClient) => Promise<unknown>, RegExp]>([
    [
      'neither key source',
      (c) => c.createTenantSigningKey({ parent_key: 'p', anchor_collections: [COL], apis: {} }),
      /exactly one/,
    ],
    [
      'both key sources',
      (c) =>
        c.createTenantSigningKey({
          parent_key: 'p',
          anchor_collections: [COL],
          apis: {},
          public_key: 'k',
          generate: true,
        }),
      /exactly one/,
    ],
    [
      'float ttl',
      (c) =>
        c.createTenantSigningKey({
          parent_key: 'p',
          anchor_collections: [COL],
          apis: {},
          generate: true,
          max_ttl_seconds: 900.5,
        }),
      /integer/,
    ],
    ...[true, 1.5, '60', NaN, Infinity].flatMap(
      (bad): Array<[string, (c: ManagementClient) => Promise<unknown>, RegExp]> => [
        [
          `create limit ${String(bad)}`,
          (c) =>
            c.createTenantSigningKey({
              parent_key: 'p',
              anchor_collections: [COL],
              apis: {},
              generate: true,
              limits: { rpm_per_subject: bad as never },
            }),
          /limits\.rpm_per_subject must be an integer/,
        ],
        [
          `patch limit ${String(bad)}`,
          (c) =>
            c.updateTenantSigningKey(KID, {
              limits: { uploads_per_subject_per_hour: bad as never },
            }),
          /limits\.uploads_per_subject_per_hour must be an integer/,
        ],
        [
          `environment limit ${String(bad)}`,
          (c) => c.updateTenantLimits({ rpm_per_anchor: bad as never }),
          /limits\.rpm_per_anchor must be an integer/,
        ],
      ],
    ),
    ['empty patch', (c) => c.updateTenantSigningKey(KID, {}), /at least one/],
    [
      'invalid date',
      (c) => c.updateTenantSigningKey(KID, { not_before: new Date('nope') }),
      /invalid Date/,
    ],
    ...['', 'tomorrow', 'NOW', '2026-12-01T10:00:00', '2026-12-01', ...IMPOSSIBLE_TIMESTAMPS].map(
      (value): [string, (c: ManagementClient) => Promise<unknown>, RegExp] => [
        `not_before ${JSON.stringify(value)}`,
        (c: ManagementClient) => c.updateTenantSigningKey(KID, { not_before: value }),
        /"now" or an ISO 8601 timestamp with a UTC offset/,
      ],
    ),
    ...['', 'yesterday', '2026-12-01T10:00:00', '2026-12-01', ...IMPOSSIBLE_TIMESTAMPS].map(
      (value): [string, (c: ManagementClient) => Promise<unknown>, RegExp] => [
        `before ${JSON.stringify(value)}`,
        (c: ManagementClient) => c.addTenantTokenRevocation(KID, { sub: 'u', before: value }),
        /an ISO 8601 timestamp with a UTC offset/,
      ],
    ),
    ['no revocation target', (c) => c.addTenantTokenRevocation(KID, {}), /exactly one/],
    [
      'both revocation targets',
      (c) => c.addTenantTokenRevocation(KID, { jti: 'j'.repeat(16), sub: 'u' }),
      /exactly one/,
    ],
    [
      'before with jti',
      (c) =>
        c.addTenantTokenRevocation(KID, { jti: 'j'.repeat(16), before: '2026-12-01T10:00:00Z' }),
      /sub revocation/,
    ],
    [
      'before now',
      (c) => c.addTenantTokenRevocation(KID, { sub: 'u', before: 'now' }),
      /leave it out/,
    ],
    [
      'unknown policy field',
      (c) => c.updateGuardrailsPolicy(COL, { mode: 'off', trusted_key: ['x'] } as never),
      /trusted_key/,
    ],
    ['no held items', (c) => c.rejectHeldRevisions(COL, []), /1 to 50/],
    [
      '51 held items',
      (c) =>
        c.rejectHeldRevisions(
          COL,
          Array.from({ length: 51 }, (_, i) => [RES, `r${i}`] as const),
        ),
      /1 to 50/,
    ],
    [
      'duplicate held items',
      (c) =>
        c.rescreenHeldRevisions(COL, [
          [RES, REV],
          [RES, REV],
        ]),
      /once/,
    ],
  ])('%s', async (_name, call, message) => {
    const { client, calls } = setup();
    await expect(call(client)).rejects.toThrow(message);
    expect(calls).toHaveLength(0);
  });
});

describe('secrets', () => {
  it('private_key is readable but not enumerable', async () => {
    const { client } = setup({ ...KEY, private_key: PRIVATE }, 201);
    const created = await client.createTenantSigningKey({
      parent_key: 'p',
      anchor_collections: [COL],
      apis: { a: ['read'] },
      generate: true,
    });
    expect(created.private_key).toBe(PRIVATE);
    expect(JSON.stringify(created)).not.toContain(PRIVATE);
    expect(inspect(created)).not.toContain(PRIVATE);
    expect({ ...created }).not.toHaveProperty('private_key');
  });
});

describe('guardrails summaries', () => {
  it('reads a record summary and leaves the field a plain object', () => {
    const guardrails = {
      untrusted: true,
      needs_review: true,
      verdict: null,
      held: false,
      untrusted_fields: [UNTRUSTED_FIELD],
    };
    const resource = { guardrails };
    const summary = getResourceGuardrailsSummary(resource)!;
    expect(summary.untrusted).toBe(true);
    expect(summary.untrusted_fields[0].path).toBe('/body');
    expect(resource.guardrails).toBe(guardrails);
    expect(getResourceGuardrailsSummary({ guardrails: null })).toBeNull();
    expect(getResourceGuardrailsSummary({})).toBeNull();
  });

  const RECORD_SUMMARY = {
    untrusted: true,
    needs_review: true,
    verdict: null,
    held: false,
    untrusted_fields: [UNTRUSTED_FIELD],
  };
  const REVISION_SUMMARY = {
    untrusted: true,
    needs_review: false,
    tainted_paths: ['/body'],
    state: 'done',
    review_state: 'none',
    verdict: 'clean',
    reason: '',
    reasons: [],
    held: false,
    untrusted_fields: [UNTRUSTED_FIELD],
  };
  const without = (o: Record<string, unknown>, key: string) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

  it('reads a revision summary', () => {
    const summary = getRevisionGuardrailsSummary({ guardrails: REVISION_SUMMARY })!;
    expect(summary.tainted_paths).toEqual(['/body']);
    expect(summary.verdict).toBe('clean');
    // the nullable strings may be absent
    const bare = getRevisionGuardrailsSummary({
      guardrails: ['state', 'review_state', 'verdict', 'reason'].reduce(without, REVISION_SUMMARY),
    })!;
    expect([bare.state, bare.review_state, bare.verdict, bare.reason]).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it.each([
    ...['untrusted', 'needs_review', 'held', 'untrusted_fields'].map((key) => ['record', key]),
    ...['untrusted', 'needs_review', 'held', 'tainted_paths', 'reasons', 'untrusted_fields'].map(
      (key) => ['revision', key],
    ),
  ])('refuses a %s summary without %s, or with it null', (kind, key) => {
    // missing or null must not read as "trusted" / "nothing tainted"
    const read =
      kind === 'record'
        ? (g: Record<string, unknown>) => getResourceGuardrailsSummary({ guardrails: g })
        : (g: Record<string, unknown>) => getRevisionGuardrailsSummary({ guardrails: g });
    const base: Record<string, unknown> = kind === 'record' ? RECORD_SUMMARY : REVISION_SUMMARY;
    expect(() => read(without(base, key))).toThrow(TypeError);
    expect(() => read({ ...base, [key]: null })).toThrow(TypeError);
  });

  it.each([
    { untrusted: 'yes' },
    { untrusted_fields: [{ field_label: 'x' }] },
    { untrusted_fields: [{ ...UNTRUSTED_FIELD, reviewed: 'false' }] },
    { untrusted_fields: [{ ...UNTRUSTED_FIELD, principal_key: 42 }] },
    { untrusted_fields: [{ ...UNTRUSTED_FIELD, cause: ['writer'] }] },
    { tainted_paths: [1] },
    { state: 1 },
    { review_state: true },
    { verdict: ['clean'] },
    { reason: {} },
  ])('refuses a malformed summary %j', (changes) => {
    expect(() =>
      getRevisionGuardrailsSummary({ guardrails: { ...REVISION_SUMMARY, ...changes } }),
    ).toThrow(TypeError);
  });
});

describe('getResourceGuardrailsSummary', () => {
  it.each([
    { untrusted: 'yes' },
    { held: 1 },
    { verdict: 0 },
    { verdict: false },
    { untrusted_fields: [{ field_label: 'x' }] },
    { untrusted_fields: [{ ...UNTRUSTED_FIELD, reviewed: 1 }] },
    { untrusted_fields: [{ ...UNTRUSTED_FIELD, writer_type: {} }] },
    { untrusted_fields: [{ ...UNTRUSTED_FIELD, field_label: false }] },
    'x',
  ])('refuses %j', (guardrails) => {
    expect(() =>
      getResourceGuardrailsSummary({ guardrails: guardrails as Record<string, unknown> }),
    ).toThrow(TypeError);
  });
});
