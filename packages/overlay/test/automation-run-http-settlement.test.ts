import { manualRunStorage } from "./manual-run-storage"
import { expect, test } from "bun:test"
import { once } from "node:events"
import { createServer } from "node:http"
import { configure } from "../src/services/api"
import { runAutomationNow, type AutomationRunView } from "../src/services/automations"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { createTauriTransport } from "../src/services/tauri-transport"

// Network/service contract only; page behavior is qualified manually.
for (const kind of ["browser", "tauri"] as const) {
  test(`${kind} manual automation receives the server receipt after fifteen seconds`, async () => {
    const startedAt = Date.now()
    const receipt: AutomationRunView = {
      id: "atr_completed",
      automationId: "atm_long",
      fireId: "atm_fire",
      fireStartedAt: startedAt,
      origin: "manual_api",
      targetScope: "global",
      targetProjectId: "prj_result",
      session: {
        id: "ses_result",
        title: "Scheduled result",
        directory: "/owned/result",
        kind: "assistant",
        experience: "chat",
        productPillar: null,
      },
      outcome: "succeeded",
      disposition: null,
      closureEventID: null,
      startedAt,
      completedAt: startedAt + 17_000,
      error: null,
    }
    let received: { method?: string; path?: string; requestID: string; pendingIDs: string[] } | undefined
    const { receipts } = manualRunStorage()
    const server = createServer(async (request, response) => {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const { requestID } = JSON.parse(Buffer.concat(chunks).toString()) as { requestID: string }
      received = { method: request.method, path: request.url, requestID, pendingIDs: [receipts.pendingRequestID("atm_long")!] }
      await new Promise(resolve => setTimeout(resolve, 17_000))
      response.setHeader("Content-Type", "application/json")
      response.end(JSON.stringify([receipt]))
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("TCP listener receipt required")
    try {
      configure({ serverUrl: `http://127.0.0.1:${address.port}`, directory: "", password: "" })
      __setHostTransportForTest(createTauriTransport(kind))
      const runs = await runAutomationNow({ id: "atm_long", revisionId: "reviewed" }, undefined, receipts)
      expect(received).toMatchObject({ method: "POST", path: "/global/automations/atm_long/run" })
      expect(received?.requestID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
      expect(received?.pendingIDs).toEqual([received?.requestID])
      expect(runs).toEqual([receipt])
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(17_000)
    } finally {
      __setHostTransportForTest(undefined)
      configure({ serverUrl: "http://127.0.0.1:7878", directory: "", password: "" })
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
        server.closeAllConnections()
      })
    }
  })
}
