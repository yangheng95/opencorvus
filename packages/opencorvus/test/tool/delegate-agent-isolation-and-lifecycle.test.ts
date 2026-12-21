import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fsSync from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { Identifier } from "@/id/id"
import { CapabilityRules } from "@/capability/rules"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { CompactionRetainedUsers } from "@/session/compaction-retained-users"
import { completedReplyToUserMessage } from "@/session/completed-reply"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { waitManagedSubagents } from "@/session/subagent-wait"
import { SessionControl } from "@/session/control"
import { SessionEventLog } from "@/session/event-log"
import { EngineService } from "@/task-api"
import { SessionInbox } from "@/session/inbox"
import { claimAndAdmitSessionInbox } from "@/session/inbox-admission"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Database } from "@/storage/db"
import { SessionLoop } from "@/session/loop"
import { MessageStore } from "@/session/message-store"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { Tool } from "@/tool/tool"
import { ToolResultDelivery } from "@/tool/execution-mode"
import { DelegateAgentTool } from "@/tool/delegate-agent"
import type { ToolExecutionDeadline } from "@/tool/execution-deadline"
import { RunScriptTool } from "@/tool/run-script"
import { awaitWithAbort } from "@/util/abort"
import { hostGit } from "@/util/git"
import { copyFixtureGit, runFixtureGit } from "../fixture/fixture"
import { controlledMemoryReply, controlledProviderRequestKind, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function startControlledStreamingServer(
  handler: (body: Record<string, unknown>, step: number) => {
    toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>
    text?: string
    wait?: Promise<void>
  },
) {
  let step = 0
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(Buffer.from(c))
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
    const messages = body.messages as { role: string; content: unknown }[]
    const plan = controlledProviderRequestKind(messages) === "memory"
      ? { text: controlledMemoryReply(messages) }
      : handler(body, ++step)
    if (plan.wait) await plan.wait
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    })
    const writeSse = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
    if (plan.toolCalls && plan.toolCalls.length > 0) {
      writeSse({
        id: `cmpl_${step}`,
        object: "chat.completion.chunk",
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              tool_calls: plan.toolCalls.map((call, index) => ({
                index,
                id: call.id,
                type: "function",
                function: {
                  name: call.name,
                  arguments: JSON.stringify(call.args),
                },
              })),
            },
            finish_reason: null,
          },
        ],
      })
      writeSse({
        id: `cmpl_${step}`,
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      })
    } else {
      writeSse({
        id: `cmpl_${step}`,
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { role: "assistant", content: plan.text ?? "ok" }, finish_reason: null }],
      })
      writeSse({
        id: `cmpl_${step}`,
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140 },
      })
    }
    res.write("data: [DONE]\n\n")
    res.end()
  })
  return {
    server,
    reset() {
      step = 0
    },
    async listen(): Promise<number> {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
      return (server.address() as AddressInfo).port
    },
    async close(): Promise<void> {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

async function writeProviderConfig(projectPath: string, port: number) {
  await mkdir(path.join(projectPath, ".opencorvus"), { recursive: true })
  await writeFile(
    path.join(projectPath, ".opencorvus", "opencorvus.jsonc"),
    JSON.stringify({
      permission_mode: "full_access",
      provider: {
        "local-p1": {
          name: "Local Phase 1 Provider",
          npm: "@ai-sdk/openai-compatible",
          api: `http://127.0.0.1:${port}/v1`,
          options: { apiKey: "test-key", baseURL: `http://127.0.0.1:${port}/v1` },
          models: {
            coder: {
              id: "coder",
              name: "Coder",
              attachment: false,
              reasoning: false,
              temperature: true,
              tool_call: true,
              release_date: "2026-12-13",
              cost: { input: 0, output: 0 },
              limit: { context: 128000, output: 16000 },
              modalities: { input: ["text"], output: ["text"] },
            },
          },
        },
      },
      model: "local-p1/coder",
    }),
    "utf8",
  )
}

function makeDelegateCtx(parentSessionID: string, projectPath: string, model: Provider.Model, callID: string) {
  return {
    sessionID: parentSessionID,
    messageID: Identifier.ascending("message"),
    agent: "coding",
    callID,
    abort: new AbortController().signal,
    messages: [],
    executionSurface: Tool.executionSurface(["read", "write", "delegate_agent"], []),
    executionAuthority: {
      kind: "conversation" as const,
      sessionID: parentSessionID,
      projectID: Instance.project.id,
      directory: projectPath,
    },
    extra: { model },
    metadata: () => {},
  } satisfies Tool.Context
}

test("foreground child progress reads the tool log once per tool batch", async () => {
  await using project = await memoryDirectory()
  const files = ["first.txt", "second.txt"]
  const requests: Record<string, unknown>[] = []
  const stream = startControlledStreamingServer((body, step) => {
    requests.push(body)
    const filePath = files[step - 1]
    return filePath
      ? { toolCalls: [{ id: `read_${step}`, name: "read", args: { filePath } }] }
      : { text: "Both records checked." }
  })
  try {
    await writeProviderConfig(project.path, await stream.listen())
    for (const file of files) await writeFile(path.join(project.path, file), `Receipt for ${file}`)
    await Instance.provide({ directory: project.path, fn: async () => {
      const parent = await Session.create({
        kind: "assistant", title: "Check receipts", permission: [{ permission: "read", pattern: "*", action: "allow" }],
      })
      const model = await Provider.getModel("local-p1", "coder")
      const delegate = await DelegateAgentTool.init()
      const updates: unknown[] = []
      using scans = spyOn(SessionEventLog, "list")
      const result = await delegate.execute({ instruction: "Read both receipts." }, {
        ...makeDelegateCtx(parent.id, project.path, model, Identifier.ascending("call")),
        metadata: ({ metadata }) => {
          if (metadata?.childToolCalls) updates.push([metadata.childToolCalls, metadata.latestChildTool])
        },
      })
      const childID = JSON.parse(result.output).session_id
      const reads = scans.mock.calls.filter(([id, filter]) => id === childID && filter?.kinds?.[0] === "tool_call")
      const calls = SessionEventLog.list(childID, { kinds: ["tool_call"] })
      expect(calls.map(event => event.payload.call_id)).toEqual(["read_1", "read_2"])
      expect(updates).toEqual([[1, "read"], [2, "read"]])
      expect(JSON.stringify(requests[1]!.messages)).toContain("Receipt for first.txt")
      expect(JSON.stringify(requests[2]!.messages)).toContain("Receipt for second.txt")
      expect(reads).toHaveLength(2)
    } })
  } finally {
    await stream.close()
  }
}, 120_000)

test.each([false, true])("competing resumes commit the accepted child input and its permissions together (background=%s)", async (background) => {
  await using project = await memoryDirectory()
  const sent: string[] = []
  const stream = startControlledStreamingServer((body) => {
    const messages = body.messages as { role: string; content: string }[]
    sent.push(messages.findLast((message) => message.role === "user")!.content)
    return { text: `Checked request ${sent.length}.` }
  })
  try {
    await writeProviderConfig(project.path, await stream.listen())
    await Instance.provide({ directory: project.path, fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Competing follow-ups" })
      const model = await Provider.getModel("local-p1", "coder")
      const delegate = await DelegateAgentTool.init()
      const context = () => makeDelegateCtx(parent.id, project.path, model, Identifier.ascending("call"))
      const initial = await delegate.execute({ instruction: "Collect the evidence." }, context())
      const session_id = JSON.parse(initial.output).session_id as string
      const resume = (instruction: string, read_only: boolean) => delegate.execute({
        action: "resume", session_id, instruction, read_only, background,
      }, context())
      const attempts = await Promise.allSettled([
        resume("Check the ledger.", false),
        resume("Review the attachments.", true),
      ])
      const outcome = await delegate.execute({ action: "wait", session_id, wait_ms: 30_000 }, context())
      const completed = JSON.parse(outcome.output)
      const child = await Session.get(session_id)
      const history = await Session.messages({ sessionID: session_id })
      const inputs = history.filter(({ info }) => info.role === "user")
        .map(({ parts }) => parts.find((part) => part.type === "text")?.text)
      expect({
        attempts: attempts.map((item) => item.status),
        accepted: inputs.slice(1),
        requests: sent.slice(1),
        permission: CapabilityRules.evaluate("edit", "*", child.permission).action,
        profile: child.metadata?.delegation?.profileID,
        handoff: completed.handoff,
      }).toEqual({
        attempts: ["fulfilled", "rejected"],
        accepted: ["Check the ledger."],
        requests: ["Check the ledger."],
        permission: "allow",
        profile: "delegated-default",
        handoff: "Checked request 2.",
      })
      expect(attempts[1]).toMatchObject({ reason: { name: "BusyError", sessionID: session_id } })
      await expect(delegate.execute({
        action: "resume", session_id, instruction: "Check the selected model.", model: "missing-provider-separator",
      }, context())).rejects.toBeInstanceOf(Provider.InvalidModelReferenceError)
      const next = await delegate.execute({ action: "resume", session_id, instruction: "Finish the review." }, context())
      expect(JSON.parse(next.output)).toMatchObject({ kind: "terminal_success", session_id, handoff: "Checked request 3." })
    } })
  } finally {
    await stream.close()
  }
}, 90_000)

test("the parent reads an applied worktree revision in the same model step", async () => {
  await using project = await memoryProject("ordered-delegation")
  const directory = project.path
  const filePath = "review.txt"
  const approved = "Approved by the reviewer."
  let childID = ""
  let beforeRetry: unknown
  let delivered: unknown
  const stream = startControlledStreamingServer((body, step) => {
    if (step === 1) return { toolCalls: [
      { id: "call_draft", name: "read", args: { filePath } },
      { id: "call_approve", name: "write", args: { filePath, content: approved } },
    ] }
    if (step === 2) return { text: "Finished the review." }
    if (step === 3) return { toolCalls: [{
      id: "conflict", name: "delegate_agent", args: { action: "apply", session_id: childID, read_only: true },
    }] }
    const messages = body.messages as Array<{ role: string; tool_call_id?: string; content?: unknown }>
    if (step === 4) return {
      wait: readFile(path.join(directory, filePath), "utf8").then(content => {
        beforeRetry = { content, feedback: messages.find(message => message.tool_call_id === "conflict")?.content }
      }),
      toolCalls: [
        { id: "call_apply", name: "delegate_agent", args: { action: "apply", session_id: childID } },
        { id: "call_verify", name: "read", args: { filePath } },
      ],
    }
    delivered = messages.find(message => message.role === "tool" && message.tool_call_id === "call_verify")?.content
    return { text: "Reviewed the applied file." }
  })
  try {
    await writeProviderConfig(directory, await stream.listen())
    await writeFile(path.join(directory, filePath), "Draft awaiting review.")
    await Instance.provide({ directory, fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Review owner" })
      const model = await Provider.getModel("local-p1", "coder")
      const delegate = await DelegateAgentTool.init()
      const child = await delegate.execute({
        isolation: "worktree", instruction: "Approve the draft.",
      }, makeDelegateCtx(parent.id, directory, model, Identifier.ascending("call")))
      const review = JSON.parse(child.output)
      expect(review).toMatchObject({ kind: "terminal_success", worktree: { changed_files: [filePath] } })
      childID = review.session_id
      await SessionPrompt.prompt({
        sessionID: parent.id, agent: "coding", author: "user", model: { providerID: model.providerID, modelID: model.id },
        parts: [{ type: "text", text: "Apply the review and inspect the resulting file." }],
      })
      const turns = await Session.messages({ sessionID: parent.id })
      const parts = turns.flatMap(turn => turn.parts).filter(part => part.type === "tool")
      const applied = parts.find(part => part.callID === "call_apply")
      const read = parts.find(part => part.callID === "call_verify")
      const conflict = "read_only can only be specified when action is 'spawn' or 'resume'"
      expect(beforeRetry).toEqual({ content: "Draft awaiting review.", feedback: expect.stringContaining(conflict) })
      expect(parts.find(part => part.callID === "conflict")?.state).toMatchObject({
        status: "error",
        input: { action: "apply", session_id: childID, read_only: true },
        failure: { classification: "tool-input-invalid", message: expect.stringContaining(conflict) },
      })
      expect(applied?.state).toMatchObject({ status: "completed", output: expect.stringContaining('"applied"') })
      expect(await readFile(path.join(directory, filePath), "utf8")).toBe(approved)
      expect({ saved: read?.state, delivered }).toMatchObject({
        saved: { status: "completed", output: expect.stringContaining(approved) },
        delivered: expect.stringContaining(approved),
      })
    } })
  } finally {
    await stream.close()
  }
}, 180_000)

