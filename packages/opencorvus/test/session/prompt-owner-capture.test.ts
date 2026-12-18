import { afterEach, expect, test } from "bun:test"
import { goalScope, goalScopeCandidates, resolveGoalOwner } from "../../src/continuous-goal/store"
import { acquireControlLease, currentControlLease } from "../../src/engine/control-lease"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { currentRuntimeProcessOccurrence } from "../../src/runtime/process-occurrence"
import { Session } from "../../src/session"
import { SessionLoop } from "../../src/session/loop"
import { SubagentRuntime } from "../../src/runtime/subagent-runtime"
import { memoryProject } from "../fixture/memory"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { SessionControl } from "../../src/session/control"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionPromptOwner } from "../../src/session/prompt/owner"
import { SessionPromptState } from "../../src/session/prompt/state"
import { SessionStatus } from "../../src/session/status"
import { SessionPromptOwnerTable } from "../../src/session/session.sql"
import { Database, eq } from "../../src/storage/db"
import { withTimeout } from "../../src/util/await-with-timeout"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"

afterEach(async () => {
  await Instance.disposeAll()
  await resetDatabase()
})

test("a late release for another directory preserves the live reply receipts through standby", async () => {
  await using project = await memoryProject("reply-owner")
  await using other = await memoryProject("reply-peer")
  const model = { providerID: "local-ownership", modelID: "session-prompt-owner-model" }
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID, directory } = await Session.create({ kind: "assistant", title: "Ownership after release" })
      const ask = (text: string) => SessionPrompt.prompt({
        sessionID, author: "user", agent: "chat", model, parts: [{ type: "text", text }],
      })
      const receipt = (finalMessageID: string) =>
        SubagentRuntime.verifyPromptGenerationOwner({ sessionID, finalMessageID, authority: SessionPrompt })
      const parked = Promise.withResolvers<string>()
      using standby = SessionLoop.TestHooks.installStandbyObserver(id => parked.resolve(id))
      try {
        const first = await ask("Check the draft.")
        expect(await withTimeout(parked.promise, 10_000, "first reply standby")).toBe(sessionID)
        const owner = SessionPrompt.promptOwner(sessionID)
        if (!owner) throw new Error("Expected a standby owner")
        const generation = SessionPromptOwner.current(sessionID)!.generation
        await Instance.provideProjectIdentity({ directory: other.path, fn: () =>
          SessionPromptState.release(sessionID, other.path) })
        expect(SessionPromptOwner.current(sessionID)?.generation).toBe(generation)
        expect(receipt(first.info.id)).toBe(owner)
        const second = await ask("Check the revision.")
        expect(receipt(first.info.id)).toBe(owner)
        expect(receipt(second.info.id)).toBe(owner)
        expect(SessionPromptState.latestMessageID(sessionID, owner)).toBe(second.info.id)
        expect((await Session.messages({ sessionID })).filter(row => row.info.role === "assistant")
          .map(row => row.info.id)).toEqual([first.info.id, second.info.id])
      } finally {
        await SessionPrompt.release(sessionID, directory)
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 90_000)

test.each(["capture", "cancellation"])("a rejected owner notification during %s releases the generation for retry", async phase => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID, directory } = await Session.create({ kind: "assistant", title: "Retry admission" })
    const failure = new Error("Conflicting generation notification")
    const events: string[] = []
    let settled!: Promise<void>
    const enter = () => SessionPromptState.enterLoop({ sessionID, directory, resumeExisting: false, resultMode: "reply" })
    try {
      await expect(SessionPromptState.withPromptOwnerCapture(sessionID, (owner, _, generation) => {
        expect(SessionPromptOwner.current(sessionID)?.generation).toBe(generation)
        settled = SessionPromptState.waitForOwnedFinish(sessionID, directory, owner)
        events.push("captured")
        if (phase === "cancellation") {
          SessionPromptState.cancelOwned(sessionID, directory, owner, { origin: {
            actor: "runtime", source: "runtime.prompt_owner", surface: "session", reason: failure.message,
            requestID: Identifier.ascending("message"), targetSessionID: sessionID,
          } })
        }
        throw failure
      }, enter, undefined, () => ({
        [Symbol.dispose]() { events.push("released") },
      }))).rejects.toBe(failure)
      expect(events).toEqual(["captured", "released"])
      await withTimeout(settled, 2_000, "failed admission cleanup")
      const retry = await enter()
      if ("existingOwner" in retry) throw new Error("Expected a new local generation")
      void retry.firstResult.catch(() => undefined)
      expect(retry.startedOwner).toBe(true)
      expect(SessionPromptOwner.current(sessionID)?.generation).toBe(SessionPromptState.localOwnerGeneration(sessionID, directory))
    } finally {
      await SessionPromptState.release(sessionID, directory)
    }
  } })
}, 30_000)

