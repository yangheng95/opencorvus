import type { ChannelRuntime } from "@opencorvus-ai/channel-runtime"
import { resolveRuntimeProfile } from "@/runtime/extension-host"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { Flag } from "@/flag/flag"
import { Installation } from "@/installation"
import { sanitizeMessage } from "@/util/log-safety"
import { Log } from "@/util/log"
import { requireServerUrl } from "@/server/runtime-url"
import { ChannelCatalog, channelEnv } from "./catalog"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

const log = Log.create({ service: "channel.supervisor" })

type RuntimeStatus = "disabled" | "unavailable" | "starting" | "running" | "stopped" | "error"
export type RuntimeReason =
  | "planned"
  | "config_error"
  | "disabled_by_profile"
  | "not_configured"
  | "disabled"
  | "unavailable_install"
  | "starting"
  | "running"
  | "stopped"
  | "error"

type InProcessRuntime = Pick<ChannelRuntime, "health" | "stop">
type RuntimePlan = ReturnType<typeof desired>

type State = {
  runtime?: InProcessRuntime
  cleanupPending: Set<Pick<InProcessRuntime, "stop">>
  lifecycleTail: Promise<void>
  status: RuntimeStatus
  detail: string
  failedChannels: Array<{ channel: string; error: string }>
  plan?: RuntimePlan
  logs: string[]
}

export namespace ChannelSupervisor {
  export const RuntimeStartError = NamedError.create(
    "ChannelRuntimeStartError",
    z.object({
      message: z.string(),
      detail: z.string(),
      channels: z.array(z.string()),
    }),
  )

  const state = Instance.state<State>(
    () => ({
      cleanupPending: new Set(),
      lifecycleTail: Promise.resolve(),
      status: "disabled",
      detail: "No managed channel runtime active.",
      failedChannels: [],
      logs: [],
    }),
    async (current) => {
      await withLifecycleOwner(current, () => stop(current))
    },
    "channel-supervisor",
  )

  export function disabledByProfile() {
    const profile = resolveRuntimeProfile()
    if (profile.features.channelSupervisor) return
    return {
      status: "disabled" as const,
      detail: "Managed channel runtime disabled by profile " + profile.id + ".",
      channels: [] as string[],
      logs: [] as string[],
      running: false,
    }
  }

  export async function sync(config?: Record<string, unknown>) {
    const disabled = disabledByProfile()
    if (disabled) return disabled
    const current = await state()
    return withLifecycleOwner(current, async () => {
      const next = desired(config)
      if (
        current.plan?.signature === next.signature &&
        current.runtime &&
        current.status === "running" &&
        !current.runtime.health.terminal
      ) {
        return snapshot(current)
      }
      await syncRuntime(current, next)
      return snapshot(current)
    })
  }

  export async function initialize(config: Record<string, unknown>) {
    const disabled = disabledByProfile()
    if (disabled) return disabled
    const current = await state()
    if (current.plan) {
      // A concurrent first read can already have accepted the plan.
      await current.lifecycleTail
      return snapshot(current)
    }
    return withLifecycleOwner(current, async () => {
      if (!current.plan) {
        try {
          await syncRuntime(current, desired(config))
        } catch (error) {
          if (!(error instanceof RuntimeStartError)) throw error
        }
      }
      return snapshot(current)
    })
  }

  export async function restart(config?: Record<string, unknown>) {
    const disabled = disabledByProfile()
    if (disabled) return disabled
    const current = await state()
    return withLifecycleOwner(current, async () => {
      let plan: RuntimePlan | undefined
      try {
        plan = config ? desired(config) : current.plan
      } catch (error) {
        const detail = "Channel runtime failed: " + failureDetail(String(error))
        current.status = "error"
        current.detail = detail
        throw new ChannelSupervisor.RuntimeStartError(
          {
            message: detail,
            detail,
            channels: [],
          },
          { cause: error },
        )
      }
      if (!plan) throw new Error("Managed channel restart requires an accepted project configuration.")
      await syncRuntime(current, plan, true)
      return snapshot(current)
    })
  }

  export async function status() {
    return disabledByProfile() ?? snapshot(await state())
  }