test("a model can correct conflicting wait targets in the same turn and collect the real handoff", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const target = { providerID: "local-p1", modelID: "coder" }
  let session_id: string
  const delivered: string[] = []
  const instruction = "Review the original receipt.\n".repeat(400)
  const handoff = "    ticket: checked\n    balance: 0  \n"
  const stream = startControlledStreamingServer((body, step) => {
    if (step === 1) return { text: handoff }
    if (step === 2) return { toolCalls: [{
      id: "ambiguous", name: "delegate_agent", args: { action: "wait", session_id, session_ids: [session_id], instruction },
    }] }
    const messages = body.messages as { role: string; content: string }[]
    delivered.push(messages.findLast(message => message.role === "tool")?.content ?? "")
    if (step === 3) return { toolCalls: [{ id: "corrected", name: "delegate_agent", args: { action: "wait", session_id } }] }
    return { text: "Ticket review received." }
  })
  try {
    await writeProviderConfig(directory, await stream.listen())
    await Instance.provide({ directory, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Review target" })
      const delegate = await DelegateAgentTool.init()
      const model = await Provider.getModel(target.providerID, target.modelID)
      const ctx = () => makeDelegateCtx(sessionID, directory, model, Identifier.ascending("call"))
      const child = JSON.parse((await delegate.execute({ instruction: "Check the ticket." }, ctx())).output)
      session_id = child.session_id
      await SessionPrompt.prompt({
        sessionID, agent: "coding", author: "user", model: target, parts: [{ type: "text", text: "Collect the review." }],
      })
      const invalid = (await Session.messages({ sessionID })).flatMap(turn => turn.parts)
        .find(part => part.type === "tool" && part.callID === "ambiguous")
      if (invalid?.type !== "tool" || invalid.state.status !== "error") throw new Error("Expected rejected wait")
      expect(invalid.state.input).toEqual({ action: "wait", session_id, session_ids: [session_id], instruction })
      const issues = [
        { code: "custom", path: ["session_ids"], message: "Specify exactly one of session_id or session_ids for wait" },
        { code: "custom", path: ["instruction"], message: "instruction can only be specified when action is 'spawn' or 'resume'" },
      ]
      const detail = JSON.stringify(issues)
      expect(invalid.state.failure.message.length).toBe(detail.length)
      expect(JSON.parse(invalid.state.failure.message)).toEqual(issues)
      expect(delivered[0]).toBe(`tool-input-invalid/tool-input-invalid at session.processor.tool-error: ${detail}; data={"toolCallId":"ambiguous","toolName":"delegate_agent"}`)
      expect(child.handoff).toBe(handoff)
      expect(JSON.parse(delivered[1]!)).toEqual(child)
      const port = SessionHarnessDriver.open(sessionID)
      await expect(port.submit({ type: "subagent", action: "cancel", sessionID: session_id, sessionIDs: [session_id] }))
        .rejects.toMatchObject({ issues: [{ code: "custom", path: ["sessionIDs"], message: "sessionIDs can only be specified for wait" }] })
      await expect(port.submit({ type: "subagent", action: "wait" }))
        .rejects.toMatchObject({ issues: [{ code: "custom", path: ["sessionID"], message: "Specify exactly one of sessionID or sessionIDs for wait" }] })
      await expect(delegate.execute({ action: "list", session_id }, ctx())).rejects.toThrow("session_id cannot be specified for list")
      await expect(port.submit({ type: "subagent", action: "list", waitMs: 0 }))
        .rejects.toMatchObject({ issues: [{ code: "custom", path: ["waitMs"], message: "waitMs can only be specified for wait" }] })
      await expect(delegate.execute({ action: "list", wait_ms: 0 }, ctx())).rejects.toThrow("wait_ms can only be specified for wait")
      for (const option of [{ instruction: "Check again." }, { background: false }, { model: "local-p1/coder" }]) {
        await expect(delegate.execute({ action: "wait", session_id, ...option }, ctx()))
          .rejects.toThrow(`${Object.keys(option)[0]} can only be specified when action is 'spawn' or 'resume'`)
      }
      await expect(delegate.execute({ action: "resume", session_id, instruction: "Check again.", fork_context: true }, ctx()))
        .rejects.toThrow("fork_context can only be specified when action is 'spawn'")
      await expect(delegate.execute({ action: "resume", instruction: "Recheck." }, ctx())).rejects.toThrow("session_id is required")
      const observed = await port.submit({ type: "subagent", action: "wait", sessionIDs: [` ${session_id} `, session_id] })
      expect(observed.detail).toMatchObject({
        allSettled: true, snapshots: [{ sessionID: session_id, finalMessageID: child.final_message_id, handoff }],
      })
    } })
  } finally {
    await stream.close()
  }
}, 120_000)

test.each(["physically_deleted", "tombstoned"])("a parent lists the current sibling after another local review is %s", async status => {
  await using project = await memoryDirectory()
  const stream = startControlledStreamingServer(() => ({ text: "Receipt reviewed." }))
  try {
    await writeProviderConfig(project.path, await stream.listen())
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: parentID } = await Session.create({ kind: "assistant" })
      const model = await Provider.getModel("local-p1", "coder")
      const delegate = await DelegateAgentTool.init()
      const context = () => makeDelegateCtx(parentID, project.path, model, Identifier.ascending("call"))
      const launch = async (instruction: string) =>
        JSON.parse((await delegate.execute({ instruction }, context())).output).session_id as string
      const first = await launch("Review the first receipt.")
      const sibling = await launch("Review the second receipt.")
      await Session.setTitle({ sessionID: sibling, title: "Current review" })
      if (status === "tombstoned") await Session.fork({ sessionID: first, purpose: "side-chat" })
      const deleted = await EngineService.deleteSession(first, { projectID: Instance.project.id })
      expect(deleted).toMatchObject({ sessionID: first, status })
      const listed = JSON.parse((await delegate.execute({ action: "list" }, context())).output)
      expect(listed).toMatchObject({
        count: 1, subagents: [{ sessionID: sibling, title: "Current review", status: "completed" }],
      })
      const waited = await SessionHarnessDriver.open(parentID).submit({ type: "subagent", action: "wait", sessionID: sibling })
      expect(waited.detail).toMatchObject({
        allSettled: true, snapshots: [{ sessionID: sibling, title: "Current review", handoff: "Receipt reviewed." }],
      })
    } })
  } finally {
    await stream.close()
  }
}, 120_000)

test("an oversized handoff keeps its child and final message through direct delivery, restart and archive", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-p1", modelID: "coder" }
  const handoff = "Review opened.\n" + "行程核对 🧾 ".repeat(4000) + "差额 18 元。\nReview closed."
  const delivered: string[] = []
  let page = ""
  let filePath: string
  let session_id: string
  const stream = startControlledStreamingServer((body, step) => {
    if (step === 1) return { toolCalls: [{ id: "request", name: "delegate_agent", args: { instruction: "Review itinerary." } }] }
    if (step === 2) return { text: handoff }
    if (step === 4) return { toolCalls: [{ id: "again", name: "delegate_agent", args: { action: "wait", session_id } }] }
    const messages = body.messages as { role: string; content: string }[]
    const content = messages.findLast(message => message.role === "tool")?.content ?? ""
    if (step === 6) page = content
    else delivered.push(content)
    if (step === 5) {
      return { toolCalls: [{ id: "original", name: "read", args: { filePath } }] }
    }
    return { text: "Review received." }
  })
  const prompt = (sessionID: string, text: string) => SessionPrompt.prompt({
    sessionID, agent: "coding", author: "user", model, parts: [{ type: "text", text }],
  })
  try {
    await writeProviderConfig(directory, await stream.listen())
    const parentID = await Instance.provide({ directory, fn: async () => {
      const parent = await Session.create({
        kind: "assistant", title: "Single review", permission: [{ permission: "read", pattern: "*", action: "allow" }],
      })
      await prompt(parent.id, "Review my itinerary.")
      return parent.id
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const [child] = SubagentRuntime.listManagedRuns(parentID)
      session_id = child!.sessionID
      const reply = (await Session.messages({ sessionID: session_id })).at(-1)!
      expect(reply.parts.filter(part => part.type === "text").map(part => part.text)).toEqual([handoff])
      const identity = { kind: "terminal_success", session_id, final_message_id: reply.info.id }
      filePath = JSON.parse(delivered[0]!).full_output_path
      await prompt(parentID, "Collect this review again.")
      expect(page).toContain("Review opened.")
      expect(page).toMatch(/Use offset=1, column=\d+ to continue/)
      const restored = await Session.create({ kind: "assistant", title: "Imported review" })
      await SessionEventLog.importJsonl(restored.id, await SessionEventLog.exportJsonl(parentID))
      const preview = { ...identity, truncated: true, handoff_preview: expect.stringMatching(/^Review opened\.[\s\S]+差额 18 元。\nReview closed\.$/) }
      for (const content of delivered) expect(JSON.parse(content)).toMatchObject(preview)
      for (const sessionID of [parentID, restored.id]) {
        const records = (await Session.messages({ sessionID })).flatMap(turn => turn.parts)
          .filter(part => part.type === "tool" && part.tool === "delegate_agent")
        expect(records).toHaveLength(2)
        for (const part of records) {
          if (part.type !== "tool" || part.state.status !== "completed") throw new Error("Expected a completed review")
          const report = JSON.parse(part.state.output)
          expect(report).toEqual({ ...preview, full_output_path: part.state.metadata.outputPath })
          expect(JSON.parse(await readFile(report.full_output_path, "utf8"))).toEqual({ ...identity, handoff })
        }
      }
      const delegate = await DelegateAgentTool.init()
      const ctx = makeDelegateCtx(parentID, directory, await Provider.getModel(model.providerID, model.modelID), Identifier.ascending("call"))
      const wait = { action: "wait" as const, session_id }
      const restricted = await delegate.execute(wait, { ...ctx, executionSurface: Tool.executionSurface(["delegate_agent"], []) })
      expect(JSON.parse(restricted.output)).toEqual({ ...preview, full_output_path: null })
      const script = await RunScriptTool.init()
      const raw = await script.execute({
        code: `return JSON.parse((await tools.delegate_agent(${JSON.stringify(wait)})).output).handoff.length`,
      }, { ...ctx, callID: Identifier.ascending("call") })
      expect(raw.output).toBe(`Result:\n${handoff.length}`)
    } })
  } finally {
    await stream.close()
  }
}, 180_000)

test("a queued child input keeps the preceding handoff available until the next run starts", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-p1", modelID: "coder" }
  const stream = startControlledStreamingServer((_, step) => ({ text: `Reviewed item ${step}.` }))
  try {
    await writeProviderConfig(directory, await stream.listen())
    const { parentID, completed, queued } = await Instance.provide({ directory, fn: async () => {
      const { id: parentID } = await Session.create({ kind: "assistant", title: "Review queue" })
      const delegate = await DelegateAgentTool.init()
      const provider = await Provider.getModel(model.providerID, model.modelID)
      const receipt = await delegate.execute({ instruction: "Review the first item." },
        makeDelegateCtx(parentID, directory, provider, Identifier.ascending("call")))
      const { session_id: sessionID, final_message_id: finalMessageID } = JSON.parse(receipt.output)
      await SessionPromptState.release(sessionID, directory)
      const owner = SessionPromptState.start(sessionID, directory)
      if (!owner) throw new Error("Expected a fresh child prompt owner")
      try {
        const pending = await SessionPrompt.prompt({
          sessionID, model, agent: "coding", author: "user", noReply: true,
          parts: [{ type: "text", text: "Review the second item." }],
        })
        expect(pending.info).toMatchObject({ role: "user", pendingDelivery: true })
        const completed = { sessionID, finalMessageID, status: "completed", handoff: "Reviewed item 1." }
        return { parentID, completed, queued: pending.info.id }
      } finally {
        await SessionPromptState.release(sessionID, directory)
      }
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const { sessionID } = completed
      const input = await MessageStore.get({ sessionID, messageID: queued })
      expect(input.info).toMatchObject({ id: queued, pendingDelivery: true })
      expect(SubagentRuntime.listManagedRuns(parentID)).toMatchObject([completed])
      const collected = await SessionHarnessDriver.open(parentID).submit({ type: "subagent", action: "wait", sessionID })
      expect(collected.detail).toMatchObject({ allSettled: true, snapshots: [completed] })
      const reply = await SessionPrompt.loop({ sessionID, reply_to_message_id: queued })
      expect(reply.info).toMatchObject({ parentID: queued, finish: "stop" })
      expect(SubagentRuntime.getManagedRun(parentID, sessionID)).toMatchObject({
        sessionID, status: "completed", finalMessageID: reply.info.id, handoff: "Reviewed item 2.",
      })
    } })
  } finally {
    await stream.close()
  }
}, 120_000)

test("an oversized child list keeps status and a readable original through restart and archive", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const target = { providerID: "local-p1", modelID: "coder" }
  const title = "行程核对 ".repeat(5_000)
  let delivered = ""
  const stream = startControlledStreamingServer((body, step) => {
    if (step === 1) return { text: "Receipt verified." }
    if (step === 2) return { toolCalls: [{ id: "children", name: "delegate_agent", args: { action: "list" } }] }
    const messages = body.messages as { role: string; content: string }[]
    delivered = messages.findLast(message => message.role === "tool")?.content ?? ""
    return { text: "Review located." }
  })
  try {
    await writeProviderConfig(directory, await stream.listen())
    const { parentID, child } = await Instance.provide({ directory, fn: async () => {
      const { id: parentID } = await Session.create({ kind: "assistant", title: "Review status" })
      const model = await Provider.getModel(target.providerID, target.modelID)
      const ctx = makeDelegateCtx(parentID, directory, model, Identifier.ascending("call"))
      const delegate = await DelegateAgentTool.init()
      const result = JSON.parse((await delegate.execute({ instruction: "Verify the receipt." }, ctx)).output)
      const child = { sessionID: result.session_id, finalMessageID: result.final_message_id, status: "completed" }
      await Session.setTitle({ sessionID: child.sessionID, title })
      return { parentID, child }
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      await SessionPrompt.prompt({
        sessionID: parentID, agent: "coding", author: "user", model: target,
        parts: [{ type: "text", text: "List the reviews." }],
      })
      const preview = { kind: "subagent_list", count: 1, truncated: true, subagents: [child] }
      const restored = await Session.create({ kind: "assistant", title: "Restored review" })
      await SessionEventLog.importJsonl(restored.id, await SessionEventLog.exportJsonl(parentID))
      for (const sessionID of [parentID, restored.id]) {
        const call = (await Session.messages({ sessionID })).flatMap(message => message.parts)
          .find(part => part.type === "tool" && part.callID === "children")
        if (call?.type !== "tool" || call.state.status !== "completed") throw new Error("Expected a completed list")
        const file = call.state.metadata.outputPath
        if (typeof file !== "string") throw new Error("Expected a recoverable list")
        const full = await readFile(file, "utf8")
        expect(JSON.parse(full)).toMatchObject({
          kind: "subagent_list", count: 1, subagents: [{ ...child, title }],
        })
        const receipt = { ...preview, full_output_path: file }
        expect(JSON.parse(call.state.output)).toEqual(receipt)
        if (sessionID === parentID) expect(JSON.parse(delivered)).toEqual(receipt)
      }
      const delegate = await DelegateAgentTool.init()
      const model = await Provider.getModel(target.providerID, target.modelID)
      const restricted = await delegate.execute({ action: "list" }, {
        ...makeDelegateCtx(parentID, directory, model, Identifier.ascending("call")),
        executionSurface: Tool.executionSurface(["delegate_agent"], []),
      })
      expect(JSON.parse(restricted.output)).toEqual({ ...preview, full_output_path: null })
    } })
  } finally {
    await stream.close()
  }
}, 120_000)

