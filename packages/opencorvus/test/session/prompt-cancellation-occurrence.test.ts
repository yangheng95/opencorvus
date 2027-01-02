import { afterEach, expect, test } from "bun:test"
import { createRightSidebarConversationSession } from "@/chat/session"
import {
  assertSessionPromptSubtreeFinished,
  awaitSessionPromptFinishedInScope,
  cancelSessionPromptInScope,
  terminateOwnedSessionPromptInScope,
} from "@/engine/cancellation-scope"
import { Identifier } from "@/id/id"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { publishSessionStatus } from "@/session/status-publication"
import { Database, eq, sql } from "@/storage/db"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { withTimeout } from "@/util/await-with-timeout"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

async function userInput(sessionID: string, pendingDelivery = false) {
  return Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    agent: "work",
    time: { created: Date.now() },
    model: { providerID: "test", modelID: "test" },
    ...(pendingDelivery ? { pendingDelivery: true } : {}),
  })
}

async function ownedInput(status?: SessionStatus.Info, finishOnAbort = true) {
  const session = await createRightSidebarConversationSession("work")
  const input = await userInput(session.id)
  const owner = SessionPromptState.start(session.id, session.directory)
  if (!owner) throw new Error("Expected the actual local Prompt owner")
  SessionStatus.beginExecutionOccurrence(session.id, input.id, owner)
  if (status) {
    await publishSessionStatus(session, status, { inputMessageID: input.id, promptGenerationOwner: owner })
  }
  let finish: ReturnType<typeof SessionPromptState.finish> | undefined
  const complete = () => (finish ??= SessionPromptState.finish(session.id, owner, session.directory))
  if (finishOnAbort) owner.addEventListener("abort", () => void complete(), { once: true })
  return { session, input, owner, finish: () => finish, complete }
}

test("an interrupt outside the project context keeps the identified prompt owner's directory and input", async () => {
  await using project = await memoryProject("scoped-interrupt-owner")
  const owned = await Instance.provide({ directory: project.path, fn: () => ownedInput({ type: "streaming" }, false) })
  const { session, input, owner } = owned
  try {
    const receipt = runOutsideInstanceContext(() => SessionPromptState.cancelOwned(session.id, undefined, owner, {
      origin: createExecutionCancellationOrigin({
        actor: "runtime", source: "runtime.prompt_owner", surface: "session",
        targetSessionID: session.id, reason: "Close the identified occurrence",
      }),
    }))
    expect(receipt).toMatchObject({ directory: session.directory, inputMessageID: input.id })
    expect(SessionPromptState.cancellationReceipt(session.id, session.directory, owner)).toBe(receipt)
    expect(owner.reason).toMatchObject({ origin: { targetSessionID: session.id } })
  } finally {
    await Instance.provide({ directory: project.path, fn: owned.complete })
  }
}, 60_000)

function inputFact(sessionID: string, inputMessageID: string) {
  const event = ProtocolStore.latestSessionOccurrenceEvent(sessionID, SessionStatus.Event.Status.type, inputMessageID)
  return { sessionID: event?.sessionID, inputMessageID: event?.payload?.inputMessageID, status: event?.payload?.status }
}

test("process shutdown settles the exact input when optional session details cannot be decoded", async () => {
  await using project = await memoryProject("shutdown-owner-identity")
  const owned = await Instance.provide({
    directory: project.path,
    fn: () => ownedInput({ type: "streaming" }),
  })
  const { session, input } = owned
  const reason = "Close the owner by durable identity"
  const { terminateCurrentProcessOwnedExecution } = await import("@/engine/writer")
  try {
    Database.use((db) =>
      db.update(SessionTable).set({ permission: sql`'['` }).where(eq(SessionTable.id, session.id)).run(),
    )
    const settlement = await terminateCurrentProcessOwnedExecution({ reason })
    try {
      expect({
        settled: settlement.sessions,
        aborted: owned.owner.aborted,
        ...inputFact(session.id, input.id),
      }).toEqual({
        settled: 1,
        aborted: true,
        sessionID: session.id,
        inputMessageID: input.id,
        status: { type: "terminal", reason: "aborted", error: reason },
      })
    } finally {
      settlement.releaseHandoff()
    }
  } finally {
    Database.use((db) =>
      db.update(SessionTable).set({ permission: session.permission ?? null }).where(eq(SessionTable.id, session.id)).run(),
    )
    await owned.complete()
  }
}, 30_000)

