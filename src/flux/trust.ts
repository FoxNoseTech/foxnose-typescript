/**
 * Typed trust metadata of Flux records.
 *
 * Flux reads return plain objects. These readers check the trust metadata they carry:
 *
 * - `_sys.trust` on a record of a collection with guardrails in `provenance` or
 *   `screened` mode, when the Flux API's `trust_delivery` is `metadata`;
 * - `data.trust` on a record of a files collection.
 *
 * A record without trust metadata says nothing about whether it can be trusted: the
 * collection may have guardrails off, or the API may not deliver the metadata. Trust
 * metadata that is present but malformed throws {@link MalformedTrustMetadataError};
 * treat that record as untrusted.
 *
 * @module
 */

export const RECORD_TRUST_SOURCE = 'record_write';
export const FILE_TRUST_SOURCE = 'end_user_upload';

/** A record carries trust metadata that cannot be read. Treat it as untrusted. */
export class MalformedTrustMetadataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedTrustMetadataError';
  }
}

/** The guardrails trust object of a record (`_sys.trust`). */
export interface RecordTrust {
  version: number;
  source: string;
  provenance?: string | null;
  screened: boolean;
  /** Set on a revision that was screened: `clean` or `suspicious`. */
  verdict?: string | null;
  reasons?: string[] | null;
  path_format?: string | null;
  /** JSON Pointers relative to the record's `data`. */
  tainted_paths: string[];
  writers: Record<string, string>;
  sources: Record<string, string>;
  [key: string]: unknown;
}

/** A region withheld from a page's text and painted over in its image. */
export interface FileRegion {
  page: number;
  reason: string;
  boxes: number[][];
  [key: string]: unknown;
}

/** Delivered text that is flagged as unreliable. */
export interface FileContentFlag extends FileRegion {
  scope?: string | null;
  lines: number[];
}