test("a reopened parent can list long reviews in one model turn and collect each exact handoff", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const target = { providerID: "local-p1", modelID: "coder" }
  const reviews = ["train", "hotel"].map(topic => `${topic} verified. `.repeat(1900).trim())
  const children: { sessionID: string; finalMessageID: string }[] = []
  const recorded: { sessionID: string; startedAt: number; endedAt: number }[] = []
  const batch = { action: "wait" as const, session_ids: [] as string[] }
  const delivered: string[] = []
  const third = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const stream = startControlledStreamingServer((body, step) => {
    if (step <= reviews.length) return { text: reviews[step - 1] }
    if (step === 3) return { toolCalls: [{ id: "reviews", name: "delegate_agent", args: { action: "list" } }] }
    if (step === 6) {
      third.resolve()
      return { text: "Third review.", wait: release.promise }
    }
    if (step === 7) return { toolCalls: [{ id: "partial", name: "delegate_agent", args: { ...batch, wait_ms: 0 } }] }
    const messages = body.messages as { role: string; content: string }[]
    delivered.push(messages.findLast(message => message.role === "tool")?.content ?? "")
    if (step === 4) return { toolCalls: [{ id: "collect", name: "delegate_agent", args: batch }] }
    return { text: "Reviews located." }
  })
  try {
    await writeProviderConfig(directory, await stream.listen())
    const parentID = await Instance.provide({ directory, fn: async () => {
      const { id: parentID } = await Session.create({ kind: "assistant", title: "Review collection" })
      const model = await Provider.getModel(target.providerID, target.modelID)
      const delegate = await DelegateAgentTool.init()
      for (const instruction of ["Review the train ticket.", "Review the hotel bill."]) {
        const ctx = makeDelegateCtx(parentID, directory, model, Identifier.ascending("call"))
        const receipt = await delegate.execute({ instruction }, ctx)
        const result = JSON.parse(receipt.output)
        expect(result.handoff).toBe(reviews[children.length])
        const history = await Session.messages({ sessionID: result.session_id })
        const input = history.find(message => message.info.role === "user")!.info
        const reply = history.find(message => message.info.id === result.final_message_id)!.info
        if (reply.role !== "assistant" || !reply.time.completed) throw new Error("Expected a completed review")
        recorded.unshift({ sessionID: result.session_id, startedAt: input.time.created, endedAt: reply.time.completed })
        children.push({ sessionID: result.session_id, finalMessageID: result.final_message_id })
        batch.session_ids.push(result.session_id)
      }
      expect(SubagentRuntime.listManagedRuns(parentID)).toMatchObject(recorded)
      return parentID
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      await SessionPrompt.prompt({
        sessionID: parentID, agent: "coding", author: "user", model: target,
        parts: [{ type: "text", text: "List the latest reviews." }],
      })
      const messages = await Session.messages({ sessionID: parentID })
      const call = messages.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "reviews")
      if (call?.type !== "tool" || call.state.status !== "completed") throw new Error("Expected a completed list")
      const expected = [...children].reverse().map(child => ({ ...child, status: "completed" }))
      for (const output of [call.state.output, delivered[0]!]) {
        expect(JSON.parse(output)).toMatchObject({ kind: "subagent_list", count: 2, subagents: expected })
        expect(JSON.parse(output).subagents).toMatchObject(recorded)
      }
      const summary = children.map(child => ({ ...child, status: "completed" }))
      const preview = { kind: "wait_settled", all_settled: true, timed_out: false, truncated: true, subagents: summary }
      expect(JSON.parse(delivered[1]!)).toMatchObject(preview)
      const restored = await Session.create({ kind: "assistant", title: "Reopened reviews" })
      const archive = await SessionEventLog.exportJsonl(parentID)
      const mismatched = JSON.stringify({ ...preview, full_output_path: "unrelated-report.txt" })
      await expect(SessionEventLog.importJsonl(restored.id, archive.replace(JSON.stringify(delivered[1]), JSON.stringify(mismatched))))
        .rejects.toMatchObject({
          name: "SessionRolloutImportError",
          data: { code: "invalid_bundle", message: "Subagent result path does not match the tool output binding" },
        })
      await SessionEventLog.importJsonl(restored.id, archive)
      for (const sessionID of [parentID, restored.id]) {
        const history = await Session.messages({ sessionID })
        const wait = history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "collect")
        if (wait?.type !== "tool" || wait.state.status !== "completed") throw new Error("Expected a completed batch wait")
        const result = JSON.parse(wait.state.output)
        expect(result).toEqual({ ...preview, full_output_path: wait.state.metadata.outputPath })
        const full = JSON.parse(await readFile(result.full_output_path, "utf8"))
        expect(full.subagents.map((child: { handoff: string }) => child.handoff)).toEqual(reviews)
      }
      const model = await Provider.getModel(target.providerID, target.modelID)
      const delegate = await DelegateAgentTool.init()
      const context = () => makeDelegateCtx(parentID, directory, model, Identifier.ascending("call"))
      const restricted = await delegate.execute(batch, { ...context(), executionSurface: Tool.executionSurface(["delegate_agent"], []) })
      expect(JSON.parse(restricted.output)).toEqual({ ...preview, full_output_path: null })
      const script = await RunScriptTool.init()
      const raw = await script.execute({
        code: `const report = await tools.delegate_agent(${JSON.stringify(batch)})
          return JSON.parse(report.output).subagents.map(run => [run.handoff.length, run.handoff.slice(-15)])`,
      }, context())
      expect(JSON.parse(raw.output.slice("Result:\n".length))).toEqual(reviews.map(value => [value.length, value.slice(-15)]))
      for (const [index, child] of children.entries()) {
        const receipt = await delegate.execute({ action: "wait", session_id: child.sessionID }, context())
        expect(JSON.parse(receipt.output)).toEqual({
          kind: "terminal_success", session_id: child.sessionID, final_message_id: child.finalMessageID, handoff: reviews[index],
        })
      }
      const started = await delegate.execute({ instruction: "Check another review.", background: true }, context())
      const session_id = JSON.parse(started.output).session_id as string
      batch.session_ids.push(session_id)
      try {
        await awaitWithAbort(third.promise, AbortSignal.timeout(30_000))
        await SessionPrompt.prompt({
          sessionID: parentID, agent: "coding", author: "user", model: target,
          parts: [{ type: "text", text: "Check all three reviews now." }],
        })
        expect(JSON.parse(delivered[2]!)).toMatchObject({
          kind: "wait_pending", all_settled: false, timed_out: true, truncated: true,
          subagents: [...summary, { sessionID: session_id, status: "running" }],
        })
      } finally {
        await delegate.execute({ action: "cancel", session_id }, context())
        release.resolve()
      }
      const partial = (await Session.messages({ sessionID: parentID })).find(turn =>
        turn.parts.some(part => part.type === "tool" && part.callID === "partial"))
      const result = partial?.parts.find(part => part.type === "tool" && part.callID === "partial")
      expect(result).toMatchObject({ state: { status: "completed", output: delivered[2] } })
      const update = SessionRuntimeContext.ephemeralHandlesUpdate({
        messages: [partial!], liveProcesses: [], liveShells: [],
        resolveSubagents: ids => SubagentRuntime.listManagedRuns(parentID, ids),
      })
      expect(JSON.parse(update!.snapshot).lostSubagents).toEqual([session_id])
    } })
  } finally {
    release.resolve()
    await stream.close()
  }
}, 180_000)

function controlledReview() {
  const provider = startControlledStreamingProvider({ promptDeltas: [{ content: "Receipt reviewed." }] })
  async function request(index: number) {
    const signal = AbortSignal.timeout(30_000)
    while (!provider.promptRequests()[index]) {
      signal.throwIfAborted()
      await Bun.sleep(10)
    }
    return provider.promptRequests()[index]!
  }
  return {
    provider, request,
    [Symbol.dispose]() {
      for (const pending of provider.requests) pending.release()
      provider.server.stop(true)
    },
  }
}

test("a delegate wait that expired during publication leaves the persisted run available for a fresh call", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  using review = controlledReview()
  await writeProviderConfig(directory, review.provider.server.port!)
  await Instance.provide({ directory, fn: async () => {
    const parent = await Session.create({ kind: "assistant", title: "Delegation deadline" })
    const child = await Session.createNext({
      kind: "assistant", parentID: parent.id, directory, title: "Original review",
      metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
    })
    const model = await Provider.getModel("local-p1", "coder")
    const context = () => makeDelegateCtx(parent.id, directory, model, Identifier.ascending("call"))
    const tool = await DelegateAgentTool.init()
    const params = { action: "wait" as const, session_id: child.id, wait_ms: 0 }
    const ctx = context()
    let deadline!: ToolExecutionDeadline
    const expired = tool.execute(params, {
      ...ctx, extra: {
        ...ctx.extra,
        toolExecutionDeadlineObserver: async (current: ToolExecutionDeadline) => {
          deadline = current
          if (current.signal.aborted) return
          await new Promise<void>(resolve => current.signal.addEventListener("abort", () => resolve(), { once: true }))
        },
      },
    })
    const reason = await expired.catch(error => error)
    expect(reason).toMatchObject({ name: "TimeoutError" })
    expect(reason).toBe(deadline.timeoutReason)
    const controller = new AbortController()
    const stopped = Object.freeze({ request: "withdraw during deadline publication" })
    await expect(tool.execute(params, {
      ...ctx, abort: controller.signal,
      extra: { ...ctx.extra, toolExecutionDeadlineObserver: async () => controller.abort(stopped) },
    })).rejects.toBe(stopped)
    const fresh = await tool.execute(params, context())
    expect(JSON.parse(fresh.output)).toMatchObject({
      kind: "wait_settled", all_settled: true, timed_out: false,
      subagents: [{ sessionID: child.id, status: "aborted", title: "Original review" }],
    })
  } })
}, 60_000)

test("a cold batch validates ownership before collection and preserves the caller's cancellation", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  await Instance.provide({ directory, fn: async () => {
    const parent = await Session.create({ kind: "assistant", title: "Batch owner" })
    const other = await Session.create({ kind: "assistant", title: "Another owner" })
    const create = (parentID: string, title: string) => Session.createNext({
      kind: "assistant", parentID, directory, title,
      metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
    })
    const first = await create(parent.id, "First review")
    const second = await create(parent.id, "Second review")
    const foreign = await create(other.id, "Other review")
    const missing = Identifier.ascending("session")
    const driver = SessionHarnessDriver.open(parent.id)
    const wait = (sessionIDs: string[], signal?: AbortSignal) =>
      driver.submit({ type: "subagent", action: "wait", sessionIDs, waitMs: 0 }, { signal })
    const cancelled = new Error("Stop collecting this batch")
    await expect(wait([first.id, missing], AbortSignal.abort(cancelled))).rejects.toBe(cancelled)
    await expect(wait([first.id, missing, foreign.id])).rejects.toMatchObject({
      name: "NotFoundError", data: { message: `Session not found: ${missing}` },
    })
    await expect(wait([first.id, foreign.id, missing])).rejects.toThrow(
      `delegate_agent cannot access session '${foreign.id}' because it is not owned by current session '${parent.id}'`,
    )
    const receipt = await wait([second.id, first.id, second.id])
    expect(receipt.detail).toMatchObject({
      allSettled: true, snapshots: [
        { sessionID: second.id, status: "aborted", title: "Second review" },
        { sessionID: first.id, status: "aborted", title: "First review" },
      ],
    })
  } })
}, 60_000)

