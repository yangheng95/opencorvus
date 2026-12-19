import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { VERSION } from "../../installation/version"
import { Sandbox } from "../../sandbox"
import { Capability } from "../../platform/capability"
import { attach } from "../cmd/attach"
import { runRequest } from "../cmd/run-client"
import { capabilities } from "../terminal/capabilities"
import { sanitize } from "../terminal/markdown"
import { withTarget } from "./target"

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