test("production process shutdown preserves settled inputs and cancels exact active inputs across two Projects", async () => {
  await using first = await memoryProject("shutdown-input-first")
  await using second = await memoryProject("shutdown-input-second")
  const cases: Array<{ owned: Awaited<ReturnType<typeof ownedInput>>; expected: SessionStatus.Info }> = []
  for (const [directory, statuses] of [
    [first.path, [{ type: "idle" }, { type: "streaming" }, { type: "terminal", reason: "completed" }]],
    [
      second.path,
      [
        { type: "retry", attempt: 1, message: "Retry owned request", next: Date.now() + 100 },
        { type: "terminal", reason: "error", error: "Original provider failure" },
        undefined,
      ],
    ],
  ] as const) {
    await Instance.provide({
      directory,
      fn: async () => {
        for (const status of statuses) {
          cases.push({
            owned: await ownedInput(status),
            expected:
              status && (status.type === "idle" || status.type === "terminal")
                ? status
                : { type: "terminal", reason: "aborted", error: "shutdown exact input audit" },
          })
        }
      },
    })
  }
  const { terminateCurrentProcessOwnedExecution } = await import("@/engine/writer")
  const settlement = await terminateCurrentProcessOwnedExecution({ reason: "shutdown exact input audit" })
  try {
    await Promise.all(cases.map(({ owned }) => owned.finish()))
    expect({ settledPrompts: settlement.sessions, toolParts: settlement.toolParts }).toEqual({
      settledPrompts: 6,
      toolParts: 0,
    })
    expect(
      cases.map(({ owned }) => ({ abortedOwner: owned.owner.aborted, ...inputFact(owned.session.id, owned.input.id) })),
    ).toEqual(
      cases.map(({ owned, expected }) => ({
        abortedOwner: true,
        sessionID: owned.session.id,
        inputMessageID: owned.input.id,
        status: expected,
      })),
    )
  } finally {
    settlement.releaseHandoff()
  }
}, 60_000)

test("exact owner settlement preserves an idle input and its unconsumed durable queued successor", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const owned = await ownedInput({ type: "idle" })
      const queued = await userInput(owned.session.id, true)
      const attached = SessionPromptState.attach(owned.session.id, owned.session.directory, "reply", queued.id).catch(
        (error) => error,
      )
      const settled = await terminateOwnedSessionPromptInScope({
        session: owned.session,
        owner: owned.owner,
        origin: createExecutionCancellationOrigin({
          actor: "runtime",
          source: "process.shutdown",
          surface: "runtime",
          reason: "retain the durable queue while releasing standby",
          targetSessionID: owned.session.id,
        }),
      })
      await owned.finish()
      expect({
        settled,
        ownerAborted: owned.owner.aborted,
        original: inputFact(owned.session.id, owned.input.id),
      }).toEqual({
        settled: true,
        ownerAborted: true,
        original: { sessionID: owned.session.id, inputMessageID: owned.input.id, status: { type: "idle" } },
      })
      expect(await attached).toMatchObject({
        name: "ExecutionCancellationError",
        sessionID: owned.session.id,
        origin: { source: "process.shutdown" },
      })
      expect(
        Database.use((db) =>
          db.select({ data: MessageTable.data }).from(MessageTable).where(eq(MessageTable.id, queued.id)).get(),
        )?.data,
      ).toMatchObject({ role: "user", pendingDelivery: true })
    },
  })
}, 30_000)

