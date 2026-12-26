import { afterEach, expect, test } from "bun:test"
import { captureApiAuthority } from "../src/services/api"
import {
  HOST_CAPABILITIES,
  type HostTransport,
  type TransportRequest,
  type TransportResponse,
} from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { lookupTerminalSession, terminalReceipt } from "../src/services/pty"
import { acknowledgeProjectMemoryNotice, refreshProjectMemory } from "../src/services/project-memory"
import { appStore, setAppStore, type ProjectMemoryDocument } from "../src/store/app"
import { settingsStore, setSettingsStore } from "../src/store/settings"
import { formatNumber, formatPercent, setLocale } from "../src/utils/i18n"
import { formatCostUSD, formatDetailedCostUSD, formatTokenCount } from "../src/utils/format-usage"
import { formatCompactTokens } from "../src/utils/floating-status-telemetry"
import { createWelcomeSuggestionsController, refreshWelcomeSuggestions } from "../src/services/welcome-suggestions"
import { performSseReconnect } from "../src/services/sse"
import {
  __setConversationRecoveryDiagnosticsSinkForTest,
  __resetConversationRecoveryDiagnosticsSinkForTest,
} from "../src/services/refresh-diagnostics"

const directory = settingsStore.directory
afterEach(() => {
  __setHostTransportForTest(undefined)
  __resetConversationRecoveryDiagnosticsSinkForTest()
  setSettingsStore("directory", directory)
  setAppStore("projectMemory", null)
})

function install(respond: (request: TransportRequest) => unknown) {
  __setHostTransportForTest({
    kind: "browser",
    capabilities: HOST_CAPABILITIES.browser,
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      return { status: 200, ok: true, headers: {}, body: (await respond(request)) as T }
    },
    openStream() {
      throw new Error("HTTP only")
    },
    async native() {
      throw new Error("HTTP only")
    },
  } satisfies HostTransport)
}

test("a failed session read can retry the same shell and distinguish absence from exit", async () => {
  const error = new Error("disconnected")
  const session = {
    id: "shell", status: "running" as const, title: "Shell", command: "sh", args: [], cwd: "/project", pid: 1234,
  }
  const lookup = () => lookupTerminalSession("/project", session.id, captureApiAuthority())
  install(() => {
    throw error
  })
  expect(await lookup()).toMatchObject({ kind: "read_failed" })
  install(() => [session])
  expect(await lookup()).toEqual({ kind: "found", session })
  install(() => [{ ...session, status: "exited" }])
  expect(await lookup()).toMatchObject({ kind: "exited", session: { id: "shell" } })
  install(() => [])
  expect(await lookup()).toEqual({ kind: "confirmed_missing" })
})

test.each(["rename", "resize", "copy", "paste", "terminate"] as const)(
  "terminal %s reports the accepted value or exact cause",
  async (operation) => {
    const error = new Error(operation)
    expect(await terminalReceipt(operation, async () => "saved")).toEqual({
      status: "accepted",
      operation,
      value: "saved",
    })
    expect(
      await terminalReceipt(operation, async () => {
        throw error
      }),
    ).toEqual({ status: "failed", operation, error })
  },
)

test("same-revision memory reads retain the acknowledged notice across reverse completion", async () => {
  setSettingsStore("directory", "/project")
  const doc = (acknowledged: boolean): ProjectMemoryDocument => ({
    revision: 3, scope: "project", status: "idle", filename: "MEMORY.MD", content: "", tokenCount: 0,
    pendingCount: 0, droppedPendingCount: 0, rolloutCount: 0, timeCreated: 1, timeUpdated: 2, hasWorkspaceMemory: false,
    notice: { generation: "same", acknowledged, message: "Memory updated", status: "idle" },
  })
  const old = Promise.withResolvers<unknown>()
  let reads = 0
  install((request) => (request.method === "POST" ? true : ++reads === 1 ? old.promise : doc(reads >= 3)))
  const earlier = refreshProjectMemory()
  await refreshProjectMemory()
  await acknowledgeProjectMemoryNotice("same")
  old.resolve(doc(false))
  expect(await earlier).toEqual(doc(true))
  expect(appStore.projectMemory?.document).toEqual(doc(true))
})

test("a retired recovery owner settles with an aborted receipt after beforeRestart", async () => {
  let task = "a"
  const events: string[] = []
  __setConversationRecoveryDiagnosticsSinkForTest((_prefix, record) => events.push(record.event))
  await performSseReconnect({
    taskID: "a",
    directory: "/project",
    after: 5,
    retryDelayMs: 1,
    resumeAfter: () => 5,
    currentTaskID: () => task,
    beforeRestart: async () => {
      task = "b"
      throw new Error("retired")
    },
    restart: () => events.push("restart"),
    scheduleRetry: () => events.push("retry"),
  })
  expect(events).toEqual(["conversation-recovery.started", "conversation-recovery.aborted"])
})

