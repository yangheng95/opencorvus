import path from "node:path"
import { createHmac } from "node:crypto"
import z from "zod"
import { Global } from "../global"
import { Filesystem } from "../util/filesystem"
import { Log } from "../util/log"
import { OAUTH_CALLBACK_PATH } from "./oauth-provider"
import { McpAuth } from "./auth"
import { oauthFlowKey, pendingOAuthFlows, retirePendingOAuthFlow } from "./oauth-flow-state"
import type { Status } from "./contracts"
import { resolveDurableOwner, type CallbackAuthorityContract, type CallbackResolution, type DurableCallbackOwner } from "./oauth-callback-contract"
import { oauthCallbackInvalidStateLogFields, oauthCallbackMissingStateLogFields, oauthCallbackReceivedLogFields } from "./oauth-log"

export const log = Log.create({ service: "mcp.oauth-callback" })

// HTML is HyperText Markup Language; this escapes provider-controlled text before template insertion.
function escapeHTMLText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

export type OAuthPageLocale = "en-US" | "zh-CN"

export function oauthPageLocale(language?: string | null): OAuthPageLocale | undefined {
  const primary = language?.split(",", 1)[0]?.split(";", 1)[0]?.trim().toLowerCase().split("-", 1)[0]
  if (primary === "zh") return "zh-CN"
  if (primary === "en") return "en-US"
}

const pageCopy = {
  "en-US": {
    success: "Authorization Successful",
    failure: "Authorization Failed",
    returnToApp: "You can close this window and return to OpenCorvus.",
    failed: "An error occurred during authorization.",
    details: "Technical details",
  },
  "zh-CN": {
    success: "授权成功",
    failure: "授权失败",
    returnToApp: "你可以关闭此窗口并返回 OpenCorvus。",
    failed: "授权过程中发生错误。",
    details: "技术详情",
  },
} satisfies Record<OAuthPageLocale, Record<string, string>>

function callbackPage(locale: OAuthPageLocale, error?: string, status?: number): Response {
  const copy = pageCopy[locale]
  const failed = error !== undefined
  const title = failed ? copy.failure : copy.success
  const description = failed ? copy.failed : copy.returnToApp
  return new Response(`<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <title>OpenCorvus - ${title}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; background: #1a1a2e; color: #eee; }
    .container { text-align: center; padding: 2rem; }
    h1 { color: ${failed ? "#f87171" : "#4ade80"}; margin-bottom: 1rem; }
    p { color: #aaa; }
    .error { color: #fca5a5; font-family: monospace; margin-top: 1rem; padding: 1rem; background: rgba(248,113,113,0.1); border-radius: 0.5rem; }
    summary { cursor: pointer; }
  </style>
</head>
<body>
  <div class="container">
    <h1>${title}</h1>
    <p>${description}</p>
    ${failed ? `<details><summary>${copy.details}</summary><div class="error">${escapeHTMLText(error)}</div></details>` : ""}
  </div>
  ${failed ? "" : "<script>setTimeout(() => window.close(), 2000);</script>"}
</body>
</html>`, {
    status: status ?? (failed ? 400 : 200),
    headers: { "Content-Type": "text/html; charset=utf-8", "Content-Language": locale },
  })
}

interface PendingAuth {
  resolve: (status: Status) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof setTimeout>
  terminalPoll: ReturnType<typeof setInterval>
  pollingTerminal: boolean
  terminalReadFailures: number
  mcpName?: string
  correlationID: string
  phase: "waiting" | "finishing"
}

export const BROKER_PROTOCOL = 1
export const BROKER_PROOF_PATH = "/mcp/oauth/broker-proof"
const BrokerIdentityFields = {
  protocol: z.literal(BROKER_PROTOCOL),
  generation: z.string().min(1),
  secret: z.string().regex(/^[0-9a-f]{64}$/),
}
export const BrokerIdentity = z.object({
  ...BrokerIdentityFields,
  port: z.number().int().positive().max(65_535),
})
export const BrokerBindingRequest = z.object({
  ...BrokerIdentityFields,
  port: z.number().int().nonnegative().max(65_535),
})
export type BrokerIdentity = z.infer<typeof BrokerIdentity>
export type BrokerBindingRequest = z.infer<typeof BrokerBindingRequest>
// The pending owner key is project-scoped for MCP auth flows
// credential scope so two active projects can authenticate the same
// server name without sharing callback cancellation state.
const pendingAuths = new Map<string, PendingAuth>()
const mcpNameToState = new Map<string, string>()
let afterOwnerResolutionForTest: (() => Promise<void>) | undefined
const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000 // 5 minutes

