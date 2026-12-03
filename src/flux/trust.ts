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
const FILE_VERDICTS = ['clean', 'suspicious'];
const PROVENANCE_STATES = ['recorded', 'unknown'];
const FILE_PROCESSING = ['agent_ready', 'storage_only'];
const FLAG_SCOPES = ['line', 'page', 'region'];
/** The key of a collection's file block unless the collection names it otherwise. */
const DEFAULT_FILE_BLOCK_KEY = 'file';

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
  path_format: string;
  /** JSON Pointers relative to the record's `data`. */
  tainted_paths: string[];
  writers: Record<string, string>;
  sources: Record<string, string>;
  [key: string]: unknown;
}

/** A region withheld from a page's text and painted over in its image. */
export interface FileRegion {
  /** Counts from 1. */
  page: number;
  reason: string;
  /** `[x0, y0, x1, y1]`, fractions of the page width and height (`x0 <= x1`, `y0 <= y1`). */
  boxes: number[][];
  [key: string]: unknown;
}

/** Delivered text that is flagged as unreliable. */
export interface FileContentFlag extends FileRegion {
  /** `line`, `page` or `region`. */
  scope: string | null;
  /** Zero-based. */
  lines: number[];
}

/**
 * The trust object of a files record (`data.trust`). Everything file-derived is
 * untrusted. Every field is always sent; a missing one makes the object malformed.
 */
export interface FileContentTrust {
  version: number;
  source: string;
  /** The `uuid` of the file block. */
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

/** A box: `[x0, y0, x1, y1]`, each a fraction of the page, with `x0 <= x1` and `y0 <= y1`. */
function isBox(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    value.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1) &&
    value[0] <= value[2] &&
    value[1] <= value[3]
  );
}

function isRegion(value: unknown): boolean {
  return (
    isObject(value) &&
    isInt(value.page) &&
    value.page >= 1 &&
    typeof value.reason === 'string' &&
    Array.isArray(value.boxes) &&
    value.boxes.every(isBox)
  );
}

function isFlag(value: unknown): boolean {
  if (!isRegion(value)) return false;
  const flag = value as Record<string, unknown>;
  return (
    (flag.scope === null || FLAG_SCOPES.includes(flag.scope as string)) &&
    Array.isArray(flag.lines) &&
    flag.lines.every((line) => isInt(line) && line >= 0)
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
    typeof value.path_format === 'string' &&
    isStringArray(value.tainted_paths) &&
    isStringMap(value.writers) &&
    isStringMap(value.sources);
  // A screened revision carries verdict and reasons together (absent, never null), and
  // `screened` only with them; one writer per tainted path, a source only for one.
  const tainted = new Set(ok ? (value.tainted_paths as string[]) : []);
  const writers = ok ? Object.keys(value.writers as object) : [];
  const consistent =
    value.verdict !== null &&
    value.reasons !== null &&
    (value.verdict === undefined) === (value.reasons === undefined) &&
    !(value.screened === true && value.verdict === undefined) &&
    writers.length === tainted.size &&
    writers.every((path) => tainted.has(path)) &&
    // writers not recorded: no path is known to be tainted (nor, so, a writer or source)
    !(value.provenance === 'unknown' && tainted.size > 0) &&
    (!ok || Object.keys(value.sources as object).every((path) => tainted.has(path)));
  if (!ok || !consistent) {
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

/** Whether this SDK knows a record trust object's version, source, provenance, path format and verdict. */
export function isRecognizedRecordTrust(trust: RecordTrust): boolean {
  return (
    trust.version === 1 &&
    trust.source === RECORD_TRUST_SOURCE &&
    PROVENANCE_STATES.includes(trust.provenance) &&
    trust.path_format === 'json_pointer' &&
    (trust.verdict === undefined || FILE_VERDICTS.includes(trust.verdict as string))
  );
}

/** Whether this SDK knows a files trust object's version, source, verdict and processing. */
export function isRecognizedFileTrust(trust: FileContentTrust): boolean {
  return (
    trust.version === 1 &&
    trust.source === FILE_TRUST_SOURCE &&
    FILE_VERDICTS.includes(trust.verdict) &&
    FILE_PROCESSING.includes(trust.processing)
  );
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

function fileBlocks(data: Record<string, unknown>): Record<string, unknown>[] {
  // The objects of `data` that are a file block on their own: `file` (the default key)
  // with `processing`, which a storage-only block also has (a missing `uuid` then
  // leaves `upload` unbound: malformed, not skipped), or one under any key with the
  // `uuid` and `tainted_paths` an agent-ready block adds. A customer component
  // elsewhere with only `uuid` and `processing` is not a file block.
  return Object.entries(data)
    .filter(
      ([key, value]) =>
        isObject(value) &&
        'processing' in value &&
        (key === DEFAULT_FILE_BLOCK_KEY || ('uuid' in value && 'tainted_paths' in value)),
    )
    .map(([, value]) => value as Record<string, unknown>);
}

function boundBlock(
  data: Record<string, unknown>,
  upload: unknown,
): Record<string, unknown> | undefined {
  // The object of `data` with `processing` whose string `uuid` is `upload`: the block
  // `data.trust` names, under any key (a storage-only block under the collection's own
  // key has no `tainted_paths`).
  if (typeof upload !== 'string' || upload.length === 0) return undefined;
  const found = Object.entries(data).find(
    ([key, value]) =>
      key !== 'trust' && isObject(value) && 'processing' in value && value.uuid === upload,
  );
  return found?.[1] as Record<string, unknown> | undefined;
}

function isFilesData(data: Record<string, unknown>): boolean {
  // A files record is known by a `data.trust` with source `end_user_upload`, by a file
  // block, or by an object that `data.trust.upload` names. A customer field named
  // `trust` alone does not make one.
  const trust = data.trust;
  return (
    (isObject(trust) && trust.source === FILE_TRUST_SOURCE) ||
    fileBlocks(data).length > 0 ||
    (isObject(trust) && boundBlock(data, trust.upload) !== undefined)
  );
}

/**
 * Read the trust object of a files record (`data.trust`).
 *
 * A files record is one whose `data.trust` has source `end_user_upload`, or whose
 * `data` holds its file block: `file` with `processing`, an object under
 * another key with `uuid`, `processing` and `tainted_paths`, or an object with
 * `processing` whose `uuid` is `data.trust.upload`. `upload` names the `uuid` of the
 * file block, which a files record always has, and `processing` is `agent_ready`
 * exactly when the block's is.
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
  const trust = parseFileTrust(data.trust);
  const block = boundBlock(data, trust.upload);
  if (block === undefined) {
    throw new MalformedTrustMetadataError("data.trust.upload is not a file block's uuid");
  }
  // Flux reports agent_ready exactly when the block is agent_ready (a processing this
  // SDK does not know is left to isRecognizedFileTrust).
  if (
    FILE_PROCESSING.includes(trust.processing) &&
    (block.processing === 'agent_ready') !== (trust.processing === 'agent_ready')
  ) {
    throw new MalformedTrustMetadataError('data.trust.processing disagrees with the file block');
  }
  return trust;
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
