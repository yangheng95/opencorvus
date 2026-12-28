import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { projectExecution, sessionExecution } from "@/application/execution"
import { skillExposure, microToolExposure } from "./skill-exposure"
import { Database, sql } from "@/storage/db"
import { Sandbox } from "@/sandbox"
import { ProjectReplayContext } from "@/project/instance-context"
import { EffectiveGenome } from "./effective-genome"
import { coordinate, taskReplayInterruption } from "./replay-coordination"
import { EvaluationPlan, type ReplayReceipt, type FrozenPlan, type Run } from "./evaluation-plan"
import type { CapsuleRevision } from "./eval-bank"
import { RsiDomainError } from "./types"
import { verifyWorkspace } from "./verifiers/workspace"
import { executeVerifier } from "./verifiers/execute"
import type { Message } from "@/session/message"
import { CapabilityRules } from "@/capability/rules"
import { QUESTION_UNAVAILABLE } from "@/question/types"

// A durable reply can be delivered while its physical loop is still on
// standby. Release every owner of the isolated project before removing it.
async function settleReplaySessions(runID: string) {
  const [{ terminateSessionPromptInScope }, { createExecutionCancellationOrigin }] = await Promise.all([
    import("@/engine/cancellation-scope"),
    import("@/session/prompt/cancellation"),
  ])
  const sessions = Database.use((db) =>
    db.all<{ id: string; directory: string }>(sql`
    SELECT id,directory FROM session WHERE id IN (${EvaluationPlan.sessionIDs(runID)})`),
  )
  const settled = await Promise.allSettled(
    sessions.map((session) =>
      terminateSessionPromptInScope({
        session,
        origin: createExecutionCancellationOrigin({
          actor: "runtime",
          source: "runtime.prompt_owner",
          surface: "runtime",
          requestID: runID,
          targetSessionID: session.id,
          reason: "Replay workspace closing",
        }),
      }),
    ),
  )
  const failures = settled.flatMap((item) => (item.status === "rejected" ? [item.reason] : []))
  if (failures.length) throw new AggregateError(failures, "Replay sessions failed to settle")
}

export namespace ReplayHarness {
  export async function closeProject(root: string, runID: string) {
    const project = Database.use((db) =>
      db.get<{ id: string }>(sql`SELECT id FROM project WHERE replay_run_id=${runID} AND worktree=${root}`),
    )
    if (!project) return
    const { Instance, runOutsideInstanceContext } = await import("@/project/instance")
    // The serving lease has ended. Disposal re-enters the instance and must
    // still carry the owner of this exact isolated workspace.
    await runOutsideInstanceContext(() =>
      ProjectReplayContext.provide(root, runID, async () => {
        using admission = await Instance.closeProjectAdmission({ projectID: project.id, directories: [root] })
        await Instance.disposeProjectEntries(project.id)
      }),
    )
  }

  // The task or mission can delegate the question to another session. Bind
  // the evidence to the whole isolated run, including those children.
  export function unavailableInput(db: Database.TxOrDb, runID: string) {
    return db.get<{ sessionID: string; requestID: string; outcomeID: string } | undefined>(sql`
      SELECT m.session_id sessionID, q.id requestID, o.id outcomeID
      FROM message m
      JOIN tool_part_request q ON q.message_id=m.id JOIN tool_part_outcome o ON o.request_part_id=q.id
      WHERE m.session_id IN (${EvaluationPlan.sessionIDs(runID)}) AND json_extract(o.data,'$.outcome')='failed'
        AND json_extract(o.data,'$.failure.name')=${QUESTION_UNAVAILABLE}
      ORDER BY o.time_created,o.id LIMIT 1`)
  }

  export interface IsolationCapability {
    available: boolean
    backend: string
    shellFilesystemEnforcement: string
    networkEnforcement: string
    reason?: "sandbox_unavailable"
  }

  export interface ReplayExecutor {
    describeIsolation(root: string): IsolationCapability
    run(
      plan: FrozenPlan,
      row: Run,
      capsule: CapsuleRevision,
      signal: AbortSignal,
      genome: EffectiveGenome.Compiled,
    ): Promise<ReplayReceipt>
  }

