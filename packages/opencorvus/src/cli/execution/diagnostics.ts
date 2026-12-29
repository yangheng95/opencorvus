import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { VERSION } from "../../installation/version"
import { Sandbox } from "../../sandbox"
import { loadNativeDriverSdk, NativeCuaComputerBackend } from "@/computer-use/backend"
import { requireRuntimePackage } from "@/runtime/package-require"
import { attach } from "../cmd/attach"
import { runRequest } from "../cmd/run-client"
import { capabilities } from "../terminal/capabilities"
import { sanitize } from "../terminal/markdown"
import { local, number, stateLabel } from "../interactive/i18n"
import { configuredListener } from "../network"
import { runErrorObject } from "../run-error"
import { ProviderError } from "../../provider/error"
import { withTarget, type Target } from "./target"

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
      return line("watcher", local("File watcher binding", "文件监听组件"), "ok", pkg)
    } catch (err) {
      return line(
        "watcher",
        local("File watcher binding", "文件监听组件"),
        "fail",
        pkg + local(" failed to load · ", " 加载失败 · ") + text(err),
        local(
          "Reinstall dependencies for this platform, then run typecheck again.",
          "重新安装平台依赖，然后重新运行类型检查。",
        ),
      )
    }
  }

  async function winFfi() {
    if (process.platform !== "win32")
      return line("win32_ffi", local("Windows console FFI", "Windows 控制台外部函数接口"), "ok", local("n/a", "不适用"))
    try {
      const ffi = await import("bun:ffi")
      const lib = ffi.dlopen("kernel32.dll", {
        GetStdHandle: { args: ["i32"], returns: "ptr" },
      })
      lib.close()
      return line("win32_ffi", local("Windows console FFI", "Windows 控制台外部函数接口"), "ok", "kernel32.dll")
    } catch (err) {
      return line(
        "win32_ffi",
        local("Windows console FFI", "Windows 控制台外部函数接口"),
        "fail",
        text(err),
        local(
          "Bun FFI failed to load kernel32.dll. Check runtime and platform compatibility.",
          "Bun 无法加载 kernel32.dll，请检查运行时与平台兼容性。",
        ),
      )
    }
  }
  async function screenCapture(): Promise<Item[]> {
    const moduleTitle = local("Computer Use module", "桌面操作模块")
    const windowsTitle = local("Window enumeration", "窗口枚举")
    const captureTitle = local("Screen capture capability", "屏幕捕获能力")
    const unavailable = local("Unavailable", "不可用")
    const backend = new NativeCuaComputerBackend()
    try {
      await loadNativeDriverSdk()
      // Diagnostics inspect the native capability without recording user pixels.
      const [windows, health] = await Promise.allSettled([backend.listWindows(), backend.healthReport()])
      const checks = health.status === "fulfilled" ? health.value.checks : undefined
      const capture = Array.isArray(checks) ? checks.find(check => check.name === "screen_capture_capability") : undefined
      return [
        line("computer_driver", moduleTitle, "ok", "@trycua/cua-driver"),
        windows.status === "fulfilled"
          ? line("computer_windows", windowsTitle, "ok", String(windows.value.length))
          : line("computer_windows", windowsTitle, "warn", text(windows.reason)),
        line("screen_capture", captureTitle, capture?.status === "pass" ? "ok" : "warn",
          health.status === "rejected" ? text(health.reason) : capture?.message ?? local("Unknown", "未知")),
      ]
    } catch (err) {
      return [
        line("computer_driver", moduleTitle, "warn", text(err)),
        line("computer_windows", windowsTitle, "warn", unavailable),
        line("screen_capture", captureTitle, "warn", unavailable),
      ]
    } finally {
      await backend.dispose()
    }
  }

  async function gitBash() {
    if (process.platform !== "win32")
      return line(
        "git_bash",
        local("Git Bash (Windows only)", "Git Bash（仅限 Windows）"),
        "ok",
        local("n/a", "不适用"),
      )
    try {
      const { Shell } = await import("@/shell/shell")
      const shellPath = Shell.acceptable()
      const base = shellPath.toLowerCase()
      if (base.endsWith("bash.exe")) {
        return line("git_bash", local("Git Bash (Windows)", "Git Bash（Windows）"), "ok", shellPath)
      }
      return line(
        "git_bash",
        local("Git Bash (Windows)", "Git Bash（Windows）"),
        "warn",
        local("Using ", "当前使用 ") + shellPath,
        local(
          "Install Git for Windows to enable full bash/PID-guard support. Without it, cmd.exe is used.",
          "安装 Git for Windows 以启用 Bash 和进程标识保护。",
        ),
      )
    } catch (err) {
      return line("git_bash", local("Git Bash (Windows)", "Git Bash（Windows）"), "warn", text(err))
    }
  }

  function osSandbox() {
    const info = Sandbox.detectBackend()
    return line(
      "os_sandbox",
      local("OS Sandbox backend", "操作系统沙箱后端"),
      info.kernelFilesystemIsolation ? "ok" : "warn",
      info.detail,
      info.hint,
    )
  }

  async function collectFresh() {
    const checks = [winFfi, screenCapture, gitBash, watcher, osSandbox]
    const nested = await Promise.allSettled(checks.map(async (check) => check()))
    const items = nested.flatMap((item, i) =>
      item.status === "fulfilled"
        ? item.value
        : line(checks[i]!.name, checks[i]!.name, "fail", failureText(item.reason)),
    )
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

type Options = { attach?: string; dir?: string; refresh?: boolean; target?: Target }
function failureText(error: unknown) {
  const failure = runErrorObject(error)
  return sanitize(ProviderError.redactSensitiveProviderText(String(failure.data.message ?? failure.name)))
}

function failureStatusCode(error: unknown): number | undefined {
  const failure = runErrorObject(error)
  const code = failure.data.statusCode
  return typeof code === "number" && Number.isInteger(code) ? code : undefined
}

type ServerReachability = "healthy" | "unhealthy" | "unauthorized" | "error" | "offline" | "in_process"
type DatabaseHealthStatus = "healthy" | "unhealthy" | "unknown"

function serverStatusDetail(server: {
  attached: boolean
  running: boolean
  reachability: ServerReachability
  statusCode?: number
  version?: string
}) {
  if (server.running && server.version) return server.version
  if (!server.attached) return local("In-process", "进程内")
  switch (server.reachability) {
    case "unauthorized":
      return local(
        `Unauthorized (HTTP ${server.statusCode ?? 401})`,
        `未授权（HTTP ${server.statusCode ?? 401}）`,
      )
    case "error":
      return local(
        `Reachable error (HTTP ${server.statusCode ?? 500})`,
        `服务可达但返回异常（HTTP ${server.statusCode ?? 500}）`,
      )
    case "unhealthy":
      return local("Unhealthy", "服务异常")
    case "offline":
      return local("Offline", "离线")
    default:
      return server.version ?? local("Offline", "离线")
  }
}

function serverStatusHint(server: {
  attached: boolean
  mismatch: boolean
  reachability: ServerReachability
}) {
  if (server.mismatch) return versions()
  if (!server.attached) return undefined
  switch (server.reachability) {
    case "unauthorized":
      return local(
        "Set OPENCORVUS_SERVER_PASSWORD or verify credentials for the attached server.",
        "请设置 OPENCORVUS_SERVER_PASSWORD 或检查已连接服务端的认证凭据。",
      )
    case "error":
    case "unhealthy":
      return local(
        "Inspect the attached server logs and GET /global/health response.",
        "请检查已连接服务端日志与 GET /global/health 响应。",
      )
    default:
      return "opencorvus serve"
  }
}

export async function status(options: Options) {
  return options.target
    ? probeTarget(options.target)
    : withTarget(options, probeTarget, "identity", { persistRegistration: false })
}

export async function probeTarget({ sdk, directory, remote }: Target) {
  const signal = AbortSignal.timeout(15000)
  const failures: Capability.Item[] = []
  const retry = local(
    "Check the target address and run opencorvus doctor --refresh.",
    "检查目标地址并运行 opencorvus doctor --refresh。",
  )
  function read<T>(id: string, item: PromiseSettledResult<T>, hint = retry) {
    if (item.status === "fulfilled") return item.value
    failures.push({ id, title: id, state: "fail", detail: failureText(item.reason), hint })
  }
  const [h, c, v, p, m, a, q, s, d, b] = await Promise.allSettled([
    runRequest("global.health", sdk.global.health({ signal })),
    runRequest("config.get", sdk.config.get({}, { signal })),
    runRequest("vcs.get", sdk.vcs.get({}, { signal })),
    runRequest("provider.list", sdk.provider.list({}, { signal })),
    runRequest("mcp.status", sdk.mcp.status({}, { signal })),
    runRequest("permission.list", sdk.permission.list({}, { signal })),
    runRequest("question.list", sdk.question.list({}, { signal })),
    runRequest("session.list", sdk.session.list({ limit: 1 }, { signal })),
    (async () => {
      if (remote) return
      const url = process.env.OPENCORVUS_URL?.trim() || (await configuredListener())
      const response = await attach({ url, dir: directory }).client.global.health({ signal: AbortSignal.timeout(800) })
      return response.data
    })(),
    (async () => (remote ? undefined : Sandbox.detectBackend()))(),
  ])
  const health = read("global.health", h)
  const healthStatusCode = h.status === "rejected" ? failureStatusCode(h.reason) : undefined
  if (health && (health.healthy === false || health.databaseUnavailable)) {
    failures.push({
      id: "global.health",
      title: "global.health",
      state: "fail",
      detail: health.databaseUnavailable
        ? local("Database unavailable", "数据库不可用") + " (" + sanitize(health.databaseUnavailable.code) + ")"
        : local("Server reported an unhealthy workspace", "服务报告工作区异常"),
      hint: retry,
    })
  }
  const config = read("config.get", c, "opencorvus config validate --json")
  const vcs = read("vcs.get", v, "git status")
  const providers = read("provider.list", p, "opencorvus auth login")
  const mcp = read("mcp.status", m, "opencorvus mcp list")
  const permissions = read("permission.list", a)
  const questions = read("question.list", q)
  const sessions = read("session.list", s)
  const detected = remote ? health : d.status === "fulfilled" ? d.value : undefined
  const serverReachability: ServerReachability = !remote
    ? detected?.healthy === true && !detected.databaseUnavailable
      ? "healthy"
      : "in_process"
    : health
      ? health.healthy === true && !health.databaseUnavailable
        ? "healthy"
        : "unhealthy"
      : healthStatusCode === 401 || healthStatusCode === 403
        ? "unauthorized"
        : healthStatusCode !== undefined
          ? "error"
          : "offline"
  const databaseStatus: DatabaseHealthStatus = health
    ? health.healthy === true && !health.databaseUnavailable
      ? "healthy"
      : "unhealthy"
    : "unknown"
  const backend = read("sandbox.detect", b, "opencorvus sandbox check")
  const connected = providers?.all.filter((p) => providers.connected.includes(p.id)) ?? []
  const model = config?.model
  const runnable = connected.some((p) => Object.keys(p.models).some((id) => p.id + "/" + id === model))
  const preset = config?.security_preset
    ? (await import("../../config/config")).Config.resolveSecurityPreset(config.security_preset)
    : undefined
  const policy =
    backend &&
    config &&
    Sandbox.resolvePolicy(directory, { config: config.sandbox, securityPreset: config.security_preset, backend })
  const enforcement = policy && backend && Sandbox.describeEnforcement(policy, backend)
  const mismatch = !!detected?.version && detected.version !== VERSION
  return {
    version: VERSION,
    directory,
    branch: vcs?.branch ?? null,
    workspaceReady: failures.length === 0,
    failures,
    server: {
      attached: remote,
      running: detected?.healthy === true && !detected.databaseUnavailable,
      reachability: serverReachability,
      ...(healthStatusCode !== undefined ? { statusCode: healthStatusCode } : {}),
      version: detected?.version,
      mismatch,
    },
    providers: connected.map((p) => ({
      id: p.id,
      models: Object.keys(p.models).length,
      apiKeyConfigured: p.apiKeyConfigured,
    })),
    model: model ?? null,
    runnable,
    providerIssues: providers?.issues.length ?? 0,
    security: {
      preset: config?.security_preset ?? null,
      permissionMode: config?.permission_mode ?? preset?.permission_mode,
      sandbox: policy?.mode ?? config?.sandbox?.mode ?? preset?.sandbox.mode,
      allowNetwork: policy?.allowNetwork ?? config?.sandbox?.allow_network ?? preset?.sandbox.allow_network,
      backend: backend?.backend,
      enforcement: enforcement?.summary,
      warning: enforcement?.warning,
    },
    database: { healthy: databaseStatus === "healthy", status: databaseStatus },
    mcp: Object.fromEntries(Object.entries(mcp ?? {}).map(([id, v]) => [id, v.status])),
    pending: { permissions: permissions?.length ?? null, questions: questions?.length ?? null },
  }
}

function versions() {
  return local(
    "Version mismatch. Install matching CLI and server versions.",
    "版本不一致。请安装相同版本的命令行和服务端。",
  )
}

export function summary(s: Awaited<ReturnType<typeof status>>) {
  return sanitize(
    [
      ["OpenCorvus", s.version, s.directory, s.branch ?? local("no branch", "无分支")].join(" · "),
      [
        local("Server", "服务端"),
        serverStatusDetail(s.server),
        s.server.mismatch && versions(),
      ]
        .filter(Boolean)
        .join(" · "),
      [
        local("Providers", "服务商"),
        s.providers.map((p) => p.id).join(", ") || "—",
        s.model ?? local("no default model", "无默认模型"),
        s.runnable ? local("ready", "就绪") : local("unavailable", "不可用"),
        s.providerIssues &&
          number(s.providerIssues) + local(" issues · opencorvus auth list", " 个问题 · opencorvus auth list"),
      ]
        .filter(Boolean)
        .join(" · "),
      [
        local("Security", "安全策略"),
        ...[s.security.preset, s.security.permissionMode, s.security.sandbox].map((v) => (v ? stateLabel(v) : "—")),
        s.security.warning,
      ]
        .filter(Boolean)
        .join(" · "),
      "MCP " +
        number(Object.keys(s.mcp).length) +
        " · " +
        local("Pending permissions ", "待授权 ") +
        (s.pending.permissions ?? "—") +
        " · " +
        local("Questions ", "待回答 ") +
        (s.pending.questions ?? "—"),
      ...s.failures.map((f) => [f.title, f.detail, f.hint].join(" · ")),
    ].join("\n"),
  )
}

export async function diagnose(options: Options) {
  const desktop = await Capability.collect(Boolean(options.refresh))
  const items: Capability.Item[] = []
  const add = (id: string, title: string, state: Capability.State, detail: string, hint?: string) => {
    items.push({
      id,
      title,
      state,
      detail: sanitize(detail),
      hint:
        state === "ok"
          ? undefined
          : hint ||
            local(
              "Check platform dependencies and run opencorvus doctor --refresh.",
              "检查平台依赖并运行 opencorvus doctor --refresh。",
            ),
    })
  }
  for (const i of desktop.items) add(i.id, i.title, i.state, i.detail, i.hint)
  const terminal = { stdout: capabilities(process.stdout), stderr: capabilities(process.stderr) }
  add("cli", "CLI", "ok", VERSION)
  add(
    "terminal",
    local("Terminal", "终端"),
    "ok",
    process.stdout.isTTY ? local("interactive", "交互式") : local("redirected", "已重定向"),
  )
  for (const bin of ["git", "rg"]) {
    try {
      const result = await promisify(execFile)(bin, ["--version"], { timeout: 3000, windowsHide: true })
      add(bin, bin, "ok", result.stdout.split(/\r?\n/)[0]!)
    } catch {
      add(
        bin,
        bin,
        "warn",
        local("Unavailable on PATH", "搜索路径中不可用"),
        local("Install and add to PATH · ", "安装并加入 PATH · ") + bin,
      )
    }
  }
  let workspace: Awaited<ReturnType<typeof status>> | undefined
  try {
    const s = (workspace = await status(options))
    items.push(...s.failures)
    const failed = (id: string) => s.failures.some((f) => f.id === id)
    if (!failed("config.get")) add("config", local("Configuration", "配置"), "ok", s.directory)
    add(
      "database",
      local("Database", "数据库"),
      s.database.status === "healthy" ? "ok" : s.database.status === "unknown" ? "warn" : "fail",
      s.database.status === "healthy"
        ? local("Health check passed", "健康检查通过")
        : s.database.status === "unknown"
          ? local("Unknown (server health unavailable)", "未知（无法读取服务端健康状态）")
          : local("Database unavailable", "数据库不可用"),
      s.database.status === "unknown"
        ? serverStatusHint(s.server) ??
          local(
            "Restore server connectivity or authorization, then rerun opencorvus doctor.",
            "请恢复服务端连接或认证后重新运行 opencorvus doctor。",
          )
        : "opencorvus db path",
    )
    add(
      "server",
      local("Server", "服务端"),
      s.server.mismatch ? "warn" : s.server.running || !s.server.attached ? "ok" : "fail",
      serverStatusDetail(s.server),
      serverStatusHint(s.server),
    )
    if (!failed("provider.list")) {
      add(
        "credentials",
        local("Provider connections", "服务商连接"),
        !s.providers.length || s.providerIssues ? "warn" : "ok",
        number(s.providers.length) +
          local(" connected · ", " 已连接 · ") +
          number(s.providerIssues) +
          local(" issues", " 个问题"),
        "opencorvus auth list",
      )
    }
    add(
      "model",
      local("Default model", "默认模型"),
      s.runnable ? "ok" : "warn",
      s.model ?? local("Not configured", "未配置"),
      "opencorvus models",
    )
    if (!failed("sandbox.detect"))
      add(
        "sandbox",
        local("Workspace isolation", "工作区隔离"),
        s.security.warning ? "warn" : "ok",
        s.security.warning || s.security.enforcement || stateLabel(s.security.sandbox ?? "—"),
        "opencorvus sandbox check",
      )
    if (!failed("mcp.status"))
      add(
        "mcp",
        local("MCP servers", "MCP 服务器"),
        Object.values(s.mcp).some((v) => ["failed", "needs_auth", "needs_client_registration"].includes(v))
          ? "warn"
          : "ok",
        Object.entries(s.mcp)
          .map(([name, v]) => name + " " + stateLabel(v))
          .join(", ") || "—",
        "opencorvus mcp list",
      )
  } catch (error) {
    const detail = failureText(error)
    const hint = /\b(?:sqlite|database|corrupt)\b|file is not a database/i.test(detail)
      ? "opencorvus db path"
      : "opencorvus config validate --json"
    add("workspace", local("Workspace", "工作区"), "fail", detail, hint)
  }
  const total = { ok: 0, warn: 0, fail: 0 }
  for (const item of items) total[item.state]++
  return { ...desktop, items, total, workspace, terminal }
}
export function doctorText(report: Capability.Report) {
  const label = { ok: local("OK", "正常"), warn: local("WARN", "警告"), fail: local("FAIL", "失败") }
  return [
    report.platform + " · " + report.arch,
    Object.entries(label)
      .map(([key, value]) => value + " " + number(report.total[key as Capability.State]))
      .join(" · "),
    ...report.items.map(
      (i) =>
        "[" +
        label[i.state] +
        "] " +
        i.title +
        " · " +
        i.detail +
        (i.hint ? "\n  " + local("Hint · ", "建议 · ") + i.hint : ""),
    ),
  ].join("\n")
}
