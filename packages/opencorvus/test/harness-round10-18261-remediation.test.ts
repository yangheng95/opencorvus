import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Readable } from "node:stream"
import { RequestError } from "@agentclientprotocol/sdk"
import { EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS } from "@opencorvus-ai/sdk/expert-squad-package-contract"
import { decodeAcpSessionListCursor, parseAcpAbsoluteCwd, parseAcpSessionID } from "@/acp/agent-options"
import { mapAcpInvalidParamsError } from "@/acp/session"
import { BrowserRuntime } from "@/browser/runtime"
import { BrowserUseConfigSchema } from "@/browser-use/protocol"
import { bindHarnessProjection, createHarnessGrantSet, harnessGrantedRefs } from "@/capability/harness-projection"
import { parseCliBooleanLiteral, parseCliCursorTimestamp, parseCliPageLimit } from "@/cli/cmd/attach-options"
import { assertNoRedactedSecretsInPatch, redactConfigForDiagnostics } from "@/config/core"
import { Terminal as TerminalConfigSchema } from "@/config/environment-schema"
import { Budget } from "@/engine/model-task"
import { collectFileFrames } from "@/execution-capsule/file-broker"
import { ExpertSquadArchive } from "@/expert-squad/archive"
import { uninstallPackage } from "@/expert-squad/manager/uninstall"
import { createSingleSessionIntegrityToolKit, emptyConsensusCollector } from "@/integrity/team-agent"
import { handleWakeFailure } from "@/orchestrator/agent-wake-failure"
import { Instance } from "@/project/instance"
import { Pty } from "@/pty"
import { classifyGenomeAssetPath, RsiDomainError } from "@/rsi/contracts/genome"
import { RsiConversation } from "@/rsi/conversation"
import { GatewayRsiDaemon } from "@/rsi/gateway-daemon"
import { assertValidGenomeEditPath } from "@/rsi/generation-basis"
import { diffGenomeTrees } from "@/rsi/genome-assets"
import { GenomeRepository } from "@/rsi/genome-repo"
import { RsiOperationStore as Store } from "@/rsi/operation-store"
import { createRsiRoutes } from "@/server/routes/rsi"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { TerminalProfile } from "@/system-terminal/profile"
import { AgentTrace } from "@/trace"
import { validateSafeExcelFormula } from "@/work-artifact/office-formula-safety"
import { Identifier } from "@/id/id"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await GatewayRsiDaemon.stop().catch(() => undefined)
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 10 (18261) Slice AG positive contracts", () => {
  test("AG-01: unchanged policy settles as noop without fabricating a future deployment revision", async () => {
    await using project = await memoryProject("r10-ag01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const init = await GenomeRepository.ensureInitialized({ scope: "global" })
        const app = createRsiRoutes("global")
        const noopRes = await app.request("/policy", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            scope: "global",
            projectID: null,
            expected: init.deployment,
            idempotencyKey: "r10-ag01-noop",
            dailyBudgetUsd: 2,
          }),
        })
        expect(noopRes.status).toBe(200)
        expect(await noopRes.json()).toMatchObject({ state: "done", reasonCode: "noop" })

        const feedRes = await app.request("/events?scope=global&recover=true&limit=20")
        expect(feedRes.status).toBe(200)
        const feed = (await feedRes.json()) as {
          events: Array<{ reasonCode: string; deploymentBefore?: { revision: number }; deploymentAfter?: { revision: number } }>
          recovery?: Array<{ deployment: { revision: number } }>
        }
        const noopEvent = feed.events.find((item) => item.reasonCode === "noop")
        expect(noopEvent?.deploymentBefore?.revision).toBe(init.deployment.revision)
        expect(noopEvent?.deploymentAfter?.revision).toBe(init.deployment.revision)
        expect(feed.recovery?.[0]?.deployment.revision).toBe(init.deployment.revision)

        const realUpdate = await app.request("/policy", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            scope: "global",
            projectID: null,
            expected: noopEvent!.deploymentAfter,
            idempotencyKey: "r10-ag01-change",
            dailyBudgetUsd: 1,
          }),
        })
        expect(realUpdate.status).toBe(200)
        expect(await realUpdate.json()).toMatchObject({ state: "done", reasonCode: "policy_updated" })
        const afterRes = await app.request("/events?scope=global&recover=true&limit=20")
        const afterFeed = (await afterRes.json()) as typeof feed
        const changedEvent = afterFeed.events.find((item) => item.reasonCode === "policy_updated")
        expect(changedEvent?.deploymentAfter?.revision).toBe(init.deployment.revision + 1)
      },
    })
  })

  test("AG-02: cancelling terminal or staged RSI operations keeps conversation list and detail counts unified", async () => {
    await using project = await memoryProject("r10-ag02")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const init = await GenomeRepository.ensureInitialized({ scope: "global" })
        Store.start()
        const base = { scope: "global" as const, projectID: null, expected: init.deployment }
        const staged = Store.enqueue("evolve", { ...base, idempotencyKey: "r10-ag02-staged", mode: "curate" }).op
        Database.immediateTransaction((db) => {
          Store.finish(db, staged, "staged", "approval_required", { commit: "a".repeat(40), event: "stage" })
        })

        const app = createRsiRoutes("global")
        const cancelStaged = await app.request(`/operations/${staged.id}/cancel`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...base, idempotencyKey: "r10-ag02-cancel-1" }),
        })
        expect(cancelStaged.status).toBe(202)
        expect(await cancelStaged.json()).toMatchObject({
          operationID: staged.id,
          state: "rejected",
          reasonCode: "approval_rejected",
        })

        const listAfterFirst = RsiConversation.list({ scope: "global", limit: 20 }).conversations
        const detailAfterFirst = RsiConversation.get(staged.correlation_id)
        const summaryAfterFirst = listAfterFirst.find((item) => item.correlationID === staged.correlation_id)
        expect(summaryAfterFirst?.messageCount).toBe(detailAfterFirst.messageCount)
        expect(detailAfterFirst.status).toBe("rejected")

        const cancelTerminal = await app.request(`/operations/${staged.id}/cancel`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...base, idempotencyKey: "r10-ag02-cancel-2" }),
        })
        expect(cancelTerminal.status).toBe(202)
        const listAfterSecond = RsiConversation.list({ scope: "global", limit: 20 }).conversations
        const detailAfterSecond = RsiConversation.get(staged.correlation_id)
        const summaryAfterSecond = listAfterSecond.find((item) => item.correlationID === staged.correlation_id)
        expect(detailAfterSecond.messageCount).toBe(detailAfterFirst.messageCount)
        expect(summaryAfterSecond?.messageCount).toBe(detailAfterSecond.messageCount)
      },
    })
  })

  test("AG-03: frozen harness grant sets and projections deeply freeze nested capability refs", () => {
    const grantSet = createHarnessGrantSet({
      context: {
        kind: "conversation",
        agent_id: "chat",
      },
      owner_revision: "rev-1",
      grants: [
        {
          ref: { kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref: "read" },
          access: "discover_execute",
        },
      ],
    })
    const projection = bindHarnessProjection(grantSet, { catalogRevision: "b".repeat(64) })
    const grantRef = harnessGrantedRefs(grantSet, "execute")[0]!
    const projRef = harnessGrantedRefs(projection, "execute")[0]!

    expect(Object.isFrozen(grantRef)).toBe(true)
    expect(Object.isFrozen(projRef)).toBe(true)
    expect(Reflect.set(grantRef, "local_ref", "mutated")).toBe(false)
    expect(Reflect.set(projRef, "local_ref", "mutated")).toBe(false)
    expect(projRef.local_ref).toBe("read")
  })

  test("AG-04: genome path validator rejects embedded NUL and newline bytes as typed invalid_genome", () => {
    expect(() => classifyGenomeAssetPath("prompts/system.txt\u0000.txt")).toThrow("Illegal Genome asset path")
    expect(() => assertValidGenomeEditPath("prompts/system.txt\u0000.txt")).toThrow(RsiDomainError)
    expect(() => assertValidGenomeEditPath("prompts/system.txt\nfoo")).toThrow(RsiDomainError)
    try {
      assertValidGenomeEditPath("prompts/system.txt\u0000.txt")
    } catch (error) {
      expect(error).toBeInstanceOf(RsiDomainError)
      expect((error as RsiDomainError).code).toBe("invalid_genome")
      expect((error as RsiDomainError).status).toBe(422)
    }
  })

  test("AG-05: diffGenomeTrees emits explicit unified headers for zero-byte additions and deletions", () => {
    const base = new Map<string, string>([["skills/demo/SKILL.md", "hello\n"]])
    const added = new Map<string, string>([
      ["skills/demo/SKILL.md", "hello\n"],
      ["skills/demo/marker.txt", ""],
    ])
    const addDiff = diffGenomeTrees(base, added)
    expect(addDiff).toContain("--- /dev/null")
    expect(addDiff).toContain("+++ b/skills/demo/marker.txt")

    const delDiff = diffGenomeTrees(added, base)
    expect(delDiff).toContain("--- a/skills/demo/marker.txt")
    expect(delDiff).toContain("+++ /dev/null")
  })

  test("AG-06: collectFileFrames decodes valid Base64 frames and rejects malformed frames", async () => {
    const received: string[] = []
    const receipt = await collectFileFrames(Readable.from([Buffer.from('YWJj\n{"ok":true}')]), (bytes) => {
      received.push(Buffer.from(bytes).toString("utf8"))
    })
    expect(received).toEqual(["abc"])
    expect(receipt).toBe('{"ok":true}')

    for (const bad of ['YW!Jj\n{"ok":true}', 'YQ=\n{"ok":true}', 'A!\n{"ok":true}']) {
      await expect(collectFileFrames(Readable.from([Buffer.from(bad)]), () => {})).rejects.toThrow(
        "Invalid Capsule file frame encoding",
      )
    }
  })
})

