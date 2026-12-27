import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { setTimeout as pause } from "node:timers/promises"
import { createManagedTemporaryDirectory, removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import { Instance } from "../../src/project/instance"
import { Config } from "../../src/config/config"
import { Bus } from "../../src/bus"
import { PermissionAuthority } from "../../src/permission/authority"
import { Session } from "../../src/session"
import { SessionPrompt } from "../../src/session/prompt"
import { createExecutionCancellationOrigin } from "../../src/session/prompt/cancellation"
import { SessionPromptState } from "../../src/session/prompt/state"
import { SessionPromptOwner } from "../../src/session/prompt/owner"
import { SessionLoop } from "../../src/session/loop"
import * as ToolSurface from "../../src/tool/surface-resolver"
import { MessageStore } from "../../src/session/message-store"
import { Message } from "../../src/session/message"
import { Identifier } from "../../src/id/id"
import { withTimeout } from "../../src/util/await-with-timeout"
import { recordProviderActivityEvent } from "../../src/session/provider-activity-facts"
import { completedReadResult, resultRecoveryModel } from "../fixture/completed-read-result"
import { Database } from "../../src/storage/db"
import { ToolPartProgressTable } from "../../src/session/session.sql"
import { startControlledStreamingProvider, writeControlledProject } from "../fixture/controlled-streaming-provider"
import { permissionMessageResult } from "../fixture/permission-message-result"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

async function withSource(body: (scope: string, filePath: string) => Promise<void>) {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Isolated test runtime required")
  const scope = await createManagedTemporaryDirectory(root, "permission-message-")
  try {
    const filePath = path.join(scope, "source.txt")
    await fs.writeFile(filePath, "Permission recovery belongs to its complete message.\n")
    await body(scope, filePath)
  } finally {
    await removeManagedDirectoryTree(scope)
  }
}

async function configureProvider(apiURL: string) {
  const model = resultRecoveryModel
  await Config.updateProjectPatch({
    model: `${model.providerID}/${model.id}`,
    provider: {
      [model.providerID]: {
        name: "Recovery streaming contract",
        npm: "@ai-sdk/openai-compatible",
        api: apiURL,
        models: {
          [model.id]: {
            name: "Recovery streaming contract",
            tool_call: true,
            modalities: { input: ["text"], output: ["text"] },
            limit: { context: 1000000, output: 4096 },
          },
        },
      },
    },
  })
}

test("a settled invocation leaves its message available for the remaining accepted Tool", async () => {
  await using project = await memoryProject()
  await withSource(async (_scope, filePath) => {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const first = await permissionMessageResult(filePath)
        const asked = Promise.withResolvers<PermissionAuthority.Request>()
        const decision = Promise.withResolvers<void>()
        const pending = completedReadResult({
          mode: "ask",
          filePath,
          session: first.session,
          message: first.assistant,
          approve: async (request) => {
            asked.resolve(request)
            await decision.promise
            await PermissionAuthority.reply({
              requestID: request.id,
              decision: "allow_once",
              actorID: "remaining-tool-contract", autoReply: false,
            })
          },
        })
        const request = await asked.promise
        const identity = { sessionID: first.session.id, messageID: first.assistant.id }
        const before = await MessageStore.get(identity)
        let outcome: unknown
        try {
          outcome = await SessionLoop.resumePermissionContinuation(first.request)
        } catch (error) {
          outcome = { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }
        }
        const after = await MessageStore.get(identity)
        console.log(
          "permission-message-evidence " + JSON.stringify({ scenario: "remaining-tool", outcome, before, after }),
        )
        try {
          expect(outcome).toBe("resumed")
          expect(after.info).toEqual(before.info)
          const active = MessageStore.toolInvocation({ ...identity, callID: request.toolCallID })
          const settled = MessageStore.toolInvocation({ ...identity, callID: first.callID })
          expect(active.info).toEqual(before.info)
          expect(active.toolPart).toMatchObject({ callID: request.toolCallID, state: { status: "running" } })
          expect(settled.toolPart).toMatchObject({ id: first.part.id, state: { status: "completed", output: first.result.output } })
          expect(MessageStore.info({ sessionID: identity.sessionID, messageID: first.assistant.parentID }))
            .toMatchObject({ role: "user", id: first.assistant.parentID })
          expect(after.parts.find((part) => part.type === "tool" && part.callID === request.toolCallID)).toMatchObject({
            state: { status: "running" },
          })
        } finally {
          decision.resolve()
        }
        const second = await pending
        await second.processor.completeRecoveredToolPart({
          toolCallID: second.callID,
          toolInput: second.args,
          output: {
            ...second.result,
            attachments: second.result.attachments?.map(attachment => Message.FilePart.parse(attachment)),
          },
        })
        expect(
          (await MessageStore.parts(first.assistant.id))
            .filter((part) => part.type === "tool")
            .map((part) => part.state.status),
        ).toEqual(["completed", "completed"])
        expect([first.executeCount(), second.executeCount()]).toEqual([1, 1])
      },
    })
  })
}, 60_000)

