import { Rpc } from "@opencode/plugin/rpc"
import { usageContract } from "../gui/lib/contracts"

export type {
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
  UsageFormat,
  VacuumInput,
  VacuumOutput,
  WipeInput,
} from "../gui/lib/contracts"

/** Host-bound binding of the pure usage contract in `gui/lib/contracts.ts`. */
export const UsageInsights = Rpc.define(usageContract)
