/**
 * Public surface of the stats database. The implementation is split by
 * responsibility so a migration, a recorder write and an NDJSON import can be
 * read and tested without loading the whole engine. This barrel preserves the
 * import path every caller and test already uses.
 */

export { SCHEMA_VERSION, TABLES, hasTable, type TableName } from "./schema"
export { openStatsDb, openStatsDbReadOnly, openStatsDbWrite } from "./open"
export {
  recordCompaction,
  recordContextItem,
  recordPrompt,
  recordStandingSnapshot,
  recordStep,
  recordUsage,
  upsertSession,
  type CompactionRecord,
  type ContextItemRecord,
  type PromptRecord,
  type SessionRecord,
  type StandingRows,
  type StandingSnapshotRecord,
  type StandingSnapshotResult,
  type StepRecord,
  type UsageRecord,
} from "./records"
export { exportNdjson, importNdjson } from "./ndjson"
