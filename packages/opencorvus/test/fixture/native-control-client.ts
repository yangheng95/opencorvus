import "../../src/application/composition"
import { Hono } from "hono"
import { createParser } from "eventsource-parser"
import { Instance } from "@/project/instance"
import { BrowserRoutes } from "@/server/routes/browser"
import { ComputerRoutes } from "@/server/routes/computer"
import { SessionRoutes } from "@/server/routes/session"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { resolveSessionActivityStatus } from "@/session/lifecycle"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Database } from "@/storage/db"

const [directory, sessionID] = process.argv.slice(2)
if (!directory || !sessionID) throw new Error("Expected a peer project directory and session")
try {
  const result = await Instance.provide({ directory, fn: async () => {
    const owner = SessionPromptOwner.observeCurrent(sessionID)
    if (!owner || owner.observation !== "exact_live") throw new Error("Expected live peer, got " + owner?.observation + " at " + Database.Path())
    if (process.argv[4] === "interrupt") {
      const activity = resolveSessionActivityStatus(sessionID)
      const input = SessionPromptOwner.activeExecution(sessionID)?.inputMessageID
      const response = await SessionRoutes().request("/" + sessionID + "/abort", { method: "POST" })
      return { activity, input, status: response.status, body: await response.json() }
    }
    const routes = new Hono().route("/browser", BrowserRoutes()).route("/computer", ComputerRoutes())
    const scope = new URLSearchParams({ sessionID })
    const abort = new AbortController()
    const events = await SessionRoutes().request("/" + sessionID + "/native-control-events", {
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]),
    })
    const changes = events.body!.pipeThrough(new TextDecoderStream()).getReader()
    let pending = ""
    async function nextChange() {
      while (!pending.includes("\n\n")) {
        const item = await changes.read()
        if (item.done) throw new Error("Control stream ended before the next event")
        pending += item.value
      }
      const index = pending.indexOf("\n\n")
      const packet = pending.slice(0, index)
      pending = pending.slice(index + 2)
      return JSON.parse(packet.slice(packet.indexOf("data:") + 5))
    }
    const initial = await nextChange()
    const list = await routes.request("/browser/sessions?" + scope)
    const devtools = await routes.request("/browser/bs_alpha/devtools?" + scope + "&tabId=tab_docs")
    async function operator(path: string, body: object) {
      const result = await routes.request("/browser/bs_alpha/" + path + "?" + scope, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tabId: "tab_docs", ...body }),
      })
      return result.json()
    }
    const inspect = await operator("inspect", { selector: "#标题" })
    const cleared = await operator("devtools/clear", { scope: "console" })
    const takeover = await routes.request("/browser/bs_alpha/takeover?" + scope, { method: "POST" })
    const remoteChange = await nextChange()
    const evaluation = await operator("eval", { expression: '"' + "界".repeat(15_998) + '"' })
    const nativeViewport = await operator("viewport", { reset: true })
    const attach = await routes.request("/browser/bs_alpha/tabs/attach?" + scope, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ browserTabId: 17 }),
    })
    const input = await routes.request("/browser/bs_alpha/input?" + scope, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: "tab_docs", action: { kind: "navigate", url: "http://localhost:5173/文档" } }),
    })
    SessionEventLog.append({
      sessionID, kind: "session_control", refID: "desktop-notification",
      payload: { control: "computer_ownership_changed", ownership: "agent", computerSessionId: "cs_expired" },
    })
    const localChange = await nextChange()
    abort.abort()
    await changes.cancel()
    const mismatch = await routes.request("/browser/bs_other/takeover?" + scope, { method: "POST" })
    const computer = await routes.request("/computer/status", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionID, computerID: "cs_expired" }),
    })
    const stream = await routes.request("/browser/bs_alpha/stream?" + scope)
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
    const frames: { event?: string; data: unknown }[] = []
    const parser = createParser({
      onEvent({ event, data }) { frames.push({ event, data: JSON.parse(data) }) },
    })
    try {
      while (frames.length < 2) {
        const chunk = await reader.read()
        if (chunk.done) throw new Error("Browser stream ended before the first image")
        parser.feed(chunk.value)
      }
    } finally {
      await reader.cancel()
    }
    // Leave a real peer owner row behind when this process exits.
    const retiring = await Session.create({ kind: "assistant", title: "Retiring control owner" })
    const claim = SessionPromptOwner.acquire({ sessionID: retiring.id, projectID: retiring.projectID, directory })
    if (!claim.acquired) throw new Error("Expected peer to own the new session")
    return {
      list: await list.json(), takeover: await takeover.json(), input: await input.json(),
      devtools: await devtools.json(), inspect, cleared, evaluation, nativeViewport, attached: await attach.json(),
      mismatch: [mismatch.status, await mismatch.json()],
      computer: [computer.status, await computer.json()],
      frames, initial, remoteChange, localChange, retiredSessionID: retiring.id,
    }
  } })
  process.stdout.write(JSON.stringify(result) + "\n")
} finally {
  await Instance.disposeAll()
  Database.close()
}