/** The trust object of a files record (`data.trust`). Everything file-derived is untrusted. */
export interface FileContentTrust {
  version: number;
  source: string;
  upload?: string | null;
  verdict: string;
  reasons: string[];
  processing: string;
  redacted: FileRegion[];
  unreliable: FileContentFlag[];
  /** Dotted paths of the record, such as `content` and `file.original_filename`. */
  tainted_paths: string[];
  [key: string]: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function isStringMap(value: unknown): value is Record<string, string> {
  return isObject(value) && Object.values(value).every((v) => typeof v === 'string');
}

const TOP_LEVEL_POINTER = /^\/(?:[^/~]|~[01])*$/;

/**
 * The field a top-level JSON Pointer names: `/body` is `body`, `/a~1b` is `a/b`.
 * @throws MalformedTrustMetadataError The value is not a top-level JSON Pointer.
 */
export function pointerField(pointer: unknown): string {
  if (typeof pointer !== 'string' || !TOP_LEVEL_POINTER.test(pointer)) {
    throw new MalformedTrustMetadataError('a tainted path is not a top-level JSON Pointer');
  }
  return pointer.slice(1).replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * The top-level field a dotted files path names: `file.original_filename` is `file`.
 * @throws MalformedTrustMetadataError The value is not a dotted path of non-empty segments.
 */
export function dottedField(path: unknown): string {
  if (
    typeof path !== 'string' ||
    path.length === 0 ||
    path.startsWith('/') ||
    path.split('.').some((part) => part.length === 0)
  ) {
    throw new MalformedTrustMetadataError('a files tainted path is not a dotted path');
  }
  return path.split('.')[0];
}

/** A field that may be absent or `null`. */
function optional(value: unknown, check: (v: unknown) => boolean): boolean {
  return value === undefined || value === null || check(value);
}

/** A field that may be absent, but is never `null` when present. */
function absentOr(value: unknown, check: (v: unknown) => boolean): boolean {
  return value === undefined || check(value);
}

function isRegion(value: unknown): boolean {
  return (
    isObject(value) &&
    isInt(value.page) &&
    typeof value.reason === 'string' &&
    absentOr(
      value.boxes,
      (b) =>
        Array.isArray(b) &&
        b.every((box) => Array.isArray(box) && box.every((n) => typeof n === 'number')),
    )
  );
}

function isFlag(value: unknown): boolean {
  return (
    isRegion(value) &&
    optional((value as Record<string, unknown>).scope, (s) => typeof s === 'string') &&
    absentOr((value as Record<string, unknown>).lines, (l) => Array.isArray(l) && l.every(isInt))
  );
}

function parseRecordTrust(value: unknown): RecordTrust {
  if (!isObject(value)) {
    throw new MalformedTrustMetadataError('_sys.trust is not an object');
  }
  const ok =
    isInt(value.version) &&
    typeof value.source === 'string' &&
    optional(value.provenance, (v) => typeof v === 'string') &&
    absentOr(value.screened, (v) => typeof v === 'boolean') &&
    optional(value.verdict, (v) => typeof v === 'string') &&
    optional(value.reasons, isStringArray) &&
    optional(value.path_format, (v) => typeof v === 'string') &&
    isStringArray(value.tainted_paths) &&
    absentOr(value.writers, isStringMap) &&
    absentOr(value.sources, isStringMap);
  if (!ok) {
    throw new MalformedTrustMetadataError('_sys.trust is malformed');
  }
  const trust = {
    ...value,
    screened: value.screened ?? false,
    writers: value.writers ?? {},
    sources: value.sources ?? {},
  } as RecordTrust;
  for (const path of [
    ...trust.tainted_paths,
    ...Object.keys(trust.writers),
    ...Object.keys(trust.sources),
  ]) {
    pointerField(path);
  }
  return trust;
}

function parseFileTrust(value: unknown): FileContentTrust {
  if (!isObject(value)) {
    throw new MalformedTrustMetadataError('data.trust is not an object');
  }
  const ok =
    isInt(value.version) &&
    typeof value.source === 'string' &&
    optional(value.upload, (v) => typeof v === 'string') &&
    typeof value.verdict === 'string' &&
    absentOr(value.reasons, isStringArray) &&
    typeof value.processing === 'string' &&
    absentOr(value.redacted, (v) => Array.isArray(v) && v.every(isRegion)) &&
    absentOr(value.unreliable, (v) => Array.isArray(v) && v.every(isFlag)) &&
    isStringArray(value.tainted_paths);
  if (!ok) {
    throw new MalformedTrustMetadataError('data.trust is malformed');
  }
  // Absent lists read as empty, so the result matches its type.
  const region = (r: Record<string, unknown>) => ({ ...r, boxes: r.boxes ?? [] });
  const trust = {
    ...value,
    reasons: value.reasons ?? [],
    redacted: ((value.redacted ?? []) as Record<string, unknown>[]).map(region),
    unreliable: ((value.unreliable ?? []) as Record<string, unknown>[]).map((f) => ({
      ...region(f),
      lines: f.lines ?? [],
    })),
  } as FileContentTrust;
  for (const path of trust.tainted_paths) {
    dottedField(path);
  }
  return trust;
}

/** Whether this SDK knows a record trust object's version and source. */
export function isRecognizedRecordTrust(trust: RecordTrust): boolean {
  return (
    trust.version === 1 &&
    trust.source === RECORD_TRUST_SOURCE &&
    trust.path_format === 'json_pointer'
  );
}

/** Whether this SDK knows a files trust object's version and source. */
export function isRecognizedFileTrust(trust: FileContentTrust): boolean {
  return trust.version === 1 && trust.source === FILE_TRUST_SOURCE;
}

/**
 * Read a record's guardrails trust object (`_sys.trust`).
 * @returns `null` when the record carries none.
 * @throws MalformedTrustMetadataError `_sys.trust` is present but cannot be read.
 */
export function getRecordTrust(record: unknown): RecordTrust | null {
  const sys = isObject(record) ? record._sys : undefined;
  if (!isObject(sys) || !('trust' in sys)) {
    return null;
  }
  return parseRecordTrust(sys.trust);
}

function isFilesData(data: Record<string, unknown>): boolean {
  // The file block's key is the collection's own (`file` by default), so a files
  // record is known by the block's shape, or by its `data.trust`.
  if (isObject(data.trust) && data.trust.source === FILE_TRUST_SOURCE) {
    return true;
  }
  return Object.values(data).some(
    (value) => isObject(value) && 'uuid' in value && 'processing' in value,
  );
}

/**
 * Read the trust object of a files record (`data.trust`).
 *
 * A files record is one whose `data` holds a file block (an object with `uuid` and
 * `processing`, under the collection's own key) or a `data.trust` with source
 * `end_user_upload`.
 * @returns `null` when the record is not a files record.
 * @throws MalformedTrustMetadataError The record is a files record and its `trust`
 *   is missing or cannot be read.
 */
export function getFileTrust(record: unknown): FileContentTrust | null {
  const data = isObject(record) ? record.data : undefined;
  if (!isObject(data) || !isFilesData(data)) {
    return null;
  }
  if (!('trust' in data)) {
    throw new MalformedTrustMetadataError('a files record has no data.trust');
  }
  return parseFileTrust(data.trust);
}

/**
 * The record's top-level `data` fields that hold untrusted values, sorted.
 *
 * The union of what `_sys.trust` and a files record's `data.trust` list. When either
 * is present but not recognized, every `data` field is returned.
 *
 * @throws MalformedTrustMetadataError Trust metadata is present but cannot be read.
 */
export function getUntrustedFields(record: unknown): string[] {
  const data = isObject(record) && isObject(record.data) ? record.data : {};
  const fields = new Set<string>();
  const recordTrust = getRecordTrust(record);
  const fileTrust = getFileTrust(record);
  if (recordTrust) {
    const tainted = recordTrust.tainted_paths.map(pointerField);
    if (!isRecognizedRecordTrust(recordTrust)) {
      return [...new Set([...Object.keys(data), ...tainted])].sort();
    }
    tainted.forEach((f) => fields.add(f));
  }
  if (fileTrust) {
    const tainted = fileTrust.tainted_paths.map(dottedField);
    if (!isRecognizedFileTrust(fileTrust)) {
      return [...new Set([...Object.keys(data), ...tainted])].sort();
    }
    tainted.forEach((f) => fields.add(f));
  }
  return [...fields].sort();
}