test("one loop admission reports its owner once with the actual role of each waiter", async () => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID, directory } = await Session.create({ kind: "assistant", title: "Capture admission" })
    const roles: Array<[string, boolean, string]> = []
    const enter = (name: string) => SessionPromptState.withPromptOwnerCapture(
      sessionID, (_, started, generation) => roles.push([name, started, generation]),
      () => SessionPromptState.enterLoop({ sessionID, directory, resumeExisting: false, resultMode: "reply" }),
    )
    try {
      for (const name of ["driver", "observer"]) {
        const admission = await enter(name)
        if ("existingOwner" in admission) throw new Error("Expected a local reply waiter")
        void admission.firstResult.catch(() => undefined)
      }
      const generation = SessionPromptOwner.current(sessionID)!.generation
      const rejected = new Error("Observer declined")
      await expect(SessionPromptState.withPromptOwnerCapture(sessionID, () => { throw rejected },
        () => SessionPromptState.enterLoop({ sessionID, directory, resumeExisting: false, resultMode: "reply" }),
      )).rejects.toBe(rejected)
      expect(SessionPromptOwner.current(sessionID)?.generation).toBe(generation)
      expect(roles).toEqual([["driver", true, generation], ["observer", false, generation]])
    } finally {
      await SessionPromptState.release(sessionID, directory)
    }
  } })
}, 30_000)

test("prompt owner capture maps concurrent async Session starts to their exact target Sessions", async () => {
  await using project = await tmpdir({ git: true })
  try {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const target = await Session.create({ kind: "assistant", title: "Target prompt owner" })
        const unrelated = await Session.create({ kind: "assistant", title: "Unrelated prompt owner" })
        const targetCaptures: AbortSignal[] = []
        const unrelatedCaptures: AbortSignal[] = []
        const checked: Array<string | undefined> = []
        const bound: AbortSignal[] = []
        const released: AbortSignal[] = []
        let targetOwner: AbortSignal | undefined
        let unrelatedOwner: AbortSignal | undefined

        try {
          await SessionPromptState.withPromptOwnerCapture(
            target.id,
            (owner) => targetCaptures.push(owner),
            async () => {
              await Promise.resolve()
              unrelatedOwner = SessionPromptState.start(unrelated.id, project.path)
              await Promise.resolve()
              targetOwner = SessionPromptState.start(target.id, project.path)
            },
            db => { checked.push(SessionPromptOwner.currentInTransaction(db, unrelated.id)?.generation) },
            owner => {
              bound.push(owner)
              return { [Symbol.dispose]() { released.push(owner) } }
            },
          )

          SessionPromptState.withPromptOwnerCapture(
            unrelated.id,
            (owner) => unrelatedCaptures.push(owner),
            () => SessionPromptState.capturePromptOwner(unrelated.id, project.path),
          )

          if (!targetOwner || !unrelatedOwner) throw new Error("Expected both prompt owners to start")
          expect({ targetCaptures, unrelatedCaptures }).toEqual({
            targetCaptures: [targetOwner],
            unrelatedCaptures: [unrelatedOwner],
          })
          expect(checked).toEqual([SessionPromptOwner.current(unrelated.id)!.generation])
        } finally {
          await SessionPromptState.release(target.id)
          await SessionPromptState.release(unrelated.id)
        }
        for (const owners of [bound, released]) {
          expect(owners).toHaveLength(1)
          expect(owners[0]).toBe(targetOwner)
        }
      },
    })
  } finally {
    await Instance.disposeAll()
  }
}, 30_000)

