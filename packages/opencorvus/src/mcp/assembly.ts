import { registerMcpReconciliation } from "../config/mcp-reconciliation"
import { registerOAuthCallbackOwner } from "./oauth-callback-contract"

// A standalone broker can resolve durable flows without booting the rest
// of the project runtime until it receives a callback.
registerOAuthCallbackOwner(async (state, generation) => {
  const { resolveOAuthCallbackOwner } = await import("./oauth-finish")
  return resolveOAuthCallbackOwner(state, generation)
})

registerMcpReconciliation(async (input) => {
  const { prepareProjectConfigReconciliation } = await import("./config-mutation")
  return prepareProjectConfigReconciliation(input)
})
