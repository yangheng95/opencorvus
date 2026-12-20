import type { Status } from "./contracts"
import type { McpAuth } from "./auth"

/**
 * A project's durable owner of OAuth flows.
 *
 * The listener is an adapter over a port: it has no opinion about which flows
 * exist. Whether a state names a live flow, and what finishing one means, are
 * answered here — by the same durable credential store that outlives the
 * in-process waiter this listener registers.
 */
export interface CallbackAuthorityContract {
  /** The flow this state belongs to in this project, or undefined. */
  resolveState(oauthState: string): Promise<CallbackResolution | undefined>
  /** Complete the flow and return the canonical status produced by that one finish. */
  finish(input: { resolution: CallbackResolution; authorizationCode: string; oauthState: string }): Promise<Status>
  /** Join a finish that has already spent this state. */
  joinFinish(input: { resolution: CallbackResolution; oauthState: string }): Promise<Status>
  /**
   * Terminalize a rejected flow through the same single-use admission, or
   * join the canonical finish when it won that admission concurrently.
   */
  abandon(input: {
    resolution: CallbackResolution
    oauthState: string
    outcome: "provider_rejected" | "missing_code"
  }): Promise<
    | { outcome: "abandoned" }
    | { outcome: "joined"; status: Status }
    | { outcome: "terminal"; terminal: McpAuth.OAuthCallbackTerminal }
  >
}

export interface CallbackResolution {
  mcpName: string
  phase: "pending" | "finishing"
  revision: McpAuth.Revision
}

export type DurableCallbackOwner =
  | {
      authority: CallbackAuthorityContract
      resolution: CallbackResolution
      mcpName: string
      phase: "pending" | "finishing"
    }
  | { terminal: McpAuth.OAuthCallbackTerminal }

type ResolveOwner = (state: string, generation: string) => Promise<DurableCallbackOwner | undefined>
let resolver: ResolveOwner

export function registerOAuthCallbackOwner(resolve: ResolveOwner) {
  resolver = resolve
}

export function resolveDurableOwner(state: string, generation: string) {
  if (!resolver) throw new Error("MCP OAuth callback owner is not registered")
  return resolver(state, generation)
}
