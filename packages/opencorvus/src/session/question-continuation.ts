import { Instance } from "@/project/instance"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { Filesystem } from "@/util/filesystem"
import { Session } from "@/session"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { taskIDForSession } from "@/engine/task-session-lineage"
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

/**
 * Cross-process continuation runner for standalone `question` tool invocations.
 * Mirrors `createPermissionContinuationRunner`: settles the persisted running
 * `ToolPart` from the committed `Question` terminal publication, completes the
 * recovered assistant message when all tools are settled, and hands off the
 * session loop to continue once.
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
    if (session.kind === "mission" || taskIDForSession(session.id)) return "unresumable"
    if (Filesystem.resolve(Instance.directory) !== Filesystem.resolve(session.directory)) {
      return runWithInitializedIndependentProject({
        directory: session.directory,
        fn: () => resumeQuestionContinuation(request, terminal, options),
      })
    }

    const initial = MessageStore.toolInvocation({
      sessionID: request.sessionID,
      messageID: request.tool.messageID,
      callID: request.tool.callID,
    })
    if (initial.info.role !== "assistant" || !initial.toolPart || initial.toolPart.tool !== "question") {
      return "unresumable"
    }
    if (initial.info.time.completed !== undefined) {
      return initial.toolPart.state.status === "completed" ? "resumed" : "unresumable"
    }

    if (SessionPromptState.hasOwnedPromptInAnyDirectory(session.id)) {
      await SessionPromptState.retireIdleStandbyPrompts([session.id])
    }
    if (SessionPromptState.hasOwnedPromptInAnyDirectory(session.id)) return "live"

    const abort = SessionPromptState.start(session.id, session.directory)
    if (!abort) return "live"

    let resuming = false
    try {
      const owner = SessionPromptOwner.current(session.id)
      if (!owner) throw new Error(`Session ${session.id} recovered Prompt has no durable owner`)
      SessionPromptState.bindMessageOwner(session.id, request.tool.messageID, abort)

      const formatted = Question.formatQuestionToolResult(request.questions, terminal)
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
            metadata: formatted.metadata,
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

      if (settled.status === "completed" && settled.disposition === "continue") {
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
      if (!resuming) await SessionPromptState.finish(session.id, abort, session.directory)
    }
  }
}
