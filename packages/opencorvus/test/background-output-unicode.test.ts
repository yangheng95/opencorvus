import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Session } from "@/session"
import { Instance } from "@/project/instance"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { BashTool } from "@/tool/bash"
import { ProcessTool } from "@/tool/process"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

type ProcessResult = Awaited<ReturnType<Awaited<ReturnType<typeof ProcessTool.init>>["execute"]>>

function body(result: ProcessResult) {
  return result.output.slice(result.output.indexOf("\n\n") + 2)
}

async function withOutput(
  output: string,
  keepOpen: boolean,
  inspect: (input: {
    context: Tool.Context
    processID: string
    processTool: Awaited<ReturnType<typeof ProcessTool.init>>
    first: ProcessResult
  }) => Promise<void>,
) {
  await using project = await memoryProject()
  await fs.writeFile(
    path.join(project.path, "unicode-output.cjs"),
    `process.stdout.write(${JSON.stringify(output)});${keepOpen ? "process.stdin.resume();" : ""}\n`,
  )
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Unicode background output" })
      const context: Tool.Context = {
        sessionID: session.id,
        messageID: "msg_unicode_output",
        callID: "call_unicode_output",
        agent: "coding",
        abort: new AbortController().signal,
        messages: [],
        metadata() {},
        executionAuthority: await resolveSessionExecutionAuthority({
          sessionID: session.id,
          projectID: Instance.project.id,
          expected: { kind: "conversation" },
        }),
        executionSurface: Tool.executionSurface(["bash", "process", "read"], []),
      }
      try {
        const started = await (
          await BashTool.init()
        ).execute(
          {
            command: `${JSON.stringify(process.execPath.replaceAll("\\", "/"))} unicode-output.cjs`,
            description: "Read real Unicode output through the background process tools",
            background: true,
            timeout: 10_000,
          },
          context,
        )
        const processID = started.metadata.process_id!
        const processTool = await ProcessTool.init()
        const first = await processTool.execute({ action: "output", process_id: processID, wait_ms: 15_000 }, context)
        await inspect({ context, processID, processTool, first })
      } finally {
        await ProcessSupervisor.disposeLiveProcessesUnder(project.path)
      }
    },
  })
}

test("real Chinese and emoji output reports UTF-8 bytes with its character cursor", async () => {
  await withOutput("北区🙂：1250分\n", true, async ({ first, context, processID, processTool }) => {
    expect(body(first)).toBe("北区🙂：1250分\n")
    expect(first.metadata.snapshot).toMatchObject({ outputBytes: 21, retainedBytes: 21, droppedBytes: 0 })
    expect(first.metadata.nextCursor).toBe(11)
    await expect(processTool.execute(
      { action: "output", process_id: processID, cursor: 21 }, context,
    )).rejects.toThrow("cursor 21 exceeds current output end 11 (retained range 0–11)")
    expect(first.metadata.hasMore).toBe(false)
    expect(first.output).toContain("has_more: false")
  })
}, 45_000)

test("real paged output returns each complete emoji at the character-budget boundary", async () => {
  const prefix = "a".repeat(255)
  await withOutput(prefix + "🙂北区", true, async ({ context, processID, processTool }) => {
    const first = await processTool.execute(
      { action: "output", process_id: processID, cursor: 0, max_chars: 256 },
      context,
    )
    expect(body(first)).toBe(prefix)
    expect(first.metadata.nextCursor).toBe(255)
    expect(first.metadata).toMatchObject({ hasMore: true, truncated: false })
    expect(first.output).toContain("has_more: true")
    const second = await processTool.execute(
      { action: "output", process_id: processID, cursor: first.metadata.nextCursor, max_chars: 256 },
      context,
    )
    expect(body(second)).toBe("🙂北区")
    expect(second.metadata.nextCursor).toBe(259)
    expect(second.metadata).toMatchObject({ hasMore: false, truncated: false })
    expect(second.output).toContain("has_more: false")
    const explicit = await processTool.execute(
      { action: "output", process_id: processID, cursor: 256, max_chars: 256 },
      context,
    )
    expect(body(explicit)).toBe("🙂北区")
    expect(explicit.metadata.nextCursor).toBe(259)
  })
}, 45_000)

test("real ring-buffer rollover retains a complete Unicode suffix and exact dropped bytes", async () => {
  const retained = "尾".repeat(524_287)
  await withOutput("A".repeat(256) + "🙂" + retained, false, async ({ context, processID, processTool, first }) => {
    const deadline = performance.now() + 20_000
    let settled = first
    while (settled.metadata.snapshot?.status === "running" && performance.now() < deadline) {
      settled = await processTool.execute(
        {
          action: "output",
          process_id: processID,
          cursor: settled.metadata.nextCursor,
          wait_ms: Math.max(0, Math.ceil(deadline - performance.now())),
        },
        context,
      )
    }
    expect(settled.metadata.snapshot).toMatchObject({ status: "exited", exitCode: 0 })
    const tail = await processTool.execute(
      { action: "output", process_id: processID, cursor: 0, max_chars: 256 },
      context,
    )
    expect(body(tail)).toBe("尾".repeat(256))
    expect(tail.metadata.snapshot).toMatchObject({
      outputBytes: 1_573_121,
      retainedBytes: 1_572_861,
      droppedBytes: 260,
    })
    expect(tail.metadata.truncated).toBe(true)
    expect(tail.metadata.nextCursor).toBe(514)
    const earliest = await processTool.execute({ action: "output", process_id: processID, max_chars: 256 }, context)
    expect(earliest.metadata).toMatchObject({ truncated: true, hasMore: true, nextCursor: 514 })
    expect(earliest.output).toContain("earlier output rolled out of ring buffer")
    await expect(processTool.execute(
      { action: "output", process_id: processID, cursor: 999999, wait_ms: 15000 }, context,
    )).rejects.toThrow("cursor 999999 exceeds current output end 524545 (retained range 258–524545)")
    const last = await processTool.execute({ action: "output", process_id: processID, cursor: 524543 }, context)
    expect(body(last)).toBe("尾尾")
    expect(last.metadata).toMatchObject({ hasMore: false, truncated: false, nextCursor: 524545 })
    const stopped = await processTool.execute({ action: "stop", process_id: processID }, context)
    expect(stopped.metadata.nextCursor).toBe(524_545)
  })
}, 60_000)

test("real stop returns a complete Unicode suffix within its output budget", async () => {
  const tail = "尾".repeat(8_191)
  await withOutput("A🙂" + tail, true, async ({ context, processID, processTool }) => {
    const stopped = await processTool.execute({ action: "stop", process_id: processID }, context)
    expect(body(stopped)).toBe("Recent output tail:\n" + tail)
    expect(stopped.metadata.snapshot).toMatchObject({ canAcceptInput: false, outputBytes: 24_578 })
    expect(stopped.metadata.nextCursor).toBe(8_194)
  })
}, 45_000)
