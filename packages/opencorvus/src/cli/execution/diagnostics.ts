import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { VERSION } from "../../installation/version"
import { Sandbox } from "../../sandbox"
import { loadNativeDriverSdk } from "@/computer-use/backend"
import { requireRuntimePackage } from "@/runtime/package-require"
import { attach } from "../cmd/attach"
import { runRequest } from "../cmd/run-client"
import { capabilities } from "../terminal/capabilities"
import { sanitize } from "../terminal/markdown"
import { withTarget } from "./target"

declare const OPENCORVUS_LIBC: string | undefined

export namespace Capability {
  export type State = "ok" | "warn" | "fail"

  export type Item = {
    id: string
    title: string
    state: State
    detail: string
    hint?: string
  }

  export type Report = {
    platform: string
    arch: string
    items: Item[]
    total: {
      ok: number
      warn: number
      fail: number
    }
  }

  let cache: Report | undefined
  let pending: Promise<Report> | undefined

  function line(id: string, title: string, state: State, detail: string, hint?: string): Item {
    return { id, title, state, detail, hint }
  }

  function text(err: unknown) {
    if (err instanceof Error) return err.message
    return String(err)
  }

  function libc() {
    const built = typeof OPENCORVUS_LIBC === "string" ? OPENCORVUS_LIBC : undefined
    return built || process.env.OPENCORVUS_LIBC || "glibc"
  }

  function watcherPkg() {
    const base = `@parcel/watcher-${process.platform}-${process.arch}`
    if (process.platform !== "linux") return base
    return `${base}-${libc()}`
  }

  function watcher() {
    const pkg = watcherPkg()
    try {
      requireRuntimePackage("@parcel/watcher")
      return line("watcher", "File watcher binding", "ok", pkg)
    } catch (err) {
      return line(
        "watcher",
        "File watcher binding",
        "fail",
        `${pkg} not loadable: ${text(err)}`,
        "Reinstall dependencies for this platform, then run typecheck again.",
      )
    }
  }

  async function winFfi() {
    if (process.platform !== "win32") return line("win32_ffi", "Windows console FFI", "ok", "n/a")
    try {
      const ffi = await import("bun:ffi")
      const lib = ffi.dlopen("kernel32.dll", {
        GetStdHandle: { args: ["i32"], returns: "ptr" },
      })
      lib.close()
      return line("win32_ffi", "Windows console FFI", "ok", "kernel32.dll")
    } catch (err) {
      return line(
        "win32_ffi",
        "Windows console FFI",
        "fail",
        text(err),
        "Bun FFI failed to load kernel32.dll. Check runtime and platform compatibility.",
      )
    }
  }
  async function screenCapture() {
    try {
      await loadNativeDriverSdk()
      return line("screen_capture", "Screen capture module", "ok", "@trycua/cua-driver")
    } catch (err) {
      return line(
        "screen_capture",
        "Screen capture module",
        "warn",
        `@trycua/cua-driver unavailable: ${text(err)}`,
        "Desktop screen capture and Computer Use will be unavailable on this platform.",
      )
    }
  }

  async function gitBash() {
    if (process.platform !== "win32") return line("git_bash", "Git Bash (Windows only)", "ok", "n/a")
    try {
      const { Shell } = await import("@/shell/shell")
      const shellPath = Shell.acceptable()
      const base = shellPath.toLowerCase()
      if (base.endsWith("bash.exe")) {
        return line("git_bash", "Git Bash (Windows)", "ok", shellPath)
      }
      return line(
        "git_bash",
        "Git Bash (Windows)",
        "warn",
        `Falling back to ${shellPath}`,
        "Install Git for Windows to enable full bash/PID-guard support. Without it, cmd.exe is used.",
      )
    } catch (err) {
      return line("git_bash", "Git Bash (Windows)", "warn", text(err))
    }
  }

  function osSandbox() {
    const info = Sandbox.detectBackend()
    return line(
      "os_sandbox",
      "OS Sandbox backend",
      info.kernelFilesystemIsolation ? "ok" : "warn",
      info.detail,
      info.hint,
    )
  }

  async function collectFresh() {
    const checks = [winFfi(), screenCapture(), gitBash(), Promise.resolve(watcher()), Promise.resolve(osSandbox())]
    const nested = await Promise.all(checks)
    const items = nested.flatMap((item) => (Array.isArray(item) ? item : [item]))
    const total = items.reduce(
      (acc, item) => ({
        ok: acc.ok + (item.state === "ok" ? 1 : 0),
        warn: acc.warn + (item.state === "warn" ? 1 : 0),
        fail: acc.fail + (item.state === "fail" ? 1 : 0),
      }),
      { ok: 0, warn: 0, fail: 0 },
    )
    return {
      platform: process.platform,
      arch: process.arch,
      items,
      total,
    } satisfies Report
  }

  export async function collect(force = false) {
    if (!force && cache) return cache
    if (!force && pending) return pending
    const task = collectFresh().then((report) => {
      cache = report
      return report
    })
    pending = task.finally(() => {
      pending = undefined
    })
    return pending
  }
}

type Options = { attach?: string; dir?: string; refresh?: boolean }

