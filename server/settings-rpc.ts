import { Rpc } from "@opencode/plugin/rpc"
import { settingsContract } from "../gui/lib/contracts"

/** Host-bound binding of the pure shared-settings contract. */
export const UsageInsightsSettings = Rpc.define({
  id: settingsContract.id,
  methods: {
    get: settingsContract.methods.get,
    set: settingsContract.methods.set,
    reset: settingsContract.methods.reset,
    version: {
      input: settingsContract.methods.version.input,
      output: settingsContract.methods.version.output,
    },
  },
  events: settingsContract.events,
})
