import { Rpc } from "@opencode/plugin/rpc"
import { debugContract, settingsContract, usageContract } from "../gui/lib/contracts"

/**
 * TUI-local bindings of the pure contracts in `gui/lib/contracts.ts`.
 *
 * The TUI is an ordinary host module and binds the same contracts as the
 * server part without importing server code; the GUI calls the same RPC ids
 * through `Server.RpcAsync`.
 */
export const UsageInsights = Rpc.define(usageContract)
export const UsageInsightsSettings = Rpc.define(settingsContract)
export const UsageInsightsDebugRpc = Rpc.define(debugContract)
