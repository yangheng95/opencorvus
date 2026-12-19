import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "../../src/config/config"
import { fn } from "@opencorvus-ai/util/fn"
import { writeControlledProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionPrompt } from "../../src/session/prompt"
import { toolFailureCauseFromUnknown } from "../../src/session/tool-failure-cause"
import { Database, sql } from "../../src/storage/db"
import { ToolPartOutcomeTable, ToolPartProgressTable } from "../../src/session/session.sql"
import { createExecutionCancellationOrigin } from "../../src/session/prompt/cancellation"
import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { BashTool } from "../../src/tool/bash"
import { Tool } from "../../src/tool/tool"
import type { ToolExecutionDeadline } from "../../src/tool/execution-deadline"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

test("the real SessionLoop and Bash executor commit a finite deadline and settle a silent command", async () => {
  await using project = await memoryProject()
  const ref = { providerID: "managed-bash", modelID: "local-fixture" }
  const script = path.join(project.path, "owned-operation.cjs")
  const artifact = path.join(project.path, "actual-result.txt")
  await fs.writeFile(script, `
    const started = Date.now()
    setTimeout(() => {
      require('node:fs').writeFileSync(${JSON.stringify(artifact)}, String(started))
      console.log('OWNED_COMMAND_COMPLETED')
    }, 2200)
  `)
  const command = `${quote(process.execPath.replaceAll("\\", "/"))} ${quote(script.replaceAll("\\", "/"))}`
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [{
      id: "real-managed-bash", name: "bash",
      arguments: { command, timeout: 10_000, description: "Execute owned silent operation" },
    }],
  })
  try {
    await writeControlledProject(project.path, ref, provider.apiURL, {
      permission_mode: "full_access",
      assistant: { activity: { session_llm_idle_ms: 1000, session_tool_idle_ms: 1000 } },
    })
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Owned managed Bash" })
      // Both the initial publication and final progress flush take longer
      // than the generic idle window. The batch owns the call through both.
      const append = Session.appendToolProgress
      using publication = spyOn(Session, "appendToolProgress").mockImplementation(fn(append.schema, async input => {
        if (input.metadata?.execution_deadline) await Bun.sleep(1250)
        return append.force(input)
      }))
      try {
        await SessionPrompt.prompt({
          sessionID: session.id, author: "user", agent: "coding", model: ref,
          parts: [{ type: "text", text: "Run the owned local operation and report its actual result." }],
        })
        const parts = (await Session.messages({ sessionID: session.id })).flatMap(message => message.parts)
        const bash = parts.find(part => part.type === "tool" && part.tool === "bash")
        if (bash?.type !== "tool" || bash.state.status !== "completed") throw new Error("Expected a completed command")
        expect(bash.state.metadata.exit).toBe(0)
        expect(bash.state.output).toContain("OWNED_COMMAND_COMPLETED")
        const progress = Database.use(db => db.select().from(ToolPartProgressTable).all())
          .find(row => row.request_part_id === bash.id && row.metadata?.execution_deadline)
        expect(progress).toMatchObject({
          metadata: { execution_deadline: { deadline_at: expect.any(Number), settlement_deadline_at: expect.any(Number) } },
        })
        const started = Number(await fs.readFile(artifact, "utf8"))
        expect(started).toBeGreaterThanOrEqual(progress!.time_created)
        const next = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
        expect(next.messages.findLast(message => message.role === "tool")?.content).toBe(bash.state.output)
      } finally {
        await SessionPrompt.cancel(session.id, project.path, createExecutionCancellationOrigin({
          actor: "runtime", source: "process.shutdown", surface: "managed-bash-test",
          reason: "Close this owned resident test Session", targetSessionID: session.id,
        }))
        await SessionPrompt.waitForFinish(session.id, project.path)
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 40_000)

test.each(["completed", "error"] as const)("a settled tool retains the winning %s receipt at deadline publication", async status => {
  await using project = await memoryProject()
  const ref = { providerID: "deadline-owner", modelID: "local-fixture" }
  const receipt = path.join(project.path, "receipt.txt")
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [{
      id: "owned-record", name: "bash",
      arguments: {
        command: "printf recorded >> receipt.txt && cat receipt.txt",
        timeout: 10_000, description: "Append one record and report it",
      },
    }],
  })
  try {
    await writeControlledProject(project.path, ref, provider.apiURL, { permission_mode: "full_access" })
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Deadline ownership" })
      const append = Session.appendToolProgress
      let observed: string | undefined
      using publication = spyOn(Session, "appendToolProgress").mockImplementation(fn(append.schema, async (input) => {
        if (observed || !input.metadata?.execution_deadline) return append.force(input)
        const part = (await Session.messages({ sessionID: session.id })).flatMap((message) => message.parts)
          .find((part) => part.type === "tool" && part.id === input.partID)
        if (part?.type !== "tool" || part.state.status !== "running") throw new Error("Expected an active request")
        // A concurrent owner has already performed the append and committed its real result.
        await fs.appendFile(receipt, "recorded")
        const start = part.state.time.start
        const time = { start, end: Math.max(Date.now(), start + 1) }
        const args = part.state.input
        await Session.updatePart({
          ...part,
          state: status === "completed"
            ? { status, input: args, title: "Recorded", output: await fs.readFile(receipt, "utf8"), metadata: { exit: 0 }, time }
            : { status, input: args, time, failure: toolFailureCauseFromUnknown({
                error: new Error("Original owner stopped after recording"),
                originSite: "deadline-owner-test",
                classification: "tool-execution",
              }) },
        })
        const progress = await append.force(input)
        observed = progress.part.state.status
        return progress
      }))
      try {
        await SessionPrompt.prompt({
          sessionID: session.id, author: "user", agent: "coding", model: ref,
          parts: [{ type: "text", text: "Record the operation and return the receipt." }],
        })
        const outcomes = Database.use((db) => db.select().from(ToolPartOutcomeTable).all())
        const next = provider.promptRequests()[1]?.body as { messages: { role: string; content: string }[] } | undefined
        expect({
          observed, file: await fs.readFile(receipt, "utf8"),
          outcomes: outcomes.map((row) => row.data.outcome),
          delivered: next?.messages.findLast((message) => message.role === "tool")?.content,
        }).toEqual({
          observed: status, file: "recorded", outcomes: [status === "completed" ? "completed" : "failed"],
          delivered: status === "completed" ? "recorded" : expect.stringContaining("Original owner stopped after recording"),
        })
      } finally {
        await SessionPrompt.cancel(session.id, project.path, createExecutionCancellationOrigin({
          actor: "runtime", source: "process.shutdown", surface: "deadline-owner-test",
          reason: "Close the owned session", targetSessionID: session.id,
        }))
        await SessionPrompt.waitForFinish(session.id, project.path)
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 90_000)

test.each(["preview", "deadline", "reasonless deadline"] as const)("a rejected %s write reports the actual command outcome to hooks and the next turn", async phase => {
  await using project = await memoryProject()
  const ref = { providerID: "progress-write", modelID: "local-fixture" }
  const events: string[] = []
  const receiver = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      events.push((await request.json() as { event: string }).event)
      return new Response(null, { status: 204 })
    },
  })
  const receipt = path.join(project.path, "receipt.txt")
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [{
      id: "managed-step", name: "bash",
      arguments: {
        command: "printf recorded >> receipt.txt && printf 'Record complete'",
        timeout: 10_000, description: "Record an operation once",
      },
    }],
  })
  try {
    const hook = { type: "http" as const, url: receiver.url.href, allow_private_network: true }
    await Config.updateGlobalPatch({ hooks: { PostToolUse: [hook], PostToolUseFailure: [hook] } })
    await writeControlledProject(project.path, ref, provider.apiURL, { permission_mode: "full_access" })
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Progress write attribution" })
      const append = Session.appendToolProgress
      // Preserve the actual SQLite rejection but drop its payload at the asynchronous boundary.
      using reasonless = phase === "reasonless deadline"
        ? spyOn(Session, "appendToolProgress").mockImplementation(fn(append.schema, (input) =>
            append.force(input).catch(() => Promise.reject()),
          ))
        : undefined
      const condition = phase === "preview"
        ? "json_extract(NEW.metadata, '$.output_bytes') > 0"
        : "json_type(NEW.metadata, '$.execution_deadline') = 'object'"
      Database.use(db => db.run(sql.raw(`CREATE TEMP TRIGGER reject_progress BEFORE INSERT ON tool_part_progress
        WHEN ${condition} BEGIN SELECT RAISE(ABORT, 'progress write rejected'); END`)))
      try {
        await SessionPrompt.prompt({
          sessionID: session.id, author: "user", agent: "coding", model: ref,
          parts: [{ type: "text", text: "Record the operation and read its result." }],
        })
        const parts = (await Session.messages({ sessionID: session.id })).flatMap(message => message.parts)
        const bash = parts.find(part => part.type === "tool" && part.tool === "bash")
        if (bash?.type !== "tool") throw new Error("Expected the managed command")
        const next = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
        const returned = next.messages.findLast(message => message.role === "tool")?.content
        const outcomes = Database.use(db => db.select().from(ToolPartOutcomeTable).all())
          .filter(row => row.request_part_id === bash.id).map(row => row.data.outcome)
        if (phase === "preview") {
          expect(await fs.readFile(receipt, "utf8")).toBe("recorded")
          expect({ events, outcomes }).toEqual({ events: ["PostToolUse"], outcomes: ["completed"] })
          expect(returned).toContain("Record complete")
          expect(bash.state).toMatchObject({ status: "completed", metadata: { exit: 0 }, output: returned })
        } else {
          expect({ events, outcomes }).toEqual({ events: ["PostToolUseFailure"], outcomes: ["failed"] })
          expect(returned).toContain("Could not persist the execution deadline for bash")
          expect(bash.state).toMatchObject({ status: "error", failure: { name: "HostProcessingFaultError" } })
        }
      } finally {
        Database.use(db => db.run(sql.raw("DROP TRIGGER reject_progress")))
        await SessionPrompt.cancel(session.id, project.path, createExecutionCancellationOrigin({
          actor: "runtime", source: "process.shutdown", surface: "progress-test",
          reason: "Close the isolated progress Session", targetSessionID: session.id,
        }))
        await SessionPrompt.waitForFinish(session.id, project.path)
      }
    } })
  } finally {
    await Config.updateGlobalPatch({ hooks: null })
    await receiver.stop(true)
    await provider.server.stop(true)
  }
}, 40_000)

