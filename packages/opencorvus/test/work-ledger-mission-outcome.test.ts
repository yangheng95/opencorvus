import { afterEach, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { missionRecord } from "@/mission/projection"
import { ensureMissionSession } from "@/mission/session"
import { panelLeafToolID } from "@/panel/action-ids"
import { panelLeafCapability } from "@/panel/capability"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Question } from "@/question"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Tool } from "@/tool/tool"
import { PanelLeafTools } from "@/tool/panel"
import { WorkLedgerList } from "@opencorvus-ai/transport-protocol"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

test("the public ledger and board follow the new Mission decision after an operator follow-up", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const mission = await ensureMissionSession({
        missionID: "ledger-accepted",
        defaultCwd: project.path,
        productPillar: "work",
        heldExpertSquadIDs: ["base"],
      })
      const now = Date.now()
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: mission.id,
        role: "user",
        author: "user",
        time: { created: now },
        agent: "mission",
        model: { providerID: "test", modelID: "test" },
      })
      const id = panelLeafToolID("complete_mission")
      expect(panelLeafCapability("complete_mission").description).toContain("task_acceptances: []")
      const definition = PanelLeafTools.find((tool) => tool.id === id)
      if (!definition) throw new Error(`Missing completion leaf ${id}`)
      const tool = await definition.init({ agentID: "mission" })
      async function recordDecision(parentID: string, summary: string) {
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          parentID,
          time: { created: Date.now() },
          agent: "mission",
          providerID: "test",
          modelID: "test",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        const callID = `complete-${parentID}`
        const input = { summary, task_acceptances: [] }
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: assistant.id,
          type: "step-start",
        })
        const partID = Identifier.ascending("part")
        const start = Date.now()
        await Session.updatePart({
          id: partID,
          sessionID: mission.id,
          messageID: assistant.id,
          type: "tool",
          tool: id,
          callID,
          state: { status: "running", input, time: { start } },
        })
        const output = await tool.execute(input, {
          sessionID: mission.id,
          messageID: assistant.id,
          callID,
          agent: "mission",
          abort: new AbortController().signal,
          messages: [],
          executionSurface: Tool.executionSurface([id], []),
          extra: { surface: "panel" },
          metadata() {},
        })
        await Session.updatePart({
          id: partID,
          sessionID: mission.id,
          messageID: assistant.id,
          type: "tool",
          tool: id,
          callID,
          state: {
            status: "completed",
            input,
            output: output.output,
            title: output.title,
            metadata: output.metadata,
            time: { start, end: Date.now() },
          },
        })
        return { messageID: assistant.id, toolPartID: partID, summary }
      }
      const initial = await recordDecision(user.id, "The initial order needs 14 boxes")
      expect(missionRecord(mission)).toMatchObject({
        boardLane: "completed",
        outcome: { kind: "accepted", ...initial },
      })
      const current = async () => {
        const response = await Server.App().request("/work-ledger?" + new URLSearchParams({ directory: project.path }))
        expect(response.status).toBe(200)
        return WorkLedgerList.parse(await response.json()).rows.find(
          (row) => row.kind === "mission" && row.missionID === mission.missionID,
        )
      }
      expect(await current()).toMatchObject({
        kind: "mission",
        id: mission.missionID,
        outcome: "accepted",
        interruptible: false,
      })
      const saved = await Session.setArchived({ sessionID: mission.id, time: Date.now() })
      expect(saved.time.archived).toBeGreaterThanOrEqual(now)
      const archivedResponse = await Server.App().request(
        "/work-ledger/archive?" + new URLSearchParams({ directory: project.path }),
      )
      expect(archivedResponse.status).toBe(200)
      const archived = await archivedResponse.json()
      expect(archived.rows.find((row: { id: string }) => row.id === mission.missionID)).toMatchObject({
        kind: "mission",
        id: mission.missionID,
        outcome: "accepted",
        archived: saved.time.archived,
      })
      await Session.setArchived({ sessionID: mission.id, time: null })
      const followUp = await Session.updateMessage({
        ...user,
        orderKey: undefined,
        id: Identifier.ascending("message"),
        time: { created: Date.now() },
      })
      expect(missionRecord(mission).boardLane).toBe("backlog")
      expect(await current()).toMatchObject({ kind: "mission", id: mission.missionID, outcome: null, tasks: [] })
      const latest = await recordDecision(followUp.id, "The revised order needs 15 boxes")
      expect(missionRecord(mission)).toMatchObject({
        boardLane: "completed",
        outcome: { kind: "accepted", ...latest },
      })
      expect(await current()).toMatchObject({
        kind: "mission",
        id: mission.missionID,
        outcome: "accepted",
        interruptible: false,
        tasks: [],
      })
    },
  })
})