function pendingAuthKey(state: string, root = Global.Path.root): string {
  return JSON.stringify([root, state])
}

function pendingMcpKey(authKey: string, root = Global.Path.root): string {
  return JSON.stringify([root, authKey])
}

export async function handleRequest(
  req: Request,
  binding?: BrokerIdentity,
  server?: Pick<ReturnType<typeof Bun.serve>, "timeout">,
): Promise<Response> {
  const url = new URL(req.url)

  const currentBinding = binding ?? (await readBrokerIdentity(Global.Path.root))
  if (url.pathname === BROKER_PROOF_PATH) {
    const challenge = url.searchParams.get("challenge")
    if (!challenge || !currentBinding) return new Response("Invalid broker proof request", { status: 400 })
    return Response.json(
      {
        generation: currentBinding.generation,
        proof: brokerProof(currentBinding, challenge),
      },
      { headers: { Connection: "close" } },
    )
  }

  if (url.pathname !== OAUTH_CALLBACK_PATH) {
    return new Response("Not found", { status: 404 })
  }

  const code = url.searchParams.get("code")
  const state = url.searchParams.get("state")
  const error = url.searchParams.get("error")
  // The state prefix selects display language only. The full opaque state
  // still determines ownership and is never reconstructed from this prefix.
  const locale = oauthPageLocale(state?.split(".", 1)[0]) ?? oauthPageLocale(req.headers.get("accept-language")) ?? "en-US"
  const page = (details?: string, status?: number) => callbackPage(locale, details, status)
  const callbackOwner = state ? pendingAuths.get(pendingAuthKey(state)) : undefined
  const correlationID = callbackOwner?.correlationID ?? crypto.randomUUID()

  log.info("received oauth callback", oauthCallbackReceivedLogFields({ code, error, correlationID }))

  if (!state) {
    const errorMsg = "Missing required state parameter - potential CSRF attack"
    log.error(
      "oauth callback missing state parameter",
      oauthCallbackMissingStateLogFields({ path: url.pathname, correlationID }),
    )
    return page(errorMsg)
  }

  // Arrival of the exact callback commits this local waiter to the listener's
  // outcome. Stop its independent timeout/cancel paths before resolving the
  // durable owner: once finish begins, a second local settlement could report
  // cancellation while the irreversible exchange succeeds.
  // A cold Project open or a joined finishing lease can exceed the
  // listener's idle timeout. The callback owner now settles this response.
  server?.timeout(req, 0)
  beginLocalSettlement(state, callbackOwner)

  // A callback no caller in this process is waiting on is not thereby
  // forged: the waiter may have timed out, its flow may have been cancelled
  // and re-minted, or the listener may have outlived the call that started
  // it. Legitimacy is the durable store's answer, never this map's
  // emptiness. With no project registered, no authority claims the state and
  // the refusal below is reached exactly as before.
  // Rejected callbacks also resolve the durable owner even when a local
  // waiter exists, so the state is spent before this request responds. The
  // caller's later cleanup is not the crash-safety boundary.
  let durableOwner: DurableCallbackOwner | undefined
  try {
    durableOwner = currentBinding ? await resolveDurableOwner(state, currentBinding.generation) : undefined
  } catch (error) {
    const ownerError = error instanceof Error ? error : new Error(String(error))
    log.error("oauth callback could not resolve its flow", { correlationID, error: ownerError.message })
    settleLocally(state, callbackOwner, (pending) => pending.reject(ownerError))
    return page(ownerError.message, 500)
  }

  if (!durableOwner) {
    const errorMsg = "Invalid or expired state parameter - potential CSRF attack"
    log.error(
      "oauth callback with invalid state",
      oauthCallbackInvalidStateLogFields({ pendingCount: pendingAuths.size, correlationID }),
    )
    settleLocally(state, callbackOwner, (pending) => pending.reject(new Error(errorMsg)))
    return page(errorMsg)
  }

  if ("terminal" in durableOwner) {
    if (durableOwner.terminal.outcome === "connected") {
      const status = { status: "connected" as const }
      settleLocally(state, callbackOwner, (pending) => pending.resolve(status))
      return page()
    }
    const terminalError = McpAuth.oauthCallbackTerminalMessage(durableOwner.terminal.outcome)
    settleLocally(state, callbackOwner, (pending) => pending.reject(new Error(terminalError)))
    return page(terminalError)
  }

  await afterOwnerResolutionForTest?.()

  // Once another callback has spent the state, its canonical finish is the
  // only remaining outcome. A late duplicate cannot reinterpret provider
  // error or a missing code as permission to abandon that in-flight finish.
  if (durableOwner.phase === "finishing") {
    try {
      const status = await durableOwner.authority.joinFinish({
        resolution: durableOwner.resolution,
        oauthState: state,
      })
      settleLocally(state, callbackOwner, (pending) => pending.resolve(status))
      return page()
    } catch (finishError) {
      const error = finishError instanceof Error ? finishError : new Error(String(finishError))
      settleLocally(state, callbackOwner, (pending) => pending.reject(error))
      return page(error.message)
    }
  }

  if (error || !code) {
    const outcome = error ? "provider_rejected" : "missing_code"
    const abandonment = await abandonDurableOwner(durableOwner, state, outcome, correlationID)
    if (abandonment instanceof Error) {
      settleLocally(state, callbackOwner, (pending) => pending.reject(abandonment))
      return page(abandonment.message, 500)
    }
    if (abandonment.outcome === "joined") {
      settleLocally(state, callbackOwner, (pending) => pending.resolve(abandonment.status))
      return page()
    }
    if (abandonment.outcome === "terminal") {
      return projectTerminalResponse(state, callbackOwner, abandonment.terminal, page)
    }
    const terminalError = McpAuth.oauthCallbackTerminalMessage(outcome)
    settleLocally(state, callbackOwner, (pending) => pending.reject(new Error(terminalError)))
    return page(terminalError)
  }

  try {
    const status = await durableOwner.authority.finish({
      resolution: durableOwner.resolution,
      authorizationCode: code,
      oauthState: state,
    })
    settleLocally(state, callbackOwner, (pending) => pending.resolve(status))
  } catch (finishError) {
    const errorMsg = finishError instanceof Error ? finishError.message : String(finishError)
    log.error("oauth callback failed to finish its flow", { correlationID })
    settleLocally(state, callbackOwner, (pending) =>
      pending.reject(finishError instanceof Error ? finishError : new Error(errorMsg)),
    )
    return page(errorMsg)
  }

  return page()
}