test("cancelling concurrent batch waits delivers the completed child's original wake once", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  using review = controlledReview()
  await writeProviderConfig(directory, review.provider.server.port!)
  await Instance.provide({ directory, fn: async () => {
    const { id: parentID } = await Session.create({ kind: "assistant", title: "Review owner" })
    const model = await Provider.getModel("local-p1", "coder")
    const messageID = Identifier.ascending("message")
    const origin = SessionPrompt.prompt({
      sessionID: parentID, messageID, agent: "coding", author: "user", model: { providerID: model.providerID, modelID: model.id },
      parts: [{ type: "text", text: "Review the receipts." }],
    })
    const parentRequest = await review.request(0)
    const delegate = await DelegateAgentTool.init()
    const context = () => ({ ...makeDelegateCtx(parentID, directory, model, Identifier.ascending("call")), messageID })
    const launch = async (instruction: string) => {
      const result = await delegate.execute({ instruction, background: true }, context())
      return JSON.parse(result.output).session_id as string
    }
    try {
      const train = await launch("Check the train receipt.")
      const first = await review.request(1)
      const input = (await Session.messages({ sessionID: train })).find(message => message.info.role === "user")!
      expect(SubagentRuntime.getManagedRun(parentID, train)).toMatchObject({
        status: "running", startedAt: input.info.time.created,
      })
      const hotel = await launch("Check the hotel receipt.")
      await review.request(2)
      const port = SessionHarnessDriver.open(parentID)
      const waiters = [new Error("Stop waiting for both reviews"), Object.freeze({ request: "withdraw batch" })].map(reason => {
        const controller = new AbortController()
        const result = port.submit({ type: "subagent", action: "wait", sessionIDs: [train, hotel], waitMs: 60_000 },
          { signal: controller.signal })
        return { controller, result, reason }
      })
      first.release()
      const completion = AbortSignal.timeout(30_000)
      while (SubagentRuntime.getManagedRun(parentID, train)?.status === "running") {
        completion.throwIfAborted()
        await Bun.sleep(10)
      }
      const settled = SubagentRuntime.getManagedRun(parentID, train)!
      expect(settled).toMatchObject({ status: "completed", handoff: "Receipt reviewed." })
      const rejections = Promise.allSettled(waiters.map(waiter => waiter.result))
      for (const { controller, reason } of waiters) controller.abort(reason)
      const outcomes = await rejections
      const wake = AbortSignal.timeout(5_000)
      while (!SessionInbox.state(parentID).nextTurn.length && !wake.aborted) await Bun.sleep(15)
      const [tool, protocol] = await Promise.allSettled([
        delegate.execute({ action: "wait", session_id: hotel, session_ids: [train], wait_ms: 0 }, context()),
        port.submit({ type: "subagent", action: "wait", sessionID: hotel, sessionIDs: [train], waitMs: 0 }),
      ])
      const stoppedWaiting = Object.freeze({ request: "withdraw before reading the handoff" })
      const signal = AbortSignal.abort(stoppedWaiting)
      const withdrawn = await Promise.allSettled([
        delegate.execute({ action: "wait", session_ids: [train, Identifier.ascending("session")] }, { ...context(), abort: signal }),
        port.submit({ type: "subagent", action: "wait", sessionID: train }, { signal }),
      ])
      const pending = SessionInbox.state(parentID)
      expect({
        tool: tool.status === "rejected" ? tool.reason.message : JSON.parse(tool.value.output),
        protocol: protocol.status === "rejected" ? protocol.reason.issues : protocol.value.detail,
        pending: pending.nextTurn.map(item => item.requestID),
      }).toEqual({
        tool: expect.stringContaining("Specify exactly one of session_id or session_ids for wait"),
        protocol: [{ code: "custom", path: ["sessionIDs"], message: "Specify exactly one of sessionID or sessionIDs for wait" }],
        pending: [`subagent-settled:${train}:${settled.finalMessageID}`],
      })
      const claimed = await port.submit({ type: "subagent", action: "wait", sessionIDs: [train, hotel, train], waitMs: 0 })
      const afterClaim = SessionInbox.state(parentID)
      const collected = await delegate.execute({ action: "wait", session_id: train }, context())
      expect(JSON.parse(collected.output)).toMatchObject({ session_id: train, handoff: settled.handoff })
      const stopped = await delegate.execute({ action: "cancel", session_id: hotel }, context())
      expect(JSON.parse(stopped.output)).toMatchObject({ session_id: hotel, status: "aborted" })
      expect(pending.nextTurn).toMatchObject([{
        sourceKind: "subagent", requestID: `subagent-settled:${train}:${settled.finalMessageID}`,
        textPreview: expect.stringContaining(settled.handoff!),
      }])
      expect(claimed.detail).toMatchObject({
        timedOut: true, snapshots: [
          { sessionID: train, status: "completed", handoff: settled.handoff },
          { sessionID: hotel, status: "running" },
        ],
      })
      expect([afterClaim.revision, SessionInbox.state(parentID).revision]).toEqual([pending.revision + 1, pending.revision + 1])

      // A sibling can finish after a partial poll while the caller is still
      // collecting the older result. Only the returned terminal was collected.
      const meal = await launch("Check the meal receipt.")
      const request = await review.request(3)
      const limit = AbortSignal.timeout(30_000)
      const partial = await SubagentRuntime.waitManagedRuns({
        parentSessionID: parentID, sessionIDs: [train, meal], waitMs: 0,
      }, async (_, markConsumed) => {
        request.release()
        while (SubagentRuntime.getManagedRun(parentID, meal)?.status === "running") {
          limit.throwIfAborted()
          await Bun.sleep(20)
        }
        markConsumed()
      })
      expect(partial.snapshots).toMatchObject([
        { sessionID: train, status: "completed" }, { sessionID: meal, status: "running" },
      ])
      const result = SubagentRuntime.getManagedRun(parentID, meal)!
      while (!SessionInbox.state(parentID).nextTurn.length && !limit.aborted) await Bun.sleep(15)
      expect(SessionInbox.state(parentID).nextTurn).toMatchObject([{
        requestID: `subagent-settled:${meal}:${result.finalMessageID}`, textPreview: expect.stringContaining(result.handoff!),
      }])
      const collectedMeal = await delegate.execute({ action: "wait", session_id: meal }, context())
      expect(JSON.parse(collectedMeal.output)).toMatchObject({ session_id: meal, handoff: result.handoff })
      for (const outcome of withdrawn) {
        expect(outcome.status).toBe("rejected")
        if (outcome.status === "rejected") expect(outcome.reason).toBe(stoppedWaiting)
      }
      outcomes.forEach((outcome, index) => {
        expect(outcome.status).toBe("rejected")
        if (outcome.status === "rejected") expect(outcome.reason).toBe(waiters[index]!.reason)
      })
    } finally {
      for (const child of review.provider.promptRequests().slice(1)) child.release()
      parentRequest.release()
      await origin
    }
  } })
}, 120_000)

test("a batch wait observes a completed sibling's worktree discard while another child is running", async () => {
  await using project = await memoryProject("wait-current-worktree")
  const directory = project.path
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const stream = startControlledStreamingServer((_, step) => {
    if (step === 1) return { text: "First review." }
    entered.resolve()
    return { text: "Second review.", wait: release.promise }
  })
  try {
    await writeProviderConfig(directory, await stream.listen())
    const { parentSessionID, first, collected } = await Instance.provide({ directory, fn: async () => {
      const { id: parentSessionID } = await Session.create({ kind: "assistant", title: "Compare reviews" })
      const model = await Provider.getModel("local-p1", "coder")
      const context = () => makeDelegateCtx(parentSessionID, directory, model, Identifier.ascending("call"))
      const delegate = await DelegateAgentTool.init()
      const first: string = JSON.parse((await delegate.execute({
        instruction: "Check the draft.", isolation: "worktree",
      }, context())).output).session_id
      const second: string = JSON.parse((await delegate.execute({
        instruction: "Check the index.", background: true,
      }, context())).output).session_id
      await awaitWithAbort(entered.promise, AbortSignal.timeout(60_000))
      const waiting = waitManagedSubagents({ parentSessionID, sessionIDs: [first, second], waitMs: 60_000 })
      const receipt = await SessionHarnessDriver.open(parentSessionID).submit({
        type: "subagent", action: "discard", sessionID: first,
      })
      expect(receipt.detail).toMatchObject({ hadWorktree: true, worktreeCleanedUp: true })
      release.resolve()
      const batch = await waiting
      expect(batch.snapshots.map(row => row.handoff)).toEqual(["First review.", "Second review."])
      return { parentSessionID, first, collected: batch.worktrees[first] }
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const cold = await waitManagedSubagents({ parentSessionID, sessionIDs: [first], waitMs: 0 })
      expect(cold.worktrees[first]).toMatchObject({ state: "discarded", cleaned_up: true, worktree_path: null })
      expect(collected).toEqual(cold.worktrees[first])
    } })
  } finally {
    release.resolve()
    await stream.close()
  }
}, 180_000)

test("a failed worktree inspection returns the completed background handoff to its parent", async () => {
  await using project = await memoryProject("wait-inspection")
  const directory = project.path
  const entering = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const stream = startControlledStreamingServer(() => {
    entering.resolve()
    return { text: "The draft is ready.", wait: release.promise }
  })
  try {
    await writeProviderConfig(directory, await stream.listen())
    await writeFile(path.join(directory, "draft.txt"), "Original")
    await runFixtureGit(directory, ["add", "draft.txt"])
    await runFixtureGit(directory, ["commit", "-m", "Record the draft"])
    await Instance.provide({ directory, fn: async () => {
      const { id: parentID } = await Session.create({ kind: "assistant", title: "Inspect a revision" })
      const model = await Provider.getModel("local-p1", "coder")
      const origin = await SessionPrompt.prompt({
        sessionID: parentID, agent: "coding", author: "user", noReply: true,
        model: { providerID: model.providerID, modelID: model.id }, parts: [{ type: "text", text: "Review the draft." }],
      })
      const context = () => ({ ...makeDelegateCtx(parentID, directory, model, Identifier.ascending("call")), messageID: origin.info.id })
      const delegate = await DelegateAgentTool.init()
      const owner = SessionPromptState.start(parentID, directory)
      if (!owner) throw new Error("Expected an active parent")
      try {
        const started = await delegate.execute({ instruction: "Review draft.txt", isolation: "worktree", background: true }, context())
        const { session_id, worktree_path } = JSON.parse(started.output)
        await awaitWithAbort(entering.promise, AbortSignal.timeout(60_000))
        await writeFile(path.join(worktree_path, "draft.txt"), "Reviewed")
        await runFixtureGit(worktree_path, ["config", "--local", "diff.external", "git unavailable-diff-driver"])
        const waiting = SessionHarnessDriver.open(parentID).submit({
          type: "subagent", action: "wait", sessionID: session_id, waitMs: 60_000,
        })
        release.resolve()
        await expect(waiting).rejects.toThrow("Cannot read worktree diff:")
        const finished = SubagentRuntime.getManagedRun(parentID, session_id)!
        expect(finished).toMatchObject({ status: "completed", handoff: "The draft is ready." })
        const limit = AbortSignal.timeout(30_000)
        while (!SessionInbox.state(parentID).nextTurn.length && !limit.aborted) await Bun.sleep(25)
        const pending = SessionInbox.state(parentID)
        expect(pending.nextTurn).toMatchObject([{
          requestID: `subagent-settled:${session_id}:${finished.finalMessageID}`,
          textPreview: expect.stringContaining(finished.handoff!),
        }])
        await runFixtureGit(worktree_path, ["config", "--local", "--unset", "diff.external"])
        const receipt = await delegate.execute({ action: "wait", session_id }, context())
        expect(JSON.parse(receipt.output)).toMatchObject({
          kind: "terminal_success", final_message_id: finished.finalMessageID, handoff: finished.handoff,
          worktree: { changed_files: ["draft.txt"] },
        })
        expect(SessionInbox.state(parentID).revision).toBe(pending.revision + 1)
        await delegate.execute({ action: "discard", session_id }, context())
      } finally {
        release.resolve()
        await SessionPromptState.finish(parentID, owner, directory)
      }
    } })
  } finally {
    release.resolve()
    await stream.close()
  }
}, 240_000)

test.each([
  ["tool", "wait"], ["tool", "cancel"], ["tool", "discard"], ["protocol", "cancel"], ["protocol", "discard"], ["tool", "apply"],
] as const)("a resumed child retains its earlier unclaimed handoff after %s %s", async (caller, action) => {
  await using project = action === "apply" ? await memoryProject("review-worktree") : await memoryDirectory()
  const directory = project.path
  const stream = startControlledStreamingServer((_, step) => ({ text: `Review ${step} delivered.` }))
  try {
    await writeProviderConfig(directory, await stream.listen())
    await Instance.provide({ directory, fn: async () => {
      const { id: parentID } = await Session.create({ kind: "assistant", title: "Successive reviews" })
      const model = await Provider.getModel("local-p1", "coder")
      const origin = await SessionPrompt.prompt({
        sessionID: parentID, agent: "coding", author: "user", noReply: true,
        model: { providerID: model.providerID, modelID: model.id },
        parts: [{ type: "text", text: "Collect both reviews." }],
      })
      const delegate = await DelegateAgentTool.init()
      const context = () => ({
        ...makeDelegateCtx(parentID, directory, model, Identifier.ascending("call")), messageID: origin.info.id,
      })
      const owner = SessionPromptState.start(parentID, directory)
      if (!owner) throw new Error("Expected the parent to own this turn")
      try {
        const pending = async (count: number) => {
          const limit = AbortSignal.timeout(action === "apply" ? 90_000 : 30_000)
          while (SessionInbox.state(parentID).nextTurn.length < count) {
            limit.throwIfAborted()
            await Bun.sleep(15)
          }
          return SessionInbox.state(parentID).nextTurn
        }
        const draft = path.join(directory, "review.txt")
        if (action === "apply") await writeFile(draft, "Draft")
        const started = await delegate.execute({
          instruction: "Compare ticket prices.", background: true,
          ...(action === "apply" ? { isolation: "worktree" as const } : {}),
        }, context())
        const { session_id, worktree_path } = JSON.parse(started.output)
        const [first] = await pending(1)
        const resumed = await delegate.execute({
          action: "resume", session_id, instruction: "Review reimbursement.", background: true,
        }, context())
        expect(JSON.parse(resumed.output)).toMatchObject({ session_id, status: "running" })
        const [, second] = await pending(2)
        const latest = SubagentRuntime.getManagedRun(parentID, session_id)!
        expect(latest).toMatchObject({ sessionID: session_id, status: "completed", handoff: "Review 2 delivered." })
        expect(second!.requestID).toBe(`subagent-settled:${session_id}:${latest.finalMessageID}`)
        const delivery = new ToolResultDelivery()
        if (action === "apply") {
          await writeFile(path.join(worktree_path, "review.txt"), "Approved")
          await writeFile(draft, "Local changes")
          const apply = async () => JSON.parse((await delegate.execute({ action, session_id }, { ...context(), delivery })).output)
          expect(await apply()).toMatchObject({ kind: "apply_conflict", conflicts: [{ path: "review.txt" }] })
          expect(SessionInbox.state(parentID).nextTurn.map(item => item.id)).toEqual([first!.id, second!.id])
          await writeFile(draft, "Draft")
          expect(await apply()).toMatchObject({ kind: "applied", applied_files: ["review.txt"] })
          expect(await readFile(draft, "utf8")).toBe("Approved")
        } else if (caller === "protocol") {
          const receipt = await SessionHarnessDriver.open(parentID).submit({ type: "subagent", action, sessionID: session_id })
          expect(receipt.detail).toMatchObject({ snapshot: latest })
        } else {
          const receipt = await delegate.execute({ action, session_id }, { ...context(), delivery })
          const result = JSON.parse(receipt.output)
          if (action === "wait") {
            expect(result).toMatchObject({
              kind: "terminal_success", session_id, final_message_id: latest.finalMessageID, handoff: "Review 2 delivered.",
            })
          } else {
            expect(result).toMatchObject({ kind: action === "cancel" ? "cancelled" : "discarded", session_id, status: "completed" })
          }
        }
        if (caller === "tool") {
          expect(SessionInbox.state(parentID).nextTurn.map(item => item.id)).toEqual([first!.id, second!.id])
          delivery.delivered()
        }
        expect(SessionInbox.state(parentID).nextTurn).toMatchObject([{
          id: first!.id, requestID: first!.requestID, textPreview: expect.stringContaining("Review 1 delivered."),
        }])
      } finally {
        await SessionPromptState.finish(parentID, owner, directory)
      }
    } })
  } finally {
    await stream.close()
  }
}, 240_000)