for (const abandonedProvider of [false, true]) {
  test(`successful peer receipts settle before a fresh streaming Turn executes its own Tool (interrupted Provider: ${abandonedProvider})`, async () => {
    await using project = await memoryProject()
    await withSource(async (_scope, filePath) => {
      const provider = startControlledStreamingProvider({
        promptToolCalls: [{
          name: "read",
          arguments: { filePath, offset: 1, limit: 1 },
        }],
      })
      const release = setInterval(() => {
        for (const request of provider.requests) request.release()
      }, 5)
      try {
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            await configureProvider(provider.apiURL)
            const first = await permissionMessageResult(filePath)
            const second = await completedReadResult({
              mode: "ask",
              filePath,
              session: first.session,
              message: first.assistant,
            })
            if (abandonedProvider)
              recordProviderActivityEvent(first.assistant.id, {
                type: "started",
                id: Identifier.ascending("part"),
                ts: Date.now(),
                sessionID: first.session.id,
                provider: first.assistant.providerID,
                model: first.assistant.modelID,
              })
            const stop = Bus.subscribe(PermissionAuthority.Event.Asked, async ({ properties }) => {
              if (properties.sessionID === first.session.id)
                await PermissionAuthority.reply({
                  requestID: properties.id,
                  decision: "allow_once",
                  actorID: "new-streaming-tool-contract", autoReply: false,
                })
            })
            try {
              expect(await SessionLoop.resumePermissionContinuation(first.request)).toBe("resumed")
              const messages = await Session.messages({ sessionID: first.session.id })
              const recovered = messages.find((message) => message.info.id === first.assistant.id)!
              const nextTool = messages
                .flatMap((message) => message.parts)
                .find((part) => part.type === "tool" && part.callID === "call_controlled_recovery_next")
              console.log(
                "permission-message-evidence " +
                  JSON.stringify({
                    scenario: "fresh-streaming-tool",
                    abandonedProvider,
                    messages,
                    requests: provider.requests.map((request) => ({ kind: request.kind, body: request.body })),
                  }),
              )
              expect(recovered.parts.filter((part) => part.type === "tool").map((part) => part.state.status)).toEqual([
                "completed",
                "completed",
              ])
              if (recovered.info.role !== "assistant") throw new Error("Expected the recovered assistant")
              expect(recovered.info.time.completed).toBeNumber()
              expect(recovered.info.finish).toBe(
                abandonedProvider ? "error" : "tool-calls",
              )
              expect(nextTool).toMatchObject({
                type: "tool",
                state: { status: "completed", output: first.result.output },
              })
              expect(
                messages
                  .flatMap((message) => message.parts)
                  .filter((part) => part.type === "text")
                  .map((part) => part.text),
              ).toContain("provider reply 2")
              expect([first.executeCount(), second.executeCount()]).toEqual([1, 1])
              expect(provider.promptRequests().map((request) => (request.body as { stream: boolean }).stream)).toEqual([
                true,
                true,
              ])
            } finally {
              stop()
            }
          },
        })
      } finally {
        clearInterval(release)
        await provider.server.stop(true)
      }
    })
  }, 120_000)
}