test.each(["en-US", "zh-CN"])("uses %s for counts, percentages and precise dollar values", async (locale) => {
  await setLocale(locale)
  expect(formatNumber(12345)).toBe("12,345")
  expect(formatPercent(12.5)).toBe("12.5%")
  const symbol = locale === "zh-CN" ? "US$" : "$"
  expect(formatCostUSD(1234.56)).toBe(symbol + "1,234.56")
  expect(formatDetailedCostUSD(0.00000456)).toBe(symbol + "0.00000456")
})

test("successful reconnect transfers the stream generation and settles the originating recovery", async () => {
  let generation = 1
  const events: string[] = []
  __setConversationRecoveryDiagnosticsSinkForTest((_prefix, record) => events.push(record.event))
  await performSseReconnect({
    taskID: "a",
    directory: "/project",
    after: 3,
    retryDelayMs: 1,
    resumeAfter: () => 3,
    currentTaskID: () => "a",
    isCurrent: () => generation === 1,
    restart: () => {
      generation++
    },
    scheduleRetry: () => events.push("retry"),
  })
  expect(events).toEqual(["conversation-recovery.started", "conversation-recovery.succeeded"])
})

test("accepted, deferred and refreshing suggestions belong to a single selection and locale", async () => {
  const authority = captureApiAuthority()
  let owner = {
    authority,
    selectionEpoch: 1,
    directory: "/a",
    locale: "en-US",
    launchMode: "work" as const,
    active: true,
  }
  const controller = createWelcomeSuggestionsController(
    () => owner,
    () => false,
  )
  const saved = {
    locale: "en-US" as const, items: [], stale: true, hasPersonalizationSignal: true,
    scope: "project" as const, source: "personalized" as const, updatedAt: 1,
  }
  const refreshed = { ...saved, stale: false, updatedAt: 2 }
  install((request) => (request.method === "GET" ? saved : refreshed))
  await controller.load()
  expect(controller.suggestions()).toEqual({ owner, accepted: saved, deferred: refreshed, loading: false })
  const late = Promise.withResolvers<unknown>()
  install(() => late.promise)
  const pending = controller.load(true)
  expect(controller.suggestions()?.loading).toBe(true)
  controller.retire()
  owner = { ...owner, selectionEpoch: 2, directory: "/b", locale: "zh-CN" }
  const successor = { ...saved, stale: false, locale: "zh-CN" as const }
  install(() => successor)
  await controller.load()
  late.resolve(refreshed)
  await pending
  controller.flushDeferredSuggestions()
  expect(controller.suggestions()).toEqual({ owner, accepted: successor, loading: false })
})

test("refreshWelcomeSuggestions uses server-settled settlement instead of the 15s default transport timeout", async () => {
  const captured: TransportRequest[] = []
  const payload = {
    scope: "project" as const,
    locale: "en-US" as const,
    source: "personalized" as const,
    stale: false,
    hasPersonalizationSignal: true,
    updatedAt: 123,
    items: [],
  }
  install((request) => {
    captured.push(request)
    return payload
  })
  const result = await refreshWelcomeSuggestions({
    directory: "/workspace",
    locale: "en-US",
    launchMode: "work",
    force: true,
  })
  expect(result).toEqual(payload)
  expect(captured).toHaveLength(1)
  expect(captured[0]).toMatchObject({
    method: "POST",
    path: "global/welcome-suggestions/refresh",
    timeoutMilliseconds: null,
  })
})

test("formatTokenCount and formatCompactTokens round fractional token averages and keep locale grouping below compact thresholds", () => {
  expect(formatTokenCount(9303.125, "en-US")).toBe("9.3K")
  expect(formatTokenCount(9303.125, "zh-CN")).toBe("9,303")
  expect(formatTokenCount(74425, "en-US")).toBe("74.4K")
  expect(formatTokenCount(74425, "zh-CN")).toBe("7.4万")
  expect(formatTokenCount(42.6, "en-US")).toBe("43")
  expect(formatTokenCount(42.6, "zh-CN")).toBe("43")
  expect(formatCompactTokens(9303.125, "zh-CN")).toBe("9,303")
  expect(formatCompactTokens(74425, "zh-CN")).toBe("7.4万")
})
