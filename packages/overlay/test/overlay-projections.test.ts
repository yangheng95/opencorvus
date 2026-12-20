import { afterEach, expect, test } from "bun:test"
import { decodeNativeResult } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api"
import { appStore, setAppStore } from "../src/store/app"
import {
  activateDiscoveredProvider,
  currentActivationReceipts,
  currentDiscoveryReport,
  dismissDiscoveryFingerprints,
  isDiscoveryProviderBusy,
  type ProviderDiscoveryItem,
} from "../src/services/provider-discovery"
import { discoverySignal, updateDismissal } from "../src/services/discovery-state"
import { latestGlobalMemory, rolloutScope } from "../src/services/project-memory"
import { collectProjectLoadIssues } from "../src/services/project-load-issues"
import { checkDesktopUpdate, desktopUpdateCheck, desktopUpdateError } from "../src/services/desktop-update"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportRequest } from "../src/services/host-transport"
import { settingsStore, setSettingsStore } from "../src/store/settings"
import { setLocale } from "../src/utils/i18n"
import { loadFileDirectory } from "../src/services/file-workbench"
import { fetchRsiLogs } from "../src/services/rsi-genome"
import { installSkillMarket } from "../src/services/extensions"
import { displayToolDetail } from "../src/utils/tool"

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

test("a failed desktop update retry publishes a dated failure in the active language", async () => {
  await setLocale("en-US")
  const checks = [{ currentVersion: "1.2.3", available: false }, { available: true }]
  __setHostTransportForTest({
    capabilities: { nativeCommands: { "desktopUpdate.check": true } },
    native: async () => decodeNativeResult("desktopUpdate.check", checks.shift()),
  } as unknown as HostTransport)
  await checkDesktopUpdate()
  expect(desktopUpdateCheck()).toMatchObject({ status: "latest", checkedAt: expect.any(Number) })
  await checkDesktopUpdate()
  expect(desktopUpdateCheck()).toMatchObject({ status: "failed", checkedAt: expect.any(Number) })
  expect(desktopUpdateError()).toBe("The update service returned an invalid or missing field (currentVersion).")
  await setLocale("zh-CN")
  expect(desktopUpdateError()).toBe("更新服务返回的字段无效或缺失（currentVersion）。")
})

test("merge_back localizes all four receipts while preserving Git evidence", async () => {
  const head = "0123456789abcdef0123456789abcdef01234567"
  const summaries = () => [
    { status: "merged", primary_branch: "main", primary_head: head },
    { status: "conflict", primary_branch: "main", primary_tip: head, conflict_paths: ["a", "b"], hint: "inspect" },
    { status: "blocked", branch: "feature", dirty_paths: ["a"], reason: "dirty tree", worktree_dir: "/work" },
    { status: "infra_error", branch: "feature", reason: "git failed", stderr: "stderr" },
  ].map(output => displayToolDetail("merge_back", {}, { status: "completed", output: JSON.stringify(output) }))
  await setLocale("en-US")
  expect(summaries()).toEqual([
    `Merged into main@${head}`, `Merge conflict on main@${head} · 2 files`,
    "Merge blocked for feature · 1 file · dirty tree", "Infrastructure error while merging feature · git failed · stderr",
  ])
  await setLocale("zh-CN")
  expect(summaries()).toEqual([
    `已合并至 main@${head}`, `合并到 main@${head} 时发生冲突 · 2 个文件`,
    "分支 feature 合并受阻 · 1 个文件 · dirty tree", "合并 feature 时发生基础设施错误 · git failed · stderr",
  ])
})
