import { afterEach, expect, test } from "bun:test"
import { Session } from "@/session"
import { Instance } from "@/project/instance"
import type { Provider } from "@/provider/provider"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { rejectLocalStream } from "./fixture/rejected-local-stream"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

for (const agentID of ["memory", "title", "coding"])
  test(`reports physical failure with the actual ${agentID} stream request identity`, async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = {
          id: "local-catalog-model",
          providerID: "local-attribution",
          name: "Local",
          api: { id: "local-wire-model", npm: "@ai-sdk/openai", url: "http://127.0.0.1" },
          limit: { context: 100000, input: 90000, output: 4096 },
          cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
          capabilities: {
            temperature: true,
            toolcall: true,
            attachment: false,
            reasoning: false,
            input: { text: true },
            output: { text: true },
          },
          options: {},
          headers: {},
          status: "active",
          release_date: "2026-09-09",
        } as Provider.Model
        const requestID = `${agentID}-source-occurrence`
        const sessionID = agentID === "memory" ? "memory-attribution" : (await Session.create({ kind: "assistant" })).id
        const rejected = await rejectLocalStream({ sessionID, agentID, requestID, model })
        expect(rejected).toMatchObject({
          streamRequest: {
            requestID,
            agentID,
            providerID: model.providerID,
            modelID: model.id,
            apiModelID: model.api.id,
          },
          error: {
            name: "APIError",
            data: { statusCode: 400, isRetryable: false, message: `${agentID} local rejection` },
          },
        })
      },
    })
  }, 60000)