test("one prompt generation keeps its exact input across steps, standby, handoff and replacement", async () => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Cross-process activity" })
      const sessionID = session.id
      const goal = resolveGoalOwner({ kind: "chat", id: sessionID })
      const input = () => Session.updateMessage({
        id: Identifier.ascending("message"),
        role: "user",
        sessionID,
        author: "user",
        time: { created: Date.now() },
        agent: "assistant",
        model: { providerID: "test", modelID: "test" },
      })
      const first = await input()
      const owner = SessionPromptState.start(sessionID, project.path)!
      const original = SessionPromptOwner.current(sessionID)!
      try {
        SessionPromptState.beginExecutionOccurrence(sessionID, first.id, owner)
        SessionStatus.markContinuingPromptGeneration(sessionID, owner)
        expect(SessionPromptOwner.activeExecution(sessionID)).toMatchObject({
          authority: { generation: original.generation },
          observation: "exact_live",
          inputMessageID: first.id,
        })
        expect(goalScopeCandidates(goalScope(goal), new Set())).toEqual([{ id: sessionID, execution: 1, inbox: 0 }])
        const assistant = await Session.beginAssistantReply({
          id: Identifier.ascending("message"),
          sessionID,
          role: "assistant",
          author: "assistant",
          parentID: first.id,
          acceptedInputMessageIDs: [first.id],
          agent: "assistant",
          modelID: "test",
          providerID: "test",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now() },
        })
        expect(SessionPromptOwner.activeExecution(sessionID)).toMatchObject({
          assistantMessageID: assistant.id, inputMessageID: first.id,
        })
        if (assistant.role !== "assistant") throw new Error("Expected a persisted assistant step")
        assistant.finish = "tool-calls"
        assistant.time.completed = Date.now()
        await Session.updateMessage(assistant)
        expect(SessionPromptOwner.activeExecution(sessionID)?.inputMessageID).toBe(first.id)
        const second = await input()
        expect(SessionPromptOwner.activeExecution(sessionID)?.inputMessageID).toBe(first.id)
        SessionPromptState.beginExecutionOccurrence(sessionID, second.id, owner)
        expect(SessionPromptOwner.activeExecution(sessionID)?.inputMessageID).toBe(second.id)
        await SessionPromptState.enterStandby(sessionID, owner)
        expect(SessionPromptOwner.current(sessionID)).toMatchObject({
          generation: original.generation, active_input_message_id: null, inbox_closing: false,
        })
        SessionPromptState.beginExecutionOccurrence(sessionID, second.id, owner)
        expect(SessionPromptOwner.activeExecution(sessionID)?.inputMessageID).toBe(second.id)
        SessionPromptState.beginTermination(sessionID, owner)
        expect(SessionPromptOwner.current(sessionID)).toMatchObject({ active_input_message_id: null, inbox_closing: true })
        await SessionPromptState.release(sessionID)
        const successor = SessionPromptState.start(sessionID, project.path)!
        SessionPromptState.beginExecutionOccurrence(sessionID, second.id, successor)
        expect(() => SessionPromptOwner.setExecutionInput(original, null)).toThrow(SessionPromptOwner.GenerationLostError)
        expect(SessionPromptOwner.activeExecution(sessionID)).toMatchObject({
          authority: { generation: SessionPromptState.localOwnerGeneration(sessionID, project.path) },
          inputMessageID: second.id,
        })
      } finally {
        await SessionPromptState.release(sessionID)
      }
    },
  })
}, 60_000)

