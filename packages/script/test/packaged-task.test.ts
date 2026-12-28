import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { verifyPackagedTask } from "../src/packaged-task"

test("native probe rechecks the worker occurrence, real fixture and settlement on restart", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "native-probe-"))
  try {
    const content = "LOCAL-NATIVE-CHECK: 17\n"
    await writeFile(path.join(dir, "fixture.txt"), content)
    const board = {
      task: { id: "task", status: "inactive" },
      executionProjection: {
        taskID: "task",
        stopBoundaries: [],
        occurrences: [{
          sessionID: "child", inputMessageID: "coord", kind: "explore",
          latest: { eventID: "a", status: { type: "terminal", reason: "coordinated" } },
        }, {
          sessionID: "child", inputMessageID: "other", kind: "explore",
          latest: { eventID: "b", status: { type: "terminal", reason: "completed" } },
        }, {
          sessionID: "child", inputMessageID: "lead", kind: "orchestrator",
          latest: { eventID: "c", status: { type: "terminal", reason: "completed" } },
        }, {
          sessionID: "child", inputMessageID: "input", kind: "explore",
          latest: { eventID: "event", status: { type: "terminal", reason: "completed" } },
        }],
      },
      processIncidents: [],
      artifacts: [
        { id: "lineage", taskID: "task", kind: "dispatch_lineage", payload: {
          dispatch_id: "dispatch", child_session_id: "child", projected_worker_identity: { dispatchAdapterID: "explore", sessionKind: "explore" },
        } },
        { id: "settlement", taskID: "task", kind: "dispatch_settlement", payload: {
          dispatch_id: "dispatch", dispatch_lineage_id: "lineage", session_id: "child",
          outcome: { kind: "terminal_success", session_id: "child", final_message_id: "final" },
        } },
      ],
    }
    const routes = {
      "/task/task/board": board,
      "/session/child": { id: "child", directory: dir },
      "/session/child/message": [
        {
          info: { id: "read", sessionID: "child", role: "assistant", parentID: "input" },
          parts: [{ id: "part", type: "tool", tool: "read",
            state: { status: "completed", input: { filePath: "fixture.txt" }, output: content } }],
        },
        {
          info: { id: "final", sessionID: "child", role: "assistant", parentID: "input", acceptedInputMessageIDs: ["coord", "other", "lead", "input"], time: { completed: 1 } },
          parts: [{ type: "text", text: "The value is 17." }],
        },
      ],
    }
    const verify = (snapshot: Record<string, unknown>) =>
      verifyPackagedTask("task", dir, async (route) => snapshot[route.split("?")[0]])
    const evidence = await verify(routes)
    expect(evidence).toEqual({
      settledTurns: [
        { sessionID: "child", inputMessageID: "coord", eventID: "a" },
        { sessionID: "child", inputMessageID: "other", eventID: "b" },
        { sessionID: "child", inputMessageID: "lead", eventID: "c" },
        { sessionID: "child", inputMessageID: "input", eventID: "event" },
      ],
      workers: [{
        sessionID: "child", dispatchID: "dispatch", adapter: "explore", finalMessageID: "final",
        inputMessageID: "input", eventID: "event", lineageID: "lineage", settlementID: "settlement",
      }],
      fixtureReads: [{ sessionID: "child", messageID: "read", toolPartID: "part" }],
    })
    const restarted = structuredClone(routes)
    const otherRead = structuredClone(restarted["/session/child/message"][0]!)
    Object.assign(otherRead.info, { id: "other-read", parentID: "other", acceptedInputMessageIDs: ["input", "other"] })
    restarted["/session/child/message"].push(otherRead)
    restarted["/task/task/board"].executionProjection.occurrences.reverse()
    expect(await verify(restarted)).toEqual(evidence)
    restarted["/session/child/message"][1]!.info.parentID = "coord"
    await expect(verify(restarted)).rejects.toThrow("Ambiguous settled worker occurrence for final")
    // The accepted orchestrator and coordinated turn cannot supply a completed worker.
    restarted["/session/child/message"][1]!.info.acceptedInputMessageIDs = ["lead", "coord", "input"]
    expect(await verify(restarted)).toEqual(evidence)
  } finally {
    await rm(dir, { recursive: true })
  }
})