for (const boundary of ["timeout", "caller-abort"] as const) {
  test(`the real Bash ${boundary} settles inside its published cleanup bound`, async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const script = path.join(project.path, "owned-wait.cjs")
        await fs.writeFile(script, "console.log('OWNED_CHILD_READY');setInterval(()=>{},1000)")
        const session = await Session.create({ kind: "assistant", title: `Owned Bash ${boundary}` })
        const controller = new AbortController()
        let observed: ToolExecutionDeadline | undefined
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: "msg_owned_deadline",
          callID: "call_owned_deadline",
          agent: "coding",
          abort: controller.signal,
          messages: [],
          metadata() {},
          executionAuthority: await resolveSessionExecutionAuthority({
            sessionID: session.id,
            projectID: Instance.project.id,
            expected: { kind: "conversation" },
          }),
          executionSurface: Tool.executionSurface(["bash"], []),
          extra: {
            toolExecutionDeadlineObserver: async (deadline: ToolExecutionDeadline) => {
              observed = deadline
            },
            bashOutputObserver: ({ output }: { output: string }) => {
              if (boundary === "caller-abort" && output.includes("OWNED_CHILD_READY")) {
                controller.abort(new DOMException("Cancel this owned child", "AbortError"))
              }
            },
          },
        }
        const result = await (
          await BashTool.init()
        ).execute(
          {
            command: `${quote(process.execPath.replaceAll("\\", "/"))} ${quote(script.replaceAll("\\", "/"))}`,
            timeout: boundary === "timeout" ? 1000 : 10_000,
            description: "Exercise owned physical cleanup",
          },
          ctx,
        ).catch((error: unknown) => {
          // A deadline during setup or native admission has no child exit receipt.
          if (boundary !== "timeout" || !observed || error !== observed.timeoutReason) throw error
          expect(error).toMatchObject({
            name: "TimeoutError",
            message: `Tool execution timed out after 1100ms including preparation (deadline ${observed.deadlineAt})`,
          })
          expect(Date.now()).toBeGreaterThanOrEqual(observed.deadlineAt)
          return undefined
        })
        const settledAt = Date.now()
        expect(observed?.signal.reason).toMatchObject({ name: boundary === "timeout" ? "TimeoutError" : "AbortError" })
        expect(settledAt).toBeLessThanOrEqual(observed!.settlementDeadlineAt)
        if (!result) return
        expect(result.metadata).toMatchObject({
          exit: expect.any(Number), background: false, termination: boundary === "timeout" ? "timeout" : "cancelled",
        })
        expect(result.output).toContain(
          boundary === "timeout"
            ? "bash tool terminated command after exceeding timeout 1000 ms"
            : "User aborted the command",
        )
      },
    })
  }, 30_000)
}