export function brokerPaths(root: string) {
  return Global.provideRoot(root, () => ({
    identity: path.join(Global.Path.data, "mcp-oauth-callback-broker.json"),
    lock: path.join(Global.Path.data, "mcp-oauth-callback-broker-owner"),
  }))
}

export async function readBrokerIdentity(root: string): Promise<BrokerIdentity | undefined> {
  try {
    return BrokerIdentity.parse(await Filesystem.readJson<unknown>(brokerPaths(root).identity))
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
    if (code === "ENOENT" || code === "ENOTDIR") return undefined
    throw error
  }
}

export function brokerProof(identity: BrokerIdentity, challenge: string): string {
  return createHmac("sha256", Buffer.from(identity.secret, "hex"))
    .update(`${BROKER_PROTOCOL}:${identity.generation}:${challenge}`)
    .digest("hex")
}

async function abandonDurableOwner(
  owner:
    | {
        authority: CallbackAuthorityContract
        resolution: CallbackResolution
        mcpName: string
        phase: "pending" | "finishing"
      }
    | undefined,
  oauthState: string,
  outcome: "provider_rejected" | "missing_code",
  correlationID: string,
): Promise<
  | { outcome: "abandoned" }
  | { outcome: "joined"; status: Status }
  | { outcome: "terminal"; terminal: McpAuth.OAuthCallbackTerminal }
  | Error
