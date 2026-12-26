import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { configForDisplay } from "@/cli/config-display"
import { Config } from "@/config/config"
import { redactConfigForDiagnostics } from "@/config/core"
import { updateGlobalConfigPatch } from "@/config/update-global"
import { credentialSafeErrorMessage, redactRemoteUrlSummary } from "@/mcp/identity"
import { ManagedOAuthCallbackOwner } from "@/plugin/oauth-lifecycle"
import { publicModel } from "@/provider/provider-declarations"
import { canonicalShellScope } from "@/permission/shell-scope"
import { Sandbox } from "@/sandbox"
import { prepareSandboxLaunch } from "@/shell/sandbox-launch"
import { Shell } from "@/shell/shell"
import { createToolExecutionDeadline } from "@/tool/execution-deadline"
import { Instance } from "@/project/instance"
import { SkillManager } from "@/skill/manager"
import { parseExternalSkillFile } from "@/skill/external"
import { validateSkillDirectory } from "@/skill/publication-recovery"
import { directoryChangeTargets } from "@/tool/bash-command"
import { parsePorcelainV2 } from "@/project/vcs-porcelain"
import { BrowserRuntime } from "@/browser/runtime"
import { WorkArtifactRuntimeError } from "@/work-artifact/office-runtime-base"
import { parseWorkArtifactRuntimeJson } from "@/work-artifact/office-runtime-result"
import { Database, eq } from "@/storage/db"
import { UsageLedger, UsageStats } from "@/usage"
import { ProviderUsageEventTable } from "@/usage/usage.sql"
import { RsiOperationTable, RsiBudgetReservationTable } from "@/rsi/rsi.sql"
import { RsiBudgetLedger } from "@/rsi/budget-ledger"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { toolSchemaModel } from "./fixture/tool-schema-model"

const endpoint = "https://user:pass@example.test/v1?api_key=sample&region=west"
const publicEndpoint = "https://%3Credacted%3E:%3Credacted%3E@example.test/v1?api_key=%3Credacted%3E&region=west"
const mask = "<redacted>"

test("diagnostic and CLI projections respect channel fields, environment maps and model containers", () => {
  const env = { SERVICE_AUTH_TOKEN: "sample", PATH: "/opt", HTTP_PROXY: endpoint }
  const config = {
    channel: { googlechat: { serviceAccount: "example", authAudience: "aud" }, dingtalk: { defaultWebhook: endpoint } },
    provider: { p: { options: { authToken: "a" }, models: { m: {
      options: { baseURL: endpoint }, headers: { Custom: "b" }, variants: { fast: { apiKey: "c" } },
    } } } },
    terminal: { profiles: { dev: { env } } },
    local_environment: { variables: env },
    network: { proxy: { password: "p", url: endpoint } },
    mcp: { local: { environment: env }, remote: { url: endpoint, headers: { Custom: "x" } } },
  }
  const safeEnv = { SERVICE_AUTH_TOKEN: mask, PATH: "/opt", HTTP_PROXY: publicEndpoint }
  const safeMcpEnv = { SERVICE_AUTH_TOKEN: mask, PATH: mask, HTTP_PROXY: mask }
  const expected = {
    channel: { googlechat: { serviceAccount: mask, authAudience: mask }, dingtalk: { defaultWebhook: mask } },
    provider: { p: { options: { authToken: mask }, models: { m: {
      options: { baseURL: publicEndpoint }, headers: { Custom: mask }, variants: { fast: { apiKey: mask } },
    } } } },
    terminal: { profiles: { dev: { env: safeEnv } } },
    local_environment: { variables: safeEnv },
    network: { proxy: { password: mask, url: publicEndpoint } },
    mcp: { local: { environment: safeMcpEnv }, remote: { url: publicEndpoint, headers: { Custom: mask } } },
  }
  expect(redactConfigForDiagnostics(config)).toEqual(expected)
  expect(configForDisplay(config)).toEqual(expected)
  expect(config.network.proxy.password).toBe("p")
})

test("public model projects header context, nested variants and authenticated endpoints", () => {
  const model = toolSchemaModel("gpt-4o")
  model.api.url = endpoint
  model.headers = { "x-codex-turn-state": "sample", "X-Trace": "receipt" }
  model.variants = { deep: { authToken: "sample", headers: { "X-Auth-Token": "sample" } } }
  expect(publicModel(model)).toMatchObject({
    api: { url: publicEndpoint },
    headers: { "x-codex-turn-state": mask, "X-Trace": "receipt" },
    variants: { deep: { authToken: mask, headers: { "X-Auth-Token": mask } } },
  })
  expect(redactRemoteUrlSummary(endpoint)).toBe("https://example.test/v1")
  expect(credentialSafeErrorMessage("failed " + endpoint)).toBe("failed https://example.test/v1")
})

