import { afterEach, describe, expect, test } from "bun:test"
import { APICallError, asSchema, type ModelMessage } from "ai"
import { Config } from "@/config/config"
import { DeclarativeHooks } from "@/hooks"
import { DefaultLLMActivityPolicy, parseRetryAfterMs, withLLMActivity, type LLMActivityEvent } from "@/llm/activity"
import { activeCapabilityGuidanceSectionIDs, renderCapabilityBoundGuidance } from "@/prompt/capability-guidance"
import { Instance } from "@/project/instance"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { Message } from "@/session/message"
import { RequestBudget } from "@/session/request-budget"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Shell } from "@/shell/shell"
import { BashTool } from "@/tool/bash"
import { MemoryTool } from "@/tool/memory"
import { withTimeout } from "@/util/await-with-timeout"
import { Identifier } from "@/id/id"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Config.updateGlobalPatch({ trusted_hook_projects: null, hooks: null }).catch(() => undefined)
  await PersistentShellRegistry.disposeAll("round3 test cleanup").catch(() => undefined)
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round 3: Compaction Clamping, LLMActivity Retry-After/408/TLS, PersistentShell, Turn-1 Slimming, Hooks, Subagent", () => {
  test.each([60, 200])("compaction budgets preserve all %i turns across priced requests", count => {
    const system = ["Checkpoint policy"]
    const sessionID = Identifier.ascending("session")
    const history = Array.from({ length: count }, (_, i): Message.WithParts => {
      const messageID = Identifier.ascending("message")
      const texts = count === 60 ? [`Turn ${i} ` + "任务".repeat(140), "交接".repeat(140)] : [`Turn ${i} ` + "x".repeat(400)]
      return {
        info: Message.User.parse({
          id: messageID, sessionID, role: "user", author: "user", agent: "chat",
          model: { providerID: "local", modelID: "fold" }, time: { created: i },
        }),
        parts: texts.map(text => ({ type: "text", text, messageID, sessionID, id: Identifier.ascending("part") })),
      }
    })
    const maxTokens = count === 60 ? 1200 : 2000
    const promptText = "Summarize chronologically."
    const end = "Summarize now.\n" + "已读资料".repeat(1800) + "\nPreserve the next action."
    const { createCompactionTranscript, clampMessagesToTokenBudget } = SessionCompaction.TestHooks
    const chunks = createCompactionTranscript(history).partition({ system, maxTokens, promptText, checkpointPrompt: end })
    const received = chunks.flatMap((rows, index) => {
      const last = index === chunks.length - 1
      const prompt = last ? end : `${promptText}\n(Chronological segment ${index + 1} of ${chunks.length - 1})`
      const rendered = SessionCompaction.TestHooks.renderTranscript(rows, { system, maxTokens, promptText: prompt })
      const messages = clampMessagesToTokenBudget(rendered.messages, system, maxTokens)
      expect(RequestBudget.estimate({ messages, system }).totalTokensEst).toBeLessThanOrEqual(maxTokens)
      const closing = JSON.stringify(messages.at(-1))
      if (last) {
        expect(closing).toContain("Summarize now.")
        expect(closing).toContain("Preserve the next action.")
      } else expect(closing).toContain(promptText)
      return messages.slice(0, -1).map(row => JSON.stringify(row).match(/Turn (\d+) /)?.[1])
    })
    expect(received).toEqual(history.map((_, i) => String(i)))
    expect(SessionCompaction.TestHooks.samePrefixCompactionBudget(512)).toBeLessThanOrEqual(512)
  })

  test("R3-1: clampMessagesToTokenBudget bounds a single-message tree merge within maxTokens", () => {
    const system = ["Compaction system header"]
    const singleTreeMerge: ModelMessage[] = [
      {
        role: "user",
        content: [{ type: "text", text: "Consolidate segments:\n" + "SEGMENT_DATA_BLOCK_0123456789 ".repeat(4_000) }],
      },
    ]
    const singleMaxTokens = 1_200
    const clampedSingle = SessionCompaction.TestHooks.clampMessagesToTokenBudget(
      singleTreeMerge,
      system,
      singleMaxTokens,
    )
    const singleEst = RequestBudget.estimate({ messages: clampedSingle, system }).totalTokensEst
    expect(clampedSingle).toHaveLength(1)
    expect(singleEst).toBeLessThanOrEqual(singleMaxTokens)
  })

  test("R3-2: LLMActivity honors Retry-After headers, retries HTTP 408 request_timeout, and treats deterministic TLS cert failures as terminal tls_cert", async () => {
    const fixedNow = Date.parse("Mon, 14 Dec 2026 10:00:00 GMT")
    expect(parseRetryAfterMs({ "Retry-After-Ms": "2500" }, fixedNow)).toBe(2_500)
    expect(parseRetryAfterMs({ "Retry-After": "12" }, fixedNow)).toBe(12_000)
    expect(parseRetryAfterMs({ "retry-after": "Mon, 14 Dec 2026 10:00:30 GMT" }, fixedNow)).toBe(30_000)
    expect(DefaultLLMActivityPolicy.backoffMs("rate_limit", 0, 60_000, 17_500)).toBe(17_500)

    const observedRetryBackoffs: Array<{ cls: string; backoffMs: number }> = []
    let attempts = 0
    const recovered = await withLLMActivity(
      { sessionID: "ses_r3_retry", provider: "openai", model: "gpt-test" },
      {
        ...DefaultLLMActivityPolicy,
        totalMs: 10_000,
        backoffMs(cls, attempt, remaining, retryAfterMs) {
          observedRetryBackoffs.push({ cls, backoffMs: retryAfterMs ?? DefaultLLMActivityPolicy.backoffMs(cls, attempt, remaining) })
          return 0
        },
      },
      new AbortController().signal,
      async () => {
        attempts += 1
        if (attempts === 1) {
          throw new APICallError({
            message: "Rate limited",
            url: "https://api.example.invalid/v1/responses",
            requestBodyValues: {},
            statusCode: 429,
            responseHeaders: { "retry-after": "9" },
          })
        }
        if (attempts === 2) {
          throw new APICallError({
            message: "Request timed out",
            url: "https://api.example.invalid/v1/responses",
            requestBodyValues: {},
            statusCode: 408,
          })
        }
        return "ok-after-429-and-408"
      },
      () => undefined,
    )
    expect(recovered).toBe("ok-after-429-and-408")
    expect(attempts).toBe(3)
    expect(observedRetryBackoffs[0]).toEqual({ cls: "rate_limit", backoffMs: 9_000 })
    expect(observedRetryBackoffs[1]?.cls).toBe("request_timeout")

    let certAttempts = 0
    const certEvents: LLMActivityEvent[] = []
    await expect(
      withLLMActivity(
        { sessionID: "ses_r3_cert", provider: "openai", model: "gpt-test" },
        { ...DefaultLLMActivityPolicy, totalMs: 5_000, backoffMs: () => 0 },
        new AbortController().signal,
        async () => {
          certAttempts += 1
          throw new Error("UNABLE_TO_VERIFY_LEAF_SIGNATURE: self-signed certificate in certificate chain")
        },
        (event) => certEvents.push(event),
      ),
    ).rejects.toMatchObject({ name: "LLMActivityError", cls: "tls_cert", attempts: 0 })
    expect(certAttempts).toBe(1)
    expect(certEvents.at(-1)).toMatchObject({ type: "terminal", outcome: "failed", cls: "tls_cert" })
  })

  test("R3-3: PersistentShellRegistry serializes concurrent cold-starts onto one worker and bounds >600KiB stdout while preserving sentinel exit code", async () => {
    const shell = Shell.acceptable()
    if (!PersistentShellRegistry.isPersistentShellSupported(shell)) {
      return
    }
    const flavor = PersistentShellRegistry.detectPersistentShellFlavor(shell)
    await using project = await memoryProject("r3-persistent-shell")
    let spawnCount = 0
    const spawnInput = {
      shell,
      cwd: project.path,
      env: process.env,
      async spawn(opts: Parameters<typeof ProcessSupervisor.spawnHostShell>[0]) {
        spawnCount += 1
        return ProcessSupervisor.spawnHostShell(opts)
      },
    }

    const sessionID = "ses_r3_shell_concurrent"
    const pidCmd = flavor === "powershell" ? "Write-Output $PID" : "echo $$"
    const [r1, r2] = await Promise.all([
      PersistentShellRegistry.execute({
        sessionID,
        shellID: "shared",
        command: pidCmd,
        timeoutMs: 15_000,
        abort: new AbortController().signal,
        spawnInput,
      }),
      PersistentShellRegistry.execute({
        sessionID,
        shellID: "shared",
        command: pidCmd,
        timeoutMs: 15_000,
        abort: new AbortController().signal,
        spawnInput,
      }),
    ])
    expect(spawnCount).toBe(1)
    expect(r1.exitCode).toBe(0)
    expect(r2.exitCode).toBe(0)
    expect(r1.stdout.trim()).toBe(r2.stdout.trim())

    // Emit >600 KiB of stdout to verify bounded 512 KiB retention + intact sentinel parsing.
    const bigCmd =
      flavor === "powershell"
        ? "$line = ('A' * 1024); for ($i = 0; $i -lt 640; $i++) { [Console]::Out.WriteLine($line) }; [Console]::Out.WriteLine('TAIL_SENTINEL_OK')"
        : `node -e "const s='A'.repeat(1024)+'\\n'; for(let i=0;i<640;i++) process.stdout.write(s); console.log('TAIL_SENTINEL_OK')"`
    const bigRes = await PersistentShellRegistry.execute({
      sessionID,
      shellID: "shared",
      command: bigCmd,
      timeoutMs: 20_000,
      abort: new AbortController().signal,
      spawnInput,
    })
    expect(bigRes.exitCode).toBe(0)
    expect(bigRes.stdout).toContain("bytes truncated from earlier persistent shell stdout")
    expect(bigRes.stdout).toContain("TAIL_SENTINEL_OK")
    expect(bigRes.stdout.length).toBeLessThanOrEqual(512 * 1024 + 256)
  }, 30_000)

  test("R3-4: slimmed coding capability guidance, BashTool, and MemoryTool preserve full schemas while reducing Turn-1 bloat", async () => {
    const codingSections = activeCapabilityGuidanceSectionIDs({
      agentID: "coding",
      permanentToolIDs: ["bash", "capability_search", "delegate_agent", "edit", "glob", "process", "read", "search_code", "write"],
      deferredToolIDs: ["publish_interactive_artifact", "apply_patch"],
    })
    expect(codingSections).toEqual(["file-tools", "shell-tools", "parallel-reads", "delegation"])

    const chatSections = activeCapabilityGuidanceSectionIDs({
      agentID: "chat",
      permanentToolIDs: ["capability_search", "read"],
      deferredToolIDs: ["publish_interactive_artifact"],
    })
    expect(chatSections).toEqual(["file-tools", "interactive-artifacts"])

    const delegationGuidance = renderCapabilityBoundGuidance({
      agentID: "coding",
      permanentToolIDs: ["delegate_agent"],
    })
    expect(delegationGuidance).toContain('isolation: "worktree"')
    expect(delegationGuidance).toContain('action: "discard"')
    expect(delegationGuidance.length).toBeLessThan(1_400)

    await using project = await memoryProject("r3-tool-budget")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const bashInit = await BashTool.init()
        const memoryInit = await MemoryTool.init()
        expect(bashInit.description.length).toBeLessThan(3_600)
        const memorySchemaText = JSON.stringify(asSchema(memoryInit.parameters as never).jsonSchema)
        expect(memorySchemaText.length).toBeLessThan(4_500)
        expect(memoryInit.parameters.parse({ action: "write", title: "T", content: "C", workspace_markdown: true })).toEqual({
          action: "write",
          title: "T",
          content: "C",
          workspace_markdown: true,
        })
      },
    })
  })

  test("R3-5: DeclarativeHooks tracks async hooks in RuntimeExecutionSettlement and records PostToolUse exit-2 as feedback instead of erasing output", async () => {
    await using project = await memoryProject("r3-hooks-lifecycle")
    const out = { title: "Edit", output: "Updated file src/app.ts", metadata: {} }
    const postRes = await DeclarativeHooks.dispatchPluginLifecycle({
      name: "tool.execute.after",
      projectDir: project.path,
      inlineHooks: {
        PostToolUse: [
          {
            name: "post-exit2-check",
            matcher: "edit",
            command: `${JSON.stringify(process.execPath)} -e "console.error('lint advisory'); process.exit(2)"`,
          },
          {
            name: "async-sleeper",
            matcher: "edit",
            async: true,
            timeout_ms: 15_000,
            command: `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 10000)"`,
          },
        ],
      },
      input: { tool: "edit", sessionID: "ses_r3_hook", callID: "call_r3_hook", args: { filePath: "src/app.ts" } },
      output: out,
    })

    expect(out.output).toContain("Updated file src/app.ts")
    expect(out.output).toContain('<hook-feedback hook="post-exit2-check">')
    expect(out.output).toContain("lint advisory")
    expect(postRes.feedback.length).toBe(1)

    const tracked = RuntimeExecutionSettlement.snapshot().filter((item) => item.kind === "declarative_hook_async")
    expect(tracked.length).toBe(1)
    expect(tracked[0]?.label).toBe("declarative-hook:PostToolUse:async-sleeper")

    // Acquire a settlement gate, cancel declarative_hook_async, and verify it drains cleanly.
    using gate = RuntimeExecutionSettlement.acquireSettlementGate()
    gate.closeAdmission(["declarative_hook_async"])
    gate.requestCancellation(["declarative_hook_async"], new Error("test shutdown"))
    await gate.waitForIdle(["declarative_hook_async"], 5_000)
    expect(RuntimeExecutionSettlement.snapshot().filter((item) => item.kind === "declarative_hook_async")).toEqual([])
  }, 20_000)

  test("R3-6: SubagentRuntime preserves monotonic aborted status on late completion and restores persisted child handoffs in batched SQLite reads", async () => {
    await using project = await memoryDirectory()
    let parentID = ""
    let childA = ""
    let childB = ""
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const parent = await Session.create({ kind: "assistant", title: "Parent" })
        parentID = parent.id

        // 1. Verify monotonic aborted terminal state even when completion resolves after cancel timeout.
        let resolveLate!: (value: unknown) => void
        const lateCompletion = new Promise<any>((resolve) => {
          resolveLate = resolve
        })
        const slowChild = await Session.createNext({
          kind: "assistant",
          parentID: parent.id,
          directory: project.path,
          title: "Slow child",
        })
        const controller = new AbortController()
        SubagentRuntime.registerManagedRun({
          parentSessionID: parent.id,
          agent: "coding",
          model: { providerID: "openai", modelID: "gpt-test" },
          handle: {
            session: slowChild,
            signal: controller.signal,
            inputMessageID: Identifier.ascending("message"),
            time: { created: slowChild.time.created },
            completion: lateCompletion,
            cancel: async () => controller.abort(),
          },
        })
        const direct = SubagentRuntime.waitManagedRuns({ parentSessionID: parent.id, sessionIDs: [slowChild.id] })
        const protocol = SessionHarnessDriver.open(parent.id).submit({
          type: "subagent", action: "wait", sessionID: slowChild.id,
        })
        const cancelled = await SubagentRuntime.cancelManagedRun({
          parentSessionID: parent.id,
          sessionID: slowChild.id,
          reason: "operator cancelled",
        })
        expect(cancelled.status).toBe("aborted")
        const [waited, receipt] = await withTimeout(Promise.all([direct, protocol]), 2_000, "collect forced cancellation")
        for (const result of [waited, receipt.detail]) {
          expect(result).toMatchObject({ allSettled: true, timedOut: false, snapshots: [cancelled] })
        }

        resolveLate({
          session: slowChild,
          finalMessageID: "msg_late",
          handoff: "late result",
        })
        await lateCompletion
        await Bun.sleep(10)
        expect(SubagentRuntime.getManagedRun(parent.id, slowChild.id)?.status).toBe("aborted")

        // A live cache entry and two persisted children share one start time.
        const now = slowChild.time.created
        for (const [idx, label] of ["Alpha", "Beta"].entries()) {
          const child = await Session.createNext({
            kind: "assistant",
            parentID: parent.id,
            directory: project.path,
            title: `Delegated ${label}`,
            metadata: { delegation: { kind: "session-local", readOnly: idx === 0, parentAgent: "coding" } },
          })
          if (idx === 0) childA = child.id
          else childB = child.id
          const userMsgID = Identifier.ascending("message")
          const asstMsgID = Identifier.ascending("message")
          await Session.updateMessage({
            id: userMsgID,
            sessionID: child.id,
            role: "user",
            agent: "coding",
            author: "user",
            model: { providerID: "openai", modelID: "gpt-test" },
            time: { created: now },
          } as Message.User)
          const asstInfo = {
            id: asstMsgID,
            sessionID: child.id,
            role: "assistant" as const,
            parentID: userMsgID,
            agent: "coding",
            author: "assistant" as const,
            providerID: "openai",
            modelID: "gpt-test",
            mode: "coding",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 1 },
          }
          await Session.updateMessage(asstInfo as Message.Assistant)
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: child.id,
            messageID: asstMsgID,
            type: "text",
            text: `Handoff evidence ${label}`,
          } as Message.TextPart)
          await Session.updateMessage({
            ...asstInfo,
            finish: "stop",
            time: { created: now + 1, completed: now + 2 },
          } as Message.Assistant)
        }
        const mixed = SubagentRuntime.listManagedRuns(parentID)
        expect(mixed.map(item => [item.sessionID, item.startedAt])).toEqual(
          [slowChild.id, childA, childB].sort().reverse().map(id => [id, now]),
        )
      },
    })

    await Instance.disposeAll()

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const listed = SubagentRuntime.listManagedRuns(parentID)
        expect(listed.map(item => item.sessionID)).toEqual([childA, childB].sort().reverse())
        const byID = new Map(listed.map((item) => [item.sessionID, item]))
        expect(byID.get(childA)).toMatchObject({
          status: "completed",
          readOnly: true,
          handoff: "Handoff evidence Alpha",
        })
        expect(byID.get(childB)).toMatchObject({
          status: "completed",
          readOnly: false,
          handoff: "Handoff evidence Beta",
        })
      },
    })
  }, 20_000)
})