> {
  if (!owner) return new Error("OAuth flow owner is unavailable")
  try {
    return await owner.authority.abandon({ resolution: owner.resolution, oauthState, outcome })
  } catch (error) {
    const abandonmentError = error instanceof Error ? error : new Error(String(error))
    log.error("oauth callback could not terminalize its rejected flow", {
      correlationID,
    })
    return abandonmentError
  }
}

function projectTerminalResponse(
  state: string,
  pending: PendingAuth | undefined,
  terminal: McpAuth.OAuthCallbackTerminal,
  page: (error?: string) => Response,
): Response {
  if (terminal.outcome === "connected") {
    const status = { status: "connected" as const }
    settleLocally(state, pending, (current) => current.resolve(status))
    return page()
  }
  const message = McpAuth.oauthCallbackTerminalMessage(terminal.outcome)
  settleLocally(state, pending, (current) => current.reject(new Error(message)))
  return page(message)
}

function settleLocally(
  state: string,
  pending: PendingAuth | undefined,
  settle: (pending: PendingAuth) => void,
  root = Global.Path.root,
): void {
  const stateKey = pendingAuthKey(state, root)
  if (!pending || pendingAuths.get(stateKey) !== pending) return
  clearTimeout(pending.timeout)
  clearInterval(pending.terminalPoll)
  pendingAuths.delete(stateKey)
  const mcpKey = pending.mcpName ? pendingMcpKey(pending.mcpName, root) : undefined
  if (mcpKey && mcpNameToState.get(mcpKey) === state) mcpNameToState.delete(mcpKey)
  settle(pending)
}

function beginLocalSettlement(state: string, pending: PendingAuth | undefined): void {
  if (!pending || pendingAuths.get(pendingAuthKey(state)) !== pending) return
  pending.phase = "finishing"
  clearTimeout(pending.timeout)
  clearInterval(pending.terminalPoll)
  const mcpKey = pending.mcpName ? pendingMcpKey(pending.mcpName) : undefined
  if (mcpKey && mcpNameToState.get(mcpKey) === state) mcpNameToState.delete(mcpKey)
}

function waitForCallback(
  oauthState: string,
  authKey: string | undefined,
  correlationID: string,
): Promise<Status> {
  const root = Global.Path.root
  const stateKey = pendingAuthKey(oauthState, root)
  const localFlow = authKey ? pendingOAuthFlows.get(oauthFlowKey(authKey, root)) : undefined
  const mcpKey = authKey ? pendingMcpKey(authKey, root) : undefined
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      const pending = pendingAuths.get(stateKey)
      if (pending?.timeout === timeout && pending.phase === "waiting") {
        clearInterval(pending.terminalPoll)
        pendingAuths.delete(stateKey)
        if (mcpKey && mcpNameToState.get(mcpKey) === oauthState) mcpNameToState.delete(mcpKey)
        reject(new Error("OAuth callback timeout - authorization took too long"))
      }
    }, CALLBACK_TIMEOUT_MS)
    ;(timeout as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.()

    const observeTerminal = async () => {
      const pending = pendingAuths.get(stateKey)
      if (!pending || pending.phase !== "waiting" || pending.pollingTerminal || !authKey) return
      pending.pollingTerminal = true
      try {
        let terminal = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
        if (!terminal) {
          const entry = await McpAuth.get(authKey)
          if (
            entry?.revision &&
            entry.oauthFinishing?.oauthState === oauthState &&
            entry.oauthFinishing.leaseExpiresAt <= Date.now()
          ) {
            terminal = await McpAuth.settleExpiredOAuthFinishing(authKey, oauthState, entry.revision)
          }
        }
        pending.terminalReadFailures = 0
        if (!terminal) return
        // The callback can finish on the broker peer, outside this process.
        if (localFlow?.state === oauthState) retirePendingOAuthFlow(localFlow)
        if (terminal.outcome === "connected") {
          settleLocally(oauthState, pending, (current) => current.resolve({ status: "connected" }), root)
          return
        }
        const failureOutcome = terminal.outcome
        settleLocally(
          oauthState,
          pending,
          (current) => current.reject(new Error(McpAuth.oauthCallbackTerminalMessage(failureOutcome))),
          root,
        )
      } catch {
        pending.terminalReadFailures++
        if (pending.terminalReadFailures >= 3) {
          settleLocally(
            oauthState,
            pending,
            (current) => current.reject(new Error("MCP OAuth callback terminal could not be read durably")),
            root,
          )
        }
      } finally {
        const current = pendingAuths.get(stateKey)
        if (current === pending) current.pollingTerminal = false
      }
    }
    const terminalPoll = setInterval(() => void observeTerminal(), 100)
    ;(terminalPoll as ReturnType<typeof setInterval> & { unref?: () => void }).unref?.()
    pendingAuths.set(stateKey, {
      resolve,
      reject,
      timeout,
      terminalPoll,
      pollingTerminal: false,
      terminalReadFailures: 0,
      mcpName: authKey,
      correlationID,
      phase: "waiting",
    })
    if (mcpKey) mcpNameToState.set(mcpKey, oauthState)
    void observeTerminal()
  })
}

