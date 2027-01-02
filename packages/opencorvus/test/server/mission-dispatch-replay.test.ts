import { afterAll, expect, test } from "bun:test"
import { Hono } from "hono"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { ensureMissionSession, missionPendingPrompt, setMissionPendingPrompt } from "@/mission/session"
import { currentMissionExecutionClosure, MissionExecutionClosureTestHooks } from "@/mission/execution-closure"
import { MissionRoutes } from "@/server/routes/mission"
import { serverErrorResponse } from "@/server/error-handler"
import { Session } from "@/session"
import { SessionWake } from "@/session/wake"
import { Database } from "@/storage/db"
import { configure, getServerUrl } from "../../../overlay/src/services/api"
import { dispatchMission, wakeMission } from "../../../overlay/src/services/mission"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterAll(resetMemoryDatabase)

test("HTTP dispatch replays the accepted Message after draft consumption and retains exact terminal conflicts", async () => {
  await using project = await memoryProject("dispatch-main-project")
  await using otherProject = await memoryProject("dispatch-other-project")
  const model = "dispatch-replay/base"
  for (const directory of [project.path, otherProject.path]) {
    await Instance.provide({
      directory,
      fn: () =>
        Config.updateProjectPatch({
          model,
          provider: {
            "dispatch-replay": {
              name: "Dispatch admission contract",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: Object.fromEntries(
                ["base", "changed"].map((id) => [
                  id,
                  {
                    name: id,
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 32_000, output: 4_096 },
                  },
                ]),
              ),
            },
          },
        }),
    })
  }
  // This checker owns HTTP admission and durable facts. Provider execution is a separate acceptance boundary.
  using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
  const mission = await provideInitializedProjectExecution({
    directory: project.path,
    fn: async () => {
      const mission = await ensureMissionSession({
        missionID: "dispatch-replay",
        defaultCwd: project.path,
        productPillar: "work",
        heldExpertSquadIDs: ["base"],
      })
      await setMissionPendingPrompt({ session: mission, pendingPrompt: { text: "Execute the accepted draft." } })
      return mission
    },
  })
  const otherMission = await provideInitializedProjectExecution({
    directory: otherProject.path,
    fn: async () => {
      const mission = await ensureMissionSession({
        missionID: "dispatch-replay",
        defaultCwd: otherProject.path,
        productPillar: "work",
        heldExpertSquadIDs: ["base"],
      })
      await setMissionPendingPrompt({ session: mission, pendingPrompt: { text: "Execute the other project's draft." } })
      return mission
    },
  })
  const app = new Hono().onError(serverErrorResponse).route("/mission", MissionRoutes())
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) =>
      await Instance.provide({
        directory: new URL(request.url).searchParams.get("directory") ?? project.path,
        fn: async () => app.fetch(request),
      }),
  })
  const request = async (suffix: string, body: unknown, directory = project.path, method = "POST") => {
    const url = new URL(`/mission/${mission.missionID}/${suffix}`, server.url)
    url.searchParams.set("directory", directory)
    const response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  try {
    const input = { requestID: "dispatch-request", model }
    const first = await request("dispatch", input)
    const reviewed = { ...input, expectedRequest: "Execute the accepted draft." }
    const replay = await request("dispatch", reviewed)
    expect(await request("dispatch", { ...reviewed, expectedRequest: "A different request." })).toMatchObject({
      status: 409,
      body: { name: "MissionDispatchDraftConflictError", data: { reason: "changed" } },
    })
    console.log("[mission-dispatch HTTP]", JSON.stringify({ first, replay }))
    expect({ first: first.status, replay: replay.status, result: replay.body }).toEqual({
      first: 200,
      replay: 200,
      result: first.body,
    })
    const concurrent = await Promise.all([request("dispatch", input), request("dispatch", input)])
    expect(concurrent).toEqual([first, first])
    const parallelProjects = await Promise.all([
      request("dispatch", input),
      request("dispatch", input, otherProject.path),
    ])
    expect(parallelProjects).toEqual([
      first,
      {
        status: 200,
        body: {
          missionID: otherMission.missionID,
          sessionID: otherMission.id,
          created: false,
          productPillar: "work",
        },
      },
    ])
    expect(
      (await Session.messages({ sessionID: otherMission.id })).flatMap((entry) =>
        entry.parts.filter((part) => part.type === "text").map((part) => part.text),
      ),
    ).toEqual(["Execute the other project's draft."])
    const previousServerUrl = getServerUrl()
    configure({ serverUrl: server.url.toString() })
    try {
      const replayFromClient = await dispatchMission(
        { missionID: mission.missionID, directory: project.path, expectedRequest: reviewed.expectedRequest },
        model,
        input.requestID,
      )
      expect(replayFromClient).toEqual(first.body)
      const wakeInput = {
        missionID: mission.missionID,
        directory: project.path,
        model,
        productPillar: "work" as const,
        requestID: "client-wake-request",
        text: "One accepted client follow-up.",
      }
      const wake = await wakeMission(wakeInput)
      const wakeReplay = await wakeMission(wakeInput)
      expect(wakeReplay).toEqual(wake)
    } finally {
      configure({ serverUrl: previousServerUrl })
    }
    const drift = await request("dispatch", { ...input, model: "dispatch-replay/changed" })
    expect(drift).toMatchObject({ status: 409, body: { name: "MissionExecutionWakeInputConflictError" } })
    const messages = (await Session.messages({ sessionID: mission.id })).filter((entry) => entry.info.role === "user")
    expect(
      messages.map((entry) => ({
        text: entry.parts.filter((part) => part.type === "text").map((part) => part.text),
        reason: entry.info.role === "user" ? entry.info.extra?.wake_reason : undefined,
      })),
    ).toEqual([
      {
        text: ["Execute the accepted draft."],
        reason: expect.objectContaining({ requestID: input.requestID, source: "mission.operator" }),
      },
      {
        text: ["One accepted client follow-up."],
        reason: expect.objectContaining({ requestID: "client-wake-request", source: "mission.operator" }),
      },
    ])
    const updateDraft = (text?: string) =>
      Instance.provide({
        directory: project.path,
        fn: async () =>
          setMissionPendingPrompt({
            session: await Session.get(mission.id),
            pendingPrompt: text ? { text } : undefined,
          }),
      })
    const nextDraft = "The later draft must remain exact after an older request is replayed."
    const laterDraft = "The later draft before its operator edit."
    await updateDraft(laterDraft)
    expect(
      await request("draft", { expectedRequest: laterDraft, request: nextDraft }, project.path, "PATCH"),
    ).toMatchObject({ status: 200, body: { pendingPrompt: { text: nextDraft } } })
    expect({
      replay: await request("dispatch", reviewed),
      draft: missionPendingPrompt(await Session.get(mission.id)),
    }).toEqual({ replay: first, draft: { text: nextDraft } })

    const staleSnapshot = await Session.get(mission.id)
    await Instance.provide({
      directory: project.path,
      fn: () =>
        Session.mergeMetadata({
          sessionID: mission.id,
          patch: {
            mission: { ...(staleSnapshot.metadata!.mission as object), description: "Latest sibling metadata" },
          },
        }),
    })
    await Instance.provide({
      directory: project.path,
      fn: () => setMissionPendingPrompt({ session: staleSnapshot, pendingPrompt: { text: nextDraft } }),
    })
    expect((await Session.get(mission.id)).metadata!.mission).toMatchObject({
      description: "Latest sibling metadata",
      pendingPrompt: { text: nextDraft },
    })

    for (const reason of ["changed", "missing"] as const) {
      await updateDraft(`Captured draft before ${reason} competition.`)
      const requestID = `draft-race-${reason}`
      const winningText = `Exact current draft after ${reason} competition.`
      const before = await Session.get(mission.id)
      {
        using _before = MissionExecutionClosureTestHooks.installBeforeOperatorWakeBundleCommit(async (admission) => {
          if (admission.requestID === requestID) await updateDraft(reason === "changed" ? winningText : undefined)
        })
        const conflict = await request("dispatch", { requestID, model: "dispatch-replay/changed" })
        expect(conflict).toMatchObject({
          status: 409,
          body: {
            name: "MissionDispatchDraftConflictError",
            data: { missionID: mission.missionID, sessionID: mission.id, requestID, reason },
          },
        })
      }
      expect((await Session.get(mission.id)).metadata!.configOverlay).toEqual(before.metadata!.configOverlay)
      if (reason === "missing") await updateDraft(winningText)
      const accepted = await request("dispatch", { requestID, model: "dispatch-replay/changed" })
      const acceptedMessages = (await Session.messages({ sessionID: mission.id })).filter(
        (entry) =>
          entry.info.role === "user" &&
          (entry.info.extra?.wake_reason as { requestID?: string })?.requestID === requestID,
      )
      expect({
        accepted,
        texts: acceptedMessages.map((entry) =>
          entry.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])),
        ),
      }).toEqual({ accepted: first, texts: [[winningText]] })
      expect((await Session.get(mission.id)).metadata?.mission).toMatchObject({
        draftDispatched: { version: 1, requestID: input.requestID },
      })
    }

    const supplement = {
      text: "Use the attached night shift figures.",
      attachments: [{ filename: "shift.txt", mime: "text/plain", data: btoa("East: 17") }],
    }
    const supplemented = { requestID: "reviewed-with-file", model, expectedRequest: nextDraft, supplement }
    await updateDraft(nextDraft)
    expect(await request("dispatch", { ...supplemented, expectedRequest: laterDraft })).toMatchObject({
      status: 409, body: { name: "MissionDispatchDraftConflictError", data: { reason: "changed" } },
    })
    const priorURL = getServerUrl()
    configure({ serverUrl: server.url.toString() })
    try {
      const receipt = await wakeMission({
        missionID: mission.missionID, directory: project.path, productPillar: "work",
        model, requestID: supplemented.requestID, reviewedRequest: nextDraft, ...supplement,
      })
      expect(receipt).toEqual(first.body)
    } finally {
      configure({ serverUrl: priorURL })
    }
    expect(await request("dispatch", supplemented)).toEqual(first)
    const submitted = (await Session.messages({ sessionID: mission.id })).filter(({ info }) =>
      info.role === "user" && (info.extra?.wake_reason as { requestID?: string })?.requestID === supplemented.requestID,
    )
    expect(submitted.map(({ parts }) => parts.map(part => part.type === "text" ? part.text : part))).toMatchObject([
      [`${nextDraft}\n\n${supplement.text}`, { type: "file", filename: "shift.txt", mime: "text/plain", presentation: "attachment-index" }],
    ])
    expect(await request("dispatch", {
      ...supplemented, supplement: { ...supplement, attachments: [{ ...supplement.attachments[0], data: btoa("East: 18") }] },
    })).toMatchObject({ status: 409, body: { name: "MissionExecutionWakeInputConflictError" } })

    await updateDraft("Accepted before activation.")
    let activationFacts: unknown
    {
      let activationMessageID: string | undefined
      using _before = MissionExecutionClosureTestHooks.installBeforeOperatorWakeBundleCommit(({ requestID, admission }) => {
        if (requestID === "activation-race") activationMessageID = admission.messageID
      })
      using _activation = SessionWake.TestHooks.installBeforeWakeLoopActivation(async ({ sessionID, messageID }) => {
        if (sessionID !== mission.id || messageID !== activationMessageID) return
        const current = await Session.get(mission.id)
        activationFacts = {
          draftDisposition: missionPendingPrompt(current) ? "pending" : "consumed",
          closureState: currentMissionExecutionClosure(mission.id)?.state,
          acceptedTexts: (await Session.messages({ sessionID: mission.id })).flatMap((entry) =>
            entry.info.role === "user" &&
            (entry.info.extra?.wake_reason as { requestID?: string })?.requestID === "activation-race"
              ? entry.parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
              : [],
          ),
        }
        await updateDraft(nextDraft)
      })
      // The process-wide hook also observes an unrelated project's exact retry.
      expect(await request("dispatch", input, otherProject.path)).toMatchObject({
        status: 200,
        body: { sessionID: otherMission.id },
      })
      expect(await request("dispatch", { requestID: "activation-race", model })).toEqual(first)
    }
    expect({ activationFacts, draft: missionPendingPrompt(await Session.get(mission.id)) }).toEqual({
      activationFacts: {
        draftDisposition: "consumed",
        closureState: "opened",
        acceptedTexts: ["Accepted before activation."],
      },
      draft: { text: nextDraft },
    })
    await Instance.provide({
      directory: project.path,
      fn: () => Config.updateProjectPatch({
        model: "dispatch-replay/changed",
        provider: { "dispatch-replay": { models: { base: null } } },
      }),
    })
    // Reopen the database after retiring the model that accepted this draft.
    await Instance.disposeAll()
    await Database.awaitEffectIdle(20_000)
    Database.close()
    const reopenedReplay = await request("dispatch", input)
    expect(reopenedReplay).toEqual(first)
    expect(await request("dispatch", supplemented)).toEqual(first)
    expect(missionPendingPrompt(await Session.get(mission.id))).toEqual({ text: nextDraft })
    expect(await request("dispatch", input, otherProject.path)).toEqual(parallelProjects[1]!)
    const abort = await request("abort", { surface: "api", reason: "Verify exact dispatch terminal replay" })
    const closedReplay = await request("dispatch", input)
    expect({ abort, closed: currentMissionExecutionClosure(mission.id)?.state, closedReplay }).toMatchObject({
      abort: { status: 200, body: true },
      closed: "closed",
      closedReplay: { status: 409, body: { name: "MissionExecutionWakeClosedError" } },
    })
  } finally {
    await server.stop(true)
  }
}, 60_000)
