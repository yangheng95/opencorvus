import { Database, sql } from "@/storage/db"
import { Sandbox } from "@/sandbox"
import { EffectiveGenome } from "./effective-genome"
import { persistGenomePin } from "./session-pin"
import { KernelLimits, type ReplayReceipt, type FrozenPlan, type Run } from "./evaluation-plan"
import type { CapsuleRevision } from "./eval-bank"
import { RsiDomainError } from "./types"
import { verifyWorkspace } from "./verifiers/workspace"
import { verifyMicroTool } from "./verifiers/micro-tool"
import { verifyRubric } from "./verifiers/rubric"
import type { Message } from "@/session/message"
import { CapabilityRules } from "@/capability/rules"
import type { PrefixMeasurement } from "./invariant-verifier"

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
    try {
      return await Sandbox.withReplayIsolation(root, () =>
        EffectiveGenome.provide(genome, () =>
          Instance.provide({
            directory: root,
            fn: async (): Promise<ReplayReceipt> => {
              try {
                const session = Session.prepareRootNext({
                  directory: root,
                  kind: "assistant",
                  metadata: {
                    rsiRunID: row.id,
                    rsiPlanID: plan.id,
                    maxSteps: capsule.long ? KernelLimits.longSteps : KernelLimits.steps,
                  },
                  permission: CapabilityRules.fromConfig({
                    external_directory: "deny",
                    webfetch: "deny",
                    websearch: "deny",
                  }),
                })
                Database.immediateTransaction((db) => {
                  Session.persistPreparedNextInTransaction(db, session, signal)
                  persistGenomePin(db, session.id, genome.identity)
                  if (
                    !db.get(
                      sql`UPDATE rsi_capsule_run SET session_id=${session.id} WHERE id=${row.id} AND plan_id=${plan.id} AND state='running' AND session_id IS NULL RETURNING id`,
                    )
                  )
                    throw new RsiDomainError("evaluation_incomplete")
                })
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
                }
                const transcript = await Session.messages({ sessionID: session.id })
                const tools = transcript.flatMap((m) => m.parts.filter((p): p is Message.ToolPart => p.type === "tool"))
                const final = await workspace.finish()
                const spec = capsule.verifier
                const verification =
                  spec.kind === "workspace"
                    ? await verifyWorkspace(root, spec)
                    : spec.kind === "micro_tool"
                      ? verifyMicroTool(spec, tools, final.diff.split("\n"))
                      : await verifyRubric(spec, plan, session.id, transcript, signal)
                const prefixes = Database.use((db) =>
                  db
                    .all<{
                      payload: string
                    }>(
                      sql`SELECT payload FROM session_event WHERE session_id=${session.id} AND kind='session_control' AND json_extract(payload,'$.control_kind')='rsi_prefix' ORDER BY seq`,
                    )
                    .map((r) => JSON.parse(r.payload) as PrefixMeasurement),
                )
                return {
                  executionSessionID: session.id,
                  transcriptRef: session.id,
                  toolOutcomeRefs: tools.map((t) => t.id),
                  verificationRef: verification,
                  prefixes,
                  ...final,
                  result: verification.pass ? "pass" : "fail",
                }
              } finally {
                await Instance.dispose()
              }
            },
          }),
        ),
      )
    } finally {
      await workspace.dispose()
    }
  }
}