  export function describeIsolation(root: string): IsolationCapability {
    const report = Sandbox.describeEnforcement(Sandbox.replayPolicy(root))
    const available =
      report.backend === "bubblewrap" &&
      report.shellFilesystemEnforcement === "kernel-workspace-write" &&
      report.networkEnforcement === "kernel-isolated"
    return {
      available,
      backend: report.backend,
      shellFilesystemEnforcement: report.shellFilesystemEnforcement,
      networkEnforcement: report.networkEnforcement,
      ...(available ? {} : { reason: "sandbox_unavailable" as const }),
    }
  }

  export function assertIsolation(root: string) {
    const capability = activeExecutor.describeIsolation(root)
    if (!capability.available) throw new RsiDomainError("sandbox_unavailable")
  }

  let activeExecutor: ReplayExecutor

  export function registerExecutor(executor: ReplayExecutor | undefined) {
    activeExecutor = executor ?? defaultExecutor
  }

  export function executor(): ReplayExecutor {
    return activeExecutor
  }

  export async function run(
    plan: FrozenPlan,
    row: Run,
    capsule: CapsuleRevision,
    signal: AbortSignal,
    genome: EffectiveGenome.Compiled,
  ): Promise<ReplayReceipt> {
    const owner = currentRuntimeProcessOccurrence()
    const claimed = Database.immediateTransaction((db) =>
      db.get(sql`UPDATE rsi_capsule_run
      SET evidence_ref=json_object('workspaceOwner',json(${JSON.stringify(owner)}))
      WHERE id=${row.id} AND plan_id=${plan.id} AND state='running' AND evidence_ref IS NULL RETURNING id`),
    )
    if (!claimed) throw new RsiDomainError("evaluation_incomplete")
    const receipt = await activeExecutor.run(plan, row, capsule, signal, genome)
    // A completed executor has joined its physical workers. This update is
    // also valid after a concurrent cancellation committed the run outcome.
    Database.immediateTransaction((db) =>
      db.run(sql`UPDATE rsi_capsule_run
      SET evidence_ref=json_set(evidence_ref,'$.workspaceReleased',1)
      WHERE id=${row.id} AND json_extract(evidence_ref,'$.workspaceOwner.occurrenceID')=${owner.occurrenceID}`),
    )
    return receipt
  }

