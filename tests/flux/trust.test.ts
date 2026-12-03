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
  isRecognizedFileTrust,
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
    file: {
      uuid: '9b1e5c3a',
      kind: 'document',
      processing: 'agent_ready',
      tainted_paths: ['file.original_filename', 'content'],
    },
    content: [{ page: 1, text: '# Invoice' }],
    content_flags: {},
    trust: FILE_TRUST,
    label: 'mine',
  },
};

function without(object: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));
}

function withFileTrust(changes: Record<string, unknown>) {
  return { ...FILE_RECORD.data, trust: { ...FILE_TRUST, ...changes } };
}

const REGION = FILE_TRUST.redacted[0];
const FLAG = FILE_TRUST.unreliable[0];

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

  it('reads an object without verdict and reasons (provenance mode)', () => {
    const rest = { ...without(without(TRUST, 'verdict'), 'reasons'), screened: false };
    const trust = getRecordTrust({ _sys: { trust: rest }, data: {} })!;
    expect(trust.verdict).toBeUndefined();
    expect(isRecognizedRecordTrust(trust)).toBe(true);
  });

  it.each([
    'version',
    'source',
    'provenance',
    'screened',
    'path_format',
    'tainted_paths',
    'writers',
    'sources',
  ])('a record trust object without %s throws', (key) => {
    const record = { ...RECORD, _sys: { ...RECORD._sys, trust: without(TRUST, key) } };
    expect(() => getRecordTrust(record)).toThrow(MalformedTrustMetadataError);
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
    withTrust({ provenance: null }),
    withTrust({ writers: null }),
    withTrust({ sources: null }),
    withTrust({ path_format: null }),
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

  it.each(['verdict', 'reasons'])('%s without its partner is malformed', (key) => {
    for (const record of [
      { ...RECORD, _sys: { ...RECORD._sys, trust: without(TRUST, key) } },
      withTrust({ [key]: null }),
    ]) {
      expect(() => getRecordTrust(record)).toThrow(MalformedTrustMetadataError);
    }
  });

  it.each([
    { screened: false, verdict: null, reasons: null },
    { screened: true, verdict: undefined, reasons: undefined },
    { writers: {} },
    { writers: { '/body': 'mcp_agent' } },
    { writers: { ...TRUST.writers, '/other': 'mcp_agent' } },
    { sources: { '/other': 's' } },
  ])('inconsistent record trust %j is malformed', (changes) => {
    const trust: Record<string, unknown> = { ...TRUST, ...changes };
    for (const key of Object.keys(changes)) if (trust[key] === undefined) delete trust[key];
    const record = { ...RECORD, _sys: { ...RECORD._sys, trust } };
    expect(() => getRecordTrust(record)).toThrow(MalformedTrustMetadataError);
  });

  it('an unknown record verdict is not recognized', () => {
    const record = withTrust({ verdict: 'trusted', reasons: [] });
    expect(isRecognizedRecordTrust(getRecordTrust(record)!)).toBe(false);
    expect(getUntrustedFields(record)).toEqual(['a/b', 'body', 'subject']);
  });

  it('does not quote the record in the error', () => {
    expect(() => getRecordTrust(withTrust({ version: 'secret-ish value' }))).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('secret-ish') }),
    );
    expect(() => getRecordTrust(withTrust({ version: 'secret-ish value' }))).toThrow(
      MalformedTrustMetadataError,
    );
  });
});

