import { skillExposure, microToolExposure } from "./skill-exposure"
import { Database, sql } from "@/storage/db"
import { Sandbox } from "@/sandbox"
import { EffectiveGenome } from "./effective-genome"
import { coordinate } from "./replay-coordination"
import { type ReplayReceipt, type FrozenPlan, type Run } from "./evaluation-plan"
import type { CapsuleRevision } from "./eval-bank"
import { RsiDomainError } from "./types"
import { verifyWorkspace } from "./verifiers/workspace"
import { verifyMicroTool } from "./verifiers/micro-tool"
import { verifyRubric } from "./verifiers/rubric"
import type { Message } from "@/session/message"
import { CapabilityRules } from "@/capability/rules"
import type { PrefixMeasurement } from "./invariant-verifier"

// A durable reply can be delivered while its physical loop is still on
// standby. Release every owner of the isolated project before removing it.
async function settleReplaySessions(runID: string) {
  const [{ terminateSessionPromptInScope }, { createExecutionCancellationOrigin }] = await Promise.all([
    import("@/engine/cancellation-scope"),
    import("@/session/prompt/cancellation"),
  ])
  const sessions = Database.use((db) =>
    db.all<{ id: string; directory: string }>(sql`
    SELECT s.id,s.directory FROM session s JOIN project p ON p.id=s.project_id
    WHERE p.replay_run_id=${runID}`),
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
  export function assertIsolation(root: string) {
    const report = Sandbox.describeEnforcement(Sandbox.replayPolicy(root))
    if (
      report.backend !== "bubblewrap" ||
      report.shellFilesystemEnforcement !== "kernel-workspace-write" ||
      report.networkEnforcement !== "kernel-isolated"
    )
      throw new RsiDomainError("sandbox_unavailable")
  }
  export async function run(
    plan: FrozenPlan,
    row: Run,
    capsule: CapsuleRevision,
    signal: AbortSignal,
    genome: EffectiveGenome.Compiled,
  ): Promise<ReplayReceipt> {
    signal.throwIfAborted()
    const [{ Instance }, { Session }, { SessionHarnessDriver }, { Snapshot }] = await Promise.all([
      import("@/project/instance"),
      import("@/session"),
      import("@/session/harness-driver"),
      import("@/snapshot"),
    ])
    assertIsolation(process.cwd())
    const { Project } = await import("@/project/project")
    const { runWithIndependentProjectIdentity } = await import("@/project/independent-project-owner")
    const source = Project.get(capsule.workspace.projectID)
    if (!source) throw new RsiDomainError("workspace_unreproducible")
    const workspace = await runWithIndependentProjectIdentity({
      directory: source.worktree,
      fn: () => Snapshot.materialize(capsule.workspace, row.id, signal),
    })
    const root = workspace.root
    const { runOutsideInstanceContext } = await import("@/project/instance")
    try {
      const init = capsule.execution ? (await import("@/project/bootstrap")).InstanceBootstrap : undefined
      return await Sandbox.withReplayIsolation(root, row.id, () =>
        EffectiveGenome.provide(genome, () =>
          Instance.provide({
            directory: root,
            replayRunID: row.id,
            init,
            signal,
            fn: async (): Promise<ReplayReceipt> => {
              try {
                const coordination = capsule.execution
                  ? await coordinate(capsule.execution, capsule.turns[0]!.text, plan, signal)
                  : undefined
                const replies = new Map<string, string>()
                let sessionID: string
                if (coordination) sessionID = coordination.sessionID
                else {
                  const session = Session.prepareRootNext({
                    directory: root,
                    kind: "assistant",
                    permission: CapabilityRules.fromConfig({
                      external_directory: "deny",
                      webfetch: "deny",
                      websearch: "deny",
                    }),
                  })
                  Database.immediateTransaction((db) => Session.persistPreparedNextInTransaction(db, session, signal))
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
                    if (turn.requiredReplyRef) {
                      const part = detail.reply.parts.findLast((p) => p.type === "text" && p.kind !== "control")
                      if (!part) throw new RsiDomainError("rubric_unbound_evidence")
                      replies.set(turn.requiredReplyRef, part.id)
                    }
                  }
                }
                const transcript = await Session.messages({ sessionID: sessionID })
                const tools = transcript.flatMap((m) => m.parts.filter((p): p is Message.ToolPart => p.type === "tool"))
                const final = await workspace.finish()
                const spec = capsule.verifier
                const verification =
                  spec.kind === "workspace"
                    ? await verifyWorkspace(root, spec)
                    : spec.kind === "micro_tool"
                      ? verifyMicroTool(spec, tools, final.diff.split("\n"), root)
                      : await verifyRubric(
                          spec,
                          plan,
                          sessionID,
                          transcript,
                          replies,
                          await workspace.artifactDiff(final.finalWorkspaceTreeOID),
                          signal,
                        )
                const prefixes = Database.use((db) =>
                  db
                    .all<{
                      payload: string
                    }>(
                      sql`SELECT payload FROM session_event WHERE session_id=${sessionID} AND kind='session_control' AND json_extract(payload,'$.control_kind')='rsi_prefix' ORDER BY seq`,
                    )
                    .map((r) => JSON.parse(r.payload) as PrefixMeasurement),
                )
                return {
                  microTools: microToolExposure(plan.basis, genome, tools),
                  skills: Database.use((db) => skillExposure(db, plan.basis, genome, sessionID, tools)),
                  coordination,
                  executionSessionID: sessionID,
                  transcriptRef: sessionID,
                  toolOutcomeRefs: tools.map((t) => t.id),
                  verificationRef: verification,
                  prefixes,
                  ...final,
                  result: verification.pass && (!coordination || coordination.accepted) ? "pass" : "fail",
                }
              } finally {
                await settleReplaySessions(row.id)
              }
            },
          }),
        ),
      )
    } finally {
      // Release the serving lease before closing admission. The controller,
      // task workers and publication callbacks can own other serving leases.
      const project = Database.use((db) =>
        db.get<{ id: string }>(sql`SELECT id FROM project WHERE replay_run_id=${row.id} AND worktree=${root}`),
      )
      if (project)
        await runOutsideInstanceContext(async () => {
          using admission = await Instance.closeProjectAdmission({ projectID: project.id, directories: [root] })
          await Instance.disposeProjectEntries(project.id)
        })
      await workspace.dispose()
    }
  }
}
