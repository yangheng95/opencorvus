import { tool } from "ai"
import type z from "zod"
import { DispatchOutcome } from "@/agent/dispatch-outcome"
import { isAgentCoordinationHandoffResult } from "@/agent/runner"
import { BuildAgent, buildUserPrompt } from "@/build/agent"
import type { BuildTerminalFactWriter } from "@/build/terminal-fact-publication"
import type { settleBuildObservationCleanup } from "@/engine/build-observation-cleanup"
import type { artifactProvenanceForSession } from "@/agent/artifact-read-facts"
import { requireTask } from "@/engine/store"
import { Instance } from "@/project/instance"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"
import { Log } from "@/util/log"
import {
  dispatchAdapterContinuationPrompt,
  requireDispatchAdapterExecutionContext,
} from "./dispatch-adapter-execution-context"
import { projectedAdapterError } from "./projected-adapter-error"
import { taskInputAttachmentRefs } from "@/agent/prompt-projection"

const log = Log.create({ service: "build-tool" })

async function failBuildAdapterExecution(input: {
  taskID: string
  agentID: string
  failure: unknown
}): Promise<never> {
  if (isExecutionCancellationError(input.failure)) throw input.failure

  const message = input.failure instanceof Error ? input.failure.message : String(input.failure)
  log.error("build tool failed", { taskID: input.taskID, error: message })
  throw projectedAdapterError(input.agentID, "build", input.failure)
}

type BuildToolInput = {
  goal_ids: string[]
  request?: string
  reason: string
  worktreeUsage?: "managed_worktree" | "current_project"
}

export type BuildToolDependencies = {
  inputSchema: z.ZodType<BuildToolInput>
  taskID: string
  parentSessionID: string
  signal?: AbortSignal
  buildAgentContextSections: (
    entries: Array<{
      title: string
      body: string | undefined
    }>,
  ) => string[]
  /** Test-only physical writer seam; the canonical BuildAgent publication/recovery path remains active. */
  terminalFactWriter?: BuildTerminalFactWriter
  terminalFactCleanup?: typeof settleBuildObservationCleanup
  terminalFactProvenance?: typeof artifactProvenanceForSession
}

export function createBuildTool(dependencies: BuildToolDependencies) {
  const taskID = dependencies.taskID
  const input = { agentSessionID: dependencies.parentSessionID, signal: dependencies.signal }

  return {
    build: tool({
      description:
        "Task-scoped implementation adapter. Runs one projected implementation agent with read, write, edit, and shell tools " +
        "against the current Task. `current_project` edits the Task project directory directly; `managed_worktree` lets the " +
        "Build runtime create a Task-owned worktree and expose its merge contract. The adapter waits for the child Session to " +
        "finish and returns one terminal typed outcome with the exact child Session/final-message references. It does not own " +
        "execution-attempt state, acceptance, review routing, or Task completion. Workers discover durable evidence through " +
        "artifact_search, artifact_locator_ref reads, and artifact_read_ref selections.",
      inputSchema: dependencies.inputSchema,
      execute: async ({ goal_ids, request = "", reason, worktreeUsage = "current_project" }, executionInput) => {
        const execution = requireDispatchAdapterExecutionContext(executionInput)
        const agentID = execution.agentID
        try {
          const task = requireTask(taskID)
          const taskProjectDir = taskPrimaryProjectRoot(taskID, { activeProjectID: Instance.project.id })
          const implementationGuidance = request.trim()
          const contextSections = dependencies.buildAgentContextSections([
            {
              title: "Artifact Catalog Selection",
              body:
                "Use exact evidence locators and Artifact bodies already projected into this Turn. Search the Task Artifact catalog only when the original Task or current guidance names a durable Artifact, or when a specific missing Artifact is a required semantic input. " +
                "Completely read every Artifact you use with artifact_read. An empty selection creates no catalog-search duty; do not search merely to confirm that no Artifact was supplied.",
            },
            {
              title: "Delivery Slice Subjects",
              body:
                goal_ids.length > 0
                  ? `This physical implementation Session is evidence for these exact immutable Delivery Slice revisions: ${goal_ids.join(", ")}. Treat them as work and evidence subjects, not lifecycle or scheduling owners.`
                  : "No Delivery Slice revision was selected for this physical implementation Session.",
            },
            ...(implementationGuidance
              ? [
                  {
                    title: "Current Implementation Guidance",
                    body: implementationGuidance,
                  },
                ]
              : []),
          ])
          const target = { kind: "request" as const, text: task.request }
          const context =
            contextSections.length > 0
              ? {
                  contextSections,
                  projectDir: taskProjectDir,
                }
              : undefined
          const buildSessionIdentity = execution.existingSessionID
            ? ({ existingSessionID: execution.existingSessionID } as const)
            : execution.newSessionID
              ? ({ newSessionID: execution.newSessionID } as const)
              : (() => {
                  throw new Error("Build dispatch has no exact existing or preallocated Session identity")
                })()
          let boundSessionID = execution.existingSessionID ?? execution.newSessionID

          log.info("build tool invoked", {
            taskID,
            reason,
            requestLen: request.length,
            workScope: execution.workScope,
            worktreeUsage,
          })

          const result = await BuildAgent.run({
            agentID,
            packageRevision: execution.projectedAgent.packageRevision,
            ...buildSessionIdentity,
            continuationPrompt: dispatchAdapterContinuationPrompt(execution),
            dispatchTurn: execution.dispatch.turn,
            teamCharter: execution.dispatch.teamCharter,
            taskID: task.id,
            workScope: execution.workScope,
            message: {
              text: buildUserPrompt(target, context),
              attachmentRefs: taskInputAttachmentRefs(task.attachments),
            },
            parentSessionID: input.agentSessionID,
            signal: execution.signal,
            workDir: worktreeUsage === "current_project" ? taskProjectDir : undefined,
            onSessionCreated: async (sessionID) => {
              if (boundSessionID && boundSessionID !== sessionID) {
                throw new Error(`Created Build Session ${sessionID} does not match bound Session ${boundSessionID}`)
              }
              boundSessionID = sessionID
              execution.dispatch.observeSession(sessionID)
            },
            onRuntimeReady: async (sessionID) => {
              if (boundSessionID !== sessionID) {
                throw new Error(
                  `Runtime-ready Session ${sessionID} does not match bound Build Session ${boundSessionID ?? "<unset>"}`,
                )
              }
            },
            onDispatchAuthorityCommit: (sessionID, descriptor) => execution.dispatch.commitSession(sessionID, descriptor),
            terminalFactWriter: dependencies.terminalFactWriter,
            terminalFactCleanup: dependencies.terminalFactCleanup,
            terminalFactProvenance: dependencies.terminalFactProvenance,
          })

          const { sessionID, finalMessageID, terminalFactPublication } = result
          if (terminalFactPublication.kind === "terminal_success") {
            if (isAgentCoordinationHandoffResult(result)) return DispatchOutcome.coordination(result)
            return DispatchOutcome.terminal({ sessionID, finalMessageID })
          }
          return DispatchOutcome.partial({
            sessionID,
            finalMessageID,
            failedOperation: terminalFactPublication.kind === "publication_failed"
              ? terminalFactPublication.operation
              : "collect-git-workspace",
            ...(terminalFactPublication.kind === "partial"
              ? { infrastructureError: terminalFactPublication.artifactLocator }
              : {}),
          })
        } catch (failure) {
          return failBuildAdapterExecution({ taskID, agentID, failure })
        }
      },
    }),
  }
}