describe("Round 10 (18261) Slice AH positive contracts", () => {
  test("AH-01: uninstallPackage removes an installed disk squad even when a referenced prompt file is missing", async () => {
    await using project = await memoryProject("r10-ah01")
    const squadRoot = path.join(project.path, ".opencorvus", "expert-squads", "custom", "broken-squad")
    await fs.mkdir(path.join(squadRoot, "agents", "lead"), { recursive: true })
    await fs.writeFile(path.join(squadRoot, "README.md"), "# Broken Squad\n")
    await fs.writeFile(
      path.join(squadRoot, "expert-squad.jsonc"),
      JSON.stringify(
        {
          schema_version: 2,
          namespace: "custom",
          id: "broken-squad",
          version: "1.0.0",
          name: "Broken Squad",
          description: "Missing prompt uninstall test",
          product_pillar: "code",
          capability_projection: {
            scheduler: { prompt: "agents/lead/missing.md" },
            workers: [],
          },
        },
        null,
        2,
      ),
    )

    const result = await Instance.provide({
      directory: project.path,
      fn: () =>
        uninstallPackage({
          id: "broken-squad",
          installationScope: "project",
          projectDirectory: project.path,
          beforeRemove: async () => "migrated",
        }),
    })
    expect(result.id).toBe("broken-squad")
    expect(result.beforeRemove).toBe("migrated")
    await expect(fs.stat(squadRoot)).rejects.toThrow()
  })

  test("AH-02: ExpertSquadArchive.create enforces import file-byte budgets before returning an archive", async () => {
    const oversized = new Uint8Array(EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.fileBytes + 1)
    await expect(
      ExpertSquadArchive.create({
        namespace: "custom",
        id: "oversized-squad",
        version: "1.0.0",
        packageDigest: "c".repeat(64),
        files: [{ path: "agents/lead/system.md", bytes: oversized }],
      }),
    ).rejects.toThrow(`exceeds ${EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.fileBytes} declared bytes`)
  })

  test("AH-03 & AH-04: ACP validates absolute cwd and canonical session IDs as JSON-RPC -32602", () => {
    expect(parseAcpAbsoluteCwd(process.cwd())).toBe(process.cwd())
    try {
      parseAcpAbsoluteCwd("./")
      throw new Error("expected invalidParams")
    } catch (error) {
      expect(error).toBeInstanceOf(RequestError)
      expect((error as RequestError).code).toBe(-32602)
    }

    const validSessionID = Identifier.ascending("session")
    expect(parseAcpSessionID(validSessionID)).toBe(validSessionID)
    for (const invalid of ["bad", "tsk_123", ""]) {
      try {
        parseAcpSessionID(invalid)
        throw new Error("expected invalidParams")
      } catch (error) {
        expect(error).toBeInstanceOf(RequestError)
        expect((error as RequestError).code).toBe(-32602)
      }
    }

    try {
      decodeAcpSessionListCursor(JSON.stringify({ updated: 1, sessionID: "bad" }))
      throw new Error("expected invalidParams")
    } catch (error) {
      expect(error).toBeInstanceOf(RequestError)
      expect((error as RequestError).code).toBe(-32602)
    }

    const mapped = mapAcpInvalidParamsError({ status: 400, message: "Invalid sessionID" }, { sessionId: "bad" })
    expect(mapped).toBeInstanceOf(RequestError)
    expect(mapped?.code).toBe(-32602)
  })

  test("AH-05: validateSafeExcelFormula rejects incomplete arithmetic and admits valid unary/sheet/range expressions", () => {
    for (const valid of [
      "=2*3",
      "=SUM(A2:A2)",
      "=SUMPRODUCT(--(A1:A5>0))",
      "=IF('Sheet 1'!$A$1:$B$2<>\"\", 10%, 0)",
      "=TODAY()",
      "=INDEX(A1:C3, , 2)",
    ]) {
      expect(validateSafeExcelFormula(valid).ok, valid).toBe(true)
    }
    for (const bad of ["=1+", "=SUM(1+)", "=1+*2", "=*2", "=1/"]) {
      expect(validateSafeExcelFormula(bad).ok, bad).toBe(false)
    }
  })

  test("AH-06: register_integrity_coverage_audit overwrites corrected coverage assertions for the same scope", async () => {
    const collector = emptyConsensusCollector()
    const tools = await createSingleSessionIntegrityToolKit({ agentID: "integrity-test", collector })
    const registerCheck = (await tools.materializeExact("register_integrity_check_item"))!
    const registerReviewer = (await tools.materializeExact("register_integrity_reviewer_review"))!
    const registerCoverage = (await tools.materializeExact("register_integrity_coverage_audit"))!
    const updateJudgment = (await tools.materializeExact("update_integrity_judgment"))!

    await registerCheck.execute!(
      {
        id: "C1",
        category: "runtime",
        target: "cell A2",
        question: "Does cell A2 equal 1?",
        status: "passed",
        expected: "1",
        observed: "1",
        evidence: ["read A2 = 1"],
        requirementIDs: [],
        specIDs: [],
        targetIDs: [],
        userRequestQuotes: [],
      },
      { toolCallId: "t1", messages: [], context: {} },
    )
    await registerReviewer.execute!(
      {
        reviewerID: "R1",
        checkIDs: ["C1"],
        scope: "cell A2",
        verdict: "pass",
        summary: "cell A2 verified",
        investigationPlan: {
          requestPromise: "check A2",
          hypothesis: "A2 might not equal 1",
          evidencePlan: ["read cell A2"],
          passCriteria: ["A2 equals 1"],
        },
        drilldowns: [
          {
            checkIDs: ["C1"],
            kind: "runtime",
            target: "cell A2",
            purpose: "verify A2",
            result: "A2 = 1",
          },
        ],
        coverage: [
          {
            checkIDs: ["C1"],
            userRequestQuote: "check A2",
            status: "covered",
            evidence: "read A2 = 1",
          },
        ],
        evidence: [{ checkIDs: ["C1"], note: "read A2 = 1" }],
        openQuestions: [],
      },
      { toolCallId: "t1b", messages: [], context: {} },
    )
    await registerCoverage.execute!(
      { checkIDs: ["C1"], promise: "check A2", reviewerIDs: ["R1"], notes: "initial", status: "missing" },
      { toolCallId: "t2", messages: [], context: {} },
    )
    const second = await registerCoverage.execute!(
      { checkIDs: ["C1"], promise: "check A2", reviewerIDs: ["R1"], notes: "verified", status: "covered" },
      { toolCallId: "t3", messages: [], context: {} },
    )
    expect(String(second)).toContain("overwritten (1 total)")
    expect(collector.coverageAudit).toHaveLength(1)
    expect(collector.coverageAudit[0]?.status).toBe("covered")

    const judged = await updateJudgment.execute!({ verdict: "pass", summary: "cell A2 = 1" }, { toolCallId: "t4", messages: [], context: {} })
    expect(String(judged)).toBe("RECORDED: integrity reviewer judgment updated with verdict=pass.")
  })

  test("AH-07: published OpenAPI schemas for task budget and title match runtime validation constraints", async () => {
    expect(Budget.safeParse({}).success).toBe(false)
    expect(Budget.safeParse({ maxExecutorGroups: 2 }).success).toBe(true)

    const docRes = await Server.App().request("/doc")
    expect(docRes.status, await docRes.clone().text()).toBe(200)
    const doc = (await docRes.json()) as {
      paths: Record<string, { patch?: { requestBody?: { content?: { "application/json"?: { schema?: unknown } } } } }>
    }
    const budgetSchema = doc.paths["/task/{taskID}/budget"]?.patch?.requestBody?.content?.["application/json"]?.schema as {
      properties?: { budget?: { anyOf?: Array<{ required?: string[] }>; required?: string[] } }
    }
    const budgetObjSchema =
      budgetSchema?.properties?.budget?.anyOf?.find((branch) => Array.isArray(branch.required)) ??
      budgetSchema?.properties?.budget
    expect(budgetObjSchema?.required).toContain("maxExecutorGroups")

    const titleSchema = doc.paths["/task/{taskID}/title"]?.patch?.requestBody?.content?.["application/json"]?.schema as {
      properties?: { title?: { pattern?: string } }
    }
    const pattern = titleSchema?.properties?.title?.pattern
    expect(typeof pattern).toBe("string")
    const re = new RegExp(pattern!)
    expect(re.test("   ")).toBe(false)
    expect(re.test("x".repeat(201))).toBe(false)
    expect(re.test("  AH end  ")).toBe(true)
    expect(re.test("x".repeat(200))).toBe(true)
  })

  test("AH-08: handleWakeFailure records structured finishReason=cancelled on cancellation traces", async () => {
    await using project = await memoryProject("r10-ah08")
    const prevTrace = process.env.OPENCORVUS_AGENT_TRACE
    process.env.OPENCORVUS_AGENT_TRACE = "1"
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const taskID = await createEngineGitCheckpointTask({
            projectPath: project.path,
            title: "Wake Cancel Trace",
          })
          const session = await Session.create({ kind: "assistant", title: "Wake Cancel Trace" })
          const controller = new AbortController()
          controller.abort("AH stop")
          await handleWakeFailure({
            error: new Error("aborted"),
            taskID,
            executionSignal: controller.signal,
            agentSessionID: session.id,
            agentSessionInfo: session,
            promptInFlight: false,
          })
          const events = AgentTrace.readSessionEvents(session.id, taskID)
          const wakeEvent = events.findLast((item) => item.kind === "orchestrator_wake_failure")
          expect(wakeEvent?.payload).toMatchObject({
            finishReason: "cancelled",
            error: "AH stop",
          })
        },
      })
    } finally {
      if (prevTrace === undefined) delete process.env.OPENCORVUS_AGENT_TRACE
      else process.env.OPENCORVUS_AGENT_TRACE = prevTrace
    }
  }, 30_000)
})