  async function runLocal(
    plan: FrozenPlan,
    row: Run,
    capsule: CapsuleRevision,
    signal: AbortSignal,
    genome: EffectiveGenome.Compiled,
  ): Promise<ReplayReceipt> {
    signal.throwIfAborted()
    const [{ Instance }, { Session }, SessionHarnessDriver, { Snapshot }] = await Promise.all([
      import("@/project/instance"),
      import("@/session"),
      sessionExecution.get().harness(),
      import("@/snapshot"),
    ])
    assertIsolation(process.cwd())
    const { Project } = await import("@/project/project")
    const { runWithIndependentProjectIdentity } = await import("@/project/independent-project-identity")
    const source = Project.get(capsule.workspace.projectID)
    if (!source) throw new RsiDomainError("workspace_unreproducible")
    const workspace = await runWithIndependentProjectIdentity({
      directory: source.worktree,
      fn: () => Snapshot.materialize(capsule.workspace, row.id, signal),
    })
    const root = workspace.root
    let sessionsSettled = true
    try {
      const init = capsule.execution ? await projectExecution.get().initialize() : undefined
      return await Sandbox.withReplayIsolation(root, row.id, () =>
        EffectiveGenome.provide(genome, () =>
          Instance.provide({
            directory: root,
            replayRunID: row.id,
            init,
            signal,
            fn: async (): Promise<ReplayReceipt> => {
              sessionsSettled = false
              try {
                const coordination = capsule.execution
                  ? await coordinate(capsule.execution, capsule.turns[0]!.text, plan, signal)
                  : undefined
                const replies = new Map<string, string>()
                const spec = capsule.verifier
                const missingAnswer = () =>
                  spec.kind === "workspace" ? Database.use((db) => unavailableInput(db, row.id)) : undefined
                let question: ReturnType<typeof unavailableInput>
                let firstDelivery: (Awaited<ReturnType<typeof verifyWorkspace>> & { messageID: string }) | undefined
                let sessionID: string
                if (coordination) {
                  sessionID = coordination.sessionID
                  question = missingAnswer()
                } else {
                  const session = Session.prepareRootNext({
                    directory: root,
                    kind: "assistant",
                    permission: CapabilityRules.fromConfig({
                      external_directory: "deny",
                      webfetch: "deny",
                      websearch: "deny",
                    }),
                  })
                  Database.immediateTransaction((db) =>
                    Session.persistPreparedNextInTransaction(db, session, signal, undefined, { origin: "replay" }),
                  )
                  sessionID = session.id
                  const driver = SessionHarnessDriver.open(session.id)
                  for (const turn of capsule.turns) {
                    signal.throwIfAborted()
                    const submitted = await driver.submit(
                      {
                        type: "user_turn",
                        agent: capsule.agentID,
                        model: { providerID: plan.modelProviderID, modelID: plan.modelID },
                        text: turn.text,
                        wait: true,
                      },
                      { signal },
                    )
                    const detail = submitted.detail as { reply?: Message.WithParts }
                    if (detail?.reply?.info.role !== "assistant" || detail.reply.info.error)
                      throw new RsiDomainError("provider_unavailable")
                    // A later recorded correction answers a different delivery.
                    // Never feed it to a replay waiting for clarification.
                    question = missingAnswer()
                    if (question) break
                    // Later feedback can overwrite the first answer. Measure it before
                    // submitting that feedback, without changing the final verdict.
                    if (spec.kind === "workspace" && capsule.turns.length > 1 && !firstDelivery) {
                      firstDelivery = { messageID: detail.reply.info.id, ...(await verifyWorkspace(root, spec)) }
                    }
                    if (turn.requiredReplyRef) {
                      const part = detail.reply.parts.findLast((p) => p.type === "text" && p.kind !== "control")
                      if (!part) throw new RsiDomainError("rubric_unbound_evidence")
                      replies.set(turn.requiredReplyRef, part.id)
                    }
                  }
                }
                const sessionIDs = Database.use(db => db.all<{ id: string }>(sql`${EvaluationPlan.sessionIDs(row.id)} ORDER BY id`).map(s => s.id))
                if (!sessionIDs.includes(sessionID)) throw new RsiDomainError("evaluation_incomplete")
                const transcript = await Session.messages({ sessionID })
                const tools: Message.ToolPart[] = []
                for (const id of sessionIDs) {
                  const messages = id === sessionID ? transcript : await Session.messages({ sessionID: id })
                  for (const message of messages) for (const part of message.parts) if (part.type === "tool") tools.push(part)
                }
                const final = await workspace.finish()
                const evidence = {
                  executionSessionID: sessionID,
                  transcriptRef: sessionID,
                  toolOutcomeRefs: tools.map((t) => t.id),
                  microTools: microToolExposure(plan.basis, genome, tools),
                  skills: Database.use((db) => skillExposure(db, plan.basis, genome, sessionIDs, tools)),
                  coordination,
                  ...final,
                }
                if (coordination?.taskSettlement && !coordination.accepted) {
                  return { ...evidence, ...taskReplayInterruption(coordination.taskSettlement.disposition) }
                }
                if (question)
                  return {
                    ...evidence,
                    result: "infra",
                    reason: EvaluationPlan.inputUnavailable,
                    verificationRef: { checker: "interaction", ...question },
                  }
                const verification = await executeVerifier(spec, {
                  root,
                  plan,
                  sessionID,
                  transcript,
                  tools,
                  replies,
                  diffLines: final.diff.split("\n"),
                  artifactDiff: () => workspace.artifactDiff(final.finalWorkspaceTreeOID),
                  signal,
                })
                return {
                  ...evidence,
                  verificationRef: firstDelivery ? { ...verification, firstDelivery } : verification,
                  result: verification.pass && (!coordination || coordination.accepted) ? "pass" : "fail",
                }
              } finally {
                await settleReplaySessions(row.id)
                sessionsSettled = true
              }
            },
          }),
        ),
      )
    } finally {
      // Release the serving lease before closing admission. The controller,
      // task workers and publication callbacks can own other serving leases.
      await closeProject(root, row.id)
      if (sessionsSettled) await workspace.dispose()
    }
  }

  const defaultExecutor: ReplayExecutor = {
    describeIsolation,
    run: runLocal,
  }
  activeExecutor = defaultExecutor
}
