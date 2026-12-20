/**
 * Fact-Check Agent — verifies factual claims registered by upstream
 * worker domain artifacts and visible assistant messages.
 *
 * Per fact-check agent contract §4 / §5:
 *   - Read-only retrieval surface (web / code / memory; NO edit / bash /
 *     memory_write / git).
 *   - Domain-completion tool `record_fact_check_review`; it does not end the streamed Turn.
 *   - fact-check-core.txt does NOT receive the registration fragment
 *     (anti-recursion).
 *   - The active expert-squad scheduler may dispatch the `fact_check`
 *     adapter when its declared evidence obligations require it.
 */

import { Log } from "@/util/log"
import { agentCoordinationHandoffResult, runAgentSession, type AgentCoordinationHandoffResult } from "@/agent/runner"
import { renderPromptSections } from "@/agent/prompt-projection"
import type { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { createFactCheckOutputTools, type FactCheckCollector } from "./tools"
import type { FactCheckReview } from "./schema"
import { factCheckDiscoveryInstruction } from "./discovery-instruction"
import { sliceUtf16 } from "@/util/utf8"
import { requireTask } from "@/engine/store"
import { renderUserRequestSection } from "@/intent/request-prompt"

const log = Log.create({ service: "fact-check-agent" })

// Prompt excerpts and evidence offsets both use UTF-16 code units.
const TARGET_MESSAGE_TEXT_CAP = 8000

function buildFactCheckUserPrompt(
  input: FactCheckAgent.RunInput,
  targetMessageText: string,
): string {
  const sections: string[] = []
  sections.push("# Delegation")
  sections.push(
    `Projected agent "${input.agentID}" is asked through the fact_check adapter to verify factual claims in exact assistant ` +
      `message \`${input.targetMessageID}\` from worker session \`${input.targetSessionID}\` (agent: \`${input.targetAgent}\`).`,
  )
  const task = requireTask(input.taskID)
  sections.push(renderUserRequestSection({ heading: "# Original request", request: task.request }))
  sections.push(`# Why this was dispatched\n\n${input.reason}`)
  sections.push(
    `# Target message snapshot\n\n` +
      `- session: \`${input.targetSessionID}\`\n` +
      `- message_id: \`${input.targetMessageID}\`\n` +
      `- content_hash: \`${input.targetMessageContentHash}\`\n` +
      "\n" +
      "The target is an exact persisted assistant-message snapshot, not a claim about Session liveness. " +
      "Use the message id and content hash below to detect any reference mismatch.",
  )
  if (targetMessageText) {
    const excerpt = sliceUtf16(targetMessageText, 0, TARGET_MESSAGE_TEXT_CAP)
    const remaining = targetMessageText.length - excerpt.length
    const notice = remaining ? `\n\n…(truncated; ${remaining} UTF-16 code units remaining)` : ""
    sections.push(`# Target message content\n\n\`\`\`\n${excerpt}${notice}\n\`\`\``)
  } else {
    sections.push(
      "# Target message content\n\n_(The target assistant message had no text parts. Inspect the exact selected domain-artifact facts below and use your retrieval tools to verify the claims directly.)_",
    )
  }
  sections.push(`# Durable Artifact discovery\n\n${factCheckDiscoveryInstruction(input.taskID)}`)
  const contextSection = renderPromptSections(input.contextSections)
  if (contextSection) sections.push(contextSection)
  sections.push(
    "# Output contract\n\n" +
      "Inspect the registered items using your tools. Publish the required structured review with " +
      "`record_fact_check_review`; the tool does not end the streamed session. Its `scope` must match the " +
      `snapshot above verbatim: target_session_id=\`${input.targetSessionID}\`, ` +
      `target_agent=\`${input.targetAgent}\`, target_message_id=\`${input.targetMessageID}\`, ` +
      `target_message_content_hash=\`${input.targetMessageContentHash}\`. ` +
      "Follow the verdict decision tree from fact-check-core.txt and the evidence discipline " +
      "(every verified / corrected item must cite at least one evidence pointer). Put your summary, limits, and blockers " +
      "in the final visible assistant message.",
  )
  return sections.join("\n\n")
}

/** Verify the exact stored snapshot and quote its visible assistant text. */
export async function loadTargetMessageText(
  sessionID: string,
  messageID: string,
  expectedContentHash: string,
): Promise<string> {
  const { MessageStore } = await import("@/session/message-store")
  const { assistantMessageContentHash, redactedAssistantReport } = await import("@/session/assistant-message-content")
  const [target] = await MessageStore.byIDs({ sessionID, messageIDs: [messageID] })
  if (!target) {
    throw new Error(`fact-check: target message ${messageID} not found in session ${sessionID} (snapshot stale or wrong target id)`)
  }
  if (target.info.role !== "assistant" || target.info.time.completed === undefined) {
    throw new Error(`fact-check: target message ${messageID} is not a completed assistant message`)
  }
  const hash = assistantMessageContentHash(target.parts)
  if (hash !== expectedContentHash) {
    throw new Error(`fact-check: target message ${messageID} content hash changed: expected ${expectedContentHash}, found ${hash}`)
  }
  return redactedAssistantReport(target.parts.filter(part => part.type === "text")).text.trim()
}

export namespace FactCheckAgent {
  export interface RunInput {
    /** Target worker session owning the exact assistant message being verified. */
    targetSessionID: string
    /** Target worker's agent name ("build" / "architect" / ...) — used in
     *  the prompt for the LLM to know which kind of content it is verifying. */
    targetAgent: string
    /** Exact message observation from Session.snapshotAssistantMessage(). */
    targetMessageID: string
    targetMessageContentHash: string
    contextSections?: string[]
    /** Free-text reason the orchestrator wrote when invoking the tool. */
    reason: string
    /** Orchestrator session id (used as the persistence idempotency key and
     *  as the parent for the child fact-check session). */
    orchestratorSessionID: string
    /** Task owning the target and this review. */
    taskID: string
    workScope: import("@/agent/projected-agent-work-scope").ProjectedAgentWorkScope
    agentID: string
    packageRevision: PromptProfileResolver.ResolvedPackageRevision
    newSessionID?: string
    existingSessionID?: string
    continuationPrompt?: string
    dispatchTurn?: import("@/orchestrator/dispatch-turn-projection").DispatchTurn
    teamCharter?: import("@/engine/dispatch-collection-contract").DynamicTeamMemberCharter
    signal?: AbortSignal
    onSessionCreated?: (sessionID: string) => void | Promise<void>
    onDispatchAuthorityCommit?: import("@/agent/runner").AgentDispatchAuthorityCommit
    onRuntimeReady?: (sessionID: string) => void | Promise<void>
  }

  export interface RunOutput {
    sessionID: string
    finalMessageID: string
    /** Required for Fact Check domain success; absence remains a physical Turn with incomplete domain delivery. */
    review?: FactCheckReview
  }

  export async function run(input: RunInput): Promise<RunOutput | AgentCoordinationHandoffResult> {
    log.info("fact-check starting", {
      targetSessionID: input.targetSessionID,
      targetAgent: input.targetAgent,
    })

    const targetMessageText = await loadTargetMessageText(
      input.targetSessionID,
      input.targetMessageID,
      input.targetMessageContentHash,
    )

    try {
      const out = await runAgentSession<FactCheckCollector>({
        agentID: input.agentID,
        packageRevision: input.packageRevision,
        sessionSubject: `${input.targetAgent} (${input.targetSessionID.slice(0, 12)})`,
        newSessionID: input.newSessionID,
        existingSessionID: input.existingSessionID,
        continuationPrompt: input.continuationPrompt,
        dispatchTurn: input.dispatchTurn,
        teamCharter: input.teamCharter,
        parentSessionID: input.orchestratorSessionID,
        taskID: input.taskID,
        workScope: input.workScope,
        signal: input.signal,
        onSessionCreated: input.onSessionCreated ? (session) => input.onSessionCreated!(session.id) : undefined,
        onDispatchAuthorityCommit: input.onDispatchAuthorityCommit
          ? (session, descriptor) => input.onDispatchAuthorityCommit!(session.id, descriptor)
          : undefined,
        onRuntimeReady: input.onRuntimeReady ? (session) => input.onRuntimeReady!(session.id) : undefined,
        toolKit: createFactCheckOutputTools(),
        buildUserPrompt: () => buildFactCheckUserPrompt(input, targetMessageText),
      })

      const coordinationHandoff = agentCoordinationHandoffResult(out)
      if (coordinationHandoff) return coordinationHandoff

      const review = out.collector.review
      log.info("fact-check finished", {
        sessionID: out.session.id,
        reviewRecorded: Boolean(review),
        verdict: review?.overall_verdict,
        verified: review?.verified.length,
        corrected: review?.corrected.length,
        unresolved: review?.unresolved.length,
      })
      return {
        sessionID: out.session.id,
        finalMessageID: out.finalMessage.info.id,
        ...(review ? { review } : {}),
      }
    } catch (err) {
      const fields = { targetSessionID: input.targetSessionID, error: err instanceof Error ? err.message : String(err) }
      if (input.signal?.aborted) log.info("fact-check aborted", fields)
      else log.error("fact-check tool error", fields)
      throw err
    }
  }
}
