import { afterEach, expect, test } from "bun:test"
import { decodeNativeResult } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api"
import { appStore, setAppStore } from "../src/store/app"
import {
  activateDiscoveredProvider,
  currentActivationReceipts,
  currentDiscoveryReport,
  discoveryAuthMethodLabel,
  dismissDiscoveryFingerprints,
  isDiscoveryProviderBusy,
  scanLocalProviders,
  type ProviderDiscoveryItem,
} from "../src/services/provider-discovery"
import { GOOGLE_AI_PLAN } from "../src/services/llm"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { setLocale, setLocaleData } from "../src/utils/i18n"
import { discoverySignal, updateDismissal } from "../src/services/discovery-state"
import { latestGlobalMemory, rolloutScope } from "../src/services/project-memory"
import { collectProjectLoadIssues } from "../src/services/project-load-issues"
import { checkDesktopUpdate, desktopUpdateCheck } from "../src/services/desktop-update"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportRequest } from "../src/services/host-transport"
import { settingsStore, setSettingsStore } from "../src/store/settings"
import { loadFileDirectory } from "../src/services/file-workbench"
import { fetchRsiLogs } from "../src/services/rsi-genome"
import { installSkillMarket } from "../src/services/extensions"

const directory = settingsStore.directory

afterEach(() => {
  __setHostTransportForTest(undefined)
  setSettingsStore("directory", directory)
})

test("file listings and audit reads propagate cancellation to the transport", async () => {
  const cancelled: string[] = []
  const controller = new AbortController()
  const started = Promise.withResolvers<void>()
  let reads = 0
  __setHostTransportForTest({
    kind: "tauri",
    async request(request: TransportRequest) {
      await new Promise<void>(resolve => {
        request.signal!.addEventListener("abort", () => {
          cancelled.push(request.path)
          resolve()
        }, { once: true })
        if (++reads === 2) started.resolve()
      })
      throw new DOMException("Cancelled", "AbortError")
    },
  } as unknown as HostTransport)
  const authority = captureApiAuthority()
  const pending = Promise.allSettled([
    loadFileDirectory("docs", { directory: "/project", authority }, controller.signal),
    fetchRsiLogs({ scope: "global", authority, beforeSeq: 12, signal: controller.signal }),
  ])
  await started.promise
  controller.abort()
  await pending
  expect(cancelled.sort()).toEqual(["file", "global/rsi/logs"])
})

test("market writes use the approved version, policy and connection", async () => {
  const authority = captureApiAuthority()
  const requests: TransportRequest[] = []
  __setHostTransportForTest({
    kind: "tauri",
    async request(request: TransportRequest) {
      requests.push(request)
      return { status: 200, ok: true, headers: {}, body: { name: "example" } }
    },
  } as unknown as HostTransport)
  await installSkillMarket("example", "confirmed-version", "deny", authority)
  expect(requests[0]).toMatchObject({
    path: "global/skill/market/install", authority, method: "POST",
    body: { kind: "json", value: { id: "example", expected_hash: "confirmed-version", policy: "deny" } },
  })
})

test("discovery state follows both directory and authority", () => {
  const [read, write] = discoverySignal("idle")
  setSettingsStore("directory", "/a")
  write("receipt A")
  setSettingsStore("directory", "/b")
  expect(read()).toBe("idle")
  write("receipt B")
  expect(read()).toBe("receipt B")
  renewApiAuthority()
  expect(read()).toBe("idle")
})

