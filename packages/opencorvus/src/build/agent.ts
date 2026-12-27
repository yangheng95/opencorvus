/**
 * BuildAgent runs an internal projected worker through a streaming SessionPrompt
 * with the worker's resolved tools, skills, model, and prompt overlays.
 *
 * Invocation:
 *   1. The Orchestrator dispatches one projected worker through an exact,
 *      immutable dispatch-lineage edge and child Session.
 *   2. Worktree.create under `<primary>/.opencorvus/.r/`. Ownership
 *      marker is written via Ownership.Worktree.record so OS-level restart
 *      cleanup can reclaim it.
 *   3. SessionPrompt.prompt runs the projected worker in a child session.
 *      The final assistant message remains visible narrative; durable facts
 *      are discovered independently through the Task Artifact Catalog.
 *   4. Managed-worktree lifetime is owned by the Task dispatch lineage. A
 *      failed physical dispatch can preserve the same directory so a later
 *      Task worker can continue from real files, commits, or MERGING state.
 *
 * BuildAgent owns no task-wide execution container. Every invocation is
 * anchored to the child Session for audit. Git, merge, diff, and command facts
 * are observed by the Host and returned independently of the agent's prose.
 */
import {
  type ExecutionContributionRefs,
  collectExecutionDiffs,
  resolveExecutionContributionRefs,
  resolveRequiredGitHead,
  pinBuildObservationTree,
} from "./contribution-diff"
import { type Tool as AITool } from "ai"
import { Log } from "@/util/log"
import { agentCoordinationHandoffResult, runAgentSession, type AgentCoordinationHandoffResult } from "@/agent/runner"
import { requireTask } from "@/engine/store"
import { Message } from "@/session/message"
import { type BuildFileObservation as BuildFileObservationData } from "@/snapshot/types"
import { type BuildTarget } from "./types"
import { buildObservationRefName } from "@/engine/build-observation-ref"
import { renderUserRequestSection } from "@/intent/request-prompt"
import { artifactProvenanceFactHighWatermarkForSession, artifactProvenanceForSession } from "@/agent/artifact-read-facts"
import { renderBuildPromptOverlays } from "./prompt-context"
import { materializeBuildMergeBackTool } from "./merge-back-tool"
import { createStageToolMaterializerBinding } from "@/agent/stage-tool-materializer"
import {
  buildTerminalFactObservationID,
  publishBuildTerminalFact,
  type BuildTerminalFactPublicationInput,
  type BuildTerminalFactPublicationReceipt,
} from "./terminal-fact-publication"
import {
  beginBuildObservationCleanup,
  renewBuildObservationCleanupActivation,
  resolveBuildObservationGitDir,
  settleBuildObservationCleanup,
} from "@/engine/build-observation-cleanup"
import { prepareBuild, type RunInput as BuildRunInput } from "./agent-preparation"

export { prepareBuildEvidence } from "./agent-preparation"

const log = Log.create({ service: "build-agent" })

function currentProjectCommitPublication(input: { baselineHead?: string; terminalHead?: string }): {
  contributionCommitRef?: string
  publishedCommitRef?: string
} {
  const baselineHead = input.baselineHead?.trim()
  const terminalHead = input.terminalHead?.trim()
  if (!baselineHead || !terminalHead || baselineHead === terminalHead) return {}
  return {
    contributionCommitRef: terminalHead,
    publishedCommitRef: terminalHead,
  }
}

export namespace BuildAgent {
  /** Call-local non-semantic prompt framing. Durable evidence is discovered
   * and read by the Build consumer through the Artifact Catalog. */
  export interface PromptProjectionSource {
    /** Current operator guidance and catalog-discovery instructions only. */
    contextSections?: string[]
    /** Primary project worktree directory. Build prompts use it to point
     *  worktree executors at canonical task runtime evidence without copying
     *  `.opencorvus/.r` into the managed worktree. */
    projectDir?: string
  }

  export type RunInput = BuildRunInput

