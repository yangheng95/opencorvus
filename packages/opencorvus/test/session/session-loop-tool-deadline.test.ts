import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "../../src/config/config"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionPrompt } from "../../src/session/prompt"
import { Database } from "../../src/storage/db"
import { ToolPartProgressTable } from "../../src/session/session.sql"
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
    await configurePermissionProject(project.path, ref, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({
        permission_mode: "full_access",
        assistant: { activity: { session_llm_idle_ms: 1000, session_tool_idle_ms: 1000 } },
      })
      const session = await Session.create({ kind: "assistant", title: "Owned managed Bash" })
      // Slow the real write past the idle window. The executor must own its
      // finite deadline while publishing it, before the process starts.
      const append = Session.appendToolProgress
      using publication = spyOn(Session, "appendToolProgress").mockImplementation(async input => {
        if (input.metadata?.execution_deadline) await Bun.sleep(1250)
        return append(input)
      })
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
        let settledAt = 0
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
              return {
                async [Symbol.asyncDispose]() {
                  settledAt = Date.now()
                },
              }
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
        )
        expect(result.metadata).toMatchObject({
          exit: expect.any(Number), background: false, termination: boundary === "timeout" ? "timeout" : "cancelled",
        })
        expect(result.output).toContain(
          boundary === "timeout"
            ? "bash tool terminated command after exceeding timeout 1000 ms"
            : "User aborted the command",
        )
        expect(observed?.signal.reason).toMatchObject({ name: boundary === "timeout" ? "TimeoutError" : "AbortError" })
        expect(settledAt).toBeGreaterThan(0)
        expect(settledAt).toBeLessThanOrEqual(observed!.settlementDeadlineAt)
      },
    })
  }, 30_000)
}