export function status(options: Options) {
  return withTarget(options, async ({ sdk, directory, remote }) => {
    const signal = AbortSignal.timeout(15000)
    const [health, config, vcs, providers, mcp, permissions, questions, sessions, detected] = await Promise.all([
      runRequest("global.health", sdk.global.health({ signal })),
      runRequest("config.get", sdk.config.get({}, { signal })),
      runRequest("vcs.get", sdk.vcs.get({}, { signal })),
      runRequest("provider.list", sdk.provider.list({}, { signal })),
      runRequest("mcp.status", sdk.mcp.status({}, { signal })),
      runRequest("permission.list", sdk.permission.list({}, { signal })),
      runRequest("question.list", sdk.question.list({}, { signal })),
      runRequest("session.list", sdk.session.list({ limit: 1 }, { signal })),
      remote
        ? undefined
        : attach({ dir: directory })
            .client.global.health({ signal: AbortSignal.timeout(800) })
            .catch(() => undefined),
    ])
    const connected = providers.all.filter((provider) => providers.connected.includes(provider.id))
    const model = config.model
    const runnable = connected.some((p) => Object.keys(p.models).some((id) => p.id + "/" + id === model))
    const backend = remote ? undefined : Sandbox.detectBackend()
    const preset = config.security_preset
      ? (await import("../../config/config")).Config.resolveSecurityPreset(config.security_preset)
      : undefined
    const policy =
      backend &&
      Sandbox.resolvePolicy(directory, { config: config.sandbox, securityPreset: config.security_preset, backend })
    const enforcement = policy && backend && Sandbox.describeEnforcement(policy, backend)
    return {
      version: VERSION,
      directory,
      branch: vcs.branch ?? null,
      server: {
        attached: remote,
        running: remote ? health.healthy : detected?.data?.healthy === true,
        version: remote ? health.version : detected?.data?.version,
      },
      providers: connected.map((p) => ({
        id: p.id,
        models: Object.keys(p.models).length,
        apiKeyConfigured: p.apiKeyConfigured,
      })),
      model: model ?? null,
      runnable,
      providerIssues: providers.issues.length,
      security: {
        preset: config.security_preset ?? null,
        permissionMode: config.permission_mode,
        sandbox: policy?.mode ?? config.sandbox?.mode ?? preset?.sandbox.mode ?? "server default",
        allowNetwork: policy?.allowNetwork ?? config.sandbox?.allow_network ?? preset?.sandbox.allow_network,
        backend: backend?.backend,
        enforcement: enforcement?.summary,
        warning: enforcement?.warning,
      },
      database: { healthy: health.healthy && Array.isArray(sessions) },
      mcp: Object.fromEntries(Object.entries(mcp).map(([id, value]) => [id, value.status])),
      pending: { permissions: permissions.length, questions: questions.length },
    }
  })
}

export function summary(s: Awaited<ReturnType<typeof status>>) {
  return sanitize(
    [
      `OpenCorvus ${s.version} · ${s.directory} · ${s.branch ?? "no branch"}`,
      `Server ${s.server.running ? "running" : "offline"} · Providers ${s.providers.map((p) => p.id).join(", ") || "none"} · ${s.model ?? "no default model"} (${s.runnable ? "ready" : "unavailable"})`,
      `Security ${s.security.preset ?? "custom"} · ${s.security.permissionMode} · ${s.security.sandbox}`,
      `MCP ${Object.keys(s.mcp).length} · ${s.pending.permissions} pending permissions · ${s.pending.questions} questions`,
    ].join("\n"),
  )
}

export async function diagnose(options: Options) {
  const desktop = await Capability.collect(Boolean(options.refresh))
  const items = [...desktop.items]
  const add = (id: string, title: string, state: Capability.State, detail: string) =>
    items.push({ id, title, state, detail: sanitize(detail) })
  const terminal = { stdout: capabilities(process.stdout), stderr: capabilities(process.stderr) }
  add("cli", "CLI", "ok", VERSION)
  add("terminal", "Terminal", "ok", JSON.stringify(terminal))
  for (const bin of ["git", "rg"]) {
    try {
      const result = await promisify(execFile)(bin, ["--version"], { timeout: 3000, windowsHide: true })
      add(bin, bin, "ok", result.stdout.split(/\r?\n/)[0]!)
    } catch {
      add(bin, bin, "warn", "Unavailable on PATH")
    }
  }
  let workspace: Awaited<ReturnType<typeof status>> | undefined
  try {
    workspace = await status(options)
    const s = workspace
    add("config", "JSONC configuration", "ok", s.directory)
    add("database", "Database", s.database.healthy ? "ok" : "fail", "Health and session read")
    add(
      "server",
      "Server",
      s.server.running || !options.attach ? "ok" : "fail",
      s.server.running ? "Running" : "In-process",
    )
    add(
      "credentials",
      "Provider connections",
      s.providers.length ? "ok" : "warn",
      `${s.providers.length} connected · ${s.providerIssues} issues`,
    )
    add("model", "Runnable default model", s.runnable ? "ok" : "warn", s.model ?? "Not configured")
    add(
      "sandbox",
      "Workspace isolation",
      s.security.warning ? "warn" : "ok",
      s.security.enforcement ?? s.security.sandbox,
    )
    add("mcp", "MCP servers", Object.values(s.mcp).some((v) => v === "failed") ? "warn" : "ok", JSON.stringify(s.mcp))
  } catch (error) {
    const { runErrorObject } = await import("../run-error")
    const { ProviderError } = await import("../../provider/error")
    const failure = runErrorObject(error)
    const operation = String(failure.data.operation ?? failure.name)
    const config = /config/i.test(operation)
    add(
      config ? "config" : options.attach ? "server" : operation,
      config ? "JSONC configuration" : "Workspace diagnostics",
      "fail",
      ProviderError.redactSensitiveProviderText(String(failure.data.message ?? failure.name)),
    )
  }
  const total = { ok: 0, warn: 0, fail: 0 }
  for (const item of items) total[item.state]++
  return { ...desktop, items, total, workspace, terminal }
}