for (const route of ["session", "coding/work/session"]) {
  async function abort(owned: Awaited<ReturnType<typeof ownedInput>>, idle: boolean) {
    const body = route === "session" ? undefined : idle
      ? { stopKind: "background", expectedUpdatedAt: (await Session.get(owned.session.id)).time.updated }
      : { stopKind: "foreground", expectedInputMessageID: owned.input.id }
    return Server.App().request(`/${route}/${owned.session.id}/abort`, {
      method: "POST",
      headers: { "x-opencorvus-directory": owned.session.directory, ...(body && { "content-type": "application/json" }) },
      body: JSON.stringify(body),
    })
  }

  test(`${route} public abort retains settled input history and publishes an active input cancellation`, async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        for (const status of [{ type: "idle" }, { type: "streaming" }] as const) {
          const owned = await ownedInput(status)
          if (route === "coding/work/session" && status.type === "idle") {
            await SessionPromptState.enterStandby(owned.session.id, owned.owner, { idle: true })
          }
          const response = await abort(owned, status.type === "idle")
          const body = await response.json()
          await owned.finish()
          expect({
            http: response.status,
            body,
            ownerAborted: owned.owner.aborted,
            fact: inputFact(owned.session.id, owned.input.id),
          }).toEqual({
            http: 200,
            body: true,
            ownerAborted: true,
            fact: {
              sessionID: owned.session.id,
              inputMessageID: owned.input.id,
              status:
                status.type === "idle"
                  ? status
                  : {
                      type: "terminal",
                      reason: "aborted",
                      error: route === "session" ? "session aborted" : "Work stopped",
                    },
            },
          })
        }
      },
    })
  }, 30_000)

  test(`${route} abort completes its admitted input after the request wait expires`, async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const owned = await ownedInput({ type: "streaming" }, false)
        try {
          const response = await abort(owned, false)
          const body = await response.json()
          expect({
            http: response.status,
            name: body.name,
            handle: body.data?.handle,
            aborted: owned.owner.aborted,
          }).toEqual({
            http: 409,
            name: "TaskCancellationIncompleteError",
            handle: route === "session" ? "session.abort" : "coding.work.session.abort",
            aborted: true,
          })
          const receipt = SessionPromptState.cancellationReceipt(owned.session.id, owned.session.directory)
          expect(receipt?.inputMessageID).toBe(owned.input.id)
          await owned.complete()
          await withTimeout(receipt!.reusable, 2_000, "late public cancellation receipt reuse")
          expect(inputFact(owned.session.id, owned.input.id)).toEqual({
            sessionID: owned.session.id,
            inputMessageID: owned.input.id,
            status: {
              type: "terminal",
              reason: "aborted",
              error: route === "session" ? "session aborted" : "Work stopped",
            },
          })

          const next = await userInput(owned.session.id)
          const nextOwner = SessionPromptState.start(owned.session.id, owned.session.directory)
          if (!nextOwner) throw new Error("Expected the next physical Prompt owner")
          SessionStatus.beginExecutionOccurrence(owned.session.id, next.id, nextOwner)
          await publishSessionStatus(
            owned.session,
            { type: "streaming" },
            { inputMessageID: next.id, promptGenerationOwner: nextOwner },
          )
          expect(inputFact(owned.session.id, next.id)).toEqual({
            sessionID: owned.session.id,
            inputMessageID: next.id,
            status: { type: "streaming" },
          })
          await SessionStatus.settleAcceptedExecutionOccurrence(owned.session.id, nextOwner)
          await SessionPromptState.finish(owned.session.id, nextOwner, owned.session.directory)
        } finally {
          await owned.complete()
          await awaitSessionPromptFinishedInScope({ session: owned.session, handle: "late cancellation test cleanup" })
        }
      },
    })
  }, 30_000)
}

test.each(["closing", "cancelled"])("a replacement can withdraw while the %s owner is still releasing", async phase => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const owned = await ownedInput({ type: "idle" }, false)
      const { id: sessionID, directory } = owned.session
      const generation = SessionPromptOwner.current(sessionID)!.generation
      if (phase === "closing") {
        SessionPromptState.beginTermination(sessionID, owned.owner, directory)
      } else {
        SessionPromptState.cancelOwned(sessionID, directory, owned.owner, {
          origin: createExecutionCancellationOrigin({
            actor: "runtime", source: "runtime.prompt_owner", surface: "session",
            targetSessionID: sessionID, reason: "Close this generation",
          }),
        })
      }
      const caller = new AbortController()
      const waiting = SessionPromptState.enterLoop({
        sessionID, directory, resumeExisting: false, resultMode: "reply", waitSignal: caller.signal,
      })
      const reason = new Error("Withdraw the replacement")
      caller.abort(reason)
      try {
        await expect(withTimeout(waiting, 2_000, "withdraw replacement")).rejects.toBe(reason)
        expect(SessionPromptOwner.current(sessionID)).toMatchObject({ generation, inbox_closing: true })
      } finally {
        await owned.complete()
        const entry = await waiting.catch(() => undefined)
        if (entry && "firstResult" in entry) {
          void entry.firstResult.catch(() => undefined)
          await SessionPromptState.release(sessionID)
        }
      }
      const successor = SessionPromptState.start(sessionID, directory)
      try {
        expect(successor).toBeInstanceOf(AbortSignal)
        expect(SessionPromptOwner.current(sessionID)).toMatchObject({ inbox_closing: false })
        expect(inputFact(sessionID, owned.input.id)).toMatchObject({ status: { type: "idle" } })
      } finally {
        await SessionPromptState.release(sessionID)
      }
    },
  })
}, 30_000)

