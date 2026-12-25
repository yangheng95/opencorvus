import { afterEach, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { currentMissionOutcome } from "@/mission/board"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("Mission outcome finds exact older evidence past a full page of malformed receipts", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const mission = await ensureMissionSession({
        missionID: "history",
        defaultCwd: project.path,
        productPillar: "code",
        heldExpertSquadIDs: ["base"],
      })
      const now = Date.now()
      const sessionID = mission.id
      const parentID = Identifier.ascending("message")
      await Session.updateMessage({
        role: "user",
        id: parentID,
        sessionID,
        agent: "mission",
        author: "user",
        time: { created: now },
        model: { providerID: "local", modelID: "board" },
      })
      const id = Identifier.ascending("message")
      const input = { summary: "Coordination complete", task_acceptances: [] }
      const parts = Array.from({ length: 35 }, (_, i) => {
        const partID = Identifier.ascending("part")
        const callID = Identifier.ascending("call")
        const output = JSON.stringify({
          ...input,
          kind: "mission_completed",
          mission_id: mission.missionID,
          mission_session_id: sessionID,
          assistant_message_id: id,
          tool_call_id: callID,
          tool_part_id: partID,
          time_recorded: now + 1,
        })
        return {
          id: partID,
          sessionID,
          messageID: id,
          type: "tool" as const,
          callID,
          tool: "panel_complete_mission",
          state: {
            status: "completed" as const,
            input,
            output: i ? "{}" : output,
            title: "Review",
            metadata: {},
            time: { start: now + i, end: now + i + 1 },
          },
        }
      })
      await Session.persistMessage({
        info: {
          sessionID,
          id,
          parentID,
          role: "assistant",
          author: "mission",
          agent: "mission",
          finish: "tool-calls",
          providerID: "local",
          modelID: "board",
          time: { created: now + 1, completed: now + 40 },
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts,
      })
      expect(currentMissionOutcome(mission)).toMatchObject({
        kind: "accepted",
        messageID: id,
        toolPartID: parts[0].id,
        summary: input.summary,
      })
    },
  })
}, 30_000)