test("an approval arriving during owner release is recovered through a new physical generation", async () => {
  await using project = await memoryProject()
  await withSource(async (_scope, filePath) => {
    const provider = startControlledStreamingProvider()
    const release = setInterval(() => {
      for (const request of provider.requests) request.release()
    }, 5)
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await configureProvider(provider.apiURL)
          const first = await permissionMessageResult(filePath)
          const asked = Promise.withResolvers<PermissionAuthority.Request>(),
            decision = Promise.withResolvers<void>()
          const secondResult = completedReadResult({
            mode: "ask",
            filePath,
            session: first.session,
            message: first.assistant,
            approve: async (request) => {
              asked.resolve(request)
              await decision.promise
              await PermissionAuthority.reply({
                requestID: request.id,
                decision: "allow_once",
                actorID: "release-window", autoReply: false,
              })
            },
          })
          const secondRequest = await asked.promise
          let intercepted = false
          let peerOutcome: unknown
          const generations: string[] = []
          const finish = SessionPromptState.finish
          using boundary = spyOn(SessionPromptState, "finish").mockImplementation(
            async (sessionID, abort, directory, reason) => {
              if (sessionID === first.session.id && !intercepted) {
                intercepted = true
                generations.push(SessionPromptOwner.current(sessionID)!.generation)
                decision.resolve()
                await secondResult
                peerOutcome = await SessionLoop.resumePermissionContinuation(secondRequest)
              }
              return finish(sessionID, abort, directory, reason)
            },
          )
          const stop = Bus.subscribe(Message.Event.Created, ({ properties }) => {
            if (properties.info.sessionID !== first.session.id || properties.info.role !== "assistant") return
            const owner = SessionPromptOwner.current(first.session.id)
            if (owner && !generations.includes(owner.generation)) generations.push(owner.generation)
          })
          try {
            expect(await SessionLoop.resumePermissionContinuation(first.request)).toBe("resumed")
            const messages = await Session.messages({ sessionID: first.session.id })
            console.log(
              "permission-message-evidence " +
                JSON.stringify({ scenario: "approval-during-release", peerOutcome, generations, messages }),
            )
            expect(peerOutcome).toBe("live")
            expect(new Set(generations).size).toBe(2)
            expect(
              messages
                .find((message) => message.info.id === first.assistant.id)
                ?.parts.filter((part) => part.type === "tool")
                .map((part) => part.state.status),
            ).toEqual(["completed", "completed"])
            expect(provider.promptRequests().map((request) => (request.body as { stream: boolean }).stream)).toEqual([
              true,
            ])
            expect((await secondResult).executeCount()).toBe(1)
          } finally {
            stop()
            decision.resolve()
            await secondResult
          }
        },
      })
    } finally {
      clearInterval(release)
      await provider.server.stop(true)
    }
  })
}, 120_000)

test("a caller attaching during a resumed reply receives its own next turn", async () => {
  await using project = await memoryProject()
  await withSource(async (_scope, filePath) => {
    const provider = startControlledStreamingProvider()
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await configureProvider(provider.apiURL)
          const first = await permissionMessageResult(filePath)
          const sessionID = first.session.id
          const recovery = SessionLoop.resumePermissionContinuation(first.request)
          const queuedID = Identifier.ascending("message")
          async function waitFor(ready: () => boolean, label: string) {
            const deadline = Date.now() + 20_000
            while (!ready()) {
              if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
              await pause(10)
            }
          }
          await waitFor(() => provider.promptRequests().length > 0, "recovered reply")
          const next = SessionPrompt.prompt({
            sessionID, messageID: queuedID, agent: "coding", author: "user",
            model: { providerID: resultRecoveryModel.providerID, modelID: resultRecoveryModel.id },
            parts: [{ type: "text", text: "Verify the next shipping receipt" }],
          })
          await waitFor(() => MessageStore.hasPendingInput(sessionID), "queued input")
          provider.promptRequests()[0]!.release()
          expect(await recovery).toBe("resumed")
          await Promise.race([waitFor(() => provider.promptRequests().length > 1, "next reply"), next])
          provider.promptRequests()[1]!.release()
          const answer = await next
          expect(answer.info).toMatchObject({ parentID: queuedID, acceptedInputMessageIDs: [queuedID], finish: "stop" })
          expect(answer.parts.filter(part => part.type === "text").map(part => part.text)).toEqual(["provider reply 2"])
          const replies = (await Session.messages({ sessionID })).flatMap(({ info }) =>
            info.role === "assistant" && info.finish === "stop" ? [info.parentID] : [])
          expect(replies).toEqual([first.assistant.parentID, queuedID])
        },
      })
    } finally {
      for (const request of provider.requests) request.release()
      await provider.server.stop(true)
    }
  })
}, 90_000)

