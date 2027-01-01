import { afterEach, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { currentMissionOutcome } from "@/mission/board"
import { missionOperatorWakeReason, openMissionExecutionWithWake } from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { isCompletedReplyToUserMessage, readReplyForAdmission } from "@/session/completed-reply"
import { SessionPrompt } from "@/session/prompt"
import { InteractiveArtifactTable, MessageTable } from "@/session/session.sql"
import { SessionWake } from "@/session/wake"
import { Database, eq } from "@/storage/db"
import { startControlledStreamingProvider, writeControlledProject } from "../fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("an artifact published before a silent stop completes its own input and replays as a success", async () => {
  await using project = await memoryProject()
  const model = { providerID: "publication", modelID: "local-stream" }
  const search = { name: "capability_search", arguments: { queries: ["publish_interactive_artifact"], exact_refs: [], limit: 1 } }
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [
      { id: "find", ...search },
      {
        id: "publish",
        name: "publish_interactive_artifact",
        arguments: {
          artifact: {
            schemaVersion: "1",
            title: "Inventory",
            content: { renderer: "document@1", markdown: "35 units" },
          },
        },
      },
      undefined,
      { id: "lookup", ...search },
    ],
    promptDeltas: [],
  })
  try {
    await writeControlledProject(project.path, model, provider.apiURL, { permission_mode: "full_access" })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Publication receipt" })
        const prompt = (messageID: string, text: string) => SessionPrompt.prompt({
          sessionID: session.id, messageID, author: "user", agent: "work", model, parts: [{ type: "text", text }],
        })
        const input = Identifier.ascending("message")
        const final = await prompt(input, "Publish an inventory document with the count of 35 units.")
        const record = Database.use(db => db.select({ payload: InteractiveArtifactTable.payload })
          .from(InteractiveArtifactTable)
          .innerJoin(MessageTable, eq(InteractiveArtifactTable.message_id, MessageTable.id))
          .where(eq(MessageTable.session_id, session.id)).get())
        expect(record?.payload).toMatchObject({ renderer: "document@1", markdown: "35 units" })
        expect(final.info.finish).toBe("stop")
        expect(isCompletedReplyToUserMessage(final, input)).toBe(true)
        expect(readReplyForAdmission(session.id, input, "success").reply?.info.id).toBe(final.info.id)
        expect(readReplyForAdmission(session.id, input, "retry").reply?.info.id).toBe(final.info.id)
        const next = await prompt(Identifier.ascending("message"), "Find out which tool published the document.")
        expect(provider.promptRequests()).toHaveLength(5)
        expect(next.info.error).toMatchObject({
          name: "APIError", data: { isRetryable: true, metadata: { code: "empty_response" } },
        })
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 60_000)

test("a Mission can publish, record completion, then end silently on its own wake", async () => {
  await using project = await memoryProject()
  const model = { providerID: "publication", modelID: "local-stream" }
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [
      {
        id: "publish",
        name: "publish_interactive_artifact",
        arguments: { artifact: { schemaVersion: "1", title: "Transfer", content: { renderer: "document@1", markdown: "Dock 4" } } },
      },
      { id: "close", name: "panel_complete_mission", arguments: { summary: "Published the dock assignment.", task_acceptances: [] } },
      undefined,
      { id: "next", name: "panel_complete_mission", arguments: { summary: "Checked the next dock.", task_acceptances: [] } },
    ],
    promptDeltas: [],
  })
  try {
    await writeControlledProject(project.path, model, provider.apiURL, { permission_mode: "full_access" })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID: "dock-assignment", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
        })
        const wake = (requestID: string, text: string) => openMissionExecutionWithWake({
          missionID: mission.missionID, sessionID: mission.id, source: "mission.wake", requestID,
          acceptedInput: {
            text, model: `${model.providerID}/${model.modelID}`, attachments: [],
            configPatch: { model: `${model.providerID}/${model.modelID}` }, context: { surface: "panel" },
          },
          wake: admission => SessionWake.wakeWithReceipt({
            sessionID: mission.id, messageID: admission.messageID, textPartID: admission.textPartID,
            controlID: admission.controlID, prompt: text, author: "user", agent: "mission", model,
            surface: "panel", userAuthored: true, reason: missionOperatorWakeReason(admission, mission.missionID),
            commitBundle: admission.commitBundle, preflightBundle: admission.preflightBundle,
            ownerPreflight: admission.ownerPreflight, ownerLifecycle: admission.ownerLifecycle,
          }),
        })
        const receipt = await wake("publish-dock", "Publish the dock 4 assignment as an interactive document.")
        const result = await receipt.completion
        expect(currentMissionOutcome(mission)).toMatchObject({ kind: "accepted", summary: "Published the dock assignment." })
        expect(result).toEqual({ ok: true })
        const final = readReplyForAdmission(mission.id, receipt.messageID, "success").reply!
        expect(final.info.finish).toBe("stop")
        expect(isCompletedReplyToUserMessage(final, receipt.messageID)).toBe(true)
        expect(readReplyForAdmission(mission.id, receipt.messageID, "retry").reply?.info.id).toBe(final.info.id)
        const next = await wake("check-next", "Which dock follows dock 4?")
        expect(await next.completion).toMatchObject({ ok: false, retryable: true })
        expect(readReplyForAdmission(mission.id, next.messageID, "retry").reply?.info.error).toMatchObject({
          name: "APIError", data: { metadata: { code: "empty_response" } },
        })
        expect(provider.promptRequests()).toHaveLength(5)
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 60_000)
