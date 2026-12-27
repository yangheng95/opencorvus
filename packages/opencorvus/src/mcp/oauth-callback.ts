import { timingSafeEqual } from "node:crypto"
import { Global } from "../global"
import { Filesystem } from "../util/filesystem"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "../util/process-lock"
import { OAUTH_CALLBACK_PATH, type McpOAuthCallbackBinding } from "./oauth-provider"
import { McpAuth } from "./auth"
import { type CallbackAuthorityContract } from "./oauth-callback-contract"
import * as callbacks from "./oauth-callback-request"
import {
  log,
  BROKER_PROTOCOL,
  BROKER_PROOF_PATH,
  BrokerIdentity,
  BrokerBindingRequest,
  brokerPaths,
  readBrokerIdentity,
  brokerProof,
} from "./oauth-callback-request"

export { oauthPageLocale, type OAuthPageLocale } from "./oauth-callback-request"
export type { CallbackResolution } from "./oauth-callback-contract"
export namespace McpOAuthCallback {
  export type CallbackAuthority = CallbackAuthorityContract

  export const handleRequest = callbacks.handleRequest
  export const waitForCallbackSettlement = callbacks.waitForCallbackSettlement
  export const cancelPending = callbacks.cancelPending
  export const resolvePendingFinish = callbacks.resolvePendingFinish
  export const rejectPendingFinish = callbacks.rejectPendingFinish
  const INITIAL_CALLBACK_PORT = 19876
  const BROKER_MONITOR_INTERVAL_MS = 500
  type BrokerRuntime = {
    identity: BrokerIdentity
    server?: ReturnType<typeof Bun.serve>
    monitor?: ReturnType<typeof setInterval>
    takeover?: Promise<void>
    retired?: boolean
  }
  const brokers = new Map<string, BrokerRuntime>()
  const brokerStarts = new Map<string, Promise<McpOAuthCallbackBinding>>()
  let brokerStopEpoch = 0
  let brokersStopping = false
  let brokerStop: Promise<void> | undefined
  let beforeBrokerProbeForTest: (() => Promise<void>) | undefined
  let afterUnreachableTakeoverRefusalForTest: (() => Promise<void>) | undefined

  function sameIdentity(left: BrokerIdentity | undefined, right: BrokerIdentity | undefined): boolean {
    return (
      !!left &&
      !!right &&
      left.port === right.port &&
      left.generation === right.generation &&
      left.secret === right.secret
    )
  }

  function publicBinding(identity: BrokerIdentity): McpOAuthCallbackBinding {
    return {
      redirectUrl: `http://127.0.0.1:${identity.port}${OAUTH_CALLBACK_PATH}`,
      generation: identity.generation,
    }
  }