test("a caller signal retains the original receipt's physical completion and idle history", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const owned = await ownedInput({ type: "idle" }, false)
      cancelSessionPromptInScope({
        session: owned.session,
        origin: createExecutionCancellationOrigin({
          actor: "runtime",
          source: "process.shutdown",
          surface: "runtime",
          reason: "release idle physical resources",
          targetSessionID: owned.session.id,
        }),
        settleBeforeReuse: true,
      })
      const receipt = SessionPromptState.cancellationReceipt(owned.session.id, owned.session.directory)
      const caller = new AbortController()
      try {
        const waiting = awaitSessionPromptFinishedInScope({
          session: owned.session,
          handle: "caller signal",
          signal: caller.signal,
          publishTerminalStatus: false,
        })
        caller.abort(new Error("request wait ended"))
        await expect(waiting).rejects.toMatchObject({
          name: "TaskCancellationIncompleteError",
          data: { handle: "caller signal", cause: "request wait ended" },
        })
        await owned.complete()
        await withTimeout(receipt!.reusable, 2_000, "caller-aborted cancellation receipt reuse")
        expect(inputFact(owned.session.id, owned.input.id)).toEqual({
          sessionID: owned.session.id,
          inputMessageID: owned.input.id,
          status: { type: "idle" },
        })
      } finally {
        await owned.complete()
        await awaitSessionPromptFinishedInScope({
          session: owned.session,
          handle: "caller signal test cleanup",
          publishTerminalStatus: false,
        })
      }
    },
  })
}, 30_000)

test("parallel exact-owner cancellations settle their original inputs after bounded waits", async () => {
  await using first = await memoryProject("late-exact-owner-first")
  await using second = await memoryProject("late-exact-owner-second")
  const results = await Promise.allSettled(
    [first, second].map((project) =>
      Instance.provide({
        directory: project.path,
        fn: async () => {
          const owned = await ownedInput({ type: "streaming" }, false)
          try {
            await expect(
              terminateOwnedSessionPromptInScope({
                session: owned.session,
                owner: owned.owner,
                inactivityTimeoutMs: 30,
                handle: "parallel exact owner",
                origin: createExecutionCancellationOrigin({
                  actor: "runtime",
                  source: "process.shutdown",
                  surface: "runtime",
                  reason: "late exact owner settlement",
                  targetSessionID: owned.session.id,
                }),
              }),
            ).rejects.toMatchObject({
              name: "TaskCancellationIncompleteError",
              data: { handle: "parallel exact owner" },
            })
            const receipt = SessionPromptState.cancellationReceipt(owned.session.id, owned.session.directory)
            await owned.complete()
            await withTimeout(receipt!.reusable, 2_000, "exact-owner late cancellation receipt reuse")
            return {
              expected: {
                sessionID: owned.session.id,
                inputMessageID: owned.input.id,
                status: { type: "terminal", reason: "aborted", error: "late exact owner settlement" },
              },
              actual: inputFact(owned.session.id, owned.input.id),
            }
          } finally {
            await owned.complete()
            await awaitSessionPromptFinishedInScope({ session: owned.session, handle: "exact owner test cleanup" })
          }
        },
      }),
    ),
  )
  for (const result of results) {
    if (result.status === "rejected") throw result.reason
    expect(result.value.actual).toEqual(result.value.expected)
  }
}, 30_000)

test("an already-aborted subtree waiter retains completion for every admitted input", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const owned = await Promise.all([ownedInput({ type: "streaming" }, false), ownedInput({ type: "idle" }, false)])
      const receipts = owned.map(
        (item) =>
          cancelSessionPromptInScope({
            session: item.session,
            origin: createExecutionCancellationOrigin({
              actor: "runtime",
              source: "process.shutdown",
              surface: "runtime",
              reason: "finish admitted subtree",
              targetSessionID: item.session.id,
            }),
            settleBeforeReuse: true,
          })!,
      )
      const caller = new AbortController()
      caller.abort(new Error("subtree request ended"))
      try {
        await expect(
          assertSessionPromptSubtreeFinished({ sessions: owned.map((item) => item.session), signal: caller.signal }),
        ).rejects.toBe(caller.signal.reason)
        await Promise.all(owned.map((item) => item.complete()))
        await withTimeout(
          Promise.all(receipts.map((receipt) => receipt.reusable)),
          2_000,
          "already-aborted subtree receipt reuse",
        )
        expect(owned.map((item) => inputFact(item.session.id, item.input.id))).toEqual(
          owned.map((item, index) => ({
            sessionID: item.session.id,
            inputMessageID: item.input.id,
            status:
              index === 0
                ? { type: "terminal", reason: "aborted", error: "finish admitted subtree" }
                : { type: "idle" },
          })),
        )
      } finally {
        await Promise.all(
          owned.map(async (item) => {
            await item.complete()
            await awaitSessionPromptFinishedInScope({ session: item.session, handle: "subtree test cleanup" })
          }),
        )
      }
    },
  })
}, 30_000)