describe("Round 10 (18261) Slice AI positive contracts", () => {
  test("AI-01 & AI-02: PTY fails startup on non-executable files on Windows and redacts sensitive args in config and PTY", async () => {
    const redacted = redactConfigForDiagnostics({
      terminal: {
        profiles: {
          audit: {
            label: "Audit",
            command: "cmd.exe",
            args: ["/d", "--token", "AUDIT_MARKER_123"],
          },
        },
      },
    })
    expect(redacted.terminal.profiles.audit.args).toEqual(["/d", "--token", "<redacted>"])
    expect(() =>
      assertNoRedactedSecretsInPatch({
        terminal: {
          profiles: {
            audit: {
              command: "cmd.exe",
              args: ["/d", "--token", "<redacted>"],
            },
          },
        },
      }),
    ).toThrow("Refusing to persist redaction placeholder")

    if (process.platform === "win32") {
      await using project = await memoryProject("r10-ai01")
      const nonExec = path.join(project.path, "not-a-program.txt")
      await fs.writeFile(nonExec, "plain text")
      await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
      await fs.writeFile(
        path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
        JSON.stringify({
          terminal: {
            default_profile_id: "cmd",
            profiles: {
              cmd: {
                label: "Command Prompt",
                command: process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe",
                args: ["/d", "/q", "/k", "rem", "--token", "SECRET_AUDIT_VAL"],
              },
              txt: {
                label: "Not an executable",
                command: nonExec,
                args: [],
              },
            },
          },
        }),
      )
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await expect(Pty.create({ profileID: "txt" })).rejects.toThrow(Pty.CreateFailedError)
          const live = await Pty.create({ profileID: "cmd" })
          try {
            expect(live.args).toEqual(["/d", "/q", "/k", "rem", "--token", "<redacted>"])
            expect(Pty.get(live.id)?.args).toEqual(["/d", "/q", "/k", "rem", "--token", "<redacted>"])
          } finally {
            await Pty.remove(live.id)
          }
        },
      })
    }
  }, 30_000)

  test("AI-03 & AI-07: empty profile keys are rejected and an unavailable optional profile leaves valid profiles usable", async () => {
    expect(
      TerminalConfigSchema.safeParse({
        profiles: { "": { label: "Empty", command: "cmd.exe" } },
      }).success,
    ).toBe(false)
    expect(
      TerminalConfigSchema.safeParse({
        profiles: { "   ": { label: "Spaces", command: "cmd.exe" } },
      }).success,
    ).toBe(false)

    await using project = await memoryProject("r10-ai03")
    const validCmd = process.platform === "win32" ? process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe" : "/bin/sh"
    const missingCmd = path.join(project.path, "ai-absent.exe")
    await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(
      path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({
        terminal: {
          default_profile_id: "ok",
          profiles: {
            ok: { label: "Working Shell", command: validCmd, args: [] },
            unused: { label: "Missing Shell", command: missingCmd, args: [] },
          },
        },
      }),
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const listed = await TerminalProfile.list()
        expect(listed.defaultProfileID).toBe("ok")
        const okRow = listed.profiles.find((p) => p.id === "ok")
        const brokenRow = listed.profiles.find((p) => p.id === "unused")
        expect(okRow?.unavailableReason).toBeUndefined()
        expect(brokenRow?.available).toBe(false)
        expect(brokenRow?.unavailableReason).toContain("ai-absent.exe")

        const resolvedOk = await TerminalProfile.resolve("ok")
        expect(resolvedOk.id).toBe("ok")
        await expect(TerminalProfile.resolve("unused")).rejects.toThrow(TerminalProfile.ConfigError)
      },
    })
  })

  test("AI-04 & AI-10: CLI ledger/task boolean cursor and decimal page-limit parsers reject malformed values", () => {
    expect(parseCliBooleanLiteral("true", "--cursor-pinned")).toBe("true")
    expect(parseCliBooleanLiteral("false", "--cursor-pinned")).toBe("false")
    expect(() => parseCliBooleanLiteral("wat", "--cursor-pinned")).toThrow(TypeError)
    expect(() => parseCliBooleanLiteral("", "--cursor-pinned")).toThrow(TypeError)

    expect(parseCliPageLimit("1")).toBe(1)
    expect(parseCliPageLimit("200")).toBe(200)
    for (const bad of ["", "0", "201", "1e2", "1.0", "0x10", "-5"]) {
      expect(() => parseCliPageLimit(bad), bad).toThrow(TypeError)
    }

    expect(parseCliCursorTimestamp("1798330221920")).toBe(1798330221920)
    expect(() => parseCliCursorTimestamp("1e5")).toThrow(TypeError)
  })

  test("AI-05, AI-06 & AI-09: CDP endpoint schema, recovery hint, and DevToolsActivePort parsing stay strict", () => {
    expect(BrowserUseConfigSchema.safeParse({ cdp_endpoint: "ws://127.0.0.1:9222/devtools/browser/1" }).success).toBe(true)
    expect(BrowserUseConfigSchema.safeParse({ cdp_endpoint: "http://127.0.0.1:9222" }).success).toBe(true)
    for (const bad of ["javascript:void(0)", "data:text/plain,ai", "file:///C:/Windows/win.ini"]) {
      expect(BrowserUseConfigSchema.safeParse({ cdp_endpoint: bad }).success, bad).toBe(false)
    }

    expect(BrowserRuntime.CDP_ENDPOINT_RECOVERY_COMMAND).toContain("browser.cdp_endpoint")

    expect(BrowserRuntime.parseDevToolsActivePort("18263\n/devtools/browser/ai-42")).toEqual({
      port: 18263,
      browserPath: "/devtools/browser/ai-42",
      endpointURL: "ws://127.0.0.1:18263/devtools/browser/ai-42",
    })
    for (const bad of [
      "1.8263e4\n/devtools/browser/ai-42",
      "18263\n/devtools/browser/..",
      "18263\n/devtools/browser/a#fragment",
      "18263\n/devtools/browser/a?x=1",
    ]) {
      expect(BrowserRuntime.parseDevToolsActivePort(bad), bad).toBeUndefined()
    }
  })
})