export function waitForCallbackSettlement(
  oauthState: string,
  mcpName: string | undefined,
  correlationID: string,
): Promise<{ status: "fulfilled"; result: Status } | { status: "rejected"; error: Error }> {
  return waitForCallback(oauthState, mcpName, correlationID).then(
    (result) => ({ status: "fulfilled", result }),
    (error) => ({ status: "rejected", error: error instanceof Error ? error : new Error(String(error)) }),
  )
}

export function cancelPending(mcpName: string, expectedState?: string): void {
  const mcpKey = pendingMcpKey(mcpName)
  const oauthState = mcpNameToState.get(mcpKey)
  if (!oauthState || (expectedState !== undefined && oauthState !== expectedState)) return
  const stateKey = pendingAuthKey(oauthState)
  const pending = pendingAuths.get(stateKey)
  if (pending?.phase === "waiting") {
    clearTimeout(pending.timeout)
    clearInterval(pending.terminalPoll)
    pendingAuths.delete(stateKey)
    mcpNameToState.delete(mcpKey)
    pending.reject(new Error("Authorization cancelled"))
  } else {
    // Index pointed at a state that's no longer pending (already
    // resolved / timed out). Clean up the orphan index entry.
    mcpNameToState.delete(mcpKey)
  }
}

/** Settle an interactive waiter from the canonical finish owner. This is
 * also called by the SDK callback path, so a same-process SDK winner and the
 * browser listener publish one outcome instead of racing two answers. */
export function resolvePendingFinish(oauthState: string, status: Status): void {
  const pending = pendingAuths.get(pendingAuthKey(oauthState))
  settleLocally(oauthState, pending, (current) => current.resolve(status))
}

export function rejectPendingFinish(oauthState: string, error: Error): void {
  const pending = pendingAuths.get(pendingAuthKey(oauthState))
  settleLocally(oauthState, pending, (current) => current.reject(error))
}

export function setAfterOwnerResolution(hook: (() => Promise<void>) | undefined): void {
  afterOwnerResolutionForTest = hook
}

export function stopPendingCallbacks() {
  for (const [state, pending] of pendingAuths) {
    clearTimeout(pending.timeout)
    clearInterval(pending.terminalPoll)
    // An accepted callback owns the only remaining outcome. Stopping the
    // listener prevents new requests but must not report failure to a waiter
    // whose already-running durable finish may still succeed.
    if (pending.phase === "waiting") {
      pendingAuths.delete(state)
      pending.reject(new Error("OAuth callback server stopped"))
    }
  }
  mcpNameToState.clear()
  afterOwnerResolutionForTest = undefined
}
