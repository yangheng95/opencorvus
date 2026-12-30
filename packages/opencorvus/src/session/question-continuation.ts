import { Instance } from "@/project/instance"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { Filesystem } from "@/util/filesystem"
import { Session } from "@/session"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { sessionKindRequiresRuntimeContract } from "@/session/runtime-contract-validation"
import { withImmediateParkToolResultControl } from "@/session/tool-result-control"
import { EngineTaskTable } from "@/engine/engine.sql"
import { taskExecutionEligible } from "@/engine/task-scope"
import { isTaskStoppingInTransaction } from "@/engine/task-stop-fence"
import { requestTaskControlScanInBackground } from "@/engine/task-root-ingress-delivery"
import { taskIDForSession } from "@/engine/task-session-lineage"
import {
  MissionExecutionClosingError,
  MissionExecutionWakeClosedError,
  MissionExecutionWakeNotOpenedError,
  prepareMissionContinuationOwnership,
} from "@/mission/execution-closure"
import { Database, and, eq } from "@/storage/db"
import { Question } from "@/question"
import type { PermissionLoopHandoff } from "./permission-continuation"
import { Log } from "@/util/log"

export type QuestionContinuationOutcome = "resumed" | "unresumable" | "live"

export type QuestionContinuationOptions = {
  /** When true (HTTP question reply/reject or deadline timer), settle durable
   * ToolPart/message state synchronously and hand the subsequent model loop off
   * in the background so the HTTP response returns immediately. */
  backgroundLoop?: boolean
}

export type QuestionContinuationDependencies = {
  resumeLoop: (
    input: { sessionID: string; resume_existing: true },
    handoff: PermissionLoopHandoff,
  ) => Promise<unknown>
}

const log = Log.create({ service: "session.question-continuation" })

type ResumableQuestionTerminal = Exclude<Question.TerminalPublication, { type: "question.abandoned" }>

function isExecutableTaskOwner(taskID: string, projectID: string): boolean {
  return Database.use((db) => {
    const task = db
      .select({ id: EngineTaskTable.id })
      .from(EngineTaskTable)
      .where(and(eq(EngineTaskTable.id, taskID), eq(EngineTaskTable.project_id, projectID), taskExecutionEligible))
      .get()
    return Boolean(task) && !isTaskStoppingInTransaction(db, taskID)
  })
}

/**
 * Unified cross-process continuation runner for `question` tool invocations
 * across Standalone, Mission, and Task owners. Settles the persisted running
 * `ToolPart` from the committed `Question` terminal publication, completes the
 * recovered assistant message when all tools are settled, and resumes the
 * owning loop or Task control plane once.
 */