test("a delayed handoff preserves the interrupted resume in the reopened parent's next request", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  using review = controlledReview()
  await writeProviderConfig(directory, review.provider.server.port!)
  const { parentID, childID } = await Instance.provide({ directory, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Delayed handoff" })
    const parentID = session.id
    const model = await Provider.getModel("local-p1", "coder")
    const target = { providerID: model.providerID, modelID: model.id }
    const origin = await SessionPrompt.prompt({
      sessionID: parentID, agent: "coding", author: "user", model: target, noReply: true,
      parts: [{ type: "text", text: "Review both receipts." }],
    })
    const delegate = await DelegateAgentTool.init()
    const ctx = () => makeDelegateCtx(parentID, directory, model, Identifier.ascending("call"))
    const owner = SessionPromptState.start(parentID, directory)
    if (!owner) throw new Error("Expected a parent owner")
    try {
      const first = await delegate.execute({ background: true, instruction: "Check the train receipt." }, {
        ...ctx(), messageID: origin.info.id,
      })
      const childID = JSON.parse(first.output).session_id as string
      ;(await review.request(0)).release()
      const limit = AbortSignal.timeout(30_000)
      while (!SessionInbox.state(parentID).nextTurn.length) {
        limit.throwIfAborted()
        await Bun.sleep(15)
      }
      const completed = SubagentRuntime.getManagedRun(parentID, childID)!
      expect(completed.status).toBe("completed")
      const input = { action: "resume" as const, session_id: childID, background: true, instruction: "Check the hotel receipt." }
      const { messageID, callID, ...context } = ctx()
      const start = Date.now()
      const second = await delegate.execute(input, { ...context, messageID, callID })
      await review.request(1)
      await Session.persistMessage({
        info: {
          id: messageID, sessionID: parentID, parentID: origin.info.id, role: "assistant", author: "coding",
          agent: "coding", ...target, finish: "stop", time: { created: start, completed: Date.now() },
          path: { cwd: directory, root: directory }, cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [{
          id: Identifier.ascending("part"), sessionID: parentID, messageID, callID, type: "tool", tool: "delegate_agent",
          state: { status: "completed", input, output: second.output, title: second.title, metadata: second.metadata, time: { start, end: Date.now() } },
        }],
      })
      expect(await claimAndAdmitSessionInbox({
        session, target: "next_turn", ownerGeneration: SessionPromptOwner.current(parentID)!.generation, abort: owner,
      })).toBe(true)
      const wake = (await Session.messages({ sessionID: parentID })).at(-1)!
      expect(wake.info).toMatchObject({ role: "user", extra: {
        backgroundWakeup: { kind: "subagent", childSessionID: childID, finalMessageID: completed.finalMessageID },
      } })
      await SubagentRuntime.cancelManagedRun({ parentSessionID: parentID, sessionID: childID })
      return { parentID, childID }
    } finally {
      await SessionPromptState.finish(parentID, owner, directory)
    }
  } })
  await Instance.disposeAll()
  Database.close()
  await Instance.provide({ directory, fn: async () => {
    expect(SubagentRuntime.getManagedRun(parentID, childID)).toMatchObject({ status: "aborted" })
    const response = SessionPrompt.prompt({
      sessionID: parentID, agent: "coding", author: "user", model: { providerID: "local-p1", modelID: "coder" },
      parts: [{ type: "text", text: "Which review was interrupted?" }],
    })
    const sent = await review.request(2)
    sent.release()
    await response
    const latest = (await Session.messages({ sessionID: parentID })).findLast(row => row.info.role === "user")!
    const notice = latest.parts.find(p => p.type === "text" && SessionRuntimeContext.readEphemeralHandlesSnapshot(p.metadata))
    if (notice?.type !== "text") throw new Error("Expected the interrupted resume to reach the parent")
    expect(JSON.parse(SessionRuntimeContext.readEphemeralHandlesSnapshot(notice.metadata)!).lostSubagents).toEqual([childID])
    expect(JSON.stringify(sent.body)).toContain(JSON.stringify(notice.text).slice(1, -1))
  } })
}, 120_000)

test("older live and settled children keep their exact status beyond the recent history window", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  using review = controlledReview()
  const { provider, request } = review
  await writeProviderConfig(directory, provider.server.port!)
  const { parentID, running, cancelled, collected, liveTitles } = await Instance.provide({ directory, fn: async () => {
    const { id: parentID } = await Session.create({ kind: "assistant", title: "Audit owner" })
    const model = await Provider.getModel("local-p1", "coder")
    const target = { providerID: model.providerID, modelID: model.id }
    const delegate = await DelegateAgentTool.init()
    const inputID = Identifier.ascending("message")
    const messageID = Identifier.ascending("message")
    const start = Date.now()
    await Session.persistMessage({
      info: { id: inputID, sessionID: parentID, role: "user", author: "user", agent: "coding", model: target, time: { created: start } },
      parts: [{ id: Identifier.ascending("part"), sessionID: parentID, messageID: inputID, type: "text", text: "Review both receipts." }],
    })
    const parts: Message.ToolPart[] = []
    const record = async (input: Parameters<typeof delegate.execute>[0]) => {
      const callID = Identifier.ascending("call")
      const receipt = await delegate.execute(input, { ...makeDelegateCtx(parentID, directory, model, callID), messageID })
      parts.push({
        id: Identifier.ascending("part"), sessionID: parentID, messageID, callID, type: "tool", tool: "delegate_agent",
        state: { status: "completed", input, output: receipt.output, title: receipt.title, metadata: receipt.metadata, time: { start, end: Date.now() } },
      })
      return JSON.parse(receipt.output)
    }
    const running: string = (await record({ instruction: "Review the train ticket.", background: true })).session_id
    const activeRequest = await request(0)
    const cancelled: string = (await record({ instruction: "Review the hotel bill.", background: true })).session_id
    await request(1)
    await Session.setTitle({ sessionID: running, title: "Rail review" })
    await Session.setTitle({ sessionID: cancelled, title: "Hotel review" })
    const listed = await record({ action: "list" })
    const pending = await record({ action: "wait", session_ids: [running, cancelled], wait_ms: 0 })
    expect([listed.kind, pending.kind]).toEqual(["subagent_list", "wait_pending"])
    for (const receipt of [listed, pending]) {
      expect(receipt.subagents.map((run: { sessionID: string; status: string }) => [run.sessionID, run.status]).sort())
        .toEqual([[running, "running"], [cancelled, "running"]].sort())
    }
    const collected: string = (await record({ instruction: "Review the meal claim.", background: true })).session_id
    await request(2)
    const { snapshot: settled } = await SubagentRuntime.cancelManagedRun({ parentSessionID: parentID, sessionID: collected })
    const immediate = {
      single: SubagentRuntime.getManagedRun(parentID, collected),
      listed: SubagentRuntime.listManagedRuns(parentID).find(run => run.sessionID === collected),
      poll: await SubagentRuntime.waitManagedRuns({ parentSessionID: parentID, sessionIDs: [collected], waitMs: 0 }),
    }
    const receipt = await record({ action: "wait", session_ids: [` ${collected}`, `${collected} `], wait_ms: 30_000 })
    await Session.persistMessage({
      info: {
        id: messageID, sessionID: parentID, role: "assistant", author: "coding", agent: "coding",
        parentID: inputID, acceptedInputMessageIDs: [inputID], ...target, finish: "stop",
        time: { created: start, completed: Date.now() }, path: { cwd: directory, root: directory },
        cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      parts,
    })
    const stopped = await SubagentRuntime.cancelManagedRun({ parentSessionID: parentID, sessionID: cancelled })
    expect(stopped).toMatchObject({ cancelled: true, snapshot: { sessionID: cancelled, status: "aborted" } })
    for (let i = 0; i < 32; i++) {
      await Session.createNext({
        kind: "assistant", parentID, directory, title: `Later child ${i}`,
        metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
      })
    }
    expect((await SessionHarnessDriver.open(parentID).snapshot()).managedSubagents).toBe(32)
    const active = SubagentRuntime.listManagedRuns(parentID).filter((run) => run.status === "running")
    const followUp = SessionPrompt.prompt({
      sessionID: parentID, agent: "coding", author: "user", model: target,
      parts: [{ type: "text", text: "Check review status." }],
    })
    const sent = await request(3)
    sent.release()
    await followUp
    const latest = (await Session.messages({ sessionID: parentID })).findLast((m) => m.info.role === "user")!
    const notice = latest.parts.find((p) => p.type === "text" && SessionRuntimeContext.readEphemeralHandlesSnapshot(p.metadata))
    if (notice?.type !== "text") throw new Error("Expected the interrupted review receipt")
    for (let attempt = 0; attempt < 8; attempt++) {
      const pending = await SubagentRuntime.waitManagedRuns({ parentSessionID: parentID, sessionIDs: [running], waitMs: 5 })
      expect(pending).toMatchObject({ timedOut: true, snapshots: [{ sessionID: running, status: "running" }] })
    }
    const waiting = SubagentRuntime.waitManagedRuns({ parentSessionID: parentID, sessionIDs: [running], waitMs: 30_000 })
    await Session.setTitle({ sessionID: running, title: "Final rail review" })
    activeRequest.release()
    const completed = (await waiting).snapshots[0]!
    expect(settled).toMatchObject({ sessionID: collected, status: "aborted" })
    expect(immediate).toEqual({
      single: settled, listed: settled, poll: { allSettled: true, timedOut: false, snapshots: [settled] },
    })
    expect(receipt).toMatchObject({
      kind: "wait_settled", subagents: [{ sessionID: collected, status: "aborted" }],
    })
    expect(completed).toMatchObject({ status: "completed", handoff: "Receipt reviewed." })
    expect({
      running: active.map((run) => run.sessionID),
      interrupted: JSON.parse(SessionRuntimeContext.readEphemeralHandlesSnapshot(notice.metadata)!).lostSubagents,
    }).toEqual({ running: [running], interrupted: [cancelled] })
    expect(JSON.stringify(sent.body)).toContain(JSON.stringify(notice.text).slice(1, -1))
    const titles = (receipt: { subagents: { sessionID: string; title: string }[] }) =>
      [running, cancelled].map(id => receipt.subagents.find(run => run.sessionID === id)?.title)
    const liveTitles = {
      listed: titles(listed), pending: titles(pending), outsideWindow: active[0]?.title,
      completed: completed.title, cancelled: stopped.snapshot.title,
      stored: (await Session.get(running)).title,
    }
    return { parentID, running, cancelled, collected, liveTitles }
  } })
  await Instance.disposeAll()
  await Instance.provide({ directory, fn: async () => {
    expect((await SessionHarnessDriver.open(parentID).snapshot()).managedSubagents).toBe(32)
    const observed = await SubagentRuntime.waitManagedRuns({ parentSessionID: parentID, sessionIDs: [running, cancelled] })
    expect(observed.snapshots.map((run) => run.status)).toEqual(["completed", "aborted"])
    expect({ ...liveTitles, restored: observed.snapshots.map(run => run.title) }).toEqual({
      listed: ["Rail review", "Hotel review"], pending: ["Rail review", "Hotel review"], outsideWindow: "Rail review",
      completed: "Final rail review", cancelled: "Hotel review", stored: "Final rail review",
      restored: ["Final rail review", "Hotel review"],
    })
    const history = await Session.messages({ sessionID: parentID })
    const lostFrom = (action?: "spawn" | "list" | "wait") => {
      const turn = history[1]!
      const parts = turn.parts.filter((p) => p.type === "tool" &&
        (!action || ((p.state.input as { action?: string }).action ?? "spawn") === action))
      const update = SessionRuntimeContext.ephemeralHandlesUpdate({
        messages: [{ ...turn, parts }], liveProcesses: [], liveShells: [],
        resolveSubagents: (ids) => SubagentRuntime.listManagedRuns(parentID, ids),
      })
      return update && JSON.parse(update.snapshot).lostSubagents
    }
    expect(lostFrom("spawn")).toEqual([cancelled, collected].sort())
    expect([lostFrom("list"), lostFrom("wait"), lostFrom()]).toEqual([[cancelled], [cancelled], [cancelled]])
  } })
}, 120_000)