  export async function channelStatus(id: string): Promise<{
    runtime_status: RuntimeStatus
    runtime_reason: RuntimeReason
    runtime_detail: string
  }> {
    const disabled = disabledByProfile()
    if (disabled) {
      return {
        runtime_status: disabled.status,
        runtime_reason: "disabled_by_profile",
        runtime_detail: disabled.detail,
      }
    }
    const current = await state()
    const view = snapshot(current)
    const failure = current.runtime?.health.failedChannels.find((item) => item.channel === id)
    if (failure) {
      return {
        runtime_status: "error",
        runtime_reason: "error",
        runtime_detail: failureDetail(failure.detail, current.plan?.env, failure.channel),
      }
    }
    if (view.channels.includes(id)) {
      return {
        runtime_status: view.status,
        runtime_reason:
          view.status === "running"
            ? "running"
            : view.status === "starting"
              ? "starting"
              : view.status === "stopped"
                ? "stopped"
                : view.status === "error"
                  ? "error"
                  : view.status === "unavailable"
                    ? "unavailable_install"
                    : "disabled",
        runtime_detail: `Managed runtime active for ${id}.`,
      }
    }
    if (view.status !== "running" && current.plan?.channels.includes(id)) {
      return {
        runtime_status: view.status,
        runtime_reason:
          view.status === "starting"
            ? "starting"
            : view.status === "stopped"
              ? "stopped"
              : view.status === "error"
                ? "error"
                : view.status === "unavailable"
                  ? "unavailable_install"
                  : "disabled",
        runtime_detail: view.detail,
      }
    }
    return {
      runtime_status: view.status === "unavailable" ? "unavailable" : "disabled",
      runtime_reason: view.status === "unavailable" ? "unavailable_install" : "disabled",
      runtime_detail: view.status === "unavailable" ? view.detail : "Channel runtime disabled.",
    }
  }

  export async function handles(id: string) {
    return (await status()).channels.includes(id)
  }
}

class ChannelConfigDiagnosticError extends Error {
  override readonly name = "ChannelConfigDiagnosticError"
}

function failureDetail(message: string, env?: Record<string, string>, channel?: string) {
  // Adapter errors can include the upstream response or request URL.
  for (const item of ChannelCatalog) {
    if (channel && channel !== item.id) continue
    for (const field of item.fields) {
      const secret = field.type === "secret" && field.env && env?.[field.env]
      if (secret) message = message.replaceAll(secret, "[redacted]")
    }
  }
  return sanitizeMessage(message)
}

