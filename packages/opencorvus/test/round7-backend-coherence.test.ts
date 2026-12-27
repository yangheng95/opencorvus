import { afterEach, describe, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { CANONICAL_VEGA_LITE_SCHEMA_URL, VEGA_LITE_INSTALLED_VERSION, validateVegaPublication } from "@/interactive-artifact/vega-publication"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

const model = { providerID: "deepseek", modelID: "deepseek-flash" }

async function createUserInput(sessionID: string) {
  return Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    agent: "work",
    model,
    time: { created: Date.now() },
  })
}

describe("Round 7 backend coherence contracts (R7-01, R7-05)", () => {
  test("R7-01: operator abort with matching expectedInputMessageID retires pending inbox wakes and keeps queued items parked until explicit resume", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Stop parks queue" })
        const active = await createUserInput(session.id)
        const owner = SessionPromptState.start(session.id, session.directory)!
        try {
          SessionPromptState.beginExecutionOccurrence(session.id, active.id, owner)
          await SessionStatus.set(session.id, { type: "streaming" }, { promptGenerationOwner: owner })
          const firstQueued = SessionInbox.enqueue(
            { sessionID: session.id, parts: [{ type: "text", text: "U10A reply A" }] },
          )
          const secondQueued = SessionInbox.enqueue(
            { sessionID: session.id, parts: [{ type: "text", text: "U10B reply B" }] },
          )
          expect(SessionPromptOwner.current(session.id)?.inbox_wake_seq).toBe(secondQueued.view.revision)

          let releasedWake = -1
          owner.addEventListener(
            "abort",
            () => {
              const current = SessionPromptOwner.current(session.id)
              if (current) releasedWake = SessionPromptOwner.releaseWithInboxWake(current) ?? -1
              void SessionPromptState.finish(session.id, owner, session.directory)
            },
            { once: true },
          )

          const res = await Server.App().request(`/session/${session.id}/abort`, {
            method: "POST",
            headers: {
              "x-opencorvus-directory": session.directory,
              "content-type": "application/json",
            },
            body: JSON.stringify({ expectedInputMessageID: active.id }),
          })
          expect(res.status).toBe(200)
          expect(await res.json()).toBe(true)

          // Active execution is aborted, wake handoff is retired (0), and queued items remain parked.
          expect(SessionStatus.getExecution(session.id, active.id)).toMatchObject({
            type: "terminal",
            reason: "aborted",
          })
          expect(releasedWake).toBe(0)
          expect(SessionPromptOwner.pendingHandoff(session.id)).toBe(0)

          const parkedView = SessionInbox.view(session.id)
          expect(parkedView.parked).toBe(true)
          expect(parkedView.capabilities.resume).toBe(true)
          expect(parkedView.nextTurn.map((entry) => entry.id)).toEqual([
            firstQueued.item.id,
            secondQueued.item.id,
          ])

          // Explicit Resume re-arms the durable handoff cleanly.
          const resumed = SessionInbox.requestResume(session.id)
          expect(SessionPromptOwner.pendingHandoff(session.id)).toBe(resumed.view.revision)
          expect(resumed.view.revision).toBe(secondQueued.view.revision)
        } finally {
          await SessionPromptState.finish(session.id, owner, session.directory)
        }
      },
    })
  }, 30_000)

  test("R7-05: Vega-Lite publication aligns schema validation, canonical injection, and error guidance to installed v6", () => {
    expect(VEGA_LITE_INSTALLED_VERSION.startsWith("6.")).toBe(true)
    expect(CANONICAL_VEGA_LITE_SCHEMA_URL).toBe("https://vega.github.io/schema/vega-lite/v6.json")

    // Outdated v5 declaration is rejected with explicit v6 guidance.
    expect(() =>
      validateVegaPublication({
        schemaVersion: "1",
        title: "Outdated v5 chart",
        renderer: "chart@1",
        data: [{ sat: "SAT-ALPHA", temp: 64 }],
        spec: {
          $schema: "https://vega.github.io/schema/vega-lite/v5.json",
          mark: "bar",
          encoding: {
            x: { field: "sat", type: "nominal" },
            y: { field: "temp", type: "quantitative" },
          },
        },
      }),
    ).toThrow(/vega-lite\/v6\.json/)

    // Omitted $schema on chart@1 is canonicalized to v6.json for download/renderer agreement.
    const chart = validateVegaPublication({
      schemaVersion: "1",
      title: "Orbit temperatures",
      renderer: "chart@1",
      data: [{ sat: "SAT-ALPHA", temp: 64 }],
      spec: {
        mark: "bar",
        encoding: {
          x: { field: "sat", type: "nominal" },
          y: { field: "temp", type: "quantitative" },
        },
      },
    })
    expect(chart.renderer).toBe("chart@1")
    if (chart.renderer === "chart@1") {
      expect(chart.spec.$schema).toBe("https://vega.github.io/schema/vega-lite/v6.json")
    }

    // dashboard@1 views also canonicalize omitted $schema to v6.json.
    const dashboard = validateVegaPublication({
      schemaVersion: "1",
      title: "Orbit dashboard",
      renderer: "dashboard@1",
      data: [{ sat: "SAT-ALPHA", temp: 64 }],
      metrics: [],
      filters: [],
      views: [
        {
          span: "half",
          id: "temps",
          title: "Temps",
          spec: {
            mark: "bar",
            encoding: {
              x: { field: "sat", type: "nominal" },
              y: { field: "temp", type: "quantitative" },
            },
          },
        },
      ],
    })
    expect(dashboard.renderer).toBe("dashboard@1")
    if (dashboard.renderer === "dashboard@1") {
      expect(dashboard.views[0]?.spec.$schema).toBe("https://vega.github.io/schema/vega-lite/v6.json")
    }
  })
})
