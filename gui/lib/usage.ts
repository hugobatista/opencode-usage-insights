/**
 * Pure model-key and billed-token helpers shared by the stats queries, the
 * panel formatters and the GUI. No host imports.
 */

export const MODEL_KEY_SEPARATOR = "#"

/** `modelKey(modelID, variant)`: the family, with the variant as a suffix. */
export function modelKey(modelID: string, variant: string | undefined): string {
  return `${modelID}${MODEL_KEY_SEPARATOR}${variant ?? ""}`
}

export function billedTokens(usage: { input: number; cached: number; cacheWrite: number; output: number; reasoning: number }): number {
  return usage.input + usage.cached + usage.cacheWrite + usage.output + usage.reasoning
}