test("queued compaction and an invalid control each settle their own waiter during a real tool turn", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-p1", modelID: "coder" }
  const filePath = path.join(directory, "receipt.txt")
  const stream = startControlledStreamingServer((_, step) => {
    if (step === 1) return { toolCalls: [{ id: "find_receipt", name: "read", args: { filePath } }] }
    if (step === 2) return { text: "Audit verified. ".repeat(140) }
    if (step === 3) return { text: "Audit done." }
    return { text: "Recorded follow-up." }
  })
  try {
    await writeFile(filePath, "Receipt ready for review.")
    await writeProviderConfig(directory, await stream.listen())
    await Instance.provide({ directory, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Concurrent compaction" })
      const original = Identifier.ascending("message")
      const queued = Identifier.ascending("message")
      const prompt = (messageID: string, text: string) => SessionPrompt.prompt({
        sessionID, messageID, author: "user", agent: "coding", model, parts: [{ type: "text", text }],
      })
      const stepReady = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const first = SessionLoop.withStepHook(sessionID, async () => {
        stepReady.resolve()
        await resume.promise
      }, () => prompt(original, "Inspect the receipt."))
      async function attach<T>(run: () => Promise<T>) {
        const attached = Promise.withResolvers<void>()
        const result = SessionPromptState.withPromptOwnerCapture(sessionID, () => attached.resolve(), run)
        await Promise.race([attached.promise, result])
        return { result }
      }
      try {
        await Promise.race([stepReady.promise, first])
        const toolStep = (await Session.messages({ sessionID })).at(-1)!.info
        expect(toolStep).toMatchObject({ role: "assistant", parentID: original, finish: "tool-calls" })
        const next = await attach(() => prompt(queued, "Record the follow-up."))
        expect(MessageStore.pendingInputCount(sessionID)).toBe(1)
        const invalid = SessionControl.create({
          sessionID, kind: "manual_summarize", payload: { source_user_message_id: toolStep.id },
        })
        const rejected = await attach(() => SessionPrompt.loop({
          sessionID, result_mode: "summary", summary_source_message_id: toolStep.id, summary_control_id: invalid.id,
        }).catch((error: Error) => ({ name: error.name, message: error.message })))
        const summary = await attach(() => SessionHarnessDriver.open(sessionID).submit({ type: "compact", wait: true, model }))
        const control = SessionControl.pending(sessionID).find((c) => c.payload.source_user_message_id === queued)!
        const results = Promise.all([first, rejected.result, summary.result, next.result])
        resume.resolve()
        const [answer, failure, checkpoint, followUp] = await awaitWithAbort(results, AbortSignal.timeout(40_000))
        expect(answer.info).toMatchObject({ parentID: original, acceptedInputMessageIDs: [original], finish: "stop" })
        expect(failure).toMatchObject({ name: "SessionPromptSummaryControlError", message: expect.stringContaining(invalid.id) })
        expect(SessionControl.get(invalid.id)).toMatchObject({ status: "failed" })
        expect(checkpoint.detail).toMatchObject({ controlID: control.id, validSummary: true })
        expect(SessionControl.get(control.id)).toMatchObject({
          status: "consumed", payload: { source_user_message_id: queued, result_summary_message_id: checkpoint.detail?.summaryMessageID },
        })
        expect(followUp.info).toMatchObject({ parentID: queued, acceptedInputMessageIDs: [queued], finish: "stop" })
        expect(SubagentRuntime.extractTextHandoff(followUp)).toBe("Recorded follow-up.")
      } finally {
        resume.resolve()
        await SessionPromptState.release(sessionID, directory)
      }
    } })
  } finally {
    await stream.close()
  }
}, 120_000)

test("compaction preserves the complete undelivered batch through restart and the next tool step", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-p1", modelID: "coder" }
  const filePath = path.join(directory, "receipt.txt")
  const queued = Array.from({ length: CompactionRetainedUsers.MAX_MESSAGES + 5 }, (_, i) => ({
    id: Identifier.ascending("message"),
    text: i === 0 || i === 10
      ? `Receipt ${i}. ${"item ".repeat(270)}EUR ${i + 17} due. ${"entry ".repeat(220)}`
      : `Check receipt ${i}.`,
  }))
  const requests: string[][] = []
  const stream = startControlledStreamingServer((body, step) => {
    const messages = body.messages as { role: string; content: string }[]
    requests.push(messages.filter((m) => m.role === "user").map((m) => m.content))
    if (step === 1) return { text: "Original inventory. ".repeat(1200) }
    if (step === 2) return { text: "Prior inventory recorded." }
    if (step === 3) return { toolCalls: [{ id: "inspect_receipt", name: "read", args: { filePath } }] }
    return { text: "All receipts checked." }
  })
  try {
    await writeFile(filePath, "Signed by receiver.")
    await writeProviderConfig(directory, await stream.listen())
    const sessionID = await Instance.provide({ directory, fn: async () => {
      const { id } = await Session.create({ kind: "assistant", title: "Receipt reconciliation" })
      await SessionPrompt.prompt({
        sessionID: id, agent: "coding", author: "user", model, parts: [{ type: "text", text: "List original inventory." }],
      })
      await SessionPromptState.release(id, directory)
      return id
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      for (const { id, text } of queued) {
        await Session.persistMessage({
          info: {
            id, sessionID, role: "user", author: "user", agent: "coding", model,
            time: { created: Date.now() }, pendingDelivery: true,
          },
          parts: [{ id: Identifier.ascending("part"), sessionID, messageID: id, type: "text", text }],
        })
      }
      const compacted = await SessionHarnessDriver.open(sessionID).submit({ type: "compact", model, wait: true })
      expect(compacted.detail).toMatchObject({ kind: "manual_summarize", validSummary: true })
      expect(MessageStore.pendingInputCount(sessionID)).toBe(queued.length)
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const history = await Message.filterCompacted(MessageStore.stream(sessionID))
      const pending = history.filter((m) => m.info.role === "user" && m.info.pendingDelivery)
      expect(history.flatMap((m) => m.parts).find((part) => part.type === "compaction"))
        .toMatchObject({ tail_start_id: queued[0]!.id })
      expect(pending.map((m) => ({ id: m.info.id, text: m.parts.find((p) => p.type === "text")?.text }))).toEqual(queued)
      const reply = await SessionPrompt.loop({ sessionID, reply_to_message_id: queued.at(-1)!.id })
      expect(reply.info).toMatchObject({ finish: "stop", acceptedInputMessageIDs: queued.map(({ id }) => id) })
      const parts = (await Session.messages({ sessionID })).flatMap((m) => m.parts)
      expect(parts.find((part) => part.type === "tool" && part.callID === "inspect_receipt")).toMatchObject({
        tool: "read", state: { status: "completed", output: expect.stringContaining("Signed by receiver.") },
      })
      expect(requests.slice(2).map((turn) => turn.filter((text) => queued.some((entry) => entry.text === text))))
        .toEqual([queued.map(({ text }) => text), queued.map(({ text }) => text)])
      expect(MessageStore.pendingInputCount(sessionID)).toBe(0)
    } })
  } finally {
    await stream.close()
  }
}, 120_000)

test("a reopened queue finishes its older pending request across a tool step after a newer answer", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-p1", modelID: "coder" }
  const earlier = Identifier.ascending("message")
  const later = Identifier.ascending("message")
  const stream = startControlledStreamingServer((_, step) => step === 1
    ? { toolCalls: [{ id: "read_receipt", name: "read", args: { filePath: path.join(directory, "receipt.txt") } }] }
    : { text: "Earlier receipt reviewed." })
  try {
    await writeFile(path.join(directory, "receipt.txt"), "Invoice 204 approved.")
    await writeProviderConfig(directory, await stream.listen())
    const { sessionID, answered } = await Instance.provide({ directory, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Interrupted queue" })
      const now = Date.now()
      for (const id of [earlier, later]) {
        await Session.persistMessage({
          info: {
            id, sessionID, role: "user", author: "user", agent: "coding", model,
            time: { created: id === earlier ? now - 4 : now - 3 }, ...(id === earlier ? { pendingDelivery: true } : {}),
          },
          parts: [{ id: Identifier.ascending("part"), sessionID, messageID: id, type: "text",
            text: id === earlier ? "Review receipt.txt." : "Confirm the date." }],
        })
      }
      const answered = Identifier.ascending("message")
      await Session.persistMessage({
        info: {
          id: answered, sessionID, role: "assistant", author: "coding", agent: "coding",
          parentID: later, acceptedInputMessageIDs: [later], ...model, finish: "stop",
          time: { created: now - 2, completed: now - 1 }, path: { cwd: directory, root: directory },
          cost: 0, tokens: { total: 9, input: 5, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [{ id: Identifier.ascending("part"), sessionID, messageID: answered, type: "text", text: "Date confirmed." }],
      })
      return { sessionID, answered }
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const reply = await SessionPrompt.loop({ sessionID, reply_to_message_id: earlier })
      const history = await Session.messages({ sessionID })
      expect(history.slice(3).map(({ info }) => info.role === "assistant" && [info.parentID, info.acceptedInputMessageIDs, info.finish]))
        .toEqual([[earlier, [earlier], "tool-calls"], [earlier, [earlier], "stop"]])
      expect(history[3]?.parts.find((part) => part.type === "tool")).toMatchObject({
        tool: "read", state: { status: "completed", output: expect.stringContaining("Invoice 204 approved.") },
      })
      expect(SubagentRuntime.extractTextHandoff(reply)).toBe("Earlier receipt reviewed.")
      expect((await completedReplyToUserMessage(sessionID, later, false))?.info.id).toBe(answered)
      expect(MessageStore.pendingInputCount(sessionID)).toBe(0)
    } })
  } finally {
    await stream.close()
  }
}, 90_000)

test("a pending source input stays in its own queue across a fork and joins the next local turn", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-p1", modelID: "coder" }
  const calls: string[][] = []
  const stream = startControlledStreamingServer((body, step) => {
    const messages = body.messages as { role: string; content: string }[]
    calls.push(messages.filter((message) => message.role === "user").map((message) => message.content))
    return { text: step === 1 ? "Child result." : "Parent result." }
  })
  try {
    await writeProviderConfig(directory, await stream.listen())
    await Instance.provide({ directory, fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Source queue" })
      const pendingID = Identifier.ascending("message")
      const source = "Pending in source."
      await Session.persistMessage({
        info: {
          id: pendingID, sessionID: parent.id, role: "user", author: "user", agent: "coding",
          time: { created: Date.now() }, model, pendingDelivery: true,
        },
        parts: [{ id: Identifier.ascending("part"), sessionID: parent.id, messageID: pendingID, type: "text", text: source }],
      })
      const child = await Session.fork({ sessionID: parent.id, purpose: "subagent" })
      const queues = () => [parent, child].map(({ id }) => MessageStore.pendingInputCount(id))
      expect(queues()).toEqual([1, 0])
      const prompt = (sessionID: string, messageID: string, text: string) => SessionPrompt.prompt({
        sessionID, messageID, agent: "coding", author: "user", model, parts: [{ type: "text", text }],
      })
      const childID = Identifier.ascending("message")
      const local = await prompt(child.id, childID, "Audit in fork.")
      expect(local.info).toMatchObject({ parentID: childID, acceptedInputMessageIDs: [childID], finish: "stop" })
      expect(queues()).toEqual([1, 0])
      const followUpID = Identifier.ascending("message")
      const result = await prompt(parent.id, followUpID, "Finish inventory.")
      expect(result.info).toMatchObject({ parentID: followUpID, acceptedInputMessageIDs: [pendingID, followUpID], finish: "stop" })
      expect((await completedReplyToUserMessage(parent.id, pendingID, false))?.info.id).toBe(result.info.id)
      expect(queues()).toEqual([0, 0])
      expect(calls).toEqual([[source, "Audit in fork."], [source, "Finish inventory."]])
    } })
  } finally {
    await stream.close()
  }
}, 90_000)

test("a fork interrupted before its first delegated input keeps parent history and recovers its own handoff", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-p1", modelID: "coder" }
  const stream = startControlledStreamingServer((_, step) => ({
    text: step === 1 ? "Parent inventory." : "Child audit.",
  }))
  try {
    await writeProviderConfig(directory, await stream.listen())
    const { parentID, childID } = await Instance.provide({ directory, fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Inventory owner" })
      const answer = await SessionPrompt.prompt({
        sessionID: parent.id, agent: "coding", author: "user", model, parts: [{ type: "text", text: "Inventory the receipts." }],
      })
      expect(SubagentRuntime.extractTextHandoff(answer)).toBe("Parent inventory.")
      const child = await Session.fork({
        sessionID: parent.id, purpose: "subagent", title: "Audit receipts",
        metadata: { delegation: {
          kind: "session-local", profileID: "delegated-default", parentAgent: "coding",
          forked: true, model: "local-p1/coder",
        } },
      })
      return { parentID: parent.id, childID: child.id }
    } })
    await Instance.disposeAll()
    const resumed = await Instance.provide({ directory, fn: async () => {
      const copied = (await Session.messages({ sessionID: childID })).at(-1)!
      expect(copied.info.copySources?.[0]?.sources[0]?.sessionID).toBe(parentID)
      expect(SubagentRuntime.extractTextHandoff(copied)).toBe("Parent inventory.")
      const delegate = await DelegateAgentTool.init()
      const providerModel = await Provider.getModel(model.providerID, model.modelID)
      const context = () => makeDelegateCtx(parentID, directory, providerModel, Identifier.ascending("call"))
      const waited = await delegate.execute({ action: "wait", session_id: childID, wait_ms: 0 }, context())
      expect(JSON.parse(waited.output)).toMatchObject({
        kind: "wait_settled", all_settled: true,
        subagents: [{ sessionID: childID, status: "aborted", forked: true, model, error: "Subagent run interrupted before completion" }],
      })
      const finished = await delegate.execute({ action: "resume", session_id: childID, instruction: "Audit the receipts." }, context())
      const result = JSON.parse(finished.output)
      expect(result).toMatchObject({ kind: "terminal_success", session_id: childID, handoff: "Child audit." })
      return result.final_message_id
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      expect(SubagentRuntime.listManagedRuns(parentID)).toMatchObject([{
        sessionID: childID, status: "completed", model, forked: true, finalMessageID: resumed, handoff: "Child audit.",
      }])
    } })
  } finally {
    await stream.close()
  }
}, 90_000)

