/**
 * Domain constants shared by the recorder, the migrations and the import
 * layer. They live below all of them so a schema migration never has to import
 * a query module just to name the one event kind it understands.
 */

/** Host event kind written when a compaction completes. */
export const COMPACTION_KIND = "compaction"
