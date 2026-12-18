import { Rpc } from "@opencode/plugin/rpc"
import { debugContract } from "../gui/lib/contracts"

/** Host-bound binding of the pure debug-log contract. */
export const UsageInsightsDebugRpc = Rpc.define(debugContract)