test("physical takeover frees only the dead generation's own Session compaction work", async () => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Interrupted summary" })
      const peer = await Session.create({ kind: "assistant", title: "Independent summary" })
      const processOwner = currentRuntimeProcessOccurrence()
      const prior = {
        session_id: session.id,
        project_id: session.projectID,
        directory: session.directory,
        generation: Identifier.ascending("call"),
        owner_pid: processOwner.pid,
        owner_process_instance_id: `retired-${processOwner.processInstanceID}`,
        owner_occurrence_id: Identifier.ascending("call"),
        time_acquired: Date.now(),
      }
      Database.immediateTransaction((db) => db.insert(SessionPromptOwnerTable).values(prior).run())
      const claim = (sessionID: string, kind: "manual_summarize" | "compaction_request", ownerOccurrenceID: string) => {
        const control = SessionControl.create({ sessionID, kind, payload: { source_user_message_id: Identifier.ascending("message") } })
        const input = { target: "session_control" as const, targetID: control.id, ownerOccurrenceID, leaseMilliseconds: 120_000 }
        const { lease } = acquireControlLease({ ...input, now: Date.now() })
        return { input, lease }
      }
      const manual = claim(session.id, "manual_summarize", prior.generation)
      const automatic = claim(session.id, "compaction_request", prior.generation)
      const otherGeneration = claim(session.id, "manual_summarize", Identifier.ascending("call"))
      const otherSession = claim(peer.id, "compaction_request", prior.generation)
      using _observation = SessionPromptOwner.TestHooks.installOwnerObservation(() => "dead_or_reused")
      const next = SessionPromptOwner.acquire({
        sessionID: session.id,
        projectID: session.projectID,
        directory: session.directory,
      })
      if (!next.acquired) throw new Error("Expected the successor to own the recovered Session")
      for (const { input, lease } of [manual, automatic]) {
        const now = Date.now()
        expect(now).toBeLessThan(lease.expires_at)
        expect(acquireControlLease({ ...input, ownerOccurrenceID: next.authority.generation, now })).toMatchObject({
          acquired: true,
          lease: { target_id: input.targetID, owner_occurrence_id: next.authority.generation },
        })
        expect(SessionControl.get(input.targetID)?.status).toBe("pending")
      }
      for (const { input, lease } of [otherGeneration, otherSession]) {
        expect(currentControlLease(input.target, input.targetID)).toEqual(lease)
      }
    },
  })
}, 30_000)

test("prompt owner acquisition reobserves a changed exact authority before deciding its winner", async () => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Prompt owner observation race" })
      const processOwner = currentRuntimeProcessOccurrence()
      const first = {
        session_id: session.id,
        project_id: session.projectID,
        directory: session.directory,
        generation: Identifier.ascending("call"),
        owner_pid: processOwner.pid,
        owner_process_instance_id: `superseded-${processOwner.processInstanceID}`,
        owner_occurrence_id: Identifier.ascending("call"),
        time_acquired: Date.now(),
      }
      const second = {
        ...first,
        inbox_wake_seq: 0,
        inbox_closing: false,
        active_input_message_id: null,
        generation: Identifier.ascending("call"),
        owner_process_instance_id: `current-${processOwner.processInstanceID}`,
        owner_occurrence_id: Identifier.ascending("call"),
        time_acquired: first.time_acquired + 1,
      }
      Database.immediateTransaction((db) => db.insert(SessionPromptOwnerTable).values(first).run())
      const observed: string[] = []
      using _observation = SessionPromptOwner.TestHooks.installOwnerObservation((authority) => {
        observed.push(authority.generation)
        if (authority.generation === first.generation) {
          Database.immediateTransaction((db) => {
            db.delete(SessionPromptOwnerTable).where(eq(SessionPromptOwnerTable.session_id, session.id)).run()
            db.insert(SessionPromptOwnerTable).values(second).run()
          })
          return "dead_or_reused"
        }
        return "exact_live"
      })

      const admission = SessionPromptOwner.acquire({
        sessionID: session.id,
        projectID: session.projectID,
        directory: session.directory,
      })

      expect({
        admission,
        observed,
        current: SessionPromptOwner.current(session.id),
      }).toEqual({
        admission: { acquired: false, authority: second, observation: "exact_live" },
        observed: [first.generation, second.generation],
        current: second,
      })
      expect(await SessionPrompt.drainInbox(session.id, () => 1)).toBe("handed_off")
    },
  })
}, 30_000)
