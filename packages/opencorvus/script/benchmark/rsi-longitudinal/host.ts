/** One dedicated, loopback-only cold-start pilot host. No production database or model refresh. */
import assert from "node:assert/strict"
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { renameSync, writeFileSync } from "node:fs"
import path from "node:path"
import { RealProviderAudit, assertCopiedOAuthAccess } from "../../real-provider-audit"

const work = path.resolve(process.argv[2]!)
const catalog = process.env.PILOT_CATALOG
const cliHome = process.env.PILOT_CODEX_HOME
assert(catalog && cliHome)
assert(path.basename(catalog) === "models.json" && path.isAbsolute(catalog) && path.isAbsolute(cliHome))
assert(path.basename(work).match(/^host-[LR]$/) && path.basename(path.dirname(work)).startsWith(".oc-learn-pilot-"))
assert(process.env.OPENCORVUS_HOME === path.join(work, "runtime"))
assert(process.env.HOME === path.join(work, "home"))
delete process.env.PILOT_CATALOG
delete process.env.PILOT_CODEX_HOME
const data = path.join(work, "runtime/data")
const modelID = "gpt-6.1-sol"
const model = "openai/" + modelID
const restricted = { external_directory: "deny", bash: "deny", webfetch: "deny", websearch: "deny" }
process.env.OPENCORVUS_DISABLE_MODELS_FETCH = "1"
process.env.OPENCORVUS_DISABLE_AUTOUPDATE = "1"
process.env.OPENCORVUS_CONFIG_CONTENT = JSON.stringify({
  model, small_model: model, snapshot: true,
  permission_mode: "workspace_auto",
  sandbox: { mode: "workspace-write", require_kernel_isolation: true, allow_network: false },
  agent: { work: { permission: restricted } },
  experimental: { memory: { enabled: false, auto_inject: false, global_enabled: false, rollout_extraction: false } },
})
await mkdir(data, { recursive: true })
const authPath = path.join(data, "auth.json")
const catalogPath = path.join(data, "models.json")
const stop = path.join(work, "stop")
assert(!(await stat(stop).catch(() => null)))
assert(!(await stat(authPath).catch(() => null)))
let audit: RealProviderAudit | undefined
let server: { url: URL; stop: (force?: boolean) => Promise<void> } | undefined
let phase = "catalog"
function record() {
  if (!audit) return
  const entries = audit.requests.map((r) => ({
    model: r.model, streaming: r.streaming, status: r.status, reader: r.response_reader.state,
    session: r.response_reader.requestContext?.sessionID, terminal: r.response_reader.terminal?.kind,
  }))
  writeFileSync(path.join(work, "wire.tmp"), JSON.stringify(entries))
  renameSync(path.join(work, "wire.tmp"), path.join(work, "wire.json"))
}
try {
  await copyFile(catalog, catalogPath)
  const models = JSON.parse(await readFile(catalogPath, "utf8"))
  assert(models.openai.models[modelID]?.id === modelID)
  phase = "discovery"
  const { ProviderDiscovery } = await import("../../../src/provider/discovery")
  const connected = await ProviderDiscovery.activate({
    targetID: "cli:codex:oauth",
    scope: "global",
    probe: { home: process.env.HOME, processEnv: { CODEX_HOME: cliHome }, which: () => undefined },
  })
  assert(connected.connected && connected.providerID === "openai")
  const auth = JSON.parse(await readFile(authPath, "utf8")).openai.info
  assert(auth.type === "oauth")
  assertCopiedOAuthAccess(auth.expires)
  audit = new RealProviderAudit(modelID, null, record, { copiedOAuthExpiresAt: auth.expires })
  phase = "runtime"
  const { listenWithRecoveredServerRuntime, requireRecoveredServerRuntime } = await import("../../../src/cli/server-runtime")
  const { Instance } = await import("../../../src/project/instance")
  const { SessionStatus } = await import("../../../src/session/status")
  const { recoverStartedTaskExecutions, assertStartedTaskProjectRecoverySucceeded } = await import("../../../src/engine/host-recovery")
  const host = await requireRecoveredServerRuntime(await listenWithRecoveredServerRuntime({
    options: { hostname: "127.0.0.1", port: 0, randomPort: true },
    recover: async () => { assertStartedTaskProjectRecoverySucceeded(await recoverStartedTaskExecutions()) },
    disposeInstances: () => Instance.disposeAll(),
  }))
  server = host.server
  audit.localOrigins.add(server.url.origin)
  phase = "preflight"
  const verified = await audit.preflight({
    serverURL: server.url, model, inactivityMs: 60_000, activity: SessionStatus.getActivity,
  })
  assert(verified.actualModel === modelID && verified.streaming)
  await writeFile(path.join(work, "ready.json"), JSON.stringify({
    url: server.url.origin, credential: verified.credential, model: verified.actualModel,
    catalog: verified.catalog, streaming: verified.streaming, preflightCalls: audit.requests.length,
  }))
  phase = "running"
  while (!(await stat(stop).catch(() => null))) await Bun.sleep(1000)
} catch (error) {
  // No raw exceptions, prompts or credential documents in the run report.
  console.error("Pilot host failed at", phase, error instanceof Error ? error.name : "unknown")
  process.exitCode = 1
} finally {
  try {
    await server?.stop(true)
  } finally {
    record()
    audit?.[Symbol.dispose]()
    await Promise.all([authPath, catalogPath].map((file) => rm(file, { force: true })))
    await writeFile(path.join(work, "stopped"), phase)
  }
}