describe('file trust', () => {
  it('is typed', () => {
    const trust = getFileTrust(FILE_RECORD)!;
    expect(trust.redacted[0].page).toBe(1);
    expect(trust.unreliable[0].lines).toEqual([3, 4]);
    expect(getUntrustedFields(FILE_RECORD)).toEqual(['content', 'file']);
  });

  it.each([
    // every field Flux sends is required
    ...Object.keys(FILE_TRUST).map((key) => ({
      ...FILE_RECORD.data,
      trust: without(FILE_TRUST, key),
    })),
    ...Object.keys(REGION).map((key) => withFileTrust({ redacted: [without(REGION, key)] })),
    ...Object.keys(FLAG).map((key) => withFileTrust({ unreliable: [without(FLAG, key)] })),
    withFileTrust({ upload: null }),
    withFileTrust({ upload: 123 }),
    withFileTrust({ unreliable: [{ ...FLAG, scope: {} }] }),
    withFileTrust({ unreliable: [{ ...FLAG, lines: ['3'] }] }),
    withFileTrust({ unreliable: [{ ...FLAG, lines: [1.5] }] }),
    withFileTrust({ redacted: [{ ...REGION, boxes: [['0.2']] }] }),
    withFileTrust({ redacted: [{ ...REGION, boxes: [[true]] }] }),
    withFileTrust({ redacted: [{ ...REGION, boxes: [[Infinity]] }] }),
    withFileTrust({ redacted: [{ ...REGION, boxes: [[NaN]] }] }),
    withFileTrust({ redacted: [{ ...REGION, boxes: [{ secret: 1 }] }] }),
    // a box is [x0, y0, x1, y1], each a fraction of the page
    withFileTrust({ redacted: [{ ...REGION, boxes: [[]] }] }),
    withFileTrust({ redacted: [{ ...REGION, boxes: [[0, 1, 0.5]] }] }),
    withFileTrust({ redacted: [{ ...REGION, boxes: [[0, 0, 1, 1, 1]] }] }),
    withFileTrust({ redacted: [{ ...REGION, boxes: [[0, 0, 1, 1.01]] }] }),
    withFileTrust({ unreliable: [{ ...FLAG, boxes: [[-0.1, 0, 1, 1]] }] }),
    // pages count from 1, lines from 0
    withFileTrust({ redacted: [{ ...REGION, page: 0 }] }),
    withFileTrust({ unreliable: [{ ...FLAG, page: -1 }] }),
    withFileTrust({ unreliable: [{ ...FLAG, lines: [-1] }] }),
    // x0 <= x1 and y0 <= y1
    withFileTrust({ redacted: [{ ...REGION, boxes: [[0.9, 0.1, 0.1, 0.2]] }] }),
    withFileTrust({ unreliable: [{ ...FLAG, boxes: [[0.1, 0.9, 0.2, 0.1]] }] }),
    // scope is line, page or region (or null)
    withFileTrust({ unreliable: [{ ...FLAG, scope: 'not-a-scope' }] }),
  ])('a missing or malformed file trust field throws (%#)', (data) => {
    expect(() => getFileTrust({ data })).toThrow(MalformedTrustMetadataError);
  });

  it('reads a null scope and integer box coordinates', () => {
    const data = withFileTrust({
      unreliable: [{ ...FLAG, scope: null }],
      redacted: [{ ...REGION, boxes: [[0, 0.5, 1, 1]] }],
    });
    const trust = getFileTrust({ data })!;
    expect(trust.unreliable[0].scope).toBeNull();
    expect(trust.redacted[0].boxes).toEqual([[0, 0.5, 1, 1]]);
    // a zero-width box and a page-scope flag with a line (core writes both)
    const flag = { ...FLAG, scope: 'page', lines: [0], boxes: [[0.5, 0, 0.5, 1]] };
    expect(getFileTrust({ data: withFileTrust({ unreliable: [flag] }) })!.unreliable[0].scope).toBe(
      'page',
    );
  });

  it("reads a file block under the collection's own key", () => {
    const trust = { ...FILE_TRUST, tainted_paths: ['scan.original_filename', 'content'] };
    const data = {
      scan: {
        uuid: '9b1e5c3a',
        processing: 'agent_ready',
        tainted_paths: ['scan.original_filename', 'content'],
      },
      content: [{ page: 1, text: '# Invoice' }],
      trust,
    };
    expect(getFileTrust({ data })!.tainted_paths).toEqual(trust.tainted_paths);
    expect(getUntrustedFields({ data })).toEqual(['content', 'scan']);
    // a file block without its trust object is malformed, not trusted
    expect(() => getFileTrust({ data: { scan: data.scan, content: [] } })).toThrow(
      MalformedTrustMetadataError,
    );
    // data.trust marks a files record on its own; without its file block it is
    // malformed (upload names a block that is not there)
    expect(() => getFileTrust({ data: { trust } })).toThrow(MalformedTrustMetadataError);
  });

  it('is null outside a files record', () => {
    expect(getFileTrust(RECORD)).toBeNull();
    expect(getFileTrust({ data: { trust: { anything: 1 } } })).toBeNull();
    // a customer component with uuid and processing is not a file block
    const ordinary = { data: { asset: { uuid: 'c-1', processing: 'done' }, body: 'x' } };
    expect(getFileTrust(ordinary)).toBeNull();
    expect(getUntrustedFields(ordinary)).toEqual([]);
  });

  it('a storage-only file block without its trust is malformed', () => {
    // A storage-only block has no tainted_paths; under `file` it is still a file
    // block, so a missing or unreadable data.trust fails closed.
    const block = { uuid: '9b1e5c3a', processing: 'storage_only', original_filename: 'x.pdf' };
    for (const data of [
      { file: block, label: 'x' },
      { file: block, trust: 'trusted' },
      { file: block, trust: null },
    ]) {
      expect(() => getFileTrust({ data })).toThrow(MalformedTrustMetadataError);
      expect(() => getUntrustedFields({ data })).toThrow(MalformedTrustMetadataError);
    }
    const trust = {
      ...FILE_TRUST,
      processing: 'storage_only',
      redacted: [],
      unreliable: [],
      tainted_paths: ['file.original_filename'],
    };
    expect(getUntrustedFields({ data: { file: block, trust } })).toEqual(['file']);
  });

  it.each([123, null, '', ['9b1e5c3a']])(
    'a file block with a malformed uuid %j binds no upload',
    (uuid) => {
      const data = {
        ...FILE_RECORD.data,
        file: { ...FILE_RECORD.data.file, uuid },
        trust: { ...FILE_TRUST, upload: uuid === null || uuid === '' ? '' : String(uuid) },
      };
      expect(() => getFileTrust({ data })).toThrow(MalformedTrustMetadataError);
    },
  );

  it.each(['', 'other-upload', '9B1E5C3A'])(
    "an upload %j that is not the file block's uuid is malformed",
    (upload) => {
      const data = withFileTrust({ upload });
      expect(() => getFileTrust({ data })).toThrow(MalformedTrustMetadataError);
      expect(() => getUntrustedFields({ data })).toThrow(MalformedTrustMetadataError);
    },
  );

  it.each([{ verdict: 'trusted' }, { processing: 'agent_ready_typo' }])(
    'an unknown %j is not recognized',
    (changes) => {
      const data = withFileTrust(changes);
      expect(isRecognizedFileTrust(getFileTrust({ data })!)).toBe(false);
      expect(getUntrustedFields({ data })).toEqual(Object.keys(data).sort());
    },
  );

  it('reads a file trust object with an unknown source instead of skipping it', () => {
    // a source this SDK does not know
    const data = {
      file: FILE_RECORD.data.file,
      trust: { ...FILE_TRUST, source: 'future_source' },
      body: 'x',
    };
    const trust = getFileTrust({ data })!;
    expect(isRecognizedFileTrust(trust)).toBe(false);
    expect(getUntrustedFields({ data })).toEqual(['body', 'file', 'trust']);
    for (const source of [null, 5, ['end_user_upload']]) {
      expect(() =>
        getFileTrust({ data: { ...FILE_RECORD.data, trust: { ...FILE_TRUST, source } } }),
      ).toThrow(MalformedTrustMetadataError);
    }
  });

  it.each(['upload', 'verdict', 'tainted_paths', 'redacted'])(
    'a truncated file trust object without %s and with an unknown source is refused',
    (key) => {
      // the file block makes it a files record: an unknown source and a missing key
      // are read, and refused
      const trust = without({ ...FILE_TRUST, source: 'future_source' }, key);
      const data = { ...FILE_RECORD.data, trust };
      expect(() => getFileTrust({ data })).toThrow(MalformedTrustMetadataError);
      expect(() => getUntrustedFields({ data })).toThrow(MalformedTrustMetadataError);
    },
  );

  it.each([
    { tainted_paths: ['/body'] },
    { redacted: true, unreliable: 'sometimes' },
    { upload: 'u-1', note: 'x' },
    { ...FILE_TRUST, source: 'future_source' },
  ])('a customer trust field %j is not file trust', (trust) => {
    // without the source end_user_upload or a file block, a field named "trust" is
    // the customer's own data, whatever keys it has
    const data = { trust, body: 'x' };
    expect(getFileTrust({ data })).toBeNull();
    expect(getUntrustedFields({ data })).toEqual([]);
    // a customer component that does not carry upload as its uuid binds nothing
    expect(getFileTrust({ data: { ...data, asset: { uuid: 'c-1', processing: 'x' } } })).toBeNull();
  });

  it("binds upload to a storage-only block under the collection's own key", () => {
    // Flux strips tainted_paths from a storage-only block, under any key
    const block = { uuid: FILE_TRUST.upload, processing: 'storage_only', size: 10 };
    const trust = {
      ...FILE_TRUST,
      processing: 'storage_only',
      redacted: [],
      unreliable: [],
      tainted_paths: ['scan.original_filename'],
    };
    const data = { scan: block, trust, label: 'x' };
    expect(getFileTrust({ data })!.tainted_paths).toEqual(['scan.original_filename']);
    expect(getUntrustedFields({ data })).toEqual(['scan']);
    for (const uuid of ['other', 123, '']) {
      const moved = { ...data, scan: { ...block, uuid } };
      // data.trust names no block: malformed
      expect(() => getFileTrust({ data: moved })).toThrow(MalformedTrustMetadataError);
      // with an unknown source and no block it names, it is not a files record
      expect(
        getFileTrust({ data: { ...moved, trust: { ...trust, source: 'future_source' } } }),
      ).toBeNull();
    }
    // an unknown source is still read when the block it names is there
    const unknown = { ...data, trust: { ...trust, source: 'future_source' } };
    expect(isRecognizedFileTrust(getFileTrust({ data: unknown })!)).toBe(false);
    expect(getUntrustedFields({ data: unknown })).toEqual(['label', 'scan', 'trust']);
    // an object without processing is not a file block, whatever its uuid
    expect(() =>
      getFileTrust({ data: { scan: { uuid: FILE_TRUST.upload }, trust: FILE_TRUST } }),
    ).toThrow(MalformedTrustMetadataError);
    // data.trust does not name itself
    expect(() =>
      getFileTrust({ data: { trust: { ...FILE_TRUST, uuid: FILE_TRUST.upload } } }),
    ).toThrow(MalformedTrustMetadataError);
  });

  it.each([
    ['agent_ready', 'agent_ready', true],
    ['storage_only', 'storage_only', true],
    ['pending', 'storage_only', true], // Flux: anything else is storage_only
    ['agent_ready', 'storage_only', false],
    ['storage_only', 'agent_ready', false],
    ['pending', 'agent_ready', false],
  ] as const)('block processing %s with trust processing %s: consistent %s', (b, t, ok) => {
    const data = {
      ...FILE_RECORD.data,
      file: { ...(FILE_RECORD.data.file as object), processing: b },
      trust: { ...FILE_TRUST, processing: t },
    };
    if (ok) {
      expect(getFileTrust({ data })!.processing).toBe(t);
    } else {
      expect(() => getFileTrust({ data })).toThrow(MalformedTrustMetadataError);
      expect(() => getUntrustedFields({ data })).toThrow(MalformedTrustMetadataError);
    }
  });

  it.each(['recored', '', 'RECORDED'])('an unknown provenance %j is not recognized', (p) => {
    const record = withTrust({ provenance: p });
    expect(isRecognizedRecordTrust(getRecordTrust(record)!)).toBe(false);
    expect(getUntrustedFields(record)).toEqual(Object.keys(record.data).sort());
    expect(isRecognizedRecordTrust(getRecordTrust(withTrust({ provenance: 'recorded' }))!)).toBe(
      true,
    );
    const empty = withTrust({ provenance: 'unknown', tainted_paths: [], writers: {}, sources: {} });
    expect(isRecognizedRecordTrust(getRecordTrust(empty)!)).toBe(true);
    expect(getUntrustedFields(empty)).toEqual([]);
  });

  it.each([
    {},
    { writers: {}, sources: {} },
    { tainted_paths: [], sources: {} },
    { tainted_paths: [], writers: {}, sources: { '/body': 'x' } },
  ])('unknown provenance with paths %j is malformed', (changes) => {
    // core lists no paths, writers or sources when the writers were not recorded
    const record = withTrust({ provenance: 'unknown', ...changes });
    expect(() => getRecordTrust(record)).toThrow(MalformedTrustMetadataError);
    expect(() => getUntrustedFields(record)).toThrow(MalformedTrustMetadataError);
  });

  it.each(
    [null, 123, '', 'absent'].flatMap((uuid) =>
      ['absent', null, 'x', 'ok'].map((trust) => [uuid, trust] as const),
    ),
  )('a default file block with uuid %j and trust %j is still a files record', (uuid, trust) => {
    // `file` with processing marks a files record whatever its uuid, so a missing or
    // malformed uuid or trust fails closed instead of reading as plain
    const block: Record<string, unknown> = { processing: 'storage_only', original_filename: 'x' };
    if (uuid !== 'absent') block.uuid = uuid;
    const data: Record<string, unknown> = { file: block, label: 'x' };
    if (trust !== 'absent') data.trust = trust === 'ok' ? FILE_TRUST : trust;
    expect(() => getFileTrust({ data })).toThrow(MalformedTrustMetadataError);
    expect(() => getUntrustedFields({ data })).toThrow(MalformedTrustMetadataError);
    // another key still needs uuid, processing and tainted_paths
    expect(getFileTrust({ data: { asset: block, label: 'x' } })).toBeNull();
  });

  it('unrecognized trust lists only the real data fields', () => {
    // paths an unrecognized object lists are not read
    expect(
      getUntrustedFields(
        withTrust({
          version: 2,
          tainted_paths: ['/ghost'],
          writers: { '/ghost': 'x' },
          sources: {},
        }),
      ),
    ).toEqual(['a/b', 'body', 'subject']);
    const data = withFileTrust({ version: 2, tainted_paths: ['ghost'] });
    expect(getUntrustedFields({ data })).toEqual(Object.keys(FILE_RECORD.data).sort());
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
