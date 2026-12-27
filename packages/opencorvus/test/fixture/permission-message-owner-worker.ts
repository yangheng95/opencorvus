import fs from "node:fs/promises"
import { setTimeout as pause } from "node:timers/promises"
import { Instance, runOutsideInstanceContext } from "../../src/project/instance"
import { declareNativeTaskProcessDeployment } from "../../src/runtime/task-process-deployment"
import { SessionLoop } from "../../src/session/prompt"
import { SessionPromptOwner } from "../../src/session/prompt/owner"
import { SessionPromptState } from "../../src/session/prompt/state"
import { MessageStore } from "../../src/session/message-store"
import { Database } from "../../src/storage/db"
import { permissionMessageResult } from "./permission-message-result"
import { completedReadResult, openResultRecoveryMission } from "./completed-read-result"
import { PermissionAuthority } from "../../src/permission/authority"
import { recoverMissionProcessSession } from "../../src/mission/process-recovery"
import { SessionWake } from "../../src/session/wake"
import { installDefaultControlPlaneToolLoaders } from "../../src/tool/control-plane-tool-composition"

const [mode, directory, filePath, stateFile] = process.argv.slice(2)
if (!mode || !directory || !filePath || !stateFile) throw new Error("Exact owned process inputs required")
declareNativeTaskProcessDeployment()
installDefaultControlPlaneToolLoaders()
await Instance.provide({
  directory,
  fn: async () => {
    if (mode === "command-cut") {
      const { Session } = await import("../../src/session")
      const { SessionPrompt } = await import("../../src/session/prompt")
      const { Bus } = await import("../../src/bus")
      const model = JSON.parse(await fs.readFile(stateFile, "utf8"))
      const session = await Session.create({ kind: "assistant", title: "Resume approved command" })
      const asked = Promise.withResolvers<PermissionAuthority.Request>()
      Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
        if (properties.sessionID === session.id) asked.resolve(properties)
      })
      const response = SessionPrompt.prompt({
        sessionID: session.id, author: "user", agent: "coding", model,
        parts: [{ type: "text", text: "Record the approved command and report its output." }],
      })
      const request = await Promise.race([
        asked.promise,
        response.then(() => { throw new Error("The turn finished before requesting command approval") }),
      ])
      const queued = await SessionPrompt.prompt({
        sessionID: session.id, author: "user", agent: "coding", model, noReply: true,
        parts: [{ type: "text", text: 'Use @skill("later-review") in the next turn.' }],
      })
      await fs.writeFile(stateFile, JSON.stringify({ request, queuedID: queued.info.id, owner: SessionPromptOwner.current(session.id) }))
      process.exit(86)
    }
    if (mode === "decide") {
      const ids: string[] = JSON.parse(await fs.readFile(stateFile, "utf8"))
      const pending = await PermissionAuthority.list()
      const requests = ids.map(id => pending.find(request => request.id === id)!)
      const owner = SessionPromptOwner.observeCurrent(requests[0]!.sessionID)
      const outcomes: { requestID: string; decision: string; id: string }[] = []
      for (const [index, decision] of (["allow_once", "deny", "stale"] as const).entries()) {
        const requestID = requests[index]!.id
        const resolved = decision === "stale"
          ? await PermissionAuthority.settleStale(requestID, "No longer current")
          : await PermissionAuthority.reply({ requestID, decision, actorID: "peer-operator", autoReply: false })
        outcomes.push({ requestID, decision: resolved.decision, id: resolved.eventID })
      }
      await fs.writeFile(stateFile, JSON.stringify({ owner, outcomes }))
      return
    }
    if (mode === "standalone-inspect") {
      const { request, pending } = JSON.parse(await fs.readFile(stateFile, "utf8"))
      const { sessionID, messageID } = PermissionAuthority.Request.parse(request)
      const observed = SessionPromptOwner.observeCurrent(sessionID)
      const { assertStartedTaskProjectRecoverySucceeded, recoverStartedTaskExecutions } = await import("../../src/engine/host-recovery")
      const recovery = assertStartedTaskProjectRecoverySucceeded(await runOutsideInstanceContext(() =>
        recoverStartedTaskExecutions({ scopeProjectWorktree: process.env.OPENCORVUS_PROJECT_DIR }),
      ))
      const terminalized = await SessionLoop.terminalizeRecoveredIncompleteAssistant(sessionID)
      const parts = await MessageStore.parts(messageID)
      const status = (callID: string) => parts.find(part => part.type === "tool" && part.callID === callID)
      const result = {
        observation: observed?.observation,
        recoveredProjects: recovery.initialized,
        terminalized,
        approved: status(request.toolCallID),
        undecided: status(pending.toolCallID),
        lost: status("lost-read"),
        pending: (await PermissionAuthority.list()).map(item => item.id),
        unfinished: SessionPromptOwner.unfinishedAssistantMessageIDs(sessionID),
      }
      process.stdout.write(JSON.stringify(result))
      return
    }
    if (mode === "mission-cut" || mode === "standalone-cut") {
      const mission = mode === "mission-cut" ? await openResultRecoveryMission() : undefined
      const value = await permissionMessageResult(filePath, mission)
      if (!mission) await value.processor.ensureToolPart("lost-read", "read", { filePath })
      const requested = Promise.withResolvers<PermissionAuthority.Request>()
      void completedReadResult({
        mode: "ask",
        filePath,
        session: value.session,
        message: value.assistant,
        approve: async (request) => {
          requested.resolve(request)
          await new Promise(() => {})
        },
      }).catch(() => undefined)
      const pending = await requested.promise
      const abort = SessionPromptState.start(value.session.id, directory)
      if (!abort) throw new Error("Actual Prompt owner required")
      SessionPromptState.bindMessageOwner(value.session.id, value.assistant.id, abort)
      const state = { request: value.request, pending, owner: SessionPromptOwner.current(value.session.id), pid: process.pid }
      await fs.writeFile(stateFile, JSON.stringify(state), { flag: "wx" })
      process.stdout.write(JSON.stringify(state))
      process.exit(86)
    }
    if (mode === "hold") {
      const value = await permissionMessageResult(filePath)
      const abort = SessionPromptState.start(value.session.id, directory)
      if (!abort) throw new Error("Actual prompt owner required")
      SessionPromptState.bindMessageOwner(value.session.id, value.assistant.id, abort)
      try {
        await fs.writeFile(
          stateFile,
          JSON.stringify({
            request: value.request,
            owner: SessionPromptOwner.current(value.session.id),
            pid: process.pid,
          }),
          { flag: "wx" },
        )
        for await (const input of process.stdin) {
          if (input.length > 0) break
        }
      } finally {
        await SessionPromptState.finish(value.session.id, abort, directory)
      }
      return
    }
    if (mode !== "inspect" && mode !== "inspect-mission") throw new Error(`Unexpected owner probe mode ${mode}`)
    const state = JSON.parse(await fs.readFile(stateFile, "utf8"))
    const identity = { sessionID: state.request.sessionID, messageID: state.request.messageID }
    const before = await MessageStore.get(identity)
    const observed = SessionPromptOwner.observeCurrent(identity.sessionID)
    using wake =
      mode === "inspect-mission" ? SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined) : undefined
    let outcome: unknown
    try {
      outcome = await Promise.race([
        SessionLoop.resumePermissionContinuation(state.request),
        pause(5_000).then(() => ({ observation: "continuation-still-pending" })),
      ])
    } catch (error) {
      outcome = { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }
    }
    const after = await MessageStore.get(identity)
    let missionRecovery: unknown
    if (mode === "inspect-mission") {
      try {
        missionRecovery = await recoverMissionProcessSession(identity.sessionID)
      } catch (error) {
        missionRecovery = { error: error instanceof Error ? error.message : String(error) }
      }
    }
    const evidence = {
      state,
      observed,
      outcome,
      before,
      after,
      currentOwner: SessionPromptOwner.current(identity.sessionID),
      missionRecovery,
    }
    // The inspector observes a held peer; never join that peer's open Turn just
    // to publish the observation. Its owned process is the bounded probe scope.
    await new Promise<void>((resolve) => process.stdout.write(JSON.stringify(evidence), () => resolve()))
    process.exit(0)
  },
})
await Instance.disposeAll()
Database.close()
