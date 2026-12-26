import { browserHost, fixtureRequest } from "./fixtures/host"
import type { AutomationRunView } from "../src/services/automations"
import { afterEach, expect, test } from "bun:test"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { configure, captureApiAuthority } from "../src/services/api-state"
import { stopChatRequest } from "../src/services/chat"
import { messageStore, setChatRequest } from "../src/store/messages"
import { loadLocale } from "../src/utils/i18n"
import { InboxReceiptError, resumeSessionInbox } from "../src/services/session-inbox"
import {
  applySessionInboxView,
  clearSessionInboxState,
  sessionInboxView,
  type SessionInboxEntry,
  type SessionInboxView,
} from "../src/store/session-inbox"
import {
  createManualRunReceipts,
  reconcilePendingAutomationRun,
  runAutomationNow,
} from "../src/services/automations"

afterEach(() => {
  setChatRequest(null)
  clearSessionInboxState()
  __setHostTransportForTest(undefined)
  configure({ serverUrl: "http://127.0.0.1:7878" })
})

function inboxEntry(sessionID: string, id: string): SessionInboxEntry {
  return {
    sessionID,
    id,
    lane: "next_turn",
    sourceKind: "user",
    author: "user",
    agent: "chat",
    parts: [{ type: "text", text: id }],
    textPreview: id,
    editable: true,
    attachmentCount: 0,
    timeCreated: 1,
    timeUpdated: 1,
  }
}

function inboxView(sessionID: string, revision: number, nextTurn: SessionInboxEntry[], parked = false): SessionInboxView {
  return {
    sessionID,
    revision,
    nextTurn,
    nextStep: [],
    parked,
    capabilities: {
      enqueue: true,
      edit: true,
      remove: true,
      reorder: true,
      steer: true,
      resume: parked,
      clear: true,
    },
  }
}

test("L-01 frontend: stopChatRequest awaits remote confirmation before aborting the local stream", async () => {
  await loadLocale("en-US")
  const controller = new AbortController()
  let resolveRemote!: (ok: boolean) => void
  const remotePromise = new Promise<boolean>((resolve) => {
    resolveRemote = resolve
  })
  __setHostTransportForTest(browserHost({
    request: fixtureRequest(async () => {
      const body = await remotePromise
      return { ok: true, status: 200, body, headers: {} }
    }),
  }))

  setChatRequest({
    authority: captureApiAuthority(),
    controller,
    requestID: "req_r4_stop",
    target: { kind: "session", sessionID: "ses_r4", directory: "/repo" },
    messageID: "msg_r4_stop",
  })

  const stopping = stopChatRequest()
  await Bun.sleep(0)
  // Local stream and active chatRequest remain intact until server acknowledges stop
  expect(controller.signal.aborted).toBe(false)
  expect(messageStore.chatRequest?.requestID).toBe("req_r4_stop")

  resolveRemote(true)
  expect(await stopping).toBe(true)
  expect(controller.signal.aborted).toBe(true)
  expect(messageStore.chatRequest).toBeNull()
})

test("L-02: resumeSessionInbox accepts a valid receipt superseded by concurrent SSE while still rejecting stale pre-request receipts", async () => {
  const sessionID = "ses_l02_resume"
  const item = inboxEntry(sessionID, "item_q1")
  applySessionInboxView(inboxView(sessionID, 13, [item], true))

  __setHostTransportForTest(browserHost({
    request: fixtureRequest(async () => {
      // Simulate SSE advancing local revision to 16 before HTTP response returns revision 13
      applySessionInboxView(inboxView(sessionID, 16, [], false))
      return {
        ok: true,
        status: 200,
        headers: {},
        body: {
          accepted: true,
          resumed: true,
          view: inboxView(sessionID, 13, [item], false),
        },
      }
    }),
  }))

  const resumed = await resumeSessionInbox({ sessionID, directory: "/repo" })
  expect(resumed.resumed).toBe(true)
  expect(resumed.view.revision).toBe(16)
  expect(sessionInboxView(sessionID)?.revision).toBe(16)

  // Genuinely stale receipt older than pre-request baseline (16) still throws InboxReceiptError
  __setHostTransportForTest(browserHost({
    request: fixtureRequest(async () => {
      return {
        ok: true,
        status: 200,
        headers: {},
        body: {
          accepted: true,
          resumed: true,
          view: inboxView(sessionID, 12, [item], false),
        },
      }
    }),
  }))
  await expect(resumeSessionInbox({ sessionID, directory: "/repo" })).rejects.toBeInstanceOf(InboxReceiptError)
})

test("L-07: reconcilePendingAutomationRun clears a settled manual run receipt after local wait abort", async () => {
  const map = new Map<string, string>()
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
  const receipts = createManualRunReceipts(storage, () => ({
    server: ["test", "db"],
    principal: "user",
    origin: "http://127.0.0.1:7878",
    path: "/",
  }))

  const run: AutomationRunView = {
    id: "run_l07", automationId: "atm_l07", fireId: "fire_l07",
    origin: "manual_api", targetScope: "global", targetProjectId: null, session: null,
    outcome: "succeeded", startedAt: 1, completedAt: 2, error: null, closureEventID: null, disposition: null,
  }
  let releaseServer!: () => void
  const serverGate = new Promise<void>((resolve) => {
    releaseServer = resolve
  })
  __setHostTransportForTest(browserHost({
    request: fixtureRequest(async () => {
      await serverGate
      return {
        ok: true,
        status: 200,
        headers: {},
        body: [run],
      }
    }),
  }))

  const controller = new AbortController()
  const running = runAutomationNow("atm_l07", controller.signal, receipts)
  controller.abort()
  await expect(running).rejects.toMatchObject({ name: "AbortError" })

  // Server completes after user left the tab
  releaseServer()
  await Bun.sleep(0)
  expect(receipts.pending("atm_l07")).toBe(true)

  // Returning to Scheduled Automations reconciles the exact requestID and retires the warning
  const reconciled = reconcilePendingAutomationRun("atm_l07", receipts)
  expect(reconciled).toEqual([run])
  expect(receipts.pending("atm_l07")).toBe(false)
})

test("L-10: light terminal yellow (#9a4306) meets WCAG AA 4.5:1 contrast on light inset surface (#f1f1f3)", () => {
  const linearize = (channel: number) => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  const luminance = (hex: string) => {
    const r = Number.parseInt(hex.slice(1, 3), 16)
    const g = Number.parseInt(hex.slice(3, 5), 16)
    const b = Number.parseInt(hex.slice(5, 7), 16)
    return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
  }
  const ratio = (fg: string, bg: string) => {
    const l1 = Math.max(luminance(fg), luminance(bg))
    const l2 = Math.min(luminance(fg), luminance(bg))
    return (l1 + 0.05) / (l2 + 0.05)
  }
  expect(ratio("#9a4306", "#f1f1f3")).toBeGreaterThanOrEqual(4.5)
})
