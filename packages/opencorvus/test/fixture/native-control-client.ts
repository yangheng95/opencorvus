import { Hono } from "hono"
import { Instance } from "@/project/instance"
import { BrowserRoutes } from "@/server/routes/browser"
import { ComputerRoutes } from "@/server/routes/computer"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Database } from "@/storage/db"

const [directory, sessionID] = process.argv.slice(2)
if (!directory || !sessionID) throw new Error("Expected a peer project directory and session")
try {
  const result = await Instance.provide({ directory, fn: async () => {
    const owner = SessionPromptOwner.observeCurrent(sessionID)
    if (!owner || owner.observation !== "exact_live") throw new Error("Expected live peer, got " + owner?.observation + " at " + Database.Path())
    const routes = new Hono().route("/browser", BrowserRoutes()).route("/computer", ComputerRoutes())
    const scope = new URLSearchParams({ sessionID })
    const list = await routes.request("/browser/sessions?" + scope)
    const takeover = await routes.request("/browser/bs_alpha/takeover?" + scope, { method: "POST" })
    const mismatch = await routes.request("/browser/bs_other/takeover?" + scope, { method: "POST" })
    const computer = await routes.request("/computer/status", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionID, computerID: "cs_expired" }),
    })
    const stream = await routes.request("/browser/bs_alpha/stream?" + scope)
    const reader = stream.body!.getReader()
    let frame = ""
    const decoder = new TextDecoder()
    while (!frame.includes("\n\n")) {
      const chunk = await reader.read()
      if (chunk.done) break
      frame += decoder.decode(chunk.value, { stream: true })
    }
    await reader.cancel()
    return {
      list: await list.json(), takeover: await takeover.json(),
      mismatch: [mismatch.status, await mismatch.json()],
      computer: [computer.status, await computer.json()],
      frame,
    }
  } })
  process.stdout.write(JSON.stringify(result) + "\n")
} finally {
  await Instance.disposeAll()
  Database.close()
}
