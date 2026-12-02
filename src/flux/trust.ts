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
  provenance: string;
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
  scope: string | null;
  lines: number[];
}

/**
 * The trust object of a files record (`data.trust`). Everything file-derived is
 * untrusted. Every field is always sent; a missing one makes the object malformed.
 */
export interface FileContentTrust {
  version: number;
  source: string;
  upload: string;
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

function isBox(value: unknown): boolean {
  return Array.isArray(value) && value.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function isRegion(value: unknown): boolean {
  return (
    isObject(value) &&
    isInt(value.page) &&
    typeof value.reason === 'string' &&
    Array.isArray(value.boxes) &&
    value.boxes.every(isBox)
  );
}

function isFlag(value: unknown): boolean {
  if (!isRegion(value)) return false;
  const flag = value as Record<string, unknown>;
  return (
    (flag.scope === null || typeof flag.scope === 'string') &&
    Array.isArray(flag.lines) &&
    flag.lines.every(isInt)
  );
}

function parseRecordTrust(value: unknown): RecordTrust {
  if (!isObject(value)) {
    throw new MalformedTrustMetadataError('_sys.trust is not an object');
  }
  const ok =
    isInt(value.version) &&
    typeof value.source === 'string' &&
    typeof value.provenance === 'string' &&
    typeof value.screened === 'boolean' &&
    optional(value.verdict, (v) => typeof v === 'string') &&
    optional(value.reasons, isStringArray) &&
    optional(value.path_format, (v) => typeof v === 'string') &&
    isStringArray(value.tainted_paths) &&
    isStringMap(value.writers) &&
    isStringMap(value.sources);
  if (!ok) {
    throw new MalformedTrustMetadataError('_sys.trust is malformed');
  }
  const trust = { ...value } as RecordTrust;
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
    typeof value.upload === 'string' &&
    typeof value.verdict === 'string' &&
    isStringArray(value.reasons) &&
    typeof value.processing === 'string' &&
    Array.isArray(value.redacted) &&
    value.redacted.every(isRegion) &&
    Array.isArray(value.unreliable) &&
    value.unreliable.every(isFlag) &&
    isStringArray(value.tainted_paths);
  if (!ok) {
    throw new MalformedTrustMetadataError('data.trust is malformed');
  }
  const trust = { ...value } as FileContentTrust;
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

const FILE_TRUST_KEYS = ['upload', 'verdict', 'tainted_paths'];
const FILE_BLOCK_KEYS = ['uuid', 'processing', 'tainted_paths'];

function isFileTrustShaped(trust: unknown): boolean {
  // A file trust object by its source, or by the keys only a file trust object has,
  // so an unknown source is read (and not recognized) instead of skipped.
  return (
    isObject(trust) &&
    (trust.source === FILE_TRUST_SOURCE || FILE_TRUST_KEYS.every((key) => key in trust))
  );
}

function isFilesData(data: Record<string, unknown>): boolean {
  // A files record is known by its `data.trust`, or by its file block: under the
  // collection's own key (`file` by default), with the keys the upload pipeline
  // writes. A customer component with only some of them is not a file block.
  if (isFileTrustShaped(data.trust)) {
    return true;
  }
  return Object.values(data).some(
    (value) => isObject(value) && FILE_BLOCK_KEYS.every((key) => key in value),
  );
}

/**
 * Read the trust object of a files record (`data.trust`).
 *
 * A files record is one whose `data.trust` is a file trust object (source
 * `end_user_upload`, or the `upload`, `verdict` and `tainted_paths` keys), or whose
 * `data` holds a file block under the collection's own key (an object with `uuid`,
 * `processing` and `tainted_paths`).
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
 * is present but not recognized, every `data` field is returned (and none of the
 * paths it lists, which are not read).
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
      return Object.keys(data).sort();
    }
    tainted.forEach((f) => fields.add(f));
  }
  if (fileTrust) {
    const tainted = fileTrust.tainted_paths.map(dottedField);
    if (!isRecognizedFileTrust(fileTrust)) {
      return Object.keys(data).sort();
    }
    tainted.forEach((f) => fields.add(f));
  }
  return [...fields].sort();
}