test("only a matching OAuth occurrence can settle a callback or cancel an exchange", async () => {
  const options = { timeoutMs: 5000, timeoutError: () => new Error("expired"), supersededError: () => new Error("superseded") }
  const callbacks = new ManagedOAuthCallbackOwner<{ state: string }, string>()
  const first = callbacks.begin({ state: "A" }, options)
  const next = callbacks.begin({ state: "B" }, options)
  await expect(first.promise).rejects.toThrow("superseded")
  callbacks.claim("B", first)?.reject(new Error("stale paste"))
  callbacks.claim("A")?.reject(new Error("stale error"))
  callbacks.claim(null)?.reject(new Error("cancel"))
  const claimed = callbacks.claim("B", next)!
  callbacks.claim("B")?.reject(new Error("duplicate"))
  claimed.signal.throwIfAborted()
  claimed.resolve("authorized")
  expect(await next.promise).toBe("authorized")
  next.complete()
  const cancelled = callbacks.begin({ state: "C" }, options)
  callbacks.claim("C")!.reject(new Error("cancelled by owner"))
  await expect(cancelled.promise).rejects.toThrow("cancelled by owner")
})

test("static shell approval distinguishes inspection, write-capable arguments and unsupported syntax", async () => {
  const scope = (command: string, shell = "bash") => canonicalShellScope({ command, shell, workingDirectory: process.cwd() })
  for (const command of ["git status --short", "git log --oneline -n 3", "ls -la"]) {
    expect(await scope(command)).toMatchObject({ parse_mode: "ast", safety_tier: "read_only_safe" })
  }
  for (const command of ["git diff --output=patch", "git log -o out", "git -c a=b status", "git branch new",
    "git ls-files --output=patch", "hostname changed", "date -s today", "./ls", "cat a > b", "cat < a", "unknown"]) {
    expect(await scope(command)).toMatchObject({ parse_mode: "ast", safety_tier: "standard" })
  }
  expect(await scope("Get-ChildItem -Path src | Select-Object -First 5", "pwsh")).toMatchObject({ safety_tier: "read_only_safe" })
  expect(await scope("Get-Content src -OutVariable v", "pwsh")).toMatchObject({ safety_tier: "standard" })
  expect(await scope("git status", "cmd.exe")).toMatchObject({ parse_mode: "raw" })
  expect(directoryChangeTargets({ executable: "Set-Location", arguments: ["-LiteralPath:src"] })).toEqual(["src"])
})

test("shared shell preparation honors a required kernel boundary before process admission", async () => {
  using deadline = createToolExecutionDeadline({
    signal: new AbortController().signal, timeoutMs: 30000, settlementMs: 10000,
  })
  const cwd = process.cwd()
  const backend = Sandbox.detectBackend()
  const policy = Sandbox.SandboxPolicySchema.parse({
    workspaceRoot: cwd, mode: "workspace-write", allowNetwork: true, requireKernelIsolation: true,
  })
  const pending = prepareSandboxLaunch({
    policy, shell: Shell.forPolicy(policy.mode).shell, command: "pwd", cwd, deadline,
    task: false, childEnv: {}, parsedWriteRedirectTargets: [],
  })
  if (backend.kernelFilesystemIsolation) {
    const launch = await pending
    try {
      expect(launch.sandboxWrapped).toMatchObject({ sandboxed: true, backend: backend.backend })
    } finally {
      await launch.network.closeSandboxNetwork()
    }
  } else {
    await expect(pending).rejects.toMatchObject({ code: "SANDBOX_UNAVAILABLE", mode: "workspace-write" })
  }
})

test("a DNS wait settles with the original caller cancellation", async () => {
  const abort = new AbortController()
  const reason = new Error("caller deadline")
  const pending = Sandbox.assertNetworkHostResolvedAllowed({
    mode: "workspace-write", workspaceRoot: process.cwd(), allowedDomains: ["example.test"],
  }, "https://example.test", {
    signal: abort.signal,
    lookup: () => new Promise(() => {}),
  })
  abort.abort(reason)
  await expect(pending).rejects.toBe(reason)
})