test("a reopened parent waits for the actual delegated answer after child compaction", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const answer = "Reviewed both receipts. The hotel billed two nights and the train fare covers the return journey. Both dates and the total agree with the expense report."
  const stream = startControlledStreamingServer((_, step) => ({
    text: step === 1 ? answer : "Receipts checked.",
  }))
  try {
    await writeProviderConfig(directory, await stream.listen())
    const { parentID, receipt, inputID } = await Instance.provide({ directory, fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Audit owner" })
      const delegate = await DelegateAgentTool.init()
      const model = await Provider.getModel("local-p1", "coder")
      const result = await delegate.execute(
        { instruction: "Review the two receipts." },
        makeDelegateCtx(parent.id, directory, model, Identifier.ascending("call")),
      )
      const receipt = JSON.parse(result.output)
      expect(receipt).toMatchObject({ kind: "terminal_success", handoff: answer })
      const sessionID = receipt.session_id as string
      const source = (await Session.messages({ sessionID })).findLast((item) => item.info.role === "user")?.info
      if (source?.role !== "user") throw new Error("Missing delegated input")
      const compacted = await SessionHarnessDriver.open(sessionID).submit({ type: "compact", model: source.model, wait: true })
      expect(compacted.detail).toMatchObject({ kind: "manual_summarize", validSummary: true })
      expect((await Session.messages({ sessionID })).at(-1)?.info).toMatchObject({
        id: compacted.detail?.summaryMessageID, role: "assistant", author: "compaction", summary: true, parentID: source.id,
      })
      return { parentID: parent.id, receipt, inputID: source.id }
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const canonical = await completedReplyToUserMessage(receipt.session_id, inputID, false)
      expect(canonical?.info.id).toBe(receipt.final_message_id)
      const delegate = await DelegateAgentTool.init()
      const model = await Provider.getModel("local-p1", "coder")
      const waited = await delegate.execute(
        { action: "wait", session_id: receipt.session_id, wait_ms: 0 },
        makeDelegateCtx(parentID, directory, model, Identifier.ascending("call")),
      )
      expect(JSON.parse(waited.output)).toEqual(receipt)
    } })
  } finally {
    await stream.close()
  }
}, 90_000)

test.each([false, true])("background resume retains the child title and fork identity (fork_context=%s)", async (fork) => {
  await using project = await memoryDirectory()
  const label = fork ? "Delegated (fork): " : "Delegated: "
  const topic = "核".repeat(76 - label.length)
  const instruction = topic + "🧾" + "对".repeat(fork ? 11 : 12) + "📎收据\nKeep both evidence sources."
  const expectedTitle = label + topic + "..."
  const briefs: string[] = []
  const stream = startControlledStreamingServer((body) => {
    const messages = body.messages as { role: string; content: string }[]
    briefs.push(messages.findLast((message) => message.role === "user")!.content)
    return { text: "Evidence checked." }
  })
  try {
    await writeProviderConfig(project.path, await stream.listen())
    const { parentID, childID, initialTitle } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const parent = await Session.create({ kind: "assistant", title: "Review owner" })
        const model = await Provider.getModel("local-p1", "coder")
        const delegate = await DelegateAgentTool.init()
        const started = await delegate.execute(
          { fork_context: fork, read_only: true, instruction },
          makeDelegateCtx(parent.id, project.path, model, Identifier.ascending("call")),
        )
        return { parentID: parent.id, childID: JSON.parse(started.output).session_id as string, initialTitle: started.title }
      },
    })
    await Instance.disposeAll()
    await Instance.provide({ directory: project.path, fn: async () => {
      const [restored] = SubagentRuntime.listManagedRuns(parentID)
      const model = await Provider.getModel("local-p1", "coder")
      const delegate = await DelegateAgentTool.init()
      const context = () => makeDelegateCtx(parentID, project.path, model, Identifier.ascending("call"))
      const result = await delegate.execute(
        { action: "resume", session_id: childID, background: true, instruction: "Confirm the evidence." },
        context(),
      )
      const receipt = JSON.parse(result.output)
      const settled = await delegate.execute({ action: "wait", session_id: childID, wait_ms: 30_000 }, context())
      expect(JSON.parse(settled.output)).toMatchObject({ kind: "terminal_success", session_id: childID })
      const child = await Session.get(childID)
      const snapshot = SubagentRuntime.getManagedRun(parentID, childID)!
      expect(briefs[0]).toEndWith(instruction)
      expect(briefs[1]).toEndWith("Confirm the evidence.")
      expect({
        kind: receipt.kind,
        forked: [receipt.forked, result.metadata.forked, restored!.forked, snapshot.forked],
        readOnly: [receipt.read_only, snapshot.readOnly],
        titles: [initialTitle, restored!.title, result.title, settled.title, child.title, snapshot.title],
      }).toEqual({
        kind: "running",
        forked: Array(4).fill(fork),
        readOnly: [true, true],
        titles: Array(6).fill(expectedTitle),
      })
    } })
  } finally {
    await stream.close()
  }
}, 90_000)

test.each([false, true])("delegation retains read-only restrictions after reload (fork_context=%s)", async (fork) => {
  await using project = await memoryProject("delegation-tightening")
  const requests: string[][] = []
  const briefs: string[] = []
  const followUp = "Review the current evidence."
  const stream = startControlledStreamingServer((body) => {
    const tools = (body.tools ?? []) as Array<{ function: { name: string } }>
    if (tools.length) {
      const messages = body.messages as { role: string; content: string }[]
      briefs.push(messages.findLast((message) => message.role === "user")!.content)
      requests.push(tools.map((tool) => tool.function.name).filter((name) =>
        ["read", "write", "edit", "apply_patch", "bash", "glob"].includes(name),
      ).sort())
    }
    if (tools.length && requests.length === 3) {
      return { toolCalls: [{ id: "stale_child_read", name: "read", args: { filePath: "sample.txt" } }] }
    }
    return { text: "Checked the delegated request." }
  })
  const port = await stream.listen()
  try {
    await writeProviderConfig(project.path, port)
    await writeFile(path.join(project.path, "sample.txt"), "Delegation permission probe")
    const run = async (parentID: string, session_id?: string, read_only?: boolean) => {
      const model = await Provider.getModel("local-p1", "coder")
      const delegate = await DelegateAgentTool.init()
      const result = await delegate.execute(
        {
          action: session_id ? "resume" : "spawn", session_id, read_only,
          ...(session_id ? {} : { fork_context: fork }), instruction: followUp,
        },
        makeDelegateCtx(parentID, project.path, model, Identifier.ascending("call")),
      )
      const receipt = JSON.parse(result.output)
      expect(receipt.kind).toBe("terminal_success")
      return receipt.session_id as string
    }
    const { parentID, childID } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: parentID } = await Session.create({ kind: "assistant", title: "Review owner" })
        const messageID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: messageID, sessionID: parentID, role: "user", author: "user", agent: "coding",
            model: { providerID: "local-p1", modelID: "coder" }, time: { created: Date.now() },
          },
          parts: [{ id: Identifier.ascending("part"), sessionID: parentID, messageID, type: "text", text: "Parent context seed" }],
        })
        const childID = await run(parentID, undefined, fork)
        if (fork) {
          expect((await Session.messages({ sessionID: childID }))[0]?.parts[0]).toMatchObject({
            type: "text", text: "Parent context seed",
          })
        }
        expect(await run(parentID, childID, fork ? undefined : true)).toBe(childID)
        await Session.setPermission({ sessionID: parentID, permission: CapabilityRules.fromConfig({ read: "deny" }) })
        expect(await run(parentID, childID)).toBe(childID)
        await Session.setPermission({ sessionID: parentID, permission: CapabilityRules.fromConfig({ glob: "deny" }) })
        expect(await run(parentID, childID)).toBe(childID)
        return { parentID, childID }
      },
    })
    await Instance.disposeAll()
    await Instance.provide({ directory: project.path, fn: async () => {
      const listed = SubagentRuntime.listManagedRuns(parentID)
      expect(listed).toMatchObject([{
        sessionID: childID, parentSessionID: parentID, readOnly: true, forked: fork, status: "completed",
        model: { providerID: "local-p1", modelID: "coder" }, handoff: "Checked the delegated request.",
      }])
      const last = (await Session.messages({ sessionID: childID })).at(-1)!
      expect(listed[0]?.finalMessageID).toBe(last.info.id)
      expect(SubagentRuntime.getManagedRun(parentID, childID)).toEqual(listed[0])
      const target = { parentSessionID: parentID, sessionID: childID }
      const waited = await SubagentRuntime.waitManagedRuns({ parentSessionID: parentID, sessionIDs: [childID], waitMs: 500 })
      expect(waited).toMatchObject({ allSettled: true, timedOut: false, snapshots: listed })
      expect(await SubagentRuntime.cancelManagedRun(target)).toEqual({ snapshot: listed[0], cancelled: false })
      expect(await run(parentID, childID)).toBe(childID)
      expect(await run(parentID, childID, false)).toBe(childID)
      const child = await Session.get(childID)
      const history = await Session.messages({ sessionID: childID })
      const stale = history.flatMap((message) => message.parts)
        .find((part) => part.type === "tool" && part.callID === "stale_child_read")
      expect(stale).toMatchObject({
        tool: "read",
        state: { status: "error", failure: {
          classification: "tool-input-invalid", data: { toolName: "read", toolCallId: "stale_child_read" },
        } },
      })
      expect(child.metadata?.delegation).toMatchObject({ kind: "session-local", profileID: "delegated-read-only", readOnly: true })
      expect(CapabilityRules.evaluate("edit", "*", child.permission).action).toBe("deny")
      const delegated = history
        .filter(({ info }) => info.role === "user" && info.author === "coding")
        .map(({ parts }) => parts.find((part) => part.type === "text")?.text)
      const readOnlyBrief = "Read-only delegation. Inspect and report findings without workspace changes or shell commands.\n\n" + followUp
      expect(delegated.slice(1)).toEqual(Array(5).fill(readOnlyBrief))
      expect(briefs).toEqual([delegated[0], ...Array(6).fill(readOnlyBrief)])
      await expect(Session.setPermission({
        sessionID: childID, permission: [], delegation: { parentID, profileID: "delegated-default", readOnly: false },
      })).rejects.toThrow("already restricted to read-only delegation")
    } })
    expect(requests).toEqual([
      fork ? ["glob", "read"] : ["apply_patch", "bash", "edit", "glob", "read", "write"],
      ["glob", "read"], ["glob"], ["glob"], ["read"], ["read"], ["read"],
    ])
  } finally {
    await stream.close()
  }
}, 90_000)

