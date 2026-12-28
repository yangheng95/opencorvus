import { afterEach, describe, expect, test } from "bun:test"
import { Config } from "@/config/config"
import { createRightSidebarConversationSession } from "@/chat/session"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Question } from "@/question"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import type { Message } from "@/session/message"
import { SessionWake } from "@/session/wake"
import { Tool } from "@/tool/tool"
import { PanelTool, recoverPanelCreationToolPart } from "@/tool/panel"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Database } from "@/storage/db"
import { AttachmentStore } from "@/storage/attachment-store"
import { EngineService } from "@/task-api"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function persistedPanelWake(action: "wake_mission" | "wake_work", label: string) {
  const caller = await createRightSidebarConversationSession("chat", { title: `Caller ${label}` })
  const now = Date.now()
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: caller.id,
    role: "user",
    author: "user",
    time: { created: now },
    agent: "chat",
    model: { providerID: "panel-recovery", modelID: "model" },
  })
  const files = await Promise.all([Buffer.from(label), Buffer.alloc(0)].map((bytes) =>
    AttachmentStore.write(caller.projectID, bytes, "text/plain", "handoff.txt")))
  for (const file of files) {
    await Session.updatePart({
      id: Identifier.ascending("part"), sessionID: caller.id, messageID: user.id, type: "file",
      url: file.url, mime: file.mime, filename: "source.md", presentation: "attachment-index",
    })
  }
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: caller.id,
    role: "assistant",
    author: "chat",
    parentID: user.id,
    time: { created: now + 1 },
    agent: "chat",
    providerID: "panel-recovery",
    modelID: "model",
    path: { cwd: Instance.directory, root: Instance.project.worktree },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
  })
  const callID = `panel-${action}-${label}`
  const params = {
    action,
    title: `${action} ${label}`,
    request: `Continue the exact ${action} occurrence ${label}`,
    reason: `The request belongs in ${action === "wake_mission" ? "Mission" : "Work"}`,
  }
  const { action: _action, ...toolInput } = params
  const part = await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: caller.id,
    messageID: assistant.id,
    type: "tool",
    callID,
    tool: `panel_${action}`,
    state: { status: "running", input: toolInput, time: { start: now + 1 } },
  })
  if (part.type !== "tool") throw new Error("Panel wake fixture did not persist a Tool Part")
  const panel = await PanelTool.init({ agentID: "chat" })
  const execution = panel.execute(params, {
    sessionID: caller.id,
    messageID: assistant.id,
    callID,
    agent: "chat",
    abort: new AbortController().signal,
    messages: [],
    executionSurface: Tool.executionSurface([`panel_${action}`], []),
    extra: { surface: "right-sidebar" },
    metadata() {},
  })
  const deadline = Date.now() + 10_000
  let pending: Awaited<ReturnType<typeof Question.list>>[number] | undefined
  while (!pending) {
    pending = (await Question.list()).find((candidate) => candidate.sessionID === caller.id)
    if (Date.now() >= deadline) throw new Error(`panel.${action} did not publish its operator question`)
    if (!pending) await Bun.sleep(5)
  }
  await Question.reply({ requestID: pending.id, answers: [["yes"]] })
  return { caller, assistant, files, part: part as Message.ToolPart, first: await execution }
}

describe("persisted Panel creation occurrence recovery", () => {
  for (const action of ["wake_mission", "wake_work"] as const) {
    test(`panel.${action} replays the exact accepted target from its persisted Tool Part`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        init: InstanceBootstrap,
        fn: async () => {
          await Config.updateProjectPatch({
            model: "panel-recovery/model",
            provider: {
              "panel-recovery": {
                name: "Panel recovery provider",
                npm: "@ai-sdk/openai-compatible",
                api: "http://127.0.0.1:9/panel-recovery",
                models: {
                  model: {
                    name: "Panel recovery model",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 1_000_000, output: 4_096 },
                  },
                  "model-2": {
                    name: "Changed caller model",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 1_000_000, output: 4_096 },
                  },
                },
              },
            },
          })
          using _wake = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
          const occurrence = await persistedPanelWake(action, "recovery")
          await Database.awaitEffectIdle(10_000)
          const targetID = JSON.parse(occurrence.first.output).session_id as string
          if (action === "wake_mission") {
            await Session.mergeConfigOverlay({
              sessionID: occurrence.caller.id,
              patch: { model: "panel-recovery/model-2" },
            })
          }
          const read = () => Session.messages({ sessionID: targetID })
          const recover = () => recoverPanelCreationToolPart({
            sessionID: occurrence.caller.id,
            messageID: occurrence.assistant.id,
            agent: "chat",
            part: occurrence.part,
          })
          const original = await read()
          const [accepted] = original
          expect(original.map((message) => message.info.role)).toEqual(["user"])
          expect(accepted!.parts.filter((part) => part.type === "file")).toMatchObject(
            occurrence.files.map(({ url, mime }) => ({ url, mime, filename: "source.md", presentation: "attachment-index" })),
          )
          const controls = SessionControl.list(targetID)
          expect(controls.filter((entry) => entry.kind === "wake_reason")).toMatchObject([
            { status: "consumed", payload: { messageID: accepted!.info.id } },
          ])
          expect(await Promise.all([recover(), recover()])).toEqual([occurrence.first, occurrence.first])
          expect(await read()).toEqual(original)
          for (const file of occurrence.files) {
            expect(await AttachmentStore.readVerifiedReference({ projectID: occurrence.caller.projectID, url: file.url }))
              .toEqual({ reference: file, bytes: Buffer.from(file.size ? "recovery" : "") })
          }
          const now = Date.now()
          const agent = action === "wake_work" ? "work" : "mission"
          await Session.updateMessage({
            id: Identifier.ascending("message"), sessionID: targetID, parentID: accepted!.info.id,
            role: "assistant", author: agent, agent, providerID: "panel-recovery", modelID: "model",
            time: { created: now, completed: now + 1 }, finish: "stop",
            path: { cwd: Instance.directory, root: Instance.project.worktree }, cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          })
          const finished = await read()
          expect(await recover()).toEqual(occurrence.first)
          expect(await read()).toEqual(finished)
          expect(SessionControl.list(targetID)).toEqual(controls)
          expect(await EngineService.deleteSession(targetID, { projectID: Instance.project.id })).toEqual({
            ok: true,
            status: "tombstoned",
            sessionID: targetID,
            sessionHistoryRetained: true,
            authorizationAuditRetained: true,
            retainedProjectMemoryEntries: 0,
            residue: [],
          })
          const unavailable = await recover()
          expect(unavailable).toEqual(await recover())
          expect(JSON.parse(unavailable!.output)).toEqual({
            kind: "accepted_target_unavailable",
            operation: action,
            target_id: targetID,
            message: `The accepted ${action} target ${targetID} is no longer available.`,
          })
        },
      })
    }, 120_000)
  }
})