test("concurrent continuations converge one complete Message before one streaming reply", async () => {
  await using project = await memoryProject()
  await withSource(async (_scope, filePath) => {
    const provider = startControlledStreamingProvider()
    const release = setInterval(() => {
      for (const request of provider.requests) request.release()
    }, 5)
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await configureProvider(provider.apiURL)
          const first = await permissionMessageResult(filePath)
          const second = await completedReadResult({
            mode: "ask",
            filePath,
            session: first.session,
            message: first.assistant,
          })
          const secondRequest = Array.from(PermissionAuthority.approvedMessageContinuations(first.request)).find(
            (request) => request.toolCallID === second.callID,
          )!
          const outcomes = await Promise.all([
            SessionLoop.resumePermissionContinuation(first.request),
            SessionLoop.resumePermissionContinuation(secondRequest),
          ])
          expect(outcomes).toContain("resumed")
          expect(outcomes.filter((outcome) => outcome === "live" || outcome === "resumed")).toHaveLength(2)
          const identity = { sessionID: first.session.id, messageID: first.assistant.id }
          const settled = await MessageStore.get(identity)
          expect(settled.parts.filter((part) => part.type === "tool").map((part) => part.state.status)).toEqual([
            "completed",
            "completed",
          ])
          expect(await SessionLoop.resumePermissionContinuation(first.request)).toBe("resumed")
          expect(await MessageStore.get(identity)).toEqual(settled)
          const concluded = await PermissionAuthority.history()
          await PermissionAuthority.resumeApprovedContinuations()
          expect(await PermissionAuthority.history()).toEqual(concluded)
          expect(provider.promptRequests().map((request) => (request.body as { stream: boolean }).stream)).toEqual([
            true,
          ])
        },
      })
    } finally {
      clearInterval(release)
      await provider.server.stop(true)
    }
  })
}, 120_000)

function spawnPermissionWorker(mode: string, directory: string, filePath: string, stateFile: string, home: string) {
  return Bun.spawn([
    process.execPath,
    `--config=${path.resolve(import.meta.dir, "../empty-bunfig.toml")}`,
    path.resolve(import.meta.dir, "../fixture/permission-message-owner-worker.ts"),
    mode, directory, filePath, stateFile,
  ], {
    cwd: path.resolve(import.meta.dir, "../.."),
    env: { ...process.env, OPENCORVUS_HOME: home },
    stdin: "pipe", stdout: "pipe", stderr: "pipe",
  })
}

