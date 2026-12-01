export { FluxClient } from './client.js';
export type {
  FluxClientOptions,
  VectorSearchOptions,
  VectorFieldSearchOptions,
  HybridSearchOptions,
  BoostedSearchOptions,
  WriteProvenance,
} from './client.js';
export { SearchMode, buildSearchBody, mergeExtra } from './models.js';
export type {
  VectorSearch,
  VectorFieldSearch,
  VectorBoostConfig,
  HybridConfig,
  SearchRequest,
  UploadFileStatus,
  UploadSignature,
  UploadStatus,
} from './models.js';
export {
  MalformedTrustMetadataError,
  getRecordTrust,
  getFileTrust,
  getUntrustedFields,
  isRecognizedRecordTrust,
  isRecognizedFileTrust,
  pointerField,
  dottedField,
  RECORD_TRUST_SOURCE,
  FILE_TRUST_SOURCE,
} from './trust.js';
export type { RecordTrust, FileContentTrust, FileRegion, FileContentFlag } from './trust.js';