function withLifecycleOwner<T>(current: State, operation: () => Promise<T>): Promise<T> {
  const ownedOperation = async () => {
    await settlePendingCleanup(current)
    return operation()
  }
  const result = current.lifecycleTail.then(ownedOperation, ownedOperation)
  current.lifecycleTail = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

async function settlePendingCleanup(current: State) {
  const pending = [...current.cleanupPending]
  if (pending.length === 0) return
  const results = await Promise.allSettled(
    pending.map(async (runtime) => {
      await runtime.stop()
      current.cleanupPending.delete(runtime)
    }),
  )
  const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
  if (failures.length > 0) {
    throw new AggregateError(failures, `Channel runtime cleanup retry failed for ${failures.length} owner(s)`)
  }
}

function desired(config?: Record<string, unknown>) {
  if (!Installation.isLocal()) {
    return {
      status: "unavailable" as const,
      detail: "Managed channel runtime is only available in local development installs.",
      env: undefined,
      signature: "",
      channels: [] as string[],
    }
  }
  const channel = (config?.channel ?? {}) as Record<string, Parameters<typeof channelEnv>[1]>
  const env: Record<string, string> = {}
  const channels: string[] = []

  for (const item of ChannelCatalog) {
    if (item.implementation.kind === "planned") continue
    const next = channelEnv(item.id, channel[item.id], {})
    if (!next) continue
    Object.assign(env, next)
    channels.push(item.id)
  }

  if (channels.length === 0) {
    return {
      status: "disabled" as const,
      detail: "No managed channel runtime configured.",
      env: undefined,
      signature: "",
      channels,
    }
  }

  env.OPENCORVUS_CHANNEL_SERVER_URL = requireServerUrl().toString().replace(/\/+$/, "")
  if (Flag.OPENCORVUS_SERVER_USERNAME) env.OPENCORVUS_SERVER_USERNAME = Flag.OPENCORVUS_SERVER_USERNAME
  if (Flag.OPENCORVUS_SERVER_PASSWORD) env.OPENCORVUS_SERVER_PASSWORD = Flag.OPENCORVUS_SERVER_PASSWORD
  env.OPENCORVUS_PROJECT_DIR = Instance.directory
  env.OPENCORVUS_HOME = Global.Path.root

  return {
    status: "starting" as const,
    detail: `Launching managed runtime for ${channels.join(", ")}.`,
    env,
    signature: JSON.stringify(env),
    channels,
  }
}

async function syncRuntime(current: State, next: RuntimePlan, force = false) {
  await stop(current)
  current.plan = next
  current.failedChannels = []
  if (!next.env) {
    current.status = next.status
    current.detail = next.detail
    return
  }
  current.status = "starting"
  current.detail = force ? `Restarting managed runtime for ${next.channels.join(", ")}.` : next.detail

  try {
    current.runtime = await startInProcess(next.env, current)
    current.status = "running"
    current.detail = "Managed channel runtime active."
  } catch (error) {
    const detail =
      error instanceof ChannelConfigDiagnosticError
        ? "Channel runtime failed: " + sanitizeMessage(error.message)
        : "Channel runtime failed: " +
          failureDetail(
            error instanceof AggregateError ? error.errors.map(String).join("; ") : String(error),
            next.env,
          )
    current.status = "error"
    current.detail = detail
    log.error("channel runtime failed", { detail })
    throw new ChannelSupervisor.RuntimeStartError(
      {
        message: detail,
        detail,
        channels: [...next.channels],
      },
      { cause: error },
    )
  }
}

async function stop(current: State) {
  const runtime = current.runtime
  if (!runtime) return
  current.status = "stopped"
  current.detail = "Stopping channel runtime."
  try {
    await runtime.stop()
    current.runtime = undefined
    current.detail = "Channel runtime stopped."
  } catch (error) {
    current.status = "error"
    current.detail = "Channel runtime cleanup failed. Pending retry."
    throw error
  }
}

async function startInProcess(env: Record<string, string>, current: State): Promise<InProcessRuntime> {
  // The Channel runtime's own composition root, consumed through the declared
  // package boundary. OpenCorvus used to reach across the workspace into this
  // package's private `src` with relative imports and assemble providers,
  // adapters and readiness a second time, so an in-process runtime and a
  // spawned one could disagree about what "configured" means.
  const { bootstrapChannelRuntime, ADAPTER_HINT } = await import("@opencorvus-ai/channel-runtime")

  const { runtime, adapterNames, diagnostics } = await bootstrapChannelRuntime({
    env,
    onDiagnostic: (message) => {
      if (current.runtime) appendLog(current, failureDetail(message, env))
      log.info("channel runtime", { message })
    },
  })

  if (adapterNames.length === 0) {
    if (diagnostics.length) throw new ChannelConfigDiagnosticError(diagnostics.map(item => item.message).join("; "))
    throw new Error(`No chat channel configured. ${ADAPTER_HINT}`)
  }
  log.info("channel runtime starting", { channels: adapterNames })
  for (const name of adapterNames) {
    appendLog(current, `Registered: ${name}`)
  }

  let receipt: Awaited<ReturnType<typeof runtime.start>>
  try {
    receipt = await runtime.start()
  } catch (startupError) {
    try {
      await runtime.stop()
    } catch (cleanupError) {
      current.cleanupPending.add(runtime)
      throw new AggregateError(
        [startupError, cleanupError],
        `Channel runtime startup and rollback failed for ${adapterNames.join(", ")}`,
      )
    }
    throw startupError
  }
  current.failedChannels = receipt.failedChannels.map((item) => ({
    channel: item.channel,
    error: failureDetail(item.detail, env, item.channel),
  }))
  log.info("channel runtime started", {
    channels: receipt.channels,
    failedChannels: receipt.failedChannels.map((item) => item.channel),
  })
  appendLog(current, `Channel runtime active: ${receipt.channels.join(", ")}`)

  return runtime
}

function appendLog(current: State, text: string) {
  current.logs.push(text)
  if (current.logs.length > 20) current.logs.shift()
}

function snapshot(current: State) {
  const health = current.runtime?.health
  const channels = current.status === "running" ? [...(health?.channels ?? [])] : []
  const running = channels.length > 0
  const pending = current.cleanupPending.size > 0 || health?.cleanupPending
  const status: RuntimeStatus = current.status === "running" && !running ? "error" : current.status
  const failedSummary =
    current.failedChannels.length > 0
      ? ` Failed: ${current.failedChannels.map((item) => `${item.channel} (${item.error})`).join("; ")}.`
      : ""
  const detail = running
    ? `Managed runtime active for ${channels.join(", ")}.${failedSummary}`
    : pending
      ? "Channel runtime cleanup pending. " + current.detail
      : health?.terminal
        ? "Channel polling terminated. Reconciliation required."
        : current.detail
  return { status, detail, channels, logs: [...current.logs], running }
}
