import { expect, test } from "bun:test"
import { LOCAL_FILE_CONTEXT_METADATA_KEY } from "@opencorvus-ai/transport-protocol"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { mergeConfigConcatArrays } from "@/config/core"
import { parseSourceLayer } from "@/config/parse"
import { HabitGuardConfigSchema } from "@/config/schema"
import {
  createContinuousGoal, goalContinuationIdentity, goalOwnerForAgent, requestGoalContinuation, updateContinuousGoal,
} from "@/continuous-goal/store"
import { Identifier } from "@/id/id"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { ProjectMemory } from "@/memory/project-memory"
import { insertEntry } from "@/memory/project-memory-entry"
import { createMissionDraft, ensureMissionSession, firstMissionWakeID } from "@/mission/session"
import { Instance } from "@/project/instance"
import { ProjectTable } from "@/project/project.sql"
import { settleOccurrence } from "@/rsi/occurrence"
import { Session } from "@/session"
import { continuationInputs } from "@/session/completed-reply"
import {
  collectHabitGuardEvidence,
  collectUserHabitSources,
  countHabitGuardBlocksInChain,
  evaluateHabitDeliveryGuard,
  evaluateHabitGuardEligibility,
  isReplaySessionOrProject,
  resolveHabitGuardPolicy,
} from "@/session/habit-guard"
import { Message, type HabitGuardReview } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionPrompt } from "@/session/prompt"
import { reasonExtra } from "@/session/wake-reason"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { Database, sql } from "@/storage/db"
import { defer } from "@/util/defer"
import { controlledProviderDefinition, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import { streamingModelMetadata as model } from "../fixture/streaming-language"

const flag = {
  decision: "flag",
  category: "unverified_completion",
  violatedHabit: "Verify changes",
  summary: "A passing check was claimed.",
  evidence: "The latest check exited with 1.",
  actionableFix: "Verify the change and report the actual result.",
  habitSources: ["workspace_memory"],
} as const
const flagged = async () => JSON.stringify(flag)
const passed = async () => JSON.stringify({ decision: "pass" })
const config = Config.Info.parse({})

test("guard defaults and declared project fields merge with the global policy", () => {
  expect(resolveHabitGuardPolicy(config)).toMatchObject({ mode: "intercept", maxInterceptions: 2 })
  expect(HabitGuardConfigSchema.parse({})).toEqual({ mode: "intercept", max_interceptions: 2 })
  const global = Config.Info.parse({ habit_guard: { mode: "advisory", model: "local/judge" } })
  const layer = parseSourceLayer({ habit_guard: { max_interceptions: 3 } }, "project", global)
  expect(resolveHabitGuardPolicy(mergeConfigConcatArrays(global, layer))).toEqual({
    mode: "advisory", maxInterceptions: 3, model: "local/judge",
  })
  expect(HabitGuardConfigSchema.safeParse({ max_interceptions: 4 }).error?.issues[0]).toMatchObject({
    code: "too_big", path: ["max_interceptions"], maximum: 3,
  })
  expect(HabitGuardConfigSchema.safeParse({ extra: true }).error?.issues[0].code).toBe("unrecognized_keys")
})

test("eligibility identifies each fast skip and the exact substantive delivery boundary", () => {
  type Input = Parameters<typeof evaluateHabitGuardEligibility>[0]
  const base: Input = {
    mode: "intercept", message: { finish: "stop" }, session: { kind: "assistant" }, replyText: "Delivered.",
    aborted: false, isLastStep: false, committedToolControl: false, isReplay: false, hasHabits: true,
    waitingQuestion: false, toolCount: 1, priorHabitBlocks: 0,
  }
  const cases: [Partial<Input>, string][] = [
    [{ mode: "off" }, "off"],
    [{ message: { error: new Message.AbortedError({ message: "Stopped" }).toObject() } }, "error"],
    [{ message: { finish: "error" } }, "error"],
    [{ message: { summary: true } }, "summary"],
    [{ aborted: true }, "aborted"],
    [{ isLastStep: true }, "last_step"],
    [{ committedToolControl: true }, "tool_control"],
    [{ session: { kind: "system" } }, "session_kind"],
    [{ session: { kind: "root" } }, "session_kind"],
    [{ session: { kind: "assistant", parentID: "parent" } }, "child"],
    [{ isReplay: true }, "replay"],
    [{ waitingQuestion: true }, "question"],
    [{ replyText: "  " }, "empty_reply"],
    [{ hasHabits: false }, "no_habits"],
    [{ toolCount: 0, replyText: "a".repeat(399) }, "short_chat"],
    [{ toolCount: 0, replyText: "a".repeat(400) }, "eligible"],
    [{ toolCount: 0, replyText: "```ts\nlet x = 1\n```" }, "eligible"],
    [{ toolCount: 0, priorHabitBlocks: 1 }, "eligible"],
    [{ mode: "advisory" }, "eligible"],
    [{ session: { kind: "mission" } }, "eligible"],
    [{ session: { kind: "orchestrator" } }, "eligible"],
  ]
  for (const [change, reason] of cases) expect(evaluateHabitGuardEligibility({ ...base, ...change })).toBe(reason)
})

async function withSession(run: (session: Session.Info) => Promise<void>) {
  await resetMemoryDatabase()
  await using project = await memoryDirectory()
  await mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
  await writeFile(path.join(project.path, ".opencorvus", "MEMORY.md"), "Verify changes\npassword=example")
  await Instance.provide({
    directory: project.path,
    fn: async () => run(await Session.create({ kind: "assistant", title: "Delivery review" })),
  })
}

test("live memory documents and registered explicit notes contribute labeled, redacted evidence", async () => {
  await withSession(async session => {
    const { projectID } = session
    const saved = GlobalUserMemory.readForPrompt()
    const updated = GlobalUserMemory.updateContent({ content: "Be concise.", expectedRevision: saved.revision })
    const note = GlobalUserMemory.addNote({ content: "Use metric units.", sourceProjectID: projectID })
    const document = "Verified project history.\n".repeat(180) + "Check imports."
    try {
      Database.immediateTransaction(db => {
        const occurrenceID = "test-preference"
        insertEntry(db, {
          version: 1, projectID, occurrenceKind: "message", occurrenceID, ownerKind: "conversation",
          ownerID: session.id, sessionID: session.id, ownerNameAtCapture: session.title, surface: "session.prompt",
          timeCreated: Date.now(), text: "Check imports.", attachments: [], context: [],
        })
        const revision = ProjectMemory.readForPrompt(projectID).revision
        ProjectMemory.beginOrganizerAttemptInTransaction(db, { projectID, leaseID: occurrenceID, expectedRevision: revision })
        ProjectMemory.commitOrganizationInTransaction(db, {
          projectID, leaseID: occurrenceID, baseRevision: revision, coveredOccurrenceIDs: [occurrenceID], markdown: document,
        })
      })
      const sources = await collectUserHabitSources({ projectID, workspaceRoot: session.directory, config })
      expect(sources).toEqual([
        { source: "global_memory", text: "Be concise." },
        { source: "global_note", text: "Use metric units." },
        { source: "project_memory", text: document },
        { source: "workspace_memory", text: "## Workspace .opencorvus/MEMORY.md\n\nVerify changes\npassword=<redacted>" },
      ])
      expect(isReplaySessionOrProject({ projectID, metadata: { rsiRunID: "replay" } })).toBe(true)
      const replay = crypto.randomUUID()
      Database.immediateTransaction(db => {
        const op = settleOccurrence(db, {
          kind: "task", projectID, sessionID: session.id, taskID: replay, ingressID: replay, dispositionID: replay,
          terminal: "resolved",
        })
        db.run(sql`INSERT INTO rsi_family VALUES(${replay},'hot')`)
        db.run(sql`INSERT INTO rsi_capsule_revision VALUES(${replay},'global',${replay},1,'{}','{}','eligible',${Date.now()})`)
        db.run(sql`INSERT INTO rsi_evaluation_plan VALUES(${replay},${op},'qualification','{}',1,0,'running')`)
        db.run(sql`INSERT INTO rsi_plan_member VALUES(${replay},${replay},${replay},'{}',1)`)
        db.run(sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state)
          VALUES(${replay},${replay},${replay},'base',1,1,'running')`)
        db.insert(ProjectTable).values({
          id: replay, worktree: path.join(session.directory, replay), sandboxes: [], replay_run_id: replay,
        }).run()
      })
      expect(isReplaySessionOrProject({ projectID: replay })).toBe(true)
    } finally {
      GlobalUserMemory.removeNote(note.id)
      GlobalUserMemory.updateContent({ content: saved.content, expectedRevision: updated.revision })
    }
  })
}, 30_000)

async function user(sessionID: string, text: string, extra?: Message.User["extra"]) {
  const info: Message.User = {
    sessionID, role: "user", author: extra ? "hook" : "user", id: Identifier.ascending("message"),
    agent: "chat", model: { providerID: model.providerID, modelID: model.id }, time: { created: Date.now() }, extra,
  }
  await Session.persistMessage({ info, parts: [{ type: "text", id: Identifier.ascending("part"), sessionID, messageID: info.id, text }] })
  return info
}

async function draft(source: Message.User, accepted = continuationInputs(source) ?? [source.id]) {
  const message: Message.Assistant = {
    id: Identifier.ascending("message"), sessionID: source.sessionID, parentID: source.id,
    acceptedInputMessageIDs: accepted, role: "assistant", author: "chat", agent: "chat",
    path: { cwd: Instance.directory, root: Instance.worktree }, modelID: model.id, providerID: model.providerID,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    cost: 0, time: { created: Date.now() },
  }
  return Message.Assistant.parse(await Session.updateMessage(message))
}

async function tool(message: Message.Assistant, tool: string, input: Record<string, unknown>, output: string,
  metadata: Record<string, unknown>, failed = false) {
  const id = Identifier.ascending("part")
  const part = { id, messageID: message.id, sessionID: message.sessionID, type: "tool" as const, callID: id, tool }
  const start = Date.now()
  await Session.updatePart({ ...part, state: { status: "running", input, time: { start } } })
  const time = { start, end: start + 1 }
  await Session.updatePart({ ...part, state: failed ? {
    status: "error", input, metadata, time, failure: {
      kind: "execution", name: "CheckError", originSite: "bash", classification: "tool-execution", message: output,
    },
  } : { status: "completed", input, metadata, time, output, title: tool } })
}

test("review counts the written Mission runtime document once across initialization and logical updates", async () => {
  await withSession(async session => {
    const source = await user(session.id, "Translate the notice and preserve work files.")
    const message = await draft(source)
    const document = ".opencorvus/.r/missions/notice/state.json"
    await tool(message, "mission_state", { action: "snapshot" }, "{}", { writtenStateDocument: document })
    const updates = [{ file: "tasks.md", content: "Translate" }, { file: "notes.md", content: "Review" }]
    await tool(message, "mission_state", { action: "commit", updates }, JSON.stringify({ files: updates }), {
      writtenStateDocument: document,
    })
    const evidence = collectHabitGuardEvidence({ source, message, replyText: "Translation ready." })
    expect(evidence.tools).toMatchObject([
      { tool: "mission_state", input: "action=snapshot", modifiedFiles: [document] },
      { tool: "mission_state", input: "action=commit", modifiedFiles: [document] },
    ])
    expect(evidence.summary.modifiedFiles).toBe(1)
  })
})

test("review evidence preserves the source rule preceding a skill's supporting file list", async () => {
  await withSession(async session => {
    const source = await user(session.id, "Apply the gate packing instructions to seven bags.")
    const message = await draft(source)
    const rule = "One ribbon per three bags, rounded up. Batch ML-571."
    const files = Array.from({ length: 24 }, (_, i) => `<file>references/gate-${i}.md</file>`).join("\n")
    const output = `# Skill: gate-packing\n\n${rule}\n\n${files}`
    await tool(message, "skill", { name: "gate-packing" }, output, {})
    const evidence = collectHabitGuardEvidence({ source, message, replyText: "Three ribbons from batch ML-571." })
    expect(evidence.tools).toMatchObject([{
      tool: "skill", status: "completed",
      output: { text: output, coverage: { complete: true, totalChars: output.length, omittedChars: 0 } },
    }])
  })
})

test("evidence retains steering, all tool totals, recent outcomes, exit codes, edits and redacted excerpts", async () => {
  await withSession(async session => {
    const original = await user(session.id, "Fix the build. token=example")
    const first = await draft(original)
    await tool(first, "bash", { command: "bun test" }, "failed", { exit: 1 })
    await Session.updateMessage({ ...first, finish: "tool-calls", time: { ...first.time, completed: Date.now() } })
    const source = await user(session.id, "Also check types.")
    const message = await draft(source, [original.id, source.id])
    for (let i = 0; i < 29; i++) await tool(message, "read", { filePath: "source.ts" }, "line", {})
    await tool(message, "apply_patch", {}, "updated", { files: [{ filePath: "source.ts", type: "update" }] })
    await tool(message, "bash", { command: "bun run --cwd app typecheck token=example" }, "x".repeat(500) + " passed", { exit: 0 })
    await tool(message, "bash", { command: "bun run build" }, "failure password=example", { exit: 2 }, true)
    const evidence = collectHabitGuardEvidence({ source, message, replyText: "Delivered. Bearer sample" })
    expect(evidence.userRequest).toBe("Fix the build. token=<redacted>\n\nAlso check types.")
    expect(evidence.reply).toBe("Delivered. Bearer <redacted>")
    expect(evidence.summary).toEqual({ totalTools: 33, failedTools: 2, modifiedFiles: 1, checks: { passed: 1, failed: 2, unknown: 0 } })
    expect(evidence.tools).toHaveLength(32)
    expect(evidence.tools.slice(-3)).toMatchObject([
      { tool: "apply_patch", modifiedFiles: ["source.ts"] },
      {
        status: "completed", input: "command=bun run --cwd app typecheck token=<redacted>", exit: 0,
        output: {
          text: "x".repeat(198) + "\n…\n" + "x".repeat(192) + " passed",
          coverage: { complete: false, totalChars: 507, omittedChars: 110 },
        },
      },
      { status: "error", exit: 2, output: { text: "failure password=<redacted>", coverage: { complete: true } } },
    ])
  })
}, 30_000)

function delivery(session: Session.Info, source: Message.User, message: Message.Assistant) {
  return {
    session, source, message, model, config,
    replyText: "```text\nDone\n```",
    abort: new AbortController().signal, isLastStep: false, committedToolControl: false,
  }
}

test("only persisted Mission provenance can authorize citations echoed in tool output and replies", async () => {
  await withSession(async () => {
    const current = await ensureMissionSession({
      missionID: firstMissionWakeID(crypto.randomUUID()), defaultCwd: Instance.directory,
      productPillar: "work", heldExpertSquadIDs: ["base"],
    })
    const foreign = await createMissionDraft({
      title: "Other review", request: "Other task", requestID: crypto.randomUUID(),
      productPillar: "work", resolveExpertSquadIDs: async () => ["base"],
    })
    const source = await user(current.id, "Verify the local change")
    const message = await draft(source)
    await tool(message, "read", { filePath: "report" }, foreign.missionID, {})
    const review = (id: string) => evaluateHabitDeliveryGuard({
      ...delivery(current, source, message), replyText: "Consider " + foreign.missionID,
      reviewStream: async () => JSON.stringify({ ...flag, references: [{ kind: "mission", id }] }),
    })
    expect(await review(foreign.missionID)).toEqual({ action: "pass" })
    expect(await review(current.missionID)).toMatchObject({ action: "intercept", review: { verdict: "intercepted" } })
  })
}, 30_000)

test("reviewer routes pass, advisory, global exhaustion and malformed or unavailable reviews", async () => {
  await withSession(async session => {
    const source = await user(session.id, "Check this change.")
    const input = delivery(session, source, await draft(source))
    const advisory = Config.Info.parse({ habit_guard: { mode: "advisory" } })
    let sent: unknown
    const result = await evaluateHabitDeliveryGuard({
      ...input, config: advisory,
      reviewStream: async request => {
        sent = JSON.parse(request.user)
        return flagged()
      },
    })
    expect(sent).toMatchObject({
      userRequest: "Check this change.", reply: input.replyText,
      habits: expect.arrayContaining([expect.objectContaining({ source: "workspace_memory" })]),
    })
    expect(result).toMatchObject({
      action: "attach", review: { verdict: "advisory", attempt: 1, maxAttempts: 2, providerID: model.providerID, modelID: model.id },
    })
    expect(await evaluateHabitDeliveryGuard({
      ...input, config: advisory,
      reviewStream: async () => "```json\n" + await flagged() + "\n```",
    })).toMatchObject({
      action: "attach", review: { verdict: "advisory", attempt: 1, maxAttempts: 2 },
    })
    expect(await evaluateHabitDeliveryGuard({ ...input, stopLimitReached: true, reviewStream: flagged }))
      .toMatchObject({ action: "attach", review: { verdict: "exhausted" } })
    expect(await evaluateHabitDeliveryGuard({ ...input, reviewStream: passed })).toEqual({ action: "pass" })
    for (const [reviewStream, reason] of [
      [async () => "not JSON", "SyntaxError"],
      [async () => JSON.stringify({ ...flag, extra: 1 }), "ZodError"],
      [async () => JSON.stringify({ ...flag, habitSources: ["project_memory"] }), "Error"],
      [async () => { throw new Error("Provider unavailable") }, "Error"],
      [async () => { throw new DOMException("Review timeout", "TimeoutError") }, "TimeoutError"],
    ] as const) {
      expect(await evaluateHabitDeliveryGuard({ ...input, reviewStream })).toEqual({
        action: "pass",
        unavailable: { reviewer: `${model.providerID}/${model.id}`, reason },
      })
    }
    expect(await evaluateHabitDeliveryGuard({ ...input, model: undefined, reviewStream: flagged })).toEqual({
      action: "pass",
      unavailable: { reviewer: "active-model", reason: "Error" },
    })
    const owner = new AbortController()
    const cancelled = await evaluateHabitDeliveryGuard({
      ...input, abort: owner.signal, reviewStream: async () => {
        owner.abort()
        return new Promise<string>(() => {})
      },
    })
    expect(cancelled).toEqual({ action: "pass" })
  })
}, 30_000)

async function block(message: Message.Assistant, count: number, review?: HabitGuardReview) {
  await Session.updateMessage({ ...message, time: { ...message.time, completed: Date.now() } })
  const source = await user(message.sessionID, review?.summary ?? "Regular Stop", {
    stop_hook: {
      hook: review ? "habit-delivery-guard" : "regular", block_count: count,
      habit_guard_block_count: review?.attempt, blocked_message_id: message.id, origin_user_message_id: message.parentID,
    },
    habit_guard: review,
  })
  return Message.User.parse(MessageStore.info({ sessionID: message.sessionID, messageID: source.id }))
}

function recoveries(sessionID: string) {
  return Database.use(db => db.all<{ kind: string; evidence: string }>(sql`
    SELECT kind, evidence FROM rsi_friction_event WHERE session_id=${sessionID}
      AND kind IN ('verifier_rejection_recovery','unresolved_quality') ORDER BY rowid`))
    .map(row => ({ kind: row.kind, ...JSON.parse(row.evidence) }))
}

test("reviewer receives captured file evidence separately from instructions and tool actions on delivery and repair", async () => {
  await withSession(async session => {
    const source: Message.User = {
      sessionID: session.id, role: "user", author: "user", id: Identifier.ascending("message"),
      agent: "chat", model: { providerID: model.providerID, modelID: model.id }, time: { created: Date.now() },
    }
    const owner = { sessionID: session.id, messageID: source.id, type: "text" as const }
    const context = { ...owner, kind: "context" as const, source: "system" as const }
    const metadata = { [LOCAL_FILE_CONTEXT_METADATA_KEY]: { version: 1, captureID: "load", kind: "file" } }
    await Session.persistMessage({
      info: source,
      parts: [
        { ...owner, id: Identifier.ascending("part"), text: "Count the boxes." },
        { ...context, id: Identifier.ascending("part"), text: "Runtime instructions." },
        { ...context, id: Identifier.ascending("part"), metadata, text: "manifest.txt" },
        { ...context, id: Identifier.ascending("part"), metadata, text: "1: 86 + 43 + 38. token=example" },
      ],
    })
    const first = await draft(source)
    let sent: unknown
    const result = await evaluateHabitDeliveryGuard({
      ...delivery(session, source, first),
      reviewStream: async request => {
        sent = JSON.parse(request.user)
        return flagged()
      },
    })
    const evidence = {
      userRequest: "Count the boxes.", summary: { totalTools: 0 },
      capturedFileContext: { text: "manifest.txt\n\n1: 86 + 43 + 38. token=<redacted>", coverage: { complete: true } },
    }
    expect(sent).toMatchObject(evidence)
    if (result.action !== "intercept") throw new Error("Expected a repair request")
    const continuation = await block(first, 1, result.review)
    const repair = await draft(continuation)
    expect(collectHabitGuardEvidence(delivery(session, continuation, repair))).toMatchObject({
      ...evidence, priorHabitBlocks: 1,
    })
  })
}, 30_000)

test("reviewer receives accepted background results as evidence across delivery and repair", async () => {
  await withSession(async session => {
    const request = await user(session.id, "Check the shipment.")
    const notice = async (receipt: Record<string, unknown>, text: string) => {
      const child = receipt.kind === "subagent"
      const info: Message.User = {
        ...request, id: Identifier.ascending("message"), time: { created: Date.now() },
        author: child ? "subagent" : "process",
        extra: {
          sessionInboxItemID: Identifier.ascending("session_inbox_item"),
          sessionInboxSourceKind: child ? "subagent" : "tool_context",
          backgroundWakeup: receipt,
        },
      }
      await Session.persistMessage({
        info, parts: [{ type: "text", id: Identifier.ascending("part"), sessionID: session.id, messageID: info.id, text }],
      })
      return info
    }
    const processResult = await notice({ kind: "process", processID: "bg_stock", exitCode: 0 }, "124 units. token=example")
    const commandResult = await notice({
      kind: "persistent_shell", processID: "shell:west", shellID: "west", commandID: "count", exitCode: 3, closed: false,
    }, "Six units missing.")
    const report = await notice({
      kind: "subagent", childSessionID: Identifier.ascending("session"), status: "completed",
    }, "Carrier confirmed.")
    const accepted = [request.id, processResult.id, commandResult.id, report.id]
    const first = await draft(report, accepted)
    const expected = {
      userRequest: "Check the shipment.",
      backgroundResults: {
        text: "124 units. token=<redacted>\n\nSix units missing.\n\nCarrier confirmed.", coverage: { complete: true },
      },
      summary: { totalTools: 0 },
    }
    let sent: unknown
    const result = await evaluateHabitDeliveryGuard({
      ...delivery(session, report, first),
      reviewStream: async request => {
        sent = JSON.parse(request.user)
        return flagged()
      },
    })
    expect(sent).toMatchObject({ ...expected, turnIdentity: { inputMessageIDs: accepted } })
    if (result.action !== "intercept") throw new Error("Expected a repair request")
    const continuation = await block(first, 1, result.review)
    const repair = await draft(continuation)
    expect(collectHabitGuardEvidence(delivery(session, continuation, repair))).toMatchObject({
      ...expected, priorHabitBlocks: 1,
    })
  })
}, 30_000)

test("reviewer receives the scheduled instruction on delivery and repair, separate from operator steering", async () => {
  await withSession(async session => {
    for (const reason of [
      { source: "scheduler.automation", scope: "project", jobID: "trip", jobName: "Trip", fireID: "first", recurrence: null },
      { source: "scheduler.event", eventType: "ready", jobID: "arrival", jobName: "Trip", fireID: "second", oneShot: true },
    ] as const) {
      const wake: Message.User = {
        sessionID: session.id, role: "user", author: "orchestrator", id: Identifier.ascending("message"),
        agent: "chat", model: { providerID: model.providerID, modelID: model.id },
        time: { created: Date.now() }, extra: reasonExtra(reason),
      }
      const text = `For ${reason.jobID}, add 8 guests to the file total. token=example`
      await Session.persistMessage({
        info: wake,
        parts: [{ type: "text", id: Identifier.ascending("part"), sessionID: session.id, messageID: wake.id, text }],
      })
      const first = await draft(wake)
      const scheduledInstructions = { text: `For ${reason.jobID}, add 8 guests to the file total. token=<redacted>`, coverage: { complete: true } }
      let sent: unknown
      const result = await evaluateHabitDeliveryGuard({
        ...delivery(session, wake, first),
        reviewStream: async request => {
          sent = JSON.parse(request.user)
          return flagged()
        },
      })
      expect(sent).toMatchObject({ scheduledInstructions, turnIdentity: { inputMessageIDs: [wake.id] } })
      if (result.action !== "intercept") throw new Error("Expected a repair request")
      const continuation = await block(first, 1, result.review)
      const steering = await user(session.id, "Use 9 extra guests instead.")
      const repair = await draft(steering, [wake.id, continuation.id, steering.id])
      expect(collectHabitGuardEvidence(delivery(session, steering, repair))).toMatchObject({
        scheduledInstructions, userRequest: "Use 9 extra guests instead.", priorHabitBlocks: 1,
      })
      await Session.updateMessage({ ...repair, finish: "stop", time: { ...repair.time, completed: Date.now() } })
    }
  })
}, 30_000)

test("interleaved Stop receipts survive reload, enforce per-turn repair limits and settle one recovery per habit", async () => {
  await withSession(async session => {
    const original = await user(session.id, "Fix the issue.")
    const first = await draft(original)
    const result = await evaluateHabitDeliveryGuard({ ...delivery(session, original, first), reviewStream: flagged })
    expect(result).toMatchObject({ action: "intercept", review: { verdict: "intercepted", attempt: 1 } })
    if (result.action !== "intercept") throw new Error("Expected a repair request")
    expect(result.promptText).toContain(flag.actionableFix)
    const hook = await block(first, 1, result.review)
    const ordinary = await block(await draft(hook), 2)
    expect(countHabitGuardBlocksInChain(session.id, ordinary)).toBe(1)
    const second = await draft(ordinary)
    const next = { ...delivery(session, ordinary, second), replyText: "Done" }
    expect(collectHabitGuardEvidence(next)).toMatchObject({
      userRequest: "Fix the issue.", priorHabitBlocks: 1,
      previousInterception: { violatedHabit: flag.violatedHabit, actionableFix: flag.actionableFix },
    })
    const retry = await evaluateHabitDeliveryGuard({ ...next, reviewStream: flagged })
    expect(retry).toMatchObject({ action: "intercept", review: { verdict: "intercepted", attempt: 2 } })
    if (retry.action !== "intercept") throw new Error("Expected a second repair request")
    const repeated = await block(second, 3, { ...retry.review, violatedHabit: " VERIFY   changes " })
    const finalHook = await block(await draft(repeated), 4)
    expect(countHabitGuardBlocksInChain(session.id, finalHook)).toBe(2)
    const final = await draft(finalHook)
    const review = delivery(session, finalHook, final)
    expect(await evaluateHabitDeliveryGuard({ ...review, reviewStream: flagged })).toMatchObject({
      action: "attach", review: { verdict: "exhausted", attempt: 2, maxAttempts: 2 },
    })
    expect(await evaluateHabitDeliveryGuard({ ...review, reviewStream: passed })).toEqual({ action: "pass" })
    await Session.updateMessage({ ...final, finish: "stop", time: { ...final.time, completed: Date.now() } })
    Database.immediateTransaction(db => settleOccurrence(db, {
      kind: "session", projectID: session.projectID, sessionID: session.id,
      userMessageID: finalHook.id, terminalAssistantMessageID: final.id,
    }))
    expect(recoveries(session.id)).toEqual([{
      kind: "verifier_rejection_recovery", habit: flag.violatedHabit, category: flag.category,
      messageID: hook.id, summary: flag.summary,
    }])
  })
}, 30_000)

test("real streaming completion commits visible repairs and the exhausted review on the delivered assistant", async () => {
  await resetMemoryDatabase()
  await using project = await memoryDirectory()
  const reviewerID = "delivery-review"
  const provider = startControlledStreamingProvider({
    autoRelease: true, memoryModelID: reviewerID, memoryReply: flagged,
    promptDeltas: [{ content: "```text\nAll checks passed.\n```" }],
  })
  try {
    const primary = { providerID: "local-guard", modelID: "session-prompt-owner-model" }
    const definition = controlledProviderDefinition(primary.modelID, provider.apiURL)
    const reviewer = controlledProviderDefinition(reviewerID, provider.apiURL)
    const root = path.join(project.path, ".opencorvus")
    await mkdir(root, { recursive: true })
    await writeFile(path.join(root, "MEMORY.md"), flag.violatedHabit)
    await writeFile(path.join(root, "opencorvus.jsonc"), JSON.stringify({
      model: primary.providerID + "/" + primary.modelID,
      enabled_providers: [primary.providerID], browser: { enabled: false }, computer: { enabled: false },
      provider: { [primary.providerID]: { ...definition, models: { ...definition.models, ...reviewer.models } } },
      habit_guard: { model: primary.providerID + "/" + reviewerID, max_interceptions: 1 },
    }))
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Guard integration" })
        // A successful chat delivery keeps its resident prompt in standby for later input.
        await using cleanup = defer(async () => {
          SessionPrompt.cancel(session.id, project.path, createExecutionCancellationOrigin({
            actor: "runtime", source: "process.shutdown", surface: "habit-guard-test",
            reason: "Release the test session after delivery", targetSessionID: session.id,
          }))
          await SessionPrompt.waitForFinish(session.id, project.path)
        })
        const reply = await SessionPrompt.prompt({
          sessionID: session.id, author: "user", agent: "chat", model: primary,
          extra: { surface: "panel" },
          parts: [{ type: "text", text: "Deliver the change." }],
        })
        const transcript = await Session.messages({ sessionID: session.id })
        const [request, draft, hook, delivered] = transcript
        expect(transcript.map(row => row.info.author)).toEqual(["user", "chat", "hook", "chat"])
        expect(hook.info).toMatchObject({ extra: {
          surface: "panel",
          stop_hook: { hook: "habit-delivery-guard", block_count: 1, habit_guard_block_count: 1,
            blocked_message_id: draft.info.id, origin_user_message_id: request.info.id },
          habit_guard: { verdict: "intercepted", attempt: 1, modelID: reviewerID },
        } })
        expect(hook.parts).toContainEqual(expect.objectContaining({ type: "text", text: expect.stringContaining(flag.evidence) }))
        expect(delivered.info).toMatchObject({
          id: reply.info.id, finish: "stop", acceptedInputMessageIDs: [request.info.id, hook.info.id],
          habitGuard: { verdict: "exhausted", attempt: 1, maxAttempts: 1, modelID: reviewerID, summary: flag.summary },
        })
        expect(provider.requests.filter(row => row.kind === "memory").map(row => row.body)).toMatchObject([
          { model: reviewerID, stream: true }, { model: reviewerID, stream: true },
        ])
        expect(recoveries(session.id)).toMatchObject([{ kind: "unresolved_quality", messageID: hook.info.id, habit: flag.violatedHabit }])
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

test("a fork reviews its own answers and the admitted objective even after replacement and steering", async () => {
  await withSession(async session => {
    const parent = await draft(await user(session.id, "Choose a carton size."))
    await tool(parent, "question", { questions: [{ question: "Bags per carton?" }] }, "Eight", { answers: [["8"]] })
    await Session.updateMessage({ ...parent, finish: "stop", time: { ...parent.time, completed: Date.now() } })
    const side = await Session.fork({ sessionID: session.id, throughMessageID: parent.id, purpose: "side-chat" })
    const local = await draft(await user(side.id, "Choose a warehouse."))
    await tool(local, "question", { questions: [{ question: "Warehouse?" }] }, "West", { answers: [["West"]] })
    await Session.updateMessage({ ...local, finish: "stop", time: { ...local.time, completed: Date.now() } })

    const owner = goalOwnerForAgent(side.id)
    const initial = createContinuousGoal(owner, { requestID: "pack", objective: "Pack seven per carton. token=example" }, "user")
    const paused = updateContinuousGoal(owner, {
      requestID: "pause", goalID: initial.id, expectedRevision: initial.revision, status: "paused", reason: "user_paused",
    }, "user")
    await user(side.id, "101 bags. Wait for my resume. token=example")
    const goal = updateContinuousGoal(owner, {
      requestID: "resume", goalID: initial.id, expectedRevision: paused.revision, status: "active",
      turnBudget: 1, reason: "budget_updated_and_resumed",
    }, "user")
    const request = requestGoalContinuation(owner, goal, "start")
    const { messageID, textPartID } = goalContinuationIdentity(request)
    const wake: Message.User = {
      id: messageID, sessionID: side.id, role: "user", author: "goal-controller",
      time: { created: Date.now() }, agent: "chat", model: { providerID: model.providerID, modelID: model.id },
      extra: { wake_reason: { source: "continuous_goal", goalID: goal.id, revision: goal.revision, requestID: request.id } },
    }
    await Session.persistMessage({
      info: wake,
      parts: [{ type: "text", id: textPartID, sessionID: side.id, messageID, text: "Continue the authorized objective." }],
    })
    const source = await user(side.id, "Show the remainder.")
    const message = await draft(source, [messageID, source.id])
    updateContinuousGoal(owner, {
      requestID: "done", goalID: goal.id, expectedRevision: goal.revision, status: "complete", reason: "14 × 7 + 3",
    }, "user")
    createContinuousGoal(owner, { requestID: "labels", objective: "Count labels." }, "user")
    const evidence = collectHabitGuardEvidence({ source, message, replyText: "14 × 7 + 3" })
    expect(evidence.userRequest).toBe("Show the remainder.")
    expect(evidence.continuousGoal).toMatchObject({
      goalID: goal.id, text: "Pack seven per carton. token=<redacted>", coverage: { complete: true },
      activation: { author: "user", status: "active", reason: "budget_updated_and_resumed" },
      priorUserInputs: {
        beforeDecision: { text: "101 bags. Wait for my resume. token=<redacted>", coverage: { complete: true } },
      },
    })
    expect(evidence.priorAnsweredQuestions).toEqual([{ messageID: local.id, questions: ["Warehouse?"], answer: "West" }])
  })
}, 30_000)

test("R6-01: evidence preserves prior answered question decisions across new Mission scheduler wake-ups", async () => {
  await withSession(async session => {
    const initial = await user(session.id, "Harbor QA: first ask report language via question tool.")
    const firstReply = await draft(initial)
    await tool(
      firstReply,
      "question",
      { questions: [{ question: "请选择报告语言（中文或英文）？", header: "报告语言" }] },
      'User has answered your questions: "请选择报告语言（中文或英文）？"="zh, 请保留英文船名。".',
      { answers: [["zh", "请保留英文船名。"]] },
    )
    await Session.updateMessage({ ...firstReply, finish: "stop", time: { ...firstReply.time, completed: Date.now() } })

    // Simulate a later Mission scheduler wake-up with a distinct parentID
    const wake = await user(session.id, "Child task completed; continue report delivery.")
    const wakeReply = await draft(wake, [wake.id])
    const evidence = collectHabitGuardEvidence({
      source: wake,
      message: wakeReply,
      replyText: "已按中文编写报告并保留英文船名。",
    })
    expect(evidence.priorAnsweredQuestions).toEqual([
      {
        messageID: firstReply.id,
        questions: ["请选择报告语言（中文或英文）？"],
        answer: 'User has answered your questions: "请选择报告语言（中文或英文）？"="zh, 请保留英文船名。".',
      },
    ])
  })
}, 30_000)