  async function probeBroker(identity: BrokerIdentity): Promise<"verified" | "foreign" | "unreachable"> {
    await beforeBrokerProbeForTest?.()
    const challenge = crypto.randomUUID()
    const signal = AbortSignal.timeout(750)
    let response: Response
    try {
      response = await fetch(
        `http://127.0.0.1:${identity.port}${BROKER_PROOF_PATH}?challenge=${encodeURIComponent(challenge)}`,
        { headers: { Connection: "close" }, signal },
      )
    } catch {
      return "unreachable"
    }
    // A cancelled fetch can still yield headers or an empty body in the host
    // runtime. Only a completed probe can establish a foreign identity.
    if (signal.aborted) return "unreachable"
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => undefined)
      log.debug("oauth callback broker proof rejected", {
        port: identity.port,
        reason: "http_status",
        status: response.status,
        aborted: signal.aborted,
      })
      return "foreign"
    }
    let payload: string
    try {
      payload = await response.text()
    } catch {
      return "unreachable"
    }
    if (signal.aborted) return "unreachable"
    let body: { generation?: unknown; proof?: unknown }
    try {
      body = JSON.parse(payload) as { generation?: unknown; proof?: unknown }
    } catch {
      log.debug("oauth callback broker proof rejected", {
        port: identity.port,
        reason: "json",
        characters: payload.length,
        aborted: signal.aborted,
      })
      return "foreign"
    }
    if (body.generation !== identity.generation || typeof body.proof !== "string") {
      log.debug("oauth callback broker proof rejected", {
        port: identity.port,
        reason: "identity_shape",
        generationMatches: body.generation === identity.generation,
        proofType: typeof body.proof,
        aborted: signal.aborted,
      })
      return "foreign"
    }
    if (!/^[0-9a-f]{64}$/i.test(body.proof)) {
      log.debug("oauth callback broker proof rejected", {
        port: identity.port,
        reason: "proof_format",
        proofLength: body.proof.length,
        aborted: signal.aborted,
      })
      return "foreign"
    }
    const expected = Buffer.from(brokerProof(identity, challenge), "hex")
    const received = Buffer.from(body.proof, "hex")
    const verified = expected.length === received.length && timingSafeEqual(expected, received)
    if (!verified)
      log.debug("oauth callback broker proof rejected", {
        port: identity.port,
        reason: "authentication",
        proofBytes: received.length,
        aborted: signal.aborted,
      })
    return verified ? "verified" : "foreign"
  }

  function newBrokerIdentity(port: number): BrokerBindingRequest {
    return BrokerBindingRequest.parse({
      protocol: BROKER_PROTOCOL,
      port,
      generation: crypto.randomUUID(),
      secret: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"),
    })
  }

  function bindBroker(root: string, identity: BrokerBindingRequest): BrokerRuntime | undefined {
    let currentIdentity: BrokerIdentity | undefined
    try {
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: identity.port,
        reusePort: false,
        fetch: (request, listener) =>
          currentIdentity
            ? Global.provideRoot(root, () => handleRequest(request, currentIdentity!, listener))
            : new Response("MCP OAuth callback broker is starting", { status: 503 }),
      })
      server.unref()
      currentIdentity = BrokerIdentity.parse({ ...identity, port: server.port })
      return { identity: currentIdentity, server }
    } catch {
      return undefined
    }
  }

  function bindFreshBroker(root: string, preferredPort: number): BrokerRuntime {
    const preferred = bindBroker(root, newBrokerIdentity(preferredPort))
    if (preferred) return preferred
    const dynamic = bindBroker(root, newBrokerIdentity(0))
    if (!dynamic) throw new Error("Cannot allocate a loopback port for the MCP OAuth callback broker")
    return dynamic
  }

  async function monitorPeerBroker(root: string, identity: BrokerIdentity): Promise<BrokerRuntime> {
    const existing = brokers.get(root)
    if (existing?.monitor && !existing.retired && sameIdentity(existing.identity, identity)) return existing
    if (existing) await retireBrokerRuntime(existing)
    const runtime: BrokerRuntime = { identity }
    runtime.monitor = setInterval(() => {
      if (runtime.retired || runtime.takeover) return
      runtime.takeover = (async () => {
        const persisted = await readBrokerIdentity(root).catch(() => undefined)
        if (runtime.retired) return
        if (!sameIdentity(persisted, runtime.identity) || (await probeBroker(runtime.identity)) !== "verified") {
          await ensureRunningForRoot(root).catch((error) => {
            log.warn("oauth callback broker takeover did not settle", {
              error: error instanceof Error ? error.message : String(error),
            })
          })
        }
      })().finally(() => {
        runtime.takeover = undefined
      })
    }, BROKER_MONITOR_INTERVAL_MS)
    ;(runtime.monitor as ReturnType<typeof setInterval> & { unref?: () => void }).unref?.()
    brokers.set(root, runtime)
    return runtime
  }

  async function startBrokerForRoot(root: string): Promise<McpOAuthCallbackBinding> {
    const paths = brokerPaths(root)
    await Filesystem.writeAtomicIfAbsent(paths.lock, "mcp oauth callback broker owner\n", 0o600)
    return withProcessLock(paths.lock, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY }, async () => {
      const persisted = await readBrokerIdentity(root)
      const local = brokers.get(root)
      if (local?.server && !local.retired && sameIdentity(local.identity, persisted)) {
        await Global.provideRoot(root, () => McpAuth.settleCallbackGeneration(local.identity.generation))
        return publicBinding(local.identity)
      }

      const proof = persisted ? await probeBroker(persisted) : undefined
      if (persisted && proof === "verified") {
        await Global.provideRoot(root, () => McpAuth.settleCallbackGeneration(persisted.generation))
        return publicBinding((await monitorPeerBroker(root, persisted)).identity)
      }

      let replacement: BrokerRuntime
      if (!persisted) {
        replacement = bindFreshBroker(root, INITIAL_CALLBACK_PORT)
      } else {
        const takeover = bindBroker(root, persisted)
        if (takeover) {
          replacement = takeover
        } else if (proof === "foreign") {
          replacement = bindFreshBroker(root, 0)
        } else {
          await afterUnreachableTakeoverRefusalForTest?.()
          throw new Error(
            `MCP OAuth callback broker on port ${persisted.port} is temporarily unreachable but still owns the port; refusing destructive identity rotation`,
          )
        }
      }
      try {
        await Filesystem.writeAtomic(paths.identity, JSON.stringify(replacement.identity, null, 2), 0o600)
      } catch (error) {
        if (!sameIdentity(await readBrokerIdentity(root).catch(() => undefined), replacement.identity)) {
          await replacement.server?.stop(true)
          throw error
        }
      }
      try {
        await Global.provideRoot(root, () => McpAuth.settleCallbackGeneration(replacement.identity.generation))
      } catch (error) {
        await replacement.server?.stop(true)
        throw error
      }
      if (local) {
        await retireBrokerRuntime(local)
      }
      brokers.set(root, replacement)
      log.info("oauth callback broker active", {
        port: replacement.identity.port,
      })
      return publicBinding(replacement.identity)
    })
  }

  async function retireBrokerRuntime(runtime: BrokerRuntime): Promise<void> {
    runtime.retired = true
    if (runtime.monitor) {
      clearInterval(runtime.monitor)
      runtime.monitor = undefined
    }
    if (runtime.server) {
      const server = runtime.server
      runtime.server = undefined
      await server.stop(true)
    }
  }

  async function retireBrokerRoot(root: string): Promise<void> {
    const runtime = brokers.get(root)
    if (!runtime) return
    brokers.delete(root)
    await retireBrokerRuntime(runtime)
  }

  function ensureRunningForRoot(root: string): Promise<McpOAuthCallbackBinding> {
    if (brokersStopping) return Promise.reject(new Error("MCP OAuth callback brokers are stopping"))
    const current = brokerStarts.get(root)
    if (current) return current
    const epoch = brokerStopEpoch
    const start = startBrokerForRoot(root)
      .then(async (binding) => {
        if (brokersStopping || brokerStopEpoch !== epoch) {
          await retireBrokerRoot(root)
          throw new Error("MCP OAuth callback broker startup was retired by stop")
        }
        return binding
      })
      .finally(() => {
        if (brokerStarts.get(root) === start) brokerStarts.delete(root)
      })
    brokerStarts.set(root, start)
    return start
  }

  export async function ensureRunning(): Promise<McpOAuthCallbackBinding> {
    return ensureRunningForRoot(Global.Path.root)
  }

  export async function assertCurrent(binding: McpOAuthCallbackBinding): Promise<void> {
    const current = await readBrokerIdentity(Global.Path.root)
    if (!current) throw new Error("MCP OAuth callback broker identity is unavailable")
    const actual = publicBinding(current)
    if (actual.generation !== binding.generation || actual.redirectUrl !== binding.redirectUrl) {
      throw new Error("MCP OAuth callback broker identity changed while the authorization flow was active")
    }
  }

  export function stop(): Promise<void> {
    if (brokerStop) return brokerStop
    brokersStopping = true
    brokerStopEpoch++
    brokerStop = (async () => {
      try {
        const runtimes = [...brokers.values()]
        await Promise.all([...brokers.keys()].map((root) => retireBrokerRoot(root)))
        await Promise.allSettled([
          ...brokerStarts.values(),
          ...runtimes.flatMap((runtime) => (runtime.takeover ? [runtime.takeover] : [])),
        ])
        await Promise.all([...brokers.keys()].map((root) => retireBrokerRoot(root)))
        log.info("oauth callback brokers stopped")

        callbacks.stopPendingCallbacks()
        beforeBrokerProbeForTest = undefined
        afterUnreachableTakeoverRefusalForTest = undefined
      } finally {
        await Promise.all([...brokers.keys()].map((root) => retireBrokerRoot(root)))
        brokersStopping = false
        brokerStop = undefined
      }
    })()
    return brokerStop
  }

  export function isRunning(): boolean {
    return [...brokers.values()].some((runtime) => runtime.server !== undefined)
  }

  export namespace TestHooks {
    export const setAfterOwnerResolution = callbacks.setAfterOwnerResolution
    export function setBeforeBrokerProbe(hook: (() => Promise<void>) | undefined): void {
      beforeBrokerProbeForTest = hook
    }

    export function setAfterUnreachableTakeoverRefusal(hook: (() => Promise<void>) | undefined): void {
      afterUnreachableTakeoverRefusalForTest = hook
    }
  }
}