test("activation awaits one scan and a rejected dismissal retains the receipt and ready item", async () => {
  const original = { connected: appStore.connected, providerAuth: appStore.providerAuth, providerCatalog: appStore.providerCatalog }
  setSettingsStore("directory", "/project")
  setAppStore({ connected: true, providerAuth: {}, providerCatalog: {} })
  const item: ProviderDiscoveryItem = {
    id: "test", providerName: "Example", providerID: "example", status: "activatable",
    sourceKind: "local_runtime", sourceName: "Local", fingerprint: "fp", dismissed: false,
    action: { kind: "activate", targetID: "local", credentialKind: "local" },
  }
  const ready = { ...item, status: "ready", action: { kind: "use_model", defaultModelID: "m" } }
  const requests: string[] = []
  __setHostTransportForTest({
    kind: "tauri",
    async request(request: TransportRequest) {
      requests.push(request.path)
      if (request.path === "provider/discovery/dismiss") {
        return { status: 503, ok: false, headers: {}, body: { error: "offline" } }
      }
      const body = request.path === "provider/discovery/activate"
        ? { ok: true, connected: true, providerID: "example", providerName: "Example", defaultModelID: "m", modelCount: 1 }
        : request.path === "provider/discovery" ? { items: [ready] } : {}
      return { status: 200, ok: true, headers: {}, body }
    },
  } as unknown as HostTransport)
  try {
    const activation = activateDiscoveredProvider(item)
    expect(isDiscoveryProviderBusy("example")).toBe(true)
    await activation
    expect(requests.filter(path => path === "provider/discovery")).toEqual(["provider/discovery"])
    await dismissDiscoveryFingerprints(["fp"], { clearReceiptProviders: ["example"] })
    expect(currentActivationReceipts().get("example")).toMatchObject({ defaultModelID: "m", readyFingerprint: "fp" })
    expect(currentDiscoveryReport()?.items).toEqual([ready])
    setSettingsStore("directory", "/other")
    expect([...currentActivationReceipts()]).toEqual([])
  } finally {
    setAppStore(original)
    renewApiAuthority()
  }
})

test("dismiss and restore failures roll back their own items while a newer scan wins", async () => {
  for (const restore of [false, true]) {
    const owner = { authorityRevision: 1, directory: "/a" }
    const item = { fingerprint: "candidate", dismissed: restore }
    let snapshot = { ...owner, report: { items: [item] } }
    const mutate = (submit: () => Promise<void>) => updateDismissal({
      ...owner, restore, fingerprints: [item.fingerprint],
      owns: () => true, read: () => snapshot, publish: next => { snapshot = next }, submit,
    })
    await expect(mutate(async () => {
      expect(snapshot.report.items[0]?.dismissed).toBe(!restore)
      throw new Error("server refused")
    })).rejects.toThrow("server refused")
    expect(snapshot.report.items).toEqual([item])
    const replacement = { ...item, dismissed: !restore }
    await expect(mutate(async () => {
      snapshot = { ...owner, report: { items: [replacement] } }
      throw new Error("late failure")
    })).rejects.toThrow("late failure")
    expect(snapshot.report.items[0]).toBe(replacement)
  }
})

test("personal notes and text converge at the highest document revision", () => {
  const newer = { revision: 8, content: "edited", notes: ["added"] }
  const older = { revision: 7, content: "edited", notes: [] }
  expect(latestGlobalMemory(newer, older)).toEqual(newer)
  expect(latestGlobalMemory(older, newer)).toEqual(newer)
  const owner = captureApiAuthority()
  expect(rolloutScope(owner, "/a", "query")).toEqual({ authorityRevision: owner.revision, directory: "/a", query: "query" })
})

test("project load failures and accepted partial issues have one diagnostic shape", () => {
  expect(collectProjectLoadIssues({
    meta: { status: "rejected", reason: new Error("offline\n    at read (file:///app.js:1:1)") },
    config: { status: "fulfilled", value: [{ resource: "channel", message: "unavailable" }] },
    extensions: { status: "fulfilled", value: { issues: [{ resource: "mcp", message: "failed" }] } },
  })).toEqual([
    { resource: "meta", message: "offline" },
    { resource: "config", message: "channel: unavailable" },
    { resource: "extensions", message: "mcp: failed" },
  ])
})

test("a failed desktop update retry publishes a dated failure", async () => {
  const checks = [{ currentVersion: "1.2.3", available: false }, { available: true }]
  __setHostTransportForTest({
    capabilities: { nativeCommands: { "desktopUpdate.check": true } },
    native: async () => decodeNativeResult("desktopUpdate.check", checks.shift()),
  } as unknown as HostTransport)
  await checkDesktopUpdate()
  expect(desktopUpdateCheck()).toMatchObject({ status: "latest", checkedAt: expect.any(Number) })
  await checkDesktopUpdate()
  expect(desktopUpdateCheck()).toMatchObject({ status: "failed", checkedAt: expect.any(Number) })
})

