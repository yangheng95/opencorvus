import { providerRequestContext } from "../src/util/provider-response-observation"

// Only the isolated local streaming fixture receives observation headers.
const origin = process.env.OPENCORVUS_COMPACTION_CHECK_ORIGIN
if (!origin || new URL(origin).hostname !== "127.0.0.1") throw new Error("Expected isolated loopback fixture")
const native = globalThis.fetch
globalThis.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
  const context = providerRequestContext(init)
  if (!context || new URL(input instanceof Request ? input.url : String(input)).origin !== origin)
    return native(input, init)
  const headers = new Headers(init?.headers)
  headers.set("x-check-session", context.sessionID)
  headers.set("x-check-request", context.streamRequest.requestID)
  headers.set("x-check-agent", context.streamRequest.agentID)
  headers.set("x-check-interaction", context.interaction ?? "")
  return native(input, { ...init, headers })
}, native)