describe("Phase 1 execution safety: fork_context + worktree isolation and Cancel/Resume/Discard separation", () => {
  test("P0-1: fork_context=true with isolation='worktree' persists isolated directory, inherits history, and reads/writes strictly in worktree across spawn and resume", async () => {
    let phase: "spawn" | "resume" = "spawn"
    const observedResults = new Map<string, unknown>()
    const stream = startControlledStreamingServer((body, step) => {
      const messages = (body.messages as Array<{ role?: string; tool_call_id?: string; content?: unknown }>) ?? []
      for (const msg of messages) {
        if (msg.role === "tool" && msg.tool_call_id) observedResults.set(msg.tool_call_id, msg.content)
      }
      if (phase === "spawn") {
        if (step === 1) {
          return {
            toolCalls: [
              { id: "call_read_1", name: "read", args: { filePath: "marker.txt" } },
              {
                id: "call_write_1",
                name: "write",
                args: { filePath: "marker.txt", content: "WRITTEN_IN_WORKTREE_TURN1\n" },
              },
            ],
          }
        }
        return { text: "Verified inherited context and wrote marker.txt inside isolated worktree." }
      }
      if (step === 1) {
        return {
          toolCalls: [{ id: "call_read_2", name: "read", args: { filePath: "marker.txt" } }],
        }
      }
      return { text: "Confirmed marker.txt retained turn-1 isolated edit on resume." }
    })
    const port = await stream.listen()
    try {
      await using project = await memoryDirectory()
      await copyFixtureGit(project.path, "unborn")
      await writeFile(path.join(project.path, "marker.txt"), "COMMITTED_BASE_MARKER\n", "utf8")
      const cwd = project.path
      await runFixtureGit(cwd, ["add", "marker.txt"])
      await runFixtureGit(cwd, ["commit", "-m", "init"])
      expect(await runFixtureGit(cwd, ["show", "HEAD:marker.txt"])).toBe("COMMITTED_BASE_MARKER")
      // The worktree starts with a copy of the parent's edits.
      await writeFile(path.join(project.path, "marker.txt"), "OWNER_ROOT_UNCOMMITTED\n", "utf8")
      await writeProviderConfig(project.path, port)

      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const parent = await Session.create({
            kind: "assistant",
            title: "Parent with history",
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          })
          // Persist real parent conversation turn so fork_context has history to copy
          const u1 = Identifier.ascending("message")
          const a1 = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: u1,
              sessionID: parent.id,
              role: "user",
              author: "user",
              agent: "coding",
              time: { created: Date.now() - 2000 },
              model: { providerID: "local-p1", modelID: "coder" },
            },
            parts: [{ id: Identifier.ascending("part"), sessionID: parent.id, messageID: u1, type: "text", text: "PARENT_FACT_TOKEN_987" }],
          })
          await Session.persistMessage({
            info: {
              id: a1,
              sessionID: parent.id,
              parentID: u1,
              role: "assistant",
              author: "coding",
              agent: "coding",
              finish: "stop",
              providerID: "local-p1",
              modelID: "coder",
              cost: 0,
              tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
              path: { cwd: project.path, root: project.path },
              time: { created: Date.now() - 1000, completed: Date.now() - 500 },
            },
            parts: [{ id: Identifier.ascending("part"), sessionID: parent.id, messageID: a1, type: "text", text: "Acknowledged PARENT_FACT_TOKEN_987." }],
          })

          const model = await Provider.getModel("local-p1", "coder")
          const delegate = await DelegateAgentTool.init()
          const turn = (id: string) => ({
            ...makeDelegateCtx(parent.id, project.path, model, id),
            abort: AbortSignal.timeout(60_000),
          })
          const spawned = JSON.parse(
            (
              await delegate.execute(
                {
                  action: "spawn",
                  fork_context: true,
                  isolation: "worktree",
                  instruction: "Read marker.txt and update it inside your isolated worktree.",
                },
                turn("call_spawn_fork_wt"),
              )
            ).output,
          )

          expect(spawned.kind).toBe("terminal_success")
          expect(spawned.worktree.state).toBe("active")
          expect(spawned.worktree.changed_files).toEqual(["marker.txt"])
          const worktreePath = spawned.worktree.worktree_path as string
          expect(typeof worktreePath).toBe("string")

          // Verify child persisted directory === worktreePath (NOT parent root)
          const childSession = await Session.get(spawned.session_id)
          expect(childSession.directory).toBe(worktreePath)

          // Verify forked transcript retained parent history
          const childMsgs = await Session.messages({ sessionID: childSession.id })
          const childTexts = childMsgs.flatMap((m) =>
            m.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text),
          )
          expect(childTexts.some((t) => t.includes("PARENT_FACT_TOKEN_987"))).toBe(true)

          expect(childTexts.join("\n")).toContain("A worktree starts with the parent's uncommitted changes")
          const tools = childMsgs.flatMap((message) => message.parts).filter((part) => part.type === "tool")
          expect(tools).toMatchObject([
            { callID: "call_read_1", state: { status: "completed", output: observedResults.get("call_read_1") } },
            { callID: "call_write_1", state: { status: "completed" } },
          ])
          expect(observedResults.get("call_read_1")).toContain(path.join(worktreePath, "marker.txt"))
          expect(observedResults.get("call_read_1")).toContain("OWNER_ROOT_UNCOMMITTED")
          expect(await readFile(path.join(project.path, "marker.txt"), "utf8")).toBe("OWNER_ROOT_UNCOMMITTED\n")
          expect(await readFile(path.join(worktreePath, "marker.txt"), "utf8")).toBe("WRITTEN_IN_WORKTREE_TURN1\n")

          await writeFile(path.join(project.path, "marker.txt"), "PARENT_LATER_EDIT\n")
          phase = "resume"
          stream.reset()
          const resumed = JSON.parse(
            (
              await delegate.execute(
                {
                  action: "resume",
                  session_id: childSession.id,
                  instruction: "Re-read marker.txt to verify persistence.",
                },
                turn("call_resume_fork_wt"),
              )
            ).output,
          )
          expect(resumed.kind).toBe("terminal_success")
          const followUp = (await Session.messages({ sessionID: childSession.id })).findLast((m) => m.info.role === "user")
          expect(followUp?.parts.find((part) => part.type === "text")?.text).toBe("Re-read marker.txt to verify persistence.")
          expect(observedResults.get("call_read_2")).toContain(path.join(worktreePath, "marker.txt"))
          expect(observedResults.get("call_read_2")).toContain("WRITTEN_IN_WORKTREE_TURN1")

          // Discard cleans up worktree cleanly
          const discarded = JSON.parse(
            (
              await delegate.execute(
                { action: "discard", session_id: childSession.id },
                turn("call_discard_fork_wt"),
              )
            ).output,
          )
          expect(discarded.kind).toBe("discarded")
          expect(discarded.worktree_cleaned_up).toBe(true)
          expect((await Session.get(childSession.id)).metadata?.delegation).toMatchObject({ worktreeState: "discarded" })
          expect(await readFile(path.join(project.path, "marker.txt"), "utf8")).toBe("PARENT_LATER_EDIT\n")
        },
      })
    } finally {
      await stream.close()
    }
  }, 240_000)

  test("P0-2: cancel preserves committed detached-HEAD worktree, reports already_settled accurately, HarnessProtocol matches delegate_agent, and discard is destructive + blocks resume", async () => {
    const stream = startControlledStreamingServer((_body, step) => {
      if (step === 1) {
        return {
          toolCalls: [
            {
              id: "call_write_commit",
              name: "write",
              args: { filePath: "feature.ts", content: "export const feature = 42\n" },
            },
          ],
        }
      }
      return { text: "Created feature.ts in isolated worktree." }
    })
    const port = await stream.listen()
    try {
      await using project = await memoryProject("p0-2-cancel-commit-discard")
      await writeFile(path.join(project.path, "README.md"), "# Base\n", "utf8")
      await hostGit(["add", "README.md"], { cwd: project.path })
      await hostGit(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "init"], {
        cwd: project.path,
      })
      await writeProviderConfig(project.path, port)

      await Instance.provide({
        directory: project.path,
        fn: async () => {
          // Verify permissionDescriptor classifies delegate_agent(action='discard') as destructive
          const discardPerm = await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "delegate_agent",
            args: { action: "discard", session_id: "ses_123" },
          })
          expect(discardPerm).toMatchObject({ effectClass: "destructive", projectGrantEligible: false })

          const parent = await Session.create({
            kind: "assistant",
            title: "Parent worktree safety",
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          })
          const model = await Provider.getModel("local-p1", "coder")
          const delegate = await DelegateAgentTool.init()

          const spawned = JSON.parse(
            (
              await delegate.execute(
                {
                  action: "spawn",
                  isolation: "worktree",
                  instruction: "Create feature.ts",
                },
                makeDelegateCtx(parent.id, project.path, model, "call_spawn_commit"),
              )
            ).output,
          )
          const worktreePath = spawned.worktree.worktree_path as string
          expect(fsSync.existsSync(path.join(worktreePath, "feature.ts"))).toBe(true)

          // Simulate subagent committing its work to detached HEAD (working tree becomes clean!)
          await hostGit(["add", "feature.ts"], { cwd: worktreePath })
          await hostGit(
            ["-c", "user.name=Subagent", "-c", "user.email=sub@example.com", "commit", "-m", "feat: add feature.ts"],
            { cwd: worktreePath },
          )

          const driver = SessionHarnessDriver.open(parent.id)
          const waited = await driver.submit({ type: "subagent", action: "wait", sessionID: spawned.session_id })
          const result = JSON.parse((await delegate.execute(
            { action: "wait", session_id: spawned.session_id },
            makeDelegateCtx(parent.id, project.path, model, "call_wait_commit"),
          )).output)
          expect(result.worktree).toMatchObject({
            state: "active", changed_files: ["feature.ts"], commits: [{ subject: "feat: add feature.ts" }],
          })
          expect(waited.detail).toMatchObject({
            allSettled: true,
            snapshots: [{ sessionID: spawned.session_id, status: "completed", finalMessageID: result.final_message_id }],
            worktrees: { [spawned.session_id]: result.worktree },
          })

          const cancelReceipt = JSON.parse(
            (
              await delegate.execute(
                { action: "cancel", session_id: spawned.session_id },
                makeDelegateCtx(parent.id, project.path, model, "call_cancel_settled"),
              )
            ).output,
          )
          expect(cancelReceipt).toMatchObject({
            kind: "cancelled", cancelled: false, already_settled: true, status: "completed",
            worktree: { state: "active", cleaned_up: false, has_changes: true },
          })
          expect(cancelReceipt.worktree.commits).toHaveLength(1)
          expect(cancelReceipt.worktree.commits[0].subject).toBe("feat: add feature.ts")
          expect(cancelReceipt.worktree.changed_files).toContain("feature.ts")
          expect(cancelReceipt.worktree.diff_preview).toContain("export const feature = 42")
          expect(fsSync.existsSync(worktreePath)).toBe(true)

          // HarnessProtocol subagent cancel must expose identical preservation semantics
          const protoCancel = await driver.submit({
            type: "subagent",
            action: "cancel",
            sessionID: spawned.session_id,
          })
          expect(protoCancel.detail?.alreadySettled).toBe(true)
          expect((protoCancel.detail?.worktree as { state: string; commits: unknown[] }).state).toBe("active")
          expect((protoCancel.detail?.worktree as { commits: unknown[] }).commits).toHaveLength(1)
          expect(fsSync.existsSync(worktreePath)).toBe(true)

          // A short handoff can exceed the budget solely through the actual commit inventory.
          const subject = "Generated release notes. ".repeat(2400).trim()
          const messageFile = path.join(project.path, "commit-message.txt")
          await writeFile(messageFile, subject)
          await hostGit(
            ["-c", "user.name=Subagent", "-c", "user.email=sub@example.com", "commit", "--allow-empty", "-F", messageFile],
            { cwd: worktreePath },
          )
          const oversized = await delegate.execute(
            { action: "wait", session_id: spawned.session_id },
            makeDelegateCtx(parent.id, project.path, model, "call_wait_inventory"),
          )
          const summary = JSON.parse(oversized.output)
          expect(summary).toMatchObject({
            kind: "terminal_success", session_id: spawned.session_id, final_message_id: result.final_message_id,
            truncated: true, handoff_preview: "Created feature.ts in isolated worktree.",
            worktree: { state: "active", worktree_path: worktreePath, has_changes: true, cleaned_up: false },
          })
          const original = JSON.parse(await readFile(summary.full_output_path, "utf8"))
          expect(original.worktree.commits.map((commit: { subject: string }) => commit.subject).sort())
            .toEqual([subject, "feat: add feature.ts"])

          // HarnessProtocol subagent discard explicitly reclaims the worktree and records discarded commits/files
          const protoDiscard = await driver.submit({
            type: "subagent",
            action: "discard",
            sessionID: spawned.session_id,
          })
          expect(protoDiscard.detail?.worktreeCleanedUp).toBe(true)
          expect(protoDiscard.detail?.discardedCommits).toHaveLength(2)
          expect(protoDiscard.detail?.discardedFiles).toContain("feature.ts")
          expect((await Session.get(spawned.session_id)).metadata).toMatchObject({ delegation: { worktreeState: "discarded" } })

          // Resuming a discarded worktree child must fail explicitly (never silently fall back to parent.directory)
          await expect(
            delegate.execute(
              {
                action: "resume",
                session_id: spawned.session_id,
                instruction: "Try continuing after discard",
              },
              makeDelegateCtx(parent.id, project.path, model, "call_resume_after_discard"),
            ),
          ).rejects.toThrow("worktree was discarded and cannot be resumed")
        },
      })
    } finally {
      await stream.close()
    }
  }, 240_000)

  test.each(["fresh", "inherited"])("live parent turn calling delegate_agent(fork_context=true) forks before its own in-flight assistant step (%s)", async mode => {
    await using project = await memoryDirectory()
    const secretFile = path.join(project.path, "spec-fact.txt")
    await writeFile(secretFile, "SPECTRUM_FACT_7419\n")

    const stream = startControlledStreamingServer((body) => {
      const serialized = JSON.stringify(body)
      const isChild = serialized.includes("session-local child of the")
      if (isChild) {
        const inheritedFact = serialized.includes("SPECTRUM_FACT_7419") ? "INHERITED_OK" : "MISSING_FACT"
        return { text: `Child verified ${inheritedFact}` }
      }
      if (!serialized.includes("SPECTRUM_FACT_7419")) {
        return {
          toolCalls: [
            {
              id: "call_parent_read_1",
              name: "read",
              args: { filePath: secretFile },
            },
          ],
        }
      }
      if (!serialized.includes("Child verified ")) {
        return {
          toolCalls: [
            {
              id: "call_parent_fork_2",
              name: "delegate_agent",
              args: {
                action: "spawn",
                fork_context: true,
                read_only: true,
                instruction: "Confirm the inherited spectrum fact from parent history.",
              },
            },
          ],
        }
      }
      return { text: "Parent done after clean fork." }
    })

    try {
      await writeProviderConfig(project.path, await stream.listen())
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const source = await Session.create({
            kind: "assistant",
            title: "Live fork parent",
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          })
          if (mode === "inherited") {
            const input = await Session.updateMessage({
              id: Identifier.ascending("message"), sessionID: source.id, role: "user", author: "user",
              agent: "coding", model: { providerID: "local-p1", modelID: "coder" }, time: { created: Date.now() },
            })
            await Session.updatePart({
              id: Identifier.ascending("part"), sessionID: source.id, messageID: input.id,
              type: "text", text: "Keep this earlier request as context.",
            })
            await Session.beginAssistantReply({
              id: Identifier.ascending("message"), sessionID: source.id, role: "assistant", author: "coding", agent: "coding",
              parentID: input.id, acceptedInputMessageIDs: [input.id], finish: "unknown",
              modelID: "coder", providerID: "local-p1", time: { created: Date.now() },
              cost: 0, tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
              path: { cwd: project.path, root: project.path },
            })
          }
          const parent = mode === "fresh" ? source : await Session.fork({ sessionID: source.id })
          const finalReply = await SessionPrompt.prompt({
            sessionID: parent.id,
            agent: "coding",
            author: "user",
            model: { providerID: "local-p1", modelID: "coder" },
            parts: [{ type: "text", text: "Read spec-fact.txt then delegate a forked verifier." }],
          })
          expect(SubagentRuntime.extractTextHandoff(finalReply)).toBe("Parent done after clean fork.")

          const runs = SubagentRuntime.listManagedRuns(parent.id)
          expect(runs).toHaveLength(1)
          const childID = runs[0]!.sessionID
          expect(runs[0]).toMatchObject({
            sessionID: childID,
            status: "completed",
            forked: true,
            handoff: "Child verified INHERITED_OK",
          })

          const parentMsgs = await Session.messages({ sessionID: parent.id })
          const delegatingParentAssistant = parentMsgs.find((m) =>
            m.parts.some((p) => p.type === "tool" && p.tool === "delegate_agent"),
          )!
          expect(delegatingParentAssistant.info.role).toBe("assistant")

          const childMsgs = await Session.messages({ sessionID: childID })
          for (const history of [parentMsgs, childMsgs]) {
            const read = history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "call_parent_read_1")
            expect(read).toMatchObject({ tool: "read", state: { status: "completed", output: expect.stringContaining("SPECTRUM_FACT_7419") } })
          }
          const childAssistants = childMsgs.map(m => m.info).filter(info => info.role === "assistant")
          expect(childAssistants.map(({ finish }) => finish)).toEqual([
            ...(mode === "inherited" ? ["unknown"] : []), "tool-calls", "stop",
          ])
          if (mode === "inherited") {
            expect(childAssistants[0]?.copySources).toEqual([])
            const sources = childMsgs[0]!.info.copySources?.[0]?.sources
            expect(sources?.map(entry => entry.sessionID)).toEqual([source.id, parent.id])
          }

          const forkEvents = SessionEventLog.list(childID, { kinds: ["session_control"], controlKind: "session_forked" })
          expect(forkEvents).toHaveLength(1)
          expect(forkEvents[0]!.payload).toMatchObject({
            purpose: "subagent",
            source_session_id: parent.id,
            boundary_mode: "before_message",
            fork_point_message_id: delegatingParentAssistant.info.id,
          })
        },
      })
    } finally {
      await stream.close()
    }
  }, 90_000)
})
