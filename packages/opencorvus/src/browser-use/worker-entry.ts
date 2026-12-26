import { parseBrowserNetworkPolicy } from "./worker-entry.model"
import { type BrowserWorkerRequest, normalizeBrowserError, type BrowserWorkerCancel } from "./protocol"
import { writeMessage, logStderr } from "./worker-entry.wire"
import { calls, sessionsById, isolatedBrowsers } from "./worker-entry.registry"
import { handleSession } from "./worker-entry.session"
import { handleObserve } from "./worker-entry.observe"
import { handleAct, handleEval } from "./worker-entry.action"
import { handleOperator } from "./worker-entry.operator"
import { requireSession, syncSelection, requireTab, closeSession, closeOwner } from "./worker-entry.tabs"
import { startScreencast, stopScreencast } from "./worker-entry.cast"
import readline from "node:readline"

function castOccurrence(req: BrowserWorkerRequest) {
  const occurrence = req.params?.occurrence
  if (typeof occurrence !== "string" || !occurrence) throw new Error("Screencast request requires an occurrence ID")
  return occurrence
}

let shuttingDown = false
let shutdownPromise: Promise<void> | null = null

async function handleRequest(req: BrowserWorkerRequest): Promise<void> {
  if (shuttingDown && req.method !== "shutdown") {
    writeMessage({
      type: "response",
      id: req.id,
      ok: false,
      error: { code: "BROWSER_WORKER_ERROR", message: "Browser runtime worker is shutting down." },
    })
    return
  }

  try {
    // Apply the whole generation before dispatch, including an empty set
    // of grants. Installed handlers dereference this session on each event.
    if (req.params && typeof req.params.session_id === "string" && req.params._networkPolicy !== undefined) {
      const { _networkPolicy, _networkGeneration, ...params } = req.params
      const session = requireSession(req.ownerKey, String(params.session_id), params.action === "close")
      const policy = parseBrowserNetworkPolicy(_networkPolicy, _networkGeneration)
      if (policy.generation <= session.networkPolicy.generation) throw new Error("Stale browser network policy generation")
      session.networkPolicy = policy
      req = { ...req, params }
    }
    let result: Record<string, unknown>
    switch (req.method) {
      case "ping":
        result = { ok: true, pid: process.pid }
        break
      case "session":
        result = await calls.run(req, (signal) => handleSession(req.ownerKey, req.params ?? {}, signal))
        break
      case "observe":
        result = await calls.run(req, (signal) => handleObserve(req.ownerKey, req.params ?? {}, signal))
        break
      case "act":
        result = await calls.run(req, (signal) => handleAct(req.ownerKey, req.params ?? {}, signal))
        break
      case "eval":
        result = await calls.run(req, (signal) => handleEval(req.ownerKey, req.params ?? {}, signal))
        break
      case "operator_input":
      case "set_viewport":
      case "capture_screenshot":
      case "devtools_snapshot":
      case "devtools_clear":
      case "operator_eval":
      case "inspect_element":
        result = await calls.run(req, (signal) => handleOperator(req, signal))
        break
      case "sync_selection": {
        const sessionId = String(req.params?.session_id ?? "")
        const session = requireSession(req.ownerKey, sessionId)
        result = await calls.run(req, (signal) => syncSelection(session, req.params?.returning === true, signal))
        break
      }
      case "start_screencast": {
        const sessionId = String(req.params?.session_id ?? "")
        const session = requireSession(req.ownerKey, sessionId)
        result = await calls.run(req, async (signal) => {
          await session.tabs.settled(signal)
          const tab = requireTab(session)
          const occurrence = castOccurrence(req)
          await startScreencast(session, tab, occurrence, signal)
          if (signal.aborted) {
            await stopScreencast(session, occurrence)
            signal.throwIfAborted()
          }
          return { streaming: true, session_id: session.sessionId, tab_id: tab.tabId }
        })
        break
      }
      case "stop_screencast": {
        const sessionId = String(req.params?.session_id ?? "")
        const session = sessionsById.get(sessionId)
        if (session && session.ownerKey === req.ownerKey) {
          await stopScreencast(session, castOccurrence(req))
        }
        result = { streaming: false }
        break
      }
      case "dispose_owner": {
        result = await closeOwner(req.ownerKey)
        break
      }
      case "shutdown": {
        result = { shutting_down: true }
        writeMessage({ type: "response", id: req.id, ok: true, result })
        await shutdownAll("rpc_shutdown")
        return
      }
    }
    writeMessage({ type: "response", id: req.id, ok: true, result })
  } catch (error) {
    const normalized = normalizeBrowserError(error)
    writeMessage({
      type: "response",
      id: req.id,
      ok: false,
      error: {
        code: normalized.code,
        message: normalized.message,
        ...(Object.keys(normalized.details).length > 0 ? { details: normalized.details } : {}),
      },
    })
  }
}

async function shutdownAll(reason: string): Promise<void> {
  if (shutdownPromise) return shutdownPromise
  shuttingDown = true
  shutdownPromise = (async () => {
    const all = [...sessionsById.values()]
    for (const session of all) {
      await closeSession(session, reason).catch((err) => logStderr(`closeSession error: ${String(err)}`))
    }
    await Promise.all(
      Object.values(isolatedBrowsers).map(async (slot) => {
        await slot.launch?.catch(() => {})
        await slot.browser?.close().catch((err) => logStderr(`isolated browser close error: ${String(err)}`))
      }),
    )
  })()
  await shutdownPromise
}

function main(): void {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on("line", (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed: BrowserWorkerRequest | BrowserWorkerCancel
    try {
      parsed = JSON.parse(trimmed) as BrowserWorkerRequest | BrowserWorkerCancel
    } catch (error) {
      logStderr(`Invalid JSON line: ${String(error)}`)
      return
    }
    if (parsed.type === "cancel") calls.cancel(parsed)
    if (parsed.type === "request" && typeof parsed.id === "string") {
      void handleRequest(parsed)
    }
  })

  const onClose = (reason: string, exitCode: number) => {
    void shutdownAll(reason).finally(() => {
      process.exit(exitCode)
    })
  }

  rl.on("close", () => onClose("stdin_closed", 0))
  process.once("SIGINT", () => onClose("SIGINT", 0))
  process.once("SIGTERM", () => onClose("SIGTERM", 0))
}

main()
