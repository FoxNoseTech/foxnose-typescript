/**
 * Trust metadata on Flux reads, and `provenance` on Flux writes.
 *
 * Shapes follow the Flux API reference "Get Resource" (Guardrails trust, Files collections).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AuthStrategy } from '../../src/auth/types.js';
import { FluxClient } from '../../src/flux/client.js';
import {
  MalformedTrustMetadataError,
  dottedField,
  getFileTrust,
  getRecordTrust,
  getUntrustedFields,
  isRecognizedRecordTrust,
  pointerField,
} from '../../src/flux/trust.js';

const TRUST = {
  version: 1,
  source: 'record_write',
  provenance: 'recorded',
  screened: true,
  verdict: 'suspicious',
  reasons: ['prompt_attack'],
  path_format: 'json_pointer',
  tainted_paths: ['/body', '/a~1b'],
  writers: { '/body': 'mcp_agent', '/a~1b': 'flux_key' },
  sources: { '/body': 'support-inbox' },
};
const RECORD = {
  _sys: { key: 'refund-4821', revision: '7b1e9c', trust: TRUST },
  data: { subject: 'Refund', body: '...', 'a/b': 'x' },
};
const FILE_TRUST = {
  version: 1,
  source: 'end_user_upload',
  upload: '9b1e5c3a',
  verdict: 'clean',
  reasons: [],
  processing: 'agent_ready',
  redacted: [{ page: 1, reason: 'low_legibility', boxes: [[0.1, 0.2, 0.3, 0.4]] }],
  unreliable: [
    {
      page: 2,
      reason: 'low_confidence',
      scope: 'line',
      lines: [3, 4],
      boxes: [[0.1, 0.5, 0.9, 0.6]],
    },
  ],
  tainted_paths: ['file.original_filename', 'content'],
};
const FILE_RECORD = {
  _sys: { key: 'inv-1' },
  data: {
    file: { uuid: '9b1e5c3a', kind: 'document', processing: 'agent_ready' },
    content: [{ page: 1, text: '# Invoice' }],
    content_flags: {},
    trust: FILE_TRUST,
    label: 'mine',
  },
};

function withTrust(changes: Record<string, unknown>) {
  return { ...RECORD, _sys: { ...RECORD._sys, trust: { ...TRUST, ...changes } } };
}

describe('record trust', () => {
  it('is typed and recognized', () => {
    const trust = getRecordTrust(RECORD)!;
    expect(isRecognizedRecordTrust(trust)).toBe(true);
    expect(trust.verdict).toBe('suspicious');
    expect(getUntrustedFields(RECORD)).toEqual(['a/b', 'body']);
  });

  it('is null when absent', () => {
    expect(getRecordTrust({ _sys: { key: 'k' }, data: {} })).toBeNull();
    expect(getRecordTrust({ data: {} })).toBeNull();
    expect(getRecordTrust(null)).toBeNull();
    expect(getUntrustedFields({ _sys: { key: 'k' }, data: { x: 1 } })).toEqual([]);
  });

  it('defaults screened, writers and sources', () => {
    const rest: Record<string, unknown> = { ...TRUST };
    for (const name of ['verdict', 'reasons', 'writers', 'sources', 'screened']) {
      delete rest[name];
    }
    const trust = getRecordTrust({ _sys: { trust: rest }, data: {} })!;
    expect(trust.screened).toBe(false);
    expect(trust.writers).toEqual({});
    expect(trust.verdict).toBeUndefined();
  });

  it.each([
    withTrust({ version: '1' }),
    withTrust({ version: 1.5 }),
    withTrust({ version: true }),
    withTrust({ screened: 'true' }),
    withTrust({ screened: 1 }),
    withTrust({ tainted_paths: '/body' }),
    withTrust({ tainted_paths: [1] }),
    withTrust({ tainted_paths: ['body'] }),
    withTrust({ tainted_paths: ['/a/b'] }),
    withTrust({ tainted_paths: ['/a~2'] }),
    withTrust({ tainted_paths: [''] }),
    withTrust({ writers: { body: 'mcp_agent' } }),
    withTrust({ sources: { '/x/y': 's' } }),
    withTrust({ reasons: 'prompt_attack' }),
    withTrust({ screened: null }),
    withTrust({ writers: null }),
    withTrust({ sources: null }),
    { _sys: { trust: null }, data: {} },
    { _sys: { trust: 'trusted' }, data: {} },
    { _sys: { trust: [] }, data: {} },
    { _sys: { trust: { version: 1, source: 'record_write' } }, data: {} },
  ])('malformed trust throws (%#)', (record) => {
    expect(() => getRecordTrust(record)).toThrow(MalformedTrustMetadataError);
    expect(() => getUntrustedFields(record)).toThrow(MalformedTrustMetadataError);
  });

  it.each([{ version: 2 }, { source: 'something_new' }, { path_format: 'dotted' }])(
    'an unrecognized object %j taints every field',
    (changes) => {
      const record = withTrust(changes);
      expect(isRecognizedRecordTrust(getRecordTrust(record)!)).toBe(false);
      expect(getUntrustedFields(record)).toEqual(['a/b', 'body', 'subject']);
    },
  );

  it('does not quote the record in the error', () => {
    expect(() => getRecordTrust(withTrust({ version: 'secret-ish value' }))).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('secret-ish') }),
    );
    expect(() => getRecordTrust(withTrust({ version: 'secret-ish value' }))).toThrow(
      MalformedTrustMetadataError,
    );
  });

  it('a missing path_format taints every field', () => {
    const trust: Record<string, unknown> = { ...TRUST };
    delete trust.path_format;
    const record = { ...RECORD, _sys: { ...RECORD._sys, trust } };
    expect(isRecognizedRecordTrust(getRecordTrust(record)!)).toBe(false);
    expect(getUntrustedFields(record)).toEqual(['a/b', 'body', 'subject']);
  });
});

describe('file trust', () => {
  it('is typed', () => {
    const trust = getFileTrust(FILE_RECORD)!;
    expect(trust.redacted[0].page).toBe(1);
    expect(trust.unreliable[0].lines).toEqual([3, 4]);
    expect(getUntrustedFields(FILE_RECORD)).toEqual(['content', 'file']);
  });

  it('reads absent lists as empty', () => {
    const data = {
      ...FILE_RECORD.data,
      trust: {
        ...FILE_TRUST,
        redacted: [{ page: 1, reason: 'low_legibility' }],
        unreliable: [{ page: 2, reason: 'low_confidence', scope: 'line' }],
      },
    };
    const trust = getFileTrust({ ...FILE_RECORD, data })!;
    expect(trust.redacted).toEqual([{ page: 1, reason: 'low_legibility', boxes: [] }]);
    expect(trust.unreliable).toEqual([
      { page: 2, reason: 'low_confidence', scope: 'line', boxes: [], lines: [] },
    ]);
    const bare: Record<string, unknown> = { ...FILE_TRUST };
    delete bare.reasons;
    delete bare.redacted;
    delete bare.unreliable;
    expect(
      getFileTrust({ ...FILE_RECORD, data: { ...FILE_RECORD.data, trust: bare } }),
    ).toMatchObject({ reasons: [], redacted: [], unreliable: [] });
  });

  it("reads a file block under the collection's own key", () => {
    const trust = { ...FILE_TRUST, tainted_paths: ['scan.original_filename', 'content'] };
    const data = {
      scan: { uuid: '9b1e5c3a', processing: 'agent_ready' },
      content: [{ page: 1, text: '# Invoice' }],
      trust,
    };
    expect(getFileTrust({ data })!.tainted_paths).toEqual(trust.tainted_paths);
    expect(getUntrustedFields({ data })).toEqual(['content', 'scan']);
    // a file block without its trust object is malformed, not trusted
    expect(() => getFileTrust({ data: { scan: data.scan, content: [] } })).toThrow(
      MalformedTrustMetadataError,
    );
    // data.trust from the upload pipeline marks a files record on its own
    expect(getFileTrust({ data: { trust } })!.verdict).toBe('clean');
  });

  it('is null outside a files record', () => {
    expect(getFileTrust(RECORD)).toBeNull();
    expect(getFileTrust({ data: { trust: { anything: 1 } } })).toBeNull();
  });

  it.each([
    { ...FILE_RECORD.data, trust: null },
    Object.fromEntries(Object.entries(FILE_RECORD.data).filter(([k]) => k !== 'trust')),
    { ...FILE_RECORD.data, trust: { ...FILE_TRUST, tainted_paths: ['/content'] } },
    { ...FILE_RECORD.data, trust: { ...FILE_TRUST, tainted_paths: ['file..name'] } },
    { ...FILE_RECORD.data, trust: { ...FILE_TRUST, verdict: null } },
    { ...FILE_RECORD.data, trust: { ...FILE_TRUST, redacted: [{ page: '1', reason: 'x' }] } },
    { ...FILE_RECORD.data, trust: { ...FILE_TRUST, reasons: null } },
    { ...FILE_RECORD.data, trust: { ...FILE_TRUST, redacted: null } },
    { ...FILE_RECORD.data, trust: { ...FILE_TRUST, unreliable: null } },
    {
      ...FILE_RECORD.data,
      trust: { ...FILE_TRUST, redacted: [{ page: 1, reason: 'x', boxes: null }] },
    },
    {
      ...FILE_RECORD.data,
      trust: { ...FILE_TRUST, unreliable: [{ page: 1, reason: 'x', lines: null }] },
    },
  ])('malformed or missing file trust throws (%#)', (data) => {
    expect(() => getFileTrust({ data })).toThrow(MalformedTrustMetadataError);
  });

  it('an unrecognized source taints every field', () => {
    const record = {
      ...FILE_RECORD,
      data: { ...FILE_RECORD.data, trust: { ...FILE_TRUST, source: 'new' } },
    };
    expect(getUntrustedFields(record)).toEqual(Object.keys(record.data).sort());
  });
});

describe('path helpers', () => {
  it('reads pointers and dotted paths', () => {
    expect(pointerField('/body')).toBe('body');
    expect(pointerField('/a~1b')).toBe('a/b');
    expect(pointerField('/a~0b')).toBe('a~b');
    expect(dottedField('file.original_filename')).toBe('file');
    for (const bad of ['body', '/a/b', '/a~', '/a~2', 3]) {
      expect(() => pointerField(bad)).toThrow(MalformedTrustMetadataError);
    }
    for (const bad of ['', '/content', '.x', 'x.', 'a..b', null]) {
      expect(() => dottedField(bad)).toThrow(MalformedTrustMetadataError);
    }
  });
});

describe('provenance on writes', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('is sent next to data', async () => {
    const bodies: unknown[] = [];
    globalThis.fetch = vi.fn(async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(init!.body as string));
      return new Response('{}', { status: 201 });
    }) as unknown as typeof fetch;
    const auth: AuthStrategy = { buildHeaders: () => ({}) };
    const client = new FluxClient({ baseUrl: 'https://env.fxns.io', apiPrefix: 'support', auth });
    const provenance = { untrusted_fields: ['body'], source: 'support-inbox' };
    await client.createResource('tickets', { body: 'x' }, { key: 't-1', provenance });
    await client.updateResource('tickets', 'k', { body: 'y' }, { provenance });
    await client.updateResource('tickets', 'k', { body: 'z' });
    expect(bodies).toEqual([
      { data: { body: 'x' }, key: 't-1', provenance },
      { data: { body: 'y' }, provenance },
      { data: { body: 'z' } },
    ]);
  });
});