test("an approved command after process exit owns its deadline and reaches the next streamed request once", async () => {
  await using project = await memoryProject()
  const model = { providerID: "command-recovery", modelID: "session-prompt-owner-model" }
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [{
      id: "recover-command", name: "bash",
      arguments: {
        command: "printf approved >> approval.txt && printf 'Recovery recorded'",
        description: "Record the approved action", timeout: 10_000,
      },
    }],
  })
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await withSource(async (scope, filePath) => {
      const stateFile = path.join(scope, "command.json")
      await fs.writeFile(stateFile, JSON.stringify(model))
      const owner = spawnPermissionWorker("command-cut", project.path, filePath, stateFile, process.env.OPENCORVUS_HOME!)
      owner.stdin.end()
      const [code, , stderr] = await Promise.all([
        owner.exited, new Response(owner.stdout).text(), new Response(owner.stderr).text(),
      ])
      expect(code, stderr.slice(-600)).toBe(86)
      const state = JSON.parse(await fs.readFile(stateFile, "utf8"))
      const request: PermissionAuthority.Request = state.request
      await Instance.provide({ directory: project.path, fn: async () => {
        expect(request.toolName).toBe("bash")
        expect(MessageStore.info({ sessionID: request.sessionID, messageID: state.queuedID }))
          .toMatchObject({ role: "user", pendingDelivery: true })
        using surfaces = spyOn(ToolSurface, "resolveToolSurface")
        expect(SessionPromptOwner.observeCurrent(request.sessionID)).toMatchObject({
          observation: "dead_or_reused", authority: state.owner,
        })
        try {
          const reply = await PermissionAuthority.reply({ requestID: request.id, decision: "allow_once", actorID: "recovery-operator", autoReply: false })
          expect(reply.decision).toBe("allow_once")
          const { info, toolPart } = MessageStore.toolInvocation({
            sessionID: request.sessionID, messageID: request.messageID, callID: request.toolCallID,
          })
          expect(toolPart?.state).toMatchObject({ status: "completed", output: expect.stringContaining("Recovery recorded") })
          const progress = Database.use(db => db.select().from(ToolPartProgressTable).all())
            .find(row => row.request_part_id === toolPart?.id && row.metadata?.execution_deadline)
          expect(progress?.metadata?.execution_deadline).toMatchObject({
            deadline_at: expect.any(Number), settlement_deadline_at: expect.any(Number),
          })
          // Cold permission replies settle tool execution synchronously and hand off the resumed LLM turn in the background.
          const resumedOwner = SessionPrompt.capturePromptOwner(request.sessionID, project.path)
          if (resumedOwner) await SessionPrompt.waitForOwnedFinish(request.sessionID, project.path, resumedOwner)
          const next = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
          expect(next.messages.findLast(msg => msg.role === "tool")?.content).toContain("Recovery recorded")
          const recovered = surfaces.mock.calls.find(([input]) => input.processor.message.id === request.messageID)?.[0]
          expect(recovered?.messages.map(message => message.info.id)).toEqual([Message.Assistant.parse(info).parentID, request.messageID])
          expect(await SessionLoop.resumePermissionContinuation(request)).toBe("resumed")
          const later = await SessionPrompt.loop({ sessionID: request.sessionID, reply_to_message_id: state.queuedID })
          expect(later.info).toMatchObject({ parentID: state.queuedID, acceptedInputMessageIDs: [state.queuedID], finish: "stop" })
          const laterIndex = surfaces.mock.calls.findIndex(([input]) => input.processor.message.id === later.info.id)
          const surface = surfaces.mock.results[laterIndex]!
          if (surface.type !== "return") throw surface.value
          expect(ToolSurface.skillSurfaceForResolvedTools(await surface.value)).toMatchObject({
            agent: "coding", family: "production", skills: [],
          })
          const followUp = provider.promptRequests()[2]!.body as { messages: { role: string; content: unknown }[] }
          expect(JSON.stringify(followUp.messages.findLast(msg => msg.role === "user")?.content))
            .toContain("later-review")
          expect(await fs.readFile(path.join(project.path, "approval.txt"), "utf8")).toBe("approved")
        } finally {
          await SessionPrompt.cancel(request.sessionID, project.path, createExecutionCancellationOrigin({
            actor: "runtime", source: "process.shutdown", surface: "permission-recovery-test",
            reason: "Release the recovered Session", targetSessionID: request.sessionID,
          }))
          await SessionPrompt.waitForFinish(request.sessionID, project.path)
        }
      } })
    })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test("an independent process can settle pending approvals in the original live message", async () => {
  await using project = await memoryProject()
  await withSource(async (scope, filePath) => {
    await Instance.provide({ directory: project.path, fn: async () => {
      const first = await permissionMessageResult(filePath)
      const requests: PermissionAuthority.Request[] = []
      const executions: Promise<{ call: string; count: number; output: string } | { denied: string } | { error: string }>[] = []
      // Hold a fourth request for the local operator while the peer answers the first three.
      for (let i = 0; i < 4; i++) {
        const asked = Promise.withResolvers<PermissionAuthority.Request>()
        executions.push(completedReadResult({
          mode: "ask", filePath, session: first.session, message: first.assistant,
          approve: async request => { asked.resolve(request) },
        }).then(value => ({ call: value.callID, count: value.executeCount(), output: value.result.output }), error => {
          if (error instanceof PermissionAuthority.RejectedError) return { denied: error.requestID }
          return { error: String(error) }
        }))
        requests.push(await asked.promise)
      }
      const owner = SessionPromptState.start(first.session.id, project.path)
      if (!owner) throw new Error("Live message owner required")
      SessionPromptState.bindMessageOwner(first.session.id, first.assistant.id, owner)
      try {
        const stateFile = path.join(scope, "decisions.json")
        const ids = requests.slice(0, 3).map(request => request.id)
        await fs.writeFile(stateFile, JSON.stringify(ids))
        const peer = spawnPermissionWorker("decide", project.path, filePath, stateFile, process.env.OPENCORVUS_HOME!)
        peer.stdin.end()
        const [code, , stderr] = await Promise.all([
          peer.exited, new Response(peer.stdout).text(), new Response(peer.stderr).text(),
        ])
        expect(code, stderr).toBe(0)
        const evidence = JSON.parse(await fs.readFile(stateFile, "utf8"))
        expect(evidence.owner).toMatchObject({ observation: "exact_live", authority: { owner_pid: process.pid } })
        const history = await PermissionAuthority.history()
        expect(evidence.outcomes).toEqual(ids.map((requestID, index) => ({
          requestID, decision: index === 0 ? "allow_once" : "deny",
          id: history.find(row => row.decision_slot === requestID)!.id,
        })))
        expect(await withTimeout(Promise.all(executions.slice(0, 3)), 5000, "Live owner observing peer decisions")).toEqual([
          { call: requests[0]!.toolCallID, count: 1, output: expect.stringContaining("Permission recovery belongs") },
          { denied: ids[1] }, { denied: ids[2] },
        ])
        const local = requests[3]!
        expect(await PermissionAuthority.list()).toStrictEqual([local])
        await PermissionAuthority.reply({ requestID: local.id, decision: "allow_once", actorID: "local-operator", autoReply: false })
        expect(await executions[3]).toMatchObject({ call: local.toolCallID, count: 1 })
        expect(SessionPromptOwner.current(first.session.id)?.owner_pid).toBe(process.pid)
      } finally {
        await SessionPromptState.finish(first.session.id, owner, project.path)
      }
    } })
  })
}, 120_000)