export function createQuestionContinuationRunner(deps: QuestionContinuationDependencies) {
  return async function resumeQuestionContinuation(
    request: Question.Request,
    terminal: ResumableQuestionTerminal,
    options?: QuestionContinuationOptions,
  ): Promise<QuestionContinuationOutcome> {
    if (!request.tool || request.id.startsWith("que_agent_coordination_")) return "unresumable"
    const session = await Session.get(request.sessionID)
    if (session.projectID !== Instance.project.id) {
      throw new Error(`Question continuation ${request.id} belongs to a different Project`)
    }
    if (session.time.archived !== undefined) return "unresumable"
    if (Filesystem.resolve(Instance.directory) !== Filesystem.resolve(session.directory)) {
      return runWithInitializedIndependentProject({
        directory: session.directory,
        fn: () => resumeQuestionContinuation(request, terminal, options),
      })
    }

    const taskID = taskIDForSession(session.id)
    const isMission = session.kind === "mission"
    if (taskID && !isExecutableTaskOwner(taskID, session.projectID)) return "unresumable"
    const missionOwnership = isMission ? prepareMissionContinuationOwnership(session.id) : undefined
    if (isMission && !missionOwnership) return "unresumable"

    const initial = MessageStore.toolInvocation({
      sessionID: request.sessionID,
      messageID: request.tool.messageID,
      callID: request.tool.callID,
    })
    if (initial.info.role !== "assistant" || !initial.toolPart || initial.toolPart.tool !== "question") {
      return "unresumable"
    }
    const isTaskOrchestratorActivation = Boolean(taskID && initial.info.activationID)
    if (initial.info.time.completed !== undefined) {
      if (initial.toolPart.state.status !== "completed") return "unresumable"
      if (isTaskOrchestratorActivation && taskID) {
        requestTaskControlScanInBackground(taskID, "question.continuation.settled")
      }
      return "resumed"
    }

    if (SessionPromptState.hasOwnedPromptInAnyDirectory(session.id)) {
      await SessionPromptState.retireIdleStandbyPrompts([session.id])
    }
    if (SessionPromptState.hasOwnedPromptInAnyDirectory(session.id)) return "live"

    let abort: AbortSignal | undefined
    try {
      abort = missionOwnership
        ? SessionPromptState.withPromptOwnerCapture(
            session.id,
            () => undefined,
            () => SessionPromptState.start(session.id, session.directory),
            missionOwnership.ownerPreflight,
          )
        : SessionPromptState.start(session.id, session.directory)
    } catch (error) {
      if (
        MissionExecutionClosingError.isInstance(error) ||
        MissionExecutionWakeClosedError.isInstance(error) ||
        MissionExecutionWakeNotOpenedError.isInstance(error)
      ) {
        return "unresumable"
      }
      throw error
    }
    if (!abort) return "live"

    const ownerLifecycle = missionOwnership?.ownerLifecycle(abort)
    let resuming = false
    let wakeTaskControlAfterFinish = false
    try {
      const owner = SessionPromptOwner.current(session.id)
      if (!owner) throw new Error(`Session ${session.id} recovered Prompt has no durable owner`)
      SessionPromptState.bindMessageOwner(session.id, request.tool.messageID, abort)

      const formatted = Question.formatQuestionToolResult(request.questions, terminal)
      const toolMetadata = isTaskOrchestratorActivation
        ? withImmediateParkToolResultControl(formatted.metadata)
        : formatted.metadata
      let toolSettled = false
      await Session.processorWrites(session.id, abort)(async () => {
        abort.throwIfAborted()
        const current = MessageStore.toolInvocation({
          sessionID: request.sessionID,
          messageID: request.tool!.messageID,
          callID: request.tool!.callID,
        })
        if (current.info.role !== "assistant" || !current.toolPart || current.toolPart.tool !== "question") return
        if (current.toolPart.state.status === "completed") {
          toolSettled = true
          return
        }
        if (current.toolPart.state.status === "error") return
        const start = current.toolPart.state.status === "running" ? current.toolPart.state.time.start : Date.now()
        await Session.updatePart({
          ...current.toolPart,
          state: {
            status: "completed",
            input: current.toolPart.state.input,
            title: formatted.title,
            output: formatted.output,
            metadata: toolMetadata,
            time: Message.completedToolTime(start, terminal.properties.timeResolved),
          },
        })
        toolSettled = true
      })

      if (!toolSettled) return "unresumable"
      abort.throwIfAborted()
      const settled = Session.completeRecoveredToolMessage({
        sessionID: session.id,
        messageID: request.tool.messageID,
        owner,
      })

      if (isTaskOrchestratorActivation && taskID && settled.status === "completed") {
        wakeTaskControlAfterFinish = true
      } else if (
        settled.status === "completed" &&
        settled.disposition === "continue" &&
        (!taskID || !sessionKindRequiresRuntimeContract(session.kind))
      ) {
        let handedOff = false
        const resume = async () => {
          try {
            await deps.resumeLoop(
              { sessionID: session.id, resume_existing: true },
              {
                owner: abort,
                started: () => {
                  handedOff = true
                },
              },
            )
          } finally {
            ownerLifecycle?.[Symbol.dispose]()
            if (!handedOff) await SessionPromptState.finish(session.id, abort, session.directory)
          }
          if (session.parentID) {
            await BackgroundWakeup.reconcileSubagentSettlement({ childSessionID: session.id })
          }
        }
        resuming = true
        if (options?.backgroundLoop) {
          void runWithInitializedIndependentProject({
            directory: session.directory,
            signal: abort,
            fn: () => resume(),
          }).catch(async (error: unknown) => {
            ownerLifecycle?.[Symbol.dispose]()
            if (!handedOff) {
              await SessionPromptState.finish(session.id, abort, session.directory).catch(() => undefined)
            }
            log.error("background session loop failed after question continuation", {
              requestID: request.id,
              sessionID: session.id,
              error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
            })
          })
        } else {
          await resume()
        }
      } else if (!resuming && settled.status === "completed" && session.parentID) {
        await BackgroundWakeup.reconcileSubagentSettlement({ childSessionID: session.id })
      }
      return "resumed"
    } finally {
      if (!resuming) {
        ownerLifecycle?.[Symbol.dispose]()
        await SessionPromptState.finish(session.id, abort, session.directory)
      }
      if (wakeTaskControlAfterFinish && taskID) {
        requestTaskControlScanInBackground(taskID, "question.continuation.settled")
      }
    }
  }
}
