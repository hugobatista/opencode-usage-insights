import type { OpenCodeClient } from "@opencode/client"
import { UsageInsights } from "./bindings"
import type {
  BackfillInput,
  FiltersOutput,
  HostBackfillOutput,
  PanelInput,
  PanelOutput,
  PruneInput,
  RecordedEvent,
  SessionTotalsInput,
  SessionTotalsOutput,
  SessionInsightsInput,
  SessionInsightsOutput,
  VacuumInput,
  VacuumOutput,
  WipeInput,
} from "../gui/lib/contracts"
import type { BackfillResult, DbInfo, PruneResult, WipeResult } from "../gui/lib/types"

/**
 * Typed TUI client for the usage RPC. The contract uses JSON Schema, so the
 * generated client returns `unknown`; this wrapper is the one place the TUI
 * casts it back to the declared types. The desktop GUI has its own adapter in
 * `gui/api.ts`.
 */

export type UsageLocation = {
  directory?: string | undefined
}

export type UsageApi = ReturnType<typeof usageApi>

export function usageApi(client: OpenCodeClient, location?: UsageLocation | undefined) {
  const rpc = client.rpc(UsageInsights)
  const options = (signal?: AbortSignal | undefined) => ({
    ...(location !== undefined && location.directory !== undefined ? { location: { directory: location.directory } } : {}),
    ...(signal !== undefined ? { signal } : {}),
  })

  return {
    panel: (input: PanelInput, signal?: AbortSignal) =>
      rpc.panel(input, options(signal)) as Promise<PanelOutput>,
    sessionInsights: (input: SessionInsightsInput, signal?: AbortSignal) =>
      rpc.sessionInsights(input, options(signal)) as Promise<SessionInsightsOutput>,
    sessionTotals: (input: SessionTotalsInput, signal?: AbortSignal) =>
      rpc.sessionTotals(input, options(signal)) as Promise<SessionTotalsOutput>,
    filters: (signal?: AbortSignal) => rpc.filters({}, options(signal)) as Promise<FiltersOutput>,
    dbInfo: (signal?: AbortSignal) => rpc.dbInfo({}, options(signal)) as Promise<DbInfo>,
    prune: (input: PruneInput, signal?: AbortSignal) =>
      rpc.prune(input, options(signal)) as Promise<PruneResult>,
    wipe: (input: WipeInput, signal?: AbortSignal) =>
      rpc.wipe(input, options(signal)) as Promise<WipeResult>,
    vacuum: (input: VacuumInput, signal?: AbortSignal) =>
      rpc.vacuum(input, options(signal)) as Promise<VacuumOutput>,
    backfill: (input: BackfillInput, signal?: AbortSignal) =>
      rpc.backfill(input, options(signal)) as Promise<BackfillResult>,
    backfillHost: (input: { confirm: true }, signal?: AbortSignal) =>
      rpc.backfillHost(input, options(signal)) as Promise<HostBackfillOutput>,
    onRecorded: (handler: (event: RecordedEvent) => void, signal?: AbortSignal) =>
      rpc.events.on("recorded", (event) => handler(event.data as RecordedEvent), signal === undefined ? undefined : { signal }),
  }
}