test("Mission board and work ledger project pending Mission-session questions and permissions into the attention lane", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await Config.update(Config.Info.parse({ permission_mode: "ask" }))
      const mission = await ensureMissionSession({
        missionID: "ledger-session-attention",
        defaultCwd: project.path,
        productPillar: "code",
        heldExpertSquadIDs: ["base"],
      })
      const readLedgerRow = async () => {
        const response = await Server.App().request("/work-ledger?" + new URLSearchParams({ directory: project.path }))
        expect(response.status).toBe(200)
        return WorkLedgerList.parse(await response.json()).rows.find(
          (row) => row.kind === "mission" && row.missionID === mission.missionID,
        )
      }

      let resolveQuestion!: (request: Question.Request) => void
      const questionAsked = new Promise<Question.Request>((resolve) => {
        resolveQuestion = resolve
      })
      const stopQuestion = Bus.subscribe(Question.Event.Asked, ({ properties }) => {
        if (properties.sessionID === mission.id) resolveQuestion(properties)
      })
      const pendingQuestion = Question.ask({
        sessionID: mission.id,
        questions: [
          {
            header: "Scope",
            question: "Proceed with refactor?",
            options: [{ value: "yes", label: "Yes", description: "Continue" }],
          },
        ],
      })

      let resolvePermission!: (request: PermissionAuthority.Request) => void
      const permissionAsked = new Promise<PermissionAuthority.Request>((resolve) => {
        resolvePermission = resolve
      })
      const stopPermission = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
        if (properties.sessionID === mission.id) resolvePermission(properties)
      })
      const pendingPermission = PermissionAuthority.authorizeAndExecute(
        {
          projectID: mission.projectID,
          sessionID: mission.id,
          messageID: Identifier.ascending("message"),
          toolCallID: "call_mission_perm_attention",
          providerKind: "builtin",
          providerID: "panel_create_task",
          toolName: "panel_create_task",
          args: { title: "Create child task" },
        },
        async () => "executed",
      )

      try {
        const [questionReq, permissionReq] = await Promise.all([questionAsked, permissionAsked])
        expect(missionRecord(mission)).toMatchObject({
          boardLane: "attention",
          pendingInteractions: 2,
        })
        expect(await readLedgerRow()).toMatchObject({
          kind: "mission",
          id: mission.missionID,
          pendingInteractions: 2,
        })

        await Question.reply({ requestID: questionReq.id, answers: [["yes"]] })
        await pendingQuestion
        expect(missionRecord(mission)).toMatchObject({
          boardLane: "attention",
          pendingInteractions: 1,
        })

        await PermissionAuthority.reply({
          requestID: permissionReq.id,
          decision: "allow_once",
          actorID: "operator",
        })
        expect(await pendingPermission).toBe("executed")
        expect(missionRecord(mission)).toMatchObject({
          boardLane: "backlog",
          pendingInteractions: 0,
        })
        expect(await readLedgerRow()).toMatchObject({
          kind: "mission",
          id: mission.missionID,
          pendingInteractions: 0,
        })
      } finally {
        stopQuestion()
        stopPermission()
      }
    },
  })
}, 30_000)