test("discoveryAuthMethodLabel localizes structured auth method types across en-US and zh-CN", async () => {
  setLocaleData("en-US", enUS as Record<string, unknown>)
  setLocaleData("zh-CN", zhCN as Record<string, unknown>)
  try {
    await setLocale("zh-CN")
    expect(discoveryAuthMethodLabel({
      providerID: "anthropic",
      action: { kind: "provider_auth", methodType: "api", methodLabel: "API key" },
    })).toBe(zhCN["discovery.auth_method.api"])
    expect(discoveryAuthMethodLabel({
      providerID: "github-copilot",
      action: { kind: "provider_auth", methodType: "oauth", methodLabel: "Login with GitHub Copilot" },
    })).toBe(zhCN["discovery.auth_method.oauth"])
    expect(discoveryAuthMethodLabel({
      providerID: "azure",
      action: { kind: "provider_auth", methodType: "external", methodLabel: "Microsoft Entra ID (Azure CLI)" },
    })).toBe(zhCN["discovery.auth_method.external"])
    expect(discoveryAuthMethodLabel({
      providerID: GOOGLE_AI_PLAN,
      action: { kind: "provider_auth", methodType: "oauth", methodLabel: "Sign in with Google (AI Ultra)" },
    })).toBe(zhCN["provider.google_ai_plan.hint"])
    expect(discoveryAuthMethodLabel({
      providerID: "openai",
      action: { kind: "use_model", defaultModelID: "gpt-6.1-sol", defaultModelName: "GPT-6.1 Sol", modelCount: 1, sampleModels: [] },
    })).toBe("")

    await setLocale("en-US")
    expect(discoveryAuthMethodLabel({
      providerID: "anthropic",
      action: { kind: "provider_auth", methodType: "api", methodLabel: "API key" },
    })).toBe(enUS["discovery.auth_method.api"])
    expect(discoveryAuthMethodLabel({
      providerID: "github-copilot",
      action: { kind: "provider_auth", methodType: "oauth", methodLabel: "Login with GitHub Copilot" },
    })).toBe(enUS["discovery.auth_method.oauth"])
  } finally {
    await setLocale("en-US")
  }
})

test("scanLocalProviders aborts superseded in-flight scans and publishes the latest report", async () => {
  const prevConnected = appStore.connected
  setAppStore("connected", true)
  setSettingsStore("directory", "D:/workspace/discovery-abort")
  const signals: Array<AbortSignal | undefined> = []
  let releaseFirst!: () => void
  const firstPending = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  let callCount = 0

  __setHostTransportForTest({
    kind: "browser",
    capabilities: { nativeCommands: {} },
    async request(req: TransportRequest) {
      signals.push(req.signal)
      const index = ++callCount
      if (index === 1) {
        await firstPending
        return {
          status: 200,
          ok: true,
          headers: {},
          body: { scannedAt: 100, scope: "project", items: [], issues: [] },
        }
      }
      return {
        status: 200,
        ok: true,
        headers: {},
        body: { scannedAt: 200, scope: "project", items: [], issues: [] },
      }
    },
    openStream() {
      return { close() {} }
    },
    async native() {
      throw new Error("native not used")
    },
  } as unknown as HostTransport)

  try {
    const authority = captureApiAuthority()
    const first = scanLocalProviders({ directory: "D:/workspace/discovery-abort", authority })
    const second = scanLocalProviders({ directory: "D:/workspace/discovery-abort", refresh: true, authority })

    expect(signals).toHaveLength(2)
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)

    releaseFirst()
    const [firstReport, secondReport] = await Promise.all([first, second])
    expect(firstReport).toBeNull()
    expect(secondReport?.scannedAt).toBe(200)
    expect(currentDiscoveryReport()?.scannedAt).toBe(200)
  } finally {
    setAppStore("connected", prevConnected)
  }
})