test("a live peer process retains the exact message it owns during permission recovery", async () => {
  await using project = await memoryProject()
  await withSource(async (scope, filePath) => {
    const stateFile = path.join(scope, "owner.json")
    const children: ReturnType<typeof Bun.spawn>[] = []
    const spawn = (mode: string) => {
      const child = spawnPermissionWorker(mode, project.path, filePath, stateFile, path.join(scope, "runtime"))
      children.push(child)
      return child
    }
    const holder = spawn("hold")
    const holderOutput = Promise.all([new Response(holder.stdout).text(), new Response(holder.stderr).text()])
    try {
      const deadline = Date.now() + 60_000
      while (true) {
        try {
          JSON.parse(await fs.readFile(stateFile, "utf8"))
          break
        } catch (error) {
          if (holder.exitCode !== null) throw new Error(`Owner exited ${holder.exitCode}: ${(await holderOutput)[1]}`)
          if (Date.now() > deadline) throw new Error("Actual live owner readiness deadline exceeded", { cause: error })
          await pause(20)
        }
      }
      const inspector = spawn("inspect")
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(inspector.stdout).text(),
        new Response(inspector.stderr).text(),
        inspector.exited,
      ])
      expect(exitCode, stderr).toBe(0)
      const evidence = JSON.parse(stdout)
      console.log("permission-message-evidence " + JSON.stringify({ scenario: "live-peer", ...evidence }))
      expect(evidence.observed).toMatchObject({ observation: "exact_live", authority: { owner_pid: holder.pid } })
      expect(evidence.outcome).toBe("live")
      expect(evidence.after).toEqual(evidence.before)
      expect(evidence.currentOwner).toEqual(evidence.state.owner)
    } finally {
      if (holder.exitCode === null) {
        holder.stdin.write("release\n")
        holder.stdin.end()
      }
      await holder.exited
      await holderOutput
      for (const child of children) if (child.exitCode === null) child.kill()
      await Promise.all(children.map((child) => child.exited))
    }
  })
}, 120_000)