  export interface RunOutput {
    /** The child build session and its visible final assistant message. */
    sessionID: string
    finalMessageID: string
    /** Required durable publication receipt for this physical Build result. */
    terminalFactPublication: BuildTerminalFactPublicationReceipt
  }

  /**
   * Run the build agent against a target. Normal termination and coordination
   * handoff return the required physical-session publication receipt.
   * Business acceptance is intentionally left to the Orchestrator.
   */
  export async function run(input: RunInput): Promise<RunOutput | (RunOutput & AgentCoordinationHandoffResult)> {
    const task = requireTask(input.taskID)
    {
      const { ownsWorktree, worktreeDir, worktreeBranch, buildSessionID, baseRef, buildPromptText, buildUserPartsFn } =
        await prepareBuild(input, task)
      // Tracks the Host-observed primary HEAD returned by merge_back so it can
      // be attached to the single Build Host observation after the Turn.
      let mergedHead: string | undefined

      type BuildCollector = Record<string, never>
      const buildCollector: BuildCollector = {}
      const buildToolKit: {
        stageOwnedToolIDs: readonly string[]
        stageMaterializers?: Readonly<
          Record<string, import("@/agent/stage-tool-materializer").StageToolMaterializerBinding>
        >
        materializeExact: (toolID: string) => AITool | undefined
        getCollector: () => BuildCollector
      } =
        ownsWorktree && worktreeBranch && worktreeDir
          ? {
              stageOwnedToolIDs: ["merge_back"],
              stageMaterializers: {
                merge_back: createStageToolMaterializerBinding({
                  id: "build.merge-back",
                  input: { taskID: task.id, branch: worktreeBranch, worktreeDir },
                }),
              },
              materializeExact: (toolID) =>
                toolID === "merge_back"
                  ? materializeBuildMergeBackTool(
                      { taskID: task.id, branch: worktreeBranch, worktreeDir },
                      (primaryHead) => {
                        mergedHead = primaryHead
                      },
                    )
                  : undefined,
              getCollector: () => buildCollector,
            }
          : {
              stageOwnedToolIDs: [],
              materializeExact: () => undefined,
              getCollector: () => buildCollector,
            }

      const artifactReadHighWatermark = artifactProvenanceFactHighWatermarkForSession(buildSessionID)
      const observationID = buildTerminalFactObservationID({
        taskID: task.id,
        dispatchID: input.dispatchTurn?.current_dispatch_id ?? buildSessionID,
      })
      const observationGitDir = await resolveBuildObservationGitDir(worktreeDir!)
      const cleanupOwner = beginBuildObservationCleanup({ observationID, taskID: task.id, gitDir: observationGitDir })
      const cleanupActivation = cleanupOwner.activation
      if (!cleanupActivation) throw new Error(`Build observation cleanup ${observationID} has no physical activation`)
      const observationOwner = new AbortController()
      const observationSignal = input.signal
        ? AbortSignal.any([input.signal, observationOwner.signal])
        : observationOwner.signal
      const cleanupRenewal: ReturnType<typeof setInterval> = setInterval(() => {
        try {
          renewBuildObservationCleanupActivation(observationID, cleanupActivation)
        } catch (error) {
          observationOwner.abort(error)
          log.warn("build observation cleanup lease renewal ended", {
            observationID,
            error: error instanceof Error ? error.message : String(error),
          })
          clearInterval(cleanupRenewal)
        }
      }, 40_000)
      cleanupRenewal.unref()
      using _cleanupActivation = {
        [Symbol.dispose]() {
          clearInterval(cleanupRenewal)
        },
      }
      let out:
        | {
            session: { id: string }
            finalMessage: Message.WithParts
          }
        | undefined
      let diffs: BuildFileObservationData[] | undefined
      let contributionRefs: ExecutionContributionRefs | undefined
      let observationDiffBaseRef: string | undefined
      let observationDiffHeadRef: string | undefined
      const observationErrors: string[] = []
      let callerOwnedBaselineSnapshot: string | undefined
      let callerOwnedBaselineHead: string | undefined
      if (!ownsWorktree) {
        try {
          callerOwnedBaselineSnapshot = await pinBuildObservationTree({
            worktreeDir: worktreeDir!,
            refName: buildObservationRefName(observationID, "base"),
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          observationErrors.push(`caller-owned baseline snapshot observation failed: ${message}`)
          log.warn("build agent: caller-owned baseline snapshot observation failed", {
            taskID: task.id,
            error: message,
          })
        }
        try {
          callerOwnedBaselineHead = (await resolveRequiredGitHead(worktreeDir!)).slice(0, 12)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          observationErrors.push(`caller-owned baseline HEAD observation failed: ${message}`)
          log.warn("build agent: caller-owned baseline HEAD observation failed", {
            taskID: task.id,
            error: message,
          })
        }
      }
      let callerOwnedTerminalSnapshot: string | undefined
      let runError: unknown
      observationOwner.signal.throwIfAborted()
      const reportRuntimeReady = createBuildRuntimeReadyObserver(input.onRuntimeReady)
      const runOpenCorvusBuildSession = async () =>
        await runAgentSession({
          agentID: input.agentID,
          packageRevision: input.packageRevision,
          sessionSubject: task.title,
          sessionDirectory: worktreeDir!,
          existingSessionID: input.existingSessionID,
          continuationPrompt: input.continuationPrompt,
          dispatchTurn: input.dispatchTurn,
          teamCharter: input.teamCharter,
          maxSteps: input.maxSteps,
          newSessionID: input.existingSessionID ? undefined : buildSessionID,
          parentSessionID: input.parentSessionID,
          taskID: task.id,
          workScope: input.workScope,
          model: input.model,
          signal: observationSignal,
          byteMaterializationProjectID: task.project_id,
          toolKit: buildToolKit,
          buildUserPrompt: buildPromptText,
          buildUserParts: buildUserPartsFn,
          runtimeContract: {
            includeMcpTools: input.includeMcpTools,
          },
          toolSwitches: input.toolSwitches,
          onSessionCreated: input.existingSessionID
            ? undefined
            : async (session) => {
                await input.onSessionCreated?.(session.id, {
                  worktreeDir,
                  worktreeBranch,
                  worktreeBaseRef: baseRef,
                })
              },
          onDispatchAuthorityCommit: input.onDispatchAuthorityCommit
            ? (session, descriptor) => input.onDispatchAuthorityCommit!(session.id, descriptor)
            : undefined,
          onRuntimeReady: async (session) => {
            await reportRuntimeReady(session.id)
          },
        })
      try {
        out = await runOpenCorvusBuildSession()
      } catch (error) {
        runError = error
      } finally {
        // Managed worktrees always preserve until the orchestrator cleans
        // them up (rule 22 — orchestrator owns cleanup; build agent does
        // not unilaterally delete). The earlier preserveWorktreeForRetry
        // boolean gated by mergedHead/mergeBackBlockedReport was a
        // host-side state machine; deleted in favour of "always preserve
        // when the worktree is Task-managed".
        if (ownsWorktree && worktreeDir) {
          log.info("build agent: preserving worktree — orchestrator owns cleanup", {
            taskID: task.id,
            worktreeDir,
            worktreeBranch,
            mergedHead: mergedHead ? mergedHead.slice(0, 12) : null,
          })
        }
      }

      observationOwner.signal.throwIfAborted()
      if (runError) {
        clearInterval(cleanupRenewal)
        if (observationErrors.length > 0) {
          const failurePublication = publishBuildTerminalFact(
            {
              observation: {
                id: observationID,
                taskID: task.id,
                sessionID: buildSessionID,
                executionMode: ownsWorktree ? "managed_worktree" : "current_project",
                primaryBaseCommitRef: callerOwnedBaselineHead,
                observedArtifactLocators: [],
                sourceArtifactLocators: [],
                cleanupActivation,
              },
              observationErrors,
            },
            { write: input.terminalFactWriter },
          )
          if (failurePublication.kind === "publication_failed") {
            log.error("build agent: required terminal fact publication failed", {
              taskID: task.id,
              sessionID: buildSessionID,
              observationID,
              operation: failurePublication.operation,
              error: failurePublication.message,
            })
          }
        }
        const cleanup = input.terminalFactCleanup ?? settleBuildObservationCleanup
        await cleanup({ observationID, activation: cleanupActivation })
        throw runError
      }
      if (worktreeDir) {
        try {
          callerOwnedTerminalSnapshot = await pinBuildObservationTree({
            worktreeDir,
            refName: buildObservationRefName(observationID, "head"),
          })
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          observationErrors.push(`terminal Build observation failed: ${message}`)
          log.warn("build agent: terminal Build observation failed", {
            taskID: task.id,
            error: message,
          })
        }
      }

      if (ownsWorktree && worktreeDir && baseRef && callerOwnedTerminalSnapshot) {
        try {
          contributionRefs = await resolveExecutionContributionRefs(worktreeDir, baseRef)
          diffs = await collectExecutionDiffs(worktreeDir, contributionRefs.diffBaseRef, callerOwnedTerminalSnapshot)
          observationDiffBaseRef = contributionRefs.diffBaseRef
          observationDiffHeadRef = callerOwnedTerminalSnapshot
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          observationErrors.push(`contribution diff observation failed: ${message}`)
          log.warn("build agent: contribution diagnostics failed", {
            taskID: task.id,
            error: message,
          })
        }
      } else if (callerOwnedBaselineSnapshot && callerOwnedTerminalSnapshot) {
        try {
          diffs = await collectExecutionDiffs(worktreeDir!, callerOwnedBaselineSnapshot, callerOwnedTerminalSnapshot)
          observationDiffBaseRef = callerOwnedBaselineSnapshot
          observationDiffHeadRef = callerOwnedTerminalSnapshot
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          observationErrors.push(`caller-owned snapshot diff observation failed: ${message}`)
          log.warn("build agent: caller-owned snapshot diagnostics failed", {
            taskID: task.id,
            error: message,
          })
        }
      }

      let worktreeHead: string | undefined
      if (worktreeDir) {
        try {
          worktreeHead = (await resolveRequiredGitHead(worktreeDir)).slice(0, 12)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          observationErrors.push(`worktree HEAD observation failed: ${message}`)
          log.warn("build agent: HEAD diagnostic failed", {
            taskID: task.id,
            error: message,
          })
        }
      }
      const callerOwnedPublication = !ownsWorktree
        ? currentProjectCommitPublication({
            baselineHead: callerOwnedBaselineHead,
            terminalHead: worktreeHead,
          })
        : {}

      const sessionID = out?.session.id ?? buildSessionID
      const finalMessageID = out?.finalMessage.info.id
      const coordinationHandoff = out ? agentCoordinationHandoffResult(out) : undefined
      let provenance = { observedArtifactLocators: [], sourceArtifactLocators: [], selections: [] } as ReturnType<
        typeof artifactProvenanceForSession
      >
      try {
        provenance = (input.terminalFactProvenance ?? artifactProvenanceForSession)(
          sessionID,
          artifactReadHighWatermark ? { after: artifactReadHighWatermark } : undefined,
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        observationErrors.push(`artifact provenance materialization failed: ${message}`)
        log.warn("build agent: artifact provenance materialization failed", {
          taskID: task.id,
          sessionID,
          error: message,
        })
      }
      const terminalFactInput: BuildTerminalFactPublicationInput = {
        observation: {
          id: observationID,
          taskID: task.id,
          sessionID,
          finalMessageID,
          contributionCommitRef: ownsWorktree ? worktreeHead : callerOwnedPublication.contributionCommitRef,
          publishedCommitRef: ownsWorktree ? mergedHead?.slice(0, 12) : callerOwnedPublication.publishedCommitRef,
          executionMode: ownsWorktree ? "managed_worktree" : "current_project",
          primaryBaseCommitRef: callerOwnedBaselineHead,
          primaryTerminalCommitRef: !ownsWorktree ? worktreeHead : mergedHead?.slice(0, 12),
          diffBaseRef: observationDiffBaseRef,
          diffHeadRef: observationDiffHeadRef,
          diffs,
          observedArtifactLocators: provenance.observedArtifactLocators,
          sourceArtifactLocators: provenance.sourceArtifactLocators,
          // The retained receipt this publication writes is terminal for the
          // cleanup, so it ends this build's own activation with it.
          cleanupActivation,
        },
        observationErrors,
      }
      observationOwner.signal.throwIfAborted()
      clearInterval(cleanupRenewal)
      const terminalFactPublication = publishBuildTerminalFact(terminalFactInput, {
        write: input.terminalFactWriter,
      })
      if (terminalFactPublication.kind !== "terminal_success") {
        const cleanup = input.terminalFactCleanup ?? settleBuildObservationCleanup
        // The durable pending owner is the recovery authority. Do not return
        // a final adapter outcome while its private refs remain unsettled.
        await cleanup({ observationID, activation: cleanupActivation })
      }
      if (terminalFactPublication.kind === "publication_failed") {
        log.error("build agent: required terminal fact publication failed", {
          taskID: task.id,
          sessionID,
          observationID,
          operation: terminalFactPublication.operation,
          error: terminalFactPublication.message,
        })
      }

      if (!out) throw new Error("Build Session ended without a physical Turn result")
      log.info("build agent finished", {
        taskID: task.id,
        sessionID,
        worktreeBranch,
        merged: Boolean(mergedHead),
      })
      return {
        ...coordinationHandoff,
        sessionID,
        finalMessageID: out.finalMessage.info.id,
        terminalFactPublication,
      }
    }
  }
}

function createBuildRuntimeReadyObserver(
  observer?: (sessionID: string) => void | Promise<void>,
): (sessionID: string) => Promise<void> {
  let runtimeReadySessionID: string | undefined
  return async (sessionID) => {
    if (runtimeReadySessionID) {
      if (runtimeReadySessionID !== sessionID) {
        throw new Error(
          `BuildAgent.run reported runtime-ready for multiple sessions: ${runtimeReadySessionID}, ${sessionID}`,
        )
      }
      return
    }
    runtimeReadySessionID = sessionID
    await observer?.(sessionID)
  }
}

export { collectBuildContributionDiffs, pinBuildObservationTree } from "./contribution-diff"

// ---------------------------------------------------------------------------
// Prompt / label helpers
// ---------------------------------------------------------------------------

function renderBuildFinalMessageContract(): string {
  return [
    "## Final Assistant Message",
    "",
    "End with a normal visible assistant message that explains implementation semantics, limitations, contradictions, and blockers.",
    "Do not copy changed files, commit refs, command results, tool calls, or consumed-evidence ledgers into a parallel structured payload; the Host records those observations.",
    "",
    "The Orchestrator reads this message together with domain artifacts, Session/tool trace, and Host observations.",
  ].join("\n")
}

export function buildUserPrompt(
  target: BuildTarget,
  context?: BuildAgent.PromptProjectionSource,
): string {
  const contextLines: string[] = []
  const overlays = renderBuildPromptOverlays(context)
  if (overlays.sections.length > 0) {
    contextLines.push("## Task-Specific Build Overlays")
    contextLines.push("")
    contextLines.push(overlays.sections.join("\n\n"))
    contextLines.push("")
  }
  return [
    "# Delegation",
    "",
    "Implement this request, verify it, and finish with a visible assistant message.",
    "Use task-specific build overlays and supplied artifacts when present; do not import scenario policy that this request did not supply.",
    "If the request is a port, migration, rewrite, clone, parity restoration, or component translation, complete investigation of the named source surface and existing target conventions is required implementation work before writing.",
    "This direct request path is for implementation, rework, and concrete deliverables. If it does not match the requested work, explain the mismatch in the final message.",
    "",
    ...contextLines,
    renderUserRequestSection({ heading: "# Request", request: target.text }),
    "",
    renderBuildFinalMessageContract(),
  ].join("\n")
}
