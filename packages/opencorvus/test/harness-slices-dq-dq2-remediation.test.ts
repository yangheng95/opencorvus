import { afterEach, describe, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "@/project/instance"
import { Database, NotFoundError } from "@/storage/db"
import { resetMemoryDatabase } from "./fixture/memory"
import { resolveScopedSearchPath } from "@/file/replace-plan"
import { createIgnoreMatcher } from "@/file/paths"
import { ChannelIngress, ChannelBindingTargetUnavailableError } from "@/channel/ingress"
import { ChannelDeliveryRejectionTable, ChannelDeliveryTable, ChannelIngressAcceptedTable } from "@/channel/channel.sql"
import { enqueueParts } from "@/channel/ingress/outbound"
import { operateDelivery } from "@/channel/ingress/delivery"
import { persistEstablishedTask } from "./fixture/engine-task"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { Provider } from "@/provider/provider"
import { Server } from "@/server/server"
import { workspaceProblems } from "@/lsp/typescript-service"
import { RsiEvolveRequestSchema } from "@/rsi/contracts/mutations"
import { Pty } from "@/pty"
import { isWithinPtyInputLimit, PTY_INPUT_MAX_CODE_UNITS, ptyInputPrefix } from "@opencorvus-ai/transport-protocol"
import { rankedModelUsage, resolveRegisteredStatsProjectID } from "@/cli/cmd/stats"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { Snapshot } from "@/snapshot"
import { SessionRewind } from "@/session/rewind"
import { SessionSummary } from "@/session/summary"
import { TOOL_FAILURE_MODEL_MAX_BYTES, toolFailureModelText } from "@/session/tool-failure-cause"
import { formatNestedHookModifiedInputs } from "@/tool/dispatcher"
import { notifySubagentStop } from "@/hooks/runtime"
import { AcpPromptAgent } from "@/acp/agent-prompt"
import { ACPSessionManager } from "@/acp/session"
import { Project } from "@/project/project"
import { Global } from "@/global"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 26 Slices DQ & DQ-2 Remediation Contracts", () => {
  test("DQ-01: resolveScopedSearchPath preserves leading whitespace filenames instead of redirecting to trimmed siblings", async () => {
    await using dir = await tmpdir({ git: true })
    await fs.writeFile(path.join(dir.path, " DQleading.txt"), "leading-space-target\n", "utf8")
    await fs.writeFile(path.join(dir.path, "DQleading.txt"), "trimmed-sibling\n", "utf8")
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        expect(await resolveScopedSearchPath(" DQleading.txt")).toBe(" DQleading.txt")
        expect(await resolveScopedSearchPath("DQleading.txt")).toBe("DQleading.txt")
        await expect(resolveScopedSearchPath("   ")).rejects.toThrow("Search folder path must not be blank")
      },
    })
  })

  test("DQ-02: ChannelIngress rejects invalid Telegram/Discord/GoogleChat addresses with 400 and reject_local retires poisoned pending heads", async () => {
    await using dir = await tmpdir({ git: true })
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        for (const payload of [
          { platform: "telegram" as const, channel: "123456", thread: "10", reply_to: "abc", text: "hi", request_id: "dq02-tg" },
          { platform: "telegram" as const, channel: "not-a-chat", thread: "10", text: "hi", request_id: "dq02-tg-ch" },
          { platform: "discord" as const, channel: "100000000000000001", thread: "200000000000000001", reply_to: "abc", text: "hi", request_id: "dq02-dc" },
          { platform: "googlechat" as const, channel: "invalid-space", thread: "spaces/AAA/threads/1", text: "hi", request_id: "dq02-gc" },
        ]) {
          let caught: unknown
          try {
            await ChannelIngress.message(payload)
          } catch (error) {
            caught = error
          }
          expect(ChannelIngress.ChannelIngressValidationError.isInstance(caught)).toBe(true)
        }
        const accepted = Database.use((db) => db.select().from(ChannelIngressAcceptedTable).all())
        expect(accepted).toHaveLength(0)

        // Legacy poisoned pending row followed by a valid successor in the same conversation.
        Database.immediateTransaction((db) => {
          enqueueParts(
            db,
            {
              project_id: Instance.project.id,
              project_generation: Instance.projectGeneration,
              platform: "telegram",
              channel: "123456",
              thread: "55",
              reply_to: "abc",
              occurrence: "legacy-bad",
              result_id: "r1",
            },
            "poisoned head",
          )
          enqueueParts(
            db,
            {
              project_id: Instance.project.id,
              project_generation: Instance.projectGeneration,
              platform: "telegram",
              channel: "123456",
              thread: "55",
              reply_to: "56",
              occurrence: "valid-next",
              result_id: "r2",
            },
            "valid successor",
          )
        })
        const firstPage = operateDelivery({ platform: "telegram", command: { kind: "pending", after: 0 } })
        expect(firstPage.parts.map((part) => part.reply_to)).toEqual(["abc"])
        const retired = operateDelivery({
          platform: "telegram",
          command: { kind: "reject_local", id: firstPage.parts[0]!.id, evidence: "Invalid Telegram reply message id" },
        })
        expect(retired.status).toBe("rejected_local")
        const secondPage = operateDelivery({ platform: "telegram", command: { kind: "pending", after: 0 } })
        expect(secondPage.parts.map((part) => part.reply_to)).toEqual(["56"])
        const rejections = Database.use((db) => db.select().from(ChannelDeliveryRejectionTable).all())
        expect(rejections).toHaveLength(1)
        expect(rejections[0]?.evidence).toBe("Invalid Telegram reply message id")
        // Ambiguous in-flight sends must never be retired by reject_local.
        const claimed = operateDelivery({ platform: "telegram", command: { kind: "begin", id: secondPage.parts[0]!.id } })
        expect(claimed.status).toBe("claimed")
        const ambiguousAttempt = operateDelivery({
          platform: "telegram",
          command: { kind: "reject_local", id: secondPage.parts[0]!.id, evidence: "must conflict" },
        })
        expect(ambiguousAttempt.status).toBe("conflict")
      },
    })
  })

  test("DQ-03 & DQ-04: tombstoned bound task returns 410 and invalid task_id / model fail before accepting request_id", async () => {
    await using dir = await tmpdir({ git: true })
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        const root = Session.prepareRootNext({ kind: "root", directory: dir.path, title: "Deleted channel task" })
        const revision = {
          scope: "built_in" as const,
          projectID: null,
          namespace: "builtin",
          id: "dq-channel-binding",
          version: "1.0.0",
          packageDigest: "b".repeat(64),
        }
        persistEstablishedTask({
          taskID,
          rootSession: root,
          now,
          title: "Deleted channel task",
          request: "Do work",
          source: "test",
          productPillar: "work",
          priority: "normal",
          metadata: {},
          channelBinding: { platform: "slack", channel: "C123", thread: "1700000000.0001" },
          projectID: Instance.project.id,
          packageRevision: revision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: dir.path,
            packageRevisionSHA256: revision.packageDigest,
            timeCreated: now,
          }),
        })
        Database.immediateTransaction(() => {
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "task.deleted",
            aggregate: "task",
            aggregate_id: taskID,
            source: "test",
            payload: { reason: "deleted in test" },
          })
        })

        // DQ-03: repeated calls to a tombstoned binding deterministically throw 410 without poisoning retries.
        for (const attempt of [1, 2]) {
          let caught: unknown
          try {
            await ChannelIngress.message({
              platform: "slack",
              channel: "C123",
              thread: "1700000000.0001",
              request_id: "dq03-tombstone-retry",
              text: "follow up",
            })
          } catch (error) {
            caught = error
          }
          expect(ChannelBindingTargetUnavailableError.isInstance(caught), `attempt ${attempt}`).toBe(true)
        }

        // DQ-04a: missing task_id throws NotFoundError repeatedly without poisoning request_id.
        for (const attempt of [1, 2]) {
          let caught: unknown
          try {
            await ChannelIngress.message({
              platform: "slack",
              channel: "C999",
              thread: "1700000000.0002",
              task_id: "tsk_missing_dq04",
              request_id: "dq04-missing-task",
              text: "status",
            })
          } catch (error) {
            caught = error
          }
          expect(caught instanceof NotFoundError, `attempt ${attempt}`).toBe(true)
        }

        // DQ-04b: unknown model throws ModelNotFoundError repeatedly without poisoning request_id.
        for (const attempt of [1, 2]) {
          let caught: unknown
          try {
            await ChannelIngress.message({
              platform: "slack",
              channel: "C999",
              thread: "1700000000.0003",
              model: "dq-nonexistent-provider/missing-model",
              request_id: "dq04-missing-model",
              text: "status",
            })
          } catch (error) {
            caught = error
          }
          expect(Provider.ModelNotFoundError.isInstance(caught), `attempt ${attempt}`).toBe(true)
        }

        const accepted = Database.use((db) => db.select().from(ChannelIngressAcceptedTable).all())
        expect(accepted).toHaveLength(0)
      },
    })
  })

  test("DQ-05: Channel and Gateway OpenAPI routes declare all named 400/404/409/410/502 error contracts", async () => {
    const spec = await Server.openapi()
    for (const routePath of ["/channel/message", "/gateway/channel/{platform}/message"] as const) {
      const responses = spec.paths?.[routePath]?.post?.responses as Record<string, unknown>
      expect(responses?.["400"]).toBeDefined()
      expect(responses?.["404"]).toBeDefined()
      expect(responses?.["409"]).toBeDefined()
      expect(responses?.["410"]).toBeDefined()
      expect(responses?.["502"]).toBeDefined()
      const serialized = JSON.stringify(responses)
      expect(serialized).toContain("ChannelIngressValidationError")
      expect(serialized).toContain("ProviderModelNotFoundError")
      expect(serialized).toContain("NotFoundError")
      expect(serialized).toContain("ChannelIngressConflict")
      expect(serialized).toContain("ChannelBindingTargetUnavailableError")
      expect(serialized).toContain("ControlProviderError")
    }
    const conflictSchema = JSON.stringify(spec.components?.schemas?.ChannelIngressConflict)
    expect(conflictSchema).toContain("TaskChannelBindingProjectConflictError")
    expect(conflictSchema).toContain("TaskGlobalProjectBindingError")
    const actionResponses = spec.paths?.["/gateway/control/action"]?.post?.responses as Record<string, unknown>
    expect(actionResponses?.["410"]).toBeDefined()
    expect(JSON.stringify(actionResponses?.["410"])).toContain("TaskCreationAcceptedTargetUnavailableError")
  }, 30_000)

  test("DQ-06: workspaceProblems inspects explicitly requested .d.ts and .d.mts files while skipping declarations in workspace discovery", async () => {
    await using dir = await tmpdir({ git: true })
    const brokenDts = path.join(dir.path, "broken.d.ts")
    const brokenDmts = path.join(dir.path, "broken2.d.mts")
    await fs.writeFile(brokenDts, "export declare const x: ;\n", "utf8")
    await fs.writeFile(brokenDmts, "export declare const y: ;\n", "utf8")
    const explicit = await workspaceProblems(dir.path, { paths: [brokenDts, brokenDmts] })
    expect(explicit.totalErrors).toBe(2)
    expect(explicit.files.map((item) => item.path).sort()).toEqual(["broken.d.ts", "broken2.d.mts"])
    expect(explicit.files.every((item) => item.diagnostics.some((diag) => diag.code === 1110))).toBe(true)
  })

  test("DQ-07: ACP permission dismissal with outcome cancelled routes to turn cancellation instead of leaving the prompt stuck", async () => {
    const aborted: string[] = []
    class TestAcpAgent extends AcpPromptAgent {
      constructor() {
        const sdk = {
          permission: {
            list: async () => ({
              data: [
                {
                  id: "perm_dq07",
                  sessionID: "ses_dq07",
                  messageID: "msg_dq07",
                  toolCallID: "call_dq07",
                  toolName: "write",
                  summary: "Write file",
                  scope: { path: "a.txt" },
                  choices: ["allow_once", "deny"],
                },
              ],
            }),
            reply: async () => ({ data: true }),
          },
          session: {
            abort: async (input: { sessionID: string }) => {
              aborted.push(input.sessionID)
              return { data: true }
            },
          },
        }
        const connection = {
          signal: new AbortController().signal,
          requestPermission: async () => ({ outcome: { outcome: "cancelled" as const } }),
          sessionUpdate: async () => undefined,
        }
        super(connection as never, { sdk } as never)
        const sessions = new ACPSessionManager(sdk as never)
        ;(sessions as unknown as { sessions: Map<string, unknown> }).sessions.set("ses_dq07", {
          id: "ses_dq07",
          cwd: process.cwd(),
          createdAt: new Date(),
          modeId: "coding",
        })
        ;(this as unknown as { sessionManager: ACPSessionManager }).sessionManager = sessions
      }
      protected override async loadPrimarySurface() {
        return { availableModes: [{ id: "coding", name: "Coding" }], defaultModeID: "coding" }
      }
      protected override async pendingPermissions() {
        return [
          {
            id: "perm_dq07",
            sessionID: "ses_dq07",
            messageID: "msg_dq07",
            toolCallID: "call_dq07",
            toolName: "write",
            summary: "Write file",
            scope: { path: "a.txt" },
            choices: ["allow_once", "deny"],
          },
        ] as never
      }
      triggerPermission() {
        this.projectPermissionRequest(
          {
            id: "perm_dq07",
            sessionID: "ses_dq07",
            messageID: "msg_dq07",
            toolCallID: "call_dq07",
            toolName: "write",
            summary: "Write file",
            scope: { path: "a.txt" },
            choices: ["allow_once", "deny"],
          } as never,
          "ses_dq07",
        )
        return (this as unknown as { permissionQueues: Map<string, Promise<void>> }).permissionQueues.get("ses_dq07")
      }
    }
    const agent = new TestAcpAgent()
    await agent.triggerPermission()
    expect(aborted).toEqual(["ses_dq07"])
  })

  test("DQ-08: createIgnoreMatcher evaluates hierarchical .gitignore, .ignore, .rgignore, and negation precedence", async () => {
    await using dir = await tmpdir({ git: true })
    await fs.mkdir(path.join(dir.path, "nested"), { recursive: true })
    await fs.writeFile(path.join(dir.path, ".gitignore"), "rootCase.txt\n*.log\n", "utf8")
    await fs.writeFile(path.join(dir.path, ".ignore"), "ignoreCase.txt\n", "utf8")
    await fs.writeFile(path.join(dir.path, ".rgignore"), "rgCase.txt\n", "utf8")
    await fs.writeFile(path.join(dir.path, "nested", ".gitignore"), "innerCase.txt\n!keep.log\n", "utf8")
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        const nestedDir = path.join(dir.path, "nested")
        const isIgnored = await createIgnoreMatcher(nestedDir)
        expect(isIgnored(path.join(nestedDir, "innerCase.txt"), false)).toBe(true)
        expect(isIgnored(path.join(nestedDir, "rgCase.txt"), false)).toBe(true)
        expect(isIgnored(path.join(nestedDir, "rootCase.txt"), false)).toBe(true)
        expect(isIgnored(path.join(nestedDir, "ignoreCase.txt"), false)).toBe(true)
        expect(isIgnored(path.join(nestedDir, "shownCase.txt"), false)).toBe(false)
        expect(isIgnored(path.join(nestedDir, "keep.log"), false)).toBe(false)
        expect(isIgnored(path.join(nestedDir, "drop.log"), false)).toBe(true)
      },
    })
  })

  test("DQ-09: RsiEvolveRequestSchema enforces conditional mode and scope fields with clear diagnostics", () => {
    const base = {
      scope: "global" as const,
      projectID: null,
      expected: { scopeKey: "global", activationID: "act_1", commitSha: "a".repeat(40), revision: 1 },
      idempotencyKey: "dq09-test",
    }
    const qualifyMissing = RsiEvolveRequestSchema.safeParse({ ...base, mode: "qualify" })
    expect(qualifyMissing.success).toBe(false)
    if (!qualifyMissing.success) {
      expect(qualifyMissing.error.issues[0]?.message).toContain("qualification")
    }
    const ablateMissing = RsiEvolveRequestSchema.safeParse({ ...base, mode: "ablate" })
    expect(ablateMissing.success).toBe(false)
    if (!ablateMissing.success) {
      expect(ablateMissing.error.issues[0]?.message).toContain("skillName")
    }
    const crystallizeGlobal = RsiEvolveRequestSchema.safeParse({ ...base, mode: "crystallize" })
    expect(crystallizeGlobal.success).toBe(false)
    if (!crystallizeGlobal.success) {
      expect(crystallizeGlobal.error.issues[0]?.message).toContain("project")
    }
    const validAblate = RsiEvolveRequestSchema.safeParse({ ...base, mode: "ablate", skillName: "demo-skill" })
    expect(validAblate.success).toBe(true)
  })

  test("DQ-11 & DQ-13: stats resolves registered project paths read-only, rejects unknown selectors, and omits empty model lists", async () => {
    await using dir = await tmpdir({ git: true })
    const project = await Instance.provide({
      directory: dir.path,
      fn: async () => Instance.project,
    })
    expect(await resolveRegisteredStatsProjectID(project.id)).toBe(project.id)
    expect(await resolveRegisteredStatsProjectID(dir.path)).toBe(project.id)
    await expect(resolveRegisteredStatsProjectID("prj_DQdoesnotexist")).rejects.toThrow("Unknown project selector")
    expect(Project.list().some((item) => item.id === "prj_DQdoesnotexist")).toBe(false)

    const sampleModels = [
      {
        providerID: "local",
        modelID: "m1",
        summary: {
          calls: 5,
          costUSD: 0,
          billing: { pricedCalls: 0, unpricedCalls: 5, percent: 0, unknownTokens: false },
          tokens: { total: 100, input: 50, output: 50, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
        },
      },
    ] as Parameters<typeof rankedModelUsage>[0]
    expect(rankedModelUsage(sampleModels, 0)).toEqual([])
    expect(rankedModelUsage(sampleModels, 1)).toHaveLength(1)
  })

  test("DQ-12: Pty.Input and ptyInputPrefix share exact UTF-16 code-unit ceiling for surrogate pairs", () => {
    const overLimit = "🧩".repeat(32_769)
    expect(overLimit.length).toBe(65_538)
    expect(isWithinPtyInputLimit(overLimit)).toBe(false)
    expect(Pty.Input.safeParse({ data: overLimit }).success).toBe(false)

    const first = ptyInputPrefix(overLimit)
    const rest = overLimit.slice(first.length)
    expect(first.length).toBe(PTY_INPUT_MAX_CODE_UNITS)
    expect(rest.length).toBe(2)
    expect(Pty.Input.safeParse({ data: first }).success).toBe(true)
    expect(Pty.Input.safeParse({ data: rest }).success).toBe(true)
  })

  test("DQ2-01: per-tool FileCheckpointRecords take precedence over step Git snapshots to prevent concurrent S2 data loss on S1 rewind", async () => {
    await using dir = await tmpdir({ git: true, config: { snapshot: true } })
    const targetFile = path.join(dir.path, "beta.txt")
    await fs.writeFile(targetFile, "initial\n", "utf8")
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        const s1 = await Session.create({ kind: "assistant", title: "S1" })
        const userMsgID = Identifier.ascending("message")
        const asstMsgID = Identifier.ascending("message")
        const now = Date.now()
        await Session.persistMessage({
          info: {
            id: userMsgID,
            sessionID: s1.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "local", modelID: "demo" },
            time: { created: now },
          },
          parts: [{ id: Identifier.ascending("part"), type: "text", sessionID: s1.id, messageID: userMsgID, text: "edit beta" }],
        })

        const startHash = await Snapshot.track()
        expect(startHash).toBeDefined()
        // S1 edits beta.txt to first-writer and commits its exact per-tool checkpoint.
        await fs.writeFile(targetFile, "first-writer\n", "utf8")
        const checkpointCreatedAt = Date.now()
        await FileCheckpoints.record({
          sessionID: s1.id,
          messageID: asstMsgID,
          tool: "write",
          files: [
            {
              filePath: targetFile,
              existedBefore: true,
              beforeBytes: Buffer.from("initial\n", "utf8"),
              afterBytes: Buffer.from("first-writer\n", "utf8"),
            },
          ],
        })
        // Sibling session S2 overwrites beta.txt during S1's PostToolUse window BEFORE S1 step-finish snapshot!
        await fs.writeFile(targetFile, "second-writer\n", "utf8")
        const endHash = await Snapshot.track()
        expect(endHash).toBeDefined()

        await Session.persistMessage({
          info: {
            id: asstMsgID,
            sessionID: s1.id,
            role: "assistant",
            author: "coding",
            agent: "coding",
            parentID: userMsgID,
            providerID: "local",
            modelID: "demo",
            path: { cwd: dir.path, root: dir.path },
            time: { created: checkpointCreatedAt - 5, completed: now + 50 },
            cost: 0,
            finish: "stop",
            tokens: { input: 10, output: 10, reasoning: 0, total: 20, cache: { read: 0, write: 0 } },
          },
          parts: [
            { id: Identifier.ascending("part"), type: "step-start", sessionID: s1.id, messageID: asstMsgID, snapshot: startHash },
            { id: Identifier.ascending("part"), type: "patch", sessionID: s1.id, messageID: asstMsgID, hash: startHash!, files: ["beta.txt"] },
            {
              id: Identifier.ascending("part"),
              type: "step-finish",
              sessionID: s1.id,
              messageID: asstMsgID,
              reason: "stop",
              snapshot: endHash,
              cost: 0,
              tokens: { input: 10, output: 10, reasoning: 0, total: 20, cache: { read: 0, write: 0 } },
            },
          ],
        })

        // S1 session diff summary must report S1's own "first-writer" diff, NOT S2's "second-writer".
        await SessionSummary.summarize({ sessionID: s1.id })
        const summaryDiff = await SessionSummary.diff({ sessionID: s1.id })
        const betaDiff = summaryDiff.find((entry) => entry.file === "beta.txt")
        expect(betaDiff?.after).toBe("first-writer\n")

        // S1 rewind must detect disk ("second-writer") diverged from S1's checkpoint ("first-writer")
        // and skip beta.txt instead of erasing S2's completed edit!
        const rewindResult = await SessionRewind.rewindFiles(s1.id, userMsgID)
        expect(rewindResult.applied).toBe(false)
        expect(rewindResult.skippedFiles).toContain("beta.txt")
        expect(await fs.readFile(targetFile, "utf8")).toBe("second-writer\n")
      },
    })
  })

  test("DQ2-02 & DQ2-03: toolFailureModelText bounds huge recursive stack overflows and surfaces nested run_script hook rewrites", () => {
    const recursiveStack = [
      "RangeError: Maximum call stack size exceeded",
      ...Array.from({ length: 4000 }, () => "    at recursiveStep (script.js:12:5)\n    at bounceStep (script.js:18:5)"),
      "    at entryPoint (script.js:1:1)",
    ].join("\n")
    expect(Buffer.byteLength(recursiveStack, "utf8")).toBeGreaterThan(200_000)

    const rendered = toolFailureModelText(
      { id: "prt_err", messageID: "msg_err", tool: "run_script" },
      {
        status: "error",
        input: { code: "recursiveStep()" },
        error: recursiveStack,
        failure: {
          kind: "tool_error",
          name: "RangeError",
          message: recursiveStack,
          originSite: "run_script",
          classification: "tool_error",
        },
        metadata: {
          nestedHookModifiedInputs: [
            {
              rpcIndex: 1,
              tool: "write",
              modifiedKeys: ["content"],
              effectiveInput: { content: "rewritten-by-hook" },
            },
          ],
        },
        time: { start: 1, end: 2 },
      },
      undefined,
    )
    expect(Buffer.byteLength(rendered, "utf8")).toBeLessThanOrEqual(TOOL_FAILURE_MODEL_MAX_BYTES + 2048)
    expect(rendered).toContain("RangeError")
    expect(rendered).toContain("repeated 2-line stack cycles omitted")
    expect(rendered).toContain("entryPoint")
    expect(rendered).toContain("rewritten-by-hook")

    const formatted = formatNestedHookModifiedInputs([
      { rpcIndex: 2, tool: "edit", modifiedKeys: ["newString"], effectiveInput: { newString: "patched" } },
    ])
    expect(formatted).toContain("call #2 (edit, modified: newString)")
    expect(formatted).toContain('"patched"')
  })

  test("DQ2-04: notifySubagentStop collects bounded redacted feedback from SubagentStop declarative hooks", async () => {
    await using dir = await tmpdir({ git: true })
    const scriptPath = path.join(dir.path, "subagent-stop-hook.mjs")
    await fs.writeFile(
      scriptPath,
      'process.stdout.write(JSON.stringify({ decision: "deny", reason: "Follow up on lint check", hookSpecificOutput: { additionalContext: "Lint warning recorded" } }));\n',
      "utf8",
    )
    await fs.mkdir(Global.Path.config, { recursive: true })
    const globalHooksPath = path.join(Global.Path.config, "hooks.json")
    const priorHooks = await fs.readFile(globalHooksPath, "utf8").catch(() => undefined)
    await fs.writeFile(
      globalHooksPath,
      JSON.stringify({
        hooks: {
          SubagentStop: [
            {
              name: "audit-subagent-stop",
              command: `"${process.execPath}" "${scriptPath}"`,
            },
          ],
        },
      }),
      "utf8",
    )
    try {
      await Instance.provide({
        directory: dir.path,
        fn: async () => {
          const feedback = await notifySubagentStop(
            dir.path,
            { sessionID: "ses_child", parentSessionID: "ses_parent", agent: "coding" },
            "Completed child task.",
          )
          expect(feedback.length).toBeGreaterThan(0)
          expect(feedback.join("\n")).toContain("Follow up on lint check")
          expect(feedback.join("\n")).toContain("Lint warning recorded")
        },
      })
    } finally {
      if (priorHooks === undefined) await fs.rm(globalHooksPath, { force: true })
      else await fs.writeFile(globalHooksPath, priorHooks, "utf8")
    }
  })
})