test("installation and discovery apply the same fatal UTF-8 boundary and admit only an owned leaf", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const doc = "---\nname: br-owned\ndescription: Example\n---\nBody"
    const bytes = Buffer.concat([Buffer.from(doc), Buffer.from([255])])
    const file = path.join(project.path, "SKILL.md")
    await fs.writeFile(file, bytes)
    await expect(SkillManager.importFile({ files: [{ path: "SKILL.md", contentBase64: bytes.toString("base64") }] }))
      .rejects.toThrow("invalid UTF-8")
    await expect(validateSkillDirectory(project.path)).rejects.toThrow("invalid UTF-8")
    await expect(parseExternalSkillFile(file)).rejects.toThrow("invalid UTF-8")
    const installed = await SkillManager.importFile({ content: doc })
    const root = path.dirname(path.dirname(installed.source))
    await expect(SkillManager.remove({ kind: "path", source: root })).rejects.toMatchObject({ name: "SkillOwnershipError" })
    await expect(SkillManager.remove({ kind: "path", source: path.join(root, "br-owned", "child") }))
      .rejects.toMatchObject({ name: "SkillOwnershipError" })
    expect(await SkillManager.remove({ kind: "path", source: installed.source })).toBe(true)
    const peer = path.join(project.path, "unmanaged")
    await fs.mkdir(peer)
    await fs.symlink(peer, path.join(root, "br-owned"), process.platform === "win32" ? "junction" : "dir")
    await expect(SkillManager.importFile({ content: doc })).rejects.toMatchObject({ name: "SkillOwnershipError" })
  } })
}, 180000)

test("a committed global projection failure carries the validated config receipt", async () => {
  await resetMemoryDatabase()
  Config.TestHooks.beforeGlobalRuntimeSettlement = async () => { throw new Error("projection unavailable") }
  try {
    await expect(updateGlobalConfigPatch({ username: "wave-103" })).rejects.toMatchObject({
      name: "GlobalConfigCommittedReconcileError", committed: true, config: { username: "wave-103" },
    })
    expect((await Config.getGlobal()).username).toBe("wave-103")
  } finally {
    Config.TestHooks.beforeGlobalRuntimeSettlement = undefined
  }
}, 90000)

test("effective receipts retain a late price once and preserve background ownership", async () => {
  await resetMemoryDatabase()
  const model = { providerID: "p", modelID: "m" }
  const usage = { ...model, tokens: { input: 4, output: 3, reasoning: 0, cache: { read: 0, write: 0 }, total: 7 } }
  const callID = crypto.randomUUID()
  const operationID = crypto.randomUUID()
  const now = Date.now()
  // Start at the physical provider dispatch boundary. Price reconciliation must
  // use the original reservation even if the owning operation has ended.
  Database.immediateTransaction((db) => {
    db.insert(RsiOperationTable).values({
      id: operationID, scope_key: "global", correlation_id: crypto.randomUUID(), idem: crypto.randomUUID(),
      kind: "evolve", request: {}, state: "running", phase: "running", due_ms: now, created_ms: now, updated_ms: now,
    }).run()
    db.insert(RsiBudgetReservationTable).values({
      call_id: callID, op_id: operationID, step_key: "step", attempt: 1,
      day: new Date(now).toISOString().slice(0, 10), cap_micro: 80000, quote: model, state: "sent",
      created_ms: now, updated_ms: now,
    }).run()
  })
  const first = UsageLedger.record({ ...usage, sessionID: "owned", purpose: "session", costUSD: 0, billing: undefined, callID })
  expect(Database.use((db) => RsiBudgetLedger.receipt(db, callID))).toEqual({ call_id: callID, usage_id: first, micro: null })
  const priced = UsageLedger.record({ ...usage, costUSD: 0.03, billing: { status: "priced" }, callID })
  expect(Database.use((db) => RsiBudgetLedger.receipt(db, callID))).toEqual({ call_id: callID, usage_id: priced, micro: 30000 })
  const receipts = Database.use((db) => UsageStats.effectiveReceipts(db, ["owned"]))
  expect(receipts.map((row) => [row.id, row.total_tokens, row.cost_usd])).toEqual([[priced, 7, 0.03]])
  for (const purpose of ["rsi", "project_memory"] as const) {
    const id = UsageLedger.record({ ...usage, purpose, costUSD: 0, billing: undefined })
    const receipt = Database.use((db) => db.select().from(ProviderUsageEventTable).where(eq(ProviderUsageEventTable.id, id)).get())
    expect(receipt).toMatchObject({ purpose, session_id: null, agent_id: null })
  }
  await resetMemoryDatabase()
}, 90000)

test("porcelain rename pairs, proxy credentials and Office runtime errors preserve their public contracts", async () => {
  const status = await parsePorcelainV2("# branch.head main\0" + "2 R. N... 100644 100644 100644 a b R100 new file\0old file\0? other\0", async (paths) => {
    expect([...paths]).toEqual(["new file"])
    return new Map()
  })
  expect(status.entries.map((entry) => entry.path)).toEqual(["new file", "other"])
  expect(status).toMatchObject({ branch: "main", staged: 1, untracked: 1 })
  expect(BrowserRuntime.resolveBrowserProxyConfig({ env: { HTTPS_PROXY: "http://u:p@example.test:80", NO_PROXY: "local" } }))
    .toEqual({ server: "http://example.test", username: "u", password: "p", bypass: "local" })
  expect(() => parseWorkArtifactRuntimeJson(Buffer.from('{"success":false}'), "Office")).toThrow(WorkArtifactRuntimeError)
})
