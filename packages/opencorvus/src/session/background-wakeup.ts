import { currentMissionExecutionClosure } from "@/mission/execution-closure"
import { Instance, reenterActiveInstance } from "@/project/instance"
import type { ManagedSubagentRunSnapshot } from "@/runtime/subagent-runtime"
import type { BackgroundProcessSnapshot } from "@/shell/background-registry"
import type { PersistentShellBackgroundSettledEvent } from "@/shell/persistent-shell"
import { Database, and, eq } from "@/storage/db"
import { redactInlinePayloads } from "@/util/inline-base64"
import { Log } from "@/util/log"
import { Session } from "./index"
import { SessionInbox } from "./inbox"
import { MessageTable } from "./session.sql"
import { inspectSubagentWorktree, type SessionLocalDelegationMetadata } from "./subagent-worktree"

const log = Log.create({ service: "session.background-wakeup" })

const SUBAGENT_WAKE_PREFIX = "subagent-settled:"
const PROCESS_WAKE_PREFIX = "process-settled:"
const SHELL_WAKE_PREFIX = "shell-settled:"

function isSessionWakeEligible(session: Pick<Session.Info, "id" | "kind" | "time">): boolean {
  if (session.time.archived) return false
  if (session.kind === "assistant") return true
  if (session.kind === "mission") {
    return currentMissionExecutionClosure(session.id)?.state === "opened"
  }
  return false
}

function resolveOriginTurnAuthority(
  sessionID: string,
  originMessageID: string,
): { agent: string; model?: { providerID: string; modelID: string } } | undefined {
  if (!originMessageID) return undefined
  const row = Database.use((db) =>
    db
      .select({ data: MessageTable.data })
      .from(MessageTable)
      .where(and(eq(MessageTable.id, originMessageID), eq(MessageTable.session_id, sessionID)))
      .get(),
  )
  if (!row) return undefined
  const data = row.data as Record<string, unknown>
  const agent = typeof data.agent === "string" && data.agent ? data.agent : "coding"
  if (data.role === "assistant") {
    const providerID = typeof data.providerID === "string" ? data.providerID : undefined
    const modelID = typeof data.modelID === "string" ? data.modelID : undefined
    return {
      agent,
      ...(providerID && modelID ? { model: { providerID, modelID } } : {}),
    }
  }
  if (data.role === "user") {
    const model =
      data.model && typeof data.model === "object" && !Array.isArray(data.model)
        ? (data.model as Record<string, unknown>)
        : undefined
    const providerID = typeof model?.providerID === "string" ? model.providerID : undefined
    const modelID = typeof model?.modelID === "string" ? model.modelID : undefined
    return {
      agent,
      ...(providerID && modelID ? { model: { providerID, modelID } } : {}),
    }
  }
  return undefined
}

function boundedPreview(raw: string | undefined, maxChars = 1200): string | undefined {
  if (!raw) return undefined
  const clean = redactInlinePayloads(raw).trim()
  if (!clean) return undefined
  return clean.length <= maxChars ? clean : `...${clean.slice(-maxChars)}`
}

export namespace BackgroundWakeup {
  function subagentRequestPrefix(childSessionID: string): string {
    return `${SUBAGENT_WAKE_PREFIX}${childSessionID}:`
  }

  function subagentRequestID(run: ManagedSubagentRunSnapshot): string {
    return subagentRequestPrefix(run.sessionID) + (run.finalMessageID ?? run.endedAt ?? run.startedAt)
  }

  export function retireCollectedSubagentWakes(sessionID: string, runs: readonly ManagedSubagentRunSnapshot[]) {
    const collected = new Set(runs.filter(run => run.status === "completed" || run.status === "error").map(subagentRequestID))
    if (!collected.size) return
    SessionInbox.removePendingRequests({
      sessionID,
      matches: (id, source) => source === "subagent" && collected.has(id),
    })
  }

  export function retirePendingSubagentWake(parentSessionID: string, childSessionID: string): void {
    try {
      const prefix = subagentRequestPrefix(childSessionID)
      SessionInbox.removePendingRequests({
        sessionID: parentSessionID,
        matches: (id, source) => source === "subagent" && id.startsWith(prefix),
      })
    } catch {
      // Non-fatal cleanup if session was concurrently removed.
    }
  }

  export function retirePendingProcessWake(sessionID: string, processID: string): void {
    try {
      const shell = processID.startsWith("shell:") ? processID.slice("shell:".length).trim() : undefined
      SessionInbox.removePendingRequests({
        sessionID,
        matches: (id, source) => source === "tool_context" && (shell !== undefined
          ? id.startsWith(`${SHELL_WAKE_PREFIX}${shell}:`)
          : id === PROCESS_WAKE_PREFIX + processID),
      })
    } catch {
      // Non-fatal cleanup if session was concurrently removed.
    }
  }

  export function notifySubagentSettled(input: {
    directory: string
    parentSessionID: string
    originMessageID: string
    delegation: SessionLocalDelegationMetadata
    snapshot: ManagedSubagentRunSnapshot
    isConsumed: () => boolean
  }): void {
    if (input.snapshot.status !== "completed" && input.snapshot.status !== "error") return

    void reenterActiveInstance({
      directory: input.directory,
      ifProcessClosing: "decline",
      fn: async () => {
        const parent = await Session.getInProject({
          sessionID: input.parentSessionID,
          projectID: Instance.project.id,
        }).catch(() => undefined)
        if (!parent || !isSessionWakeEligible(parent)) return
        const turnAuthority = resolveOriginTurnAuthority(parent.id, input.originMessageID)
        if (!turnAuthority) return

        const wtSummary = await inspectSubagentWorktree(input.delegation).catch(() => undefined)
        const requestID = subagentRequestID(input.snapshot)

        const lines: string[] = [
          `<background_subagent_settled session_id="${input.snapshot.sessionID}" agent="${input.snapshot.agent}" status="${input.snapshot.status}">`,
          `Background subagent "${input.snapshot.title}" (${input.snapshot.sessionID}) finished with status=${input.snapshot.status}.`,
        ]
        if (input.snapshot.status === "completed" && input.snapshot.handoff) {
          lines.push(`Handoff summary:\n${boundedPreview(input.snapshot.handoff, 2400) ?? "(empty)"}`)
        } else if (input.snapshot.error) {
          lines.push(`Error: ${boundedPreview(input.snapshot.error, 1200)}`)
        }
        if (wtSummary) {
          const changedCount = wtSummary.changed_files.length
          lines.push(
            `Isolated worktree (${wtSummary.worktree_path}): ${changedCount} changed file(s) ` +
              `(untracked=${wtSummary.untracked_files.length}, commits=${wtSummary.commits.length}). ` +
              (wtSummary.has_changes || changedCount > 0
                ? `Call delegate_agent(action="apply", session_id="${input.snapshot.sessionID}") to merge or action="discard" to clean up.`
                : `Call delegate_agent(action="discard", session_id="${input.snapshot.sessionID}") when ready to clean up the worktree.`),
          )
        }
        lines.push("</background_subagent_settled>")

        const { SessionInboxRunner } = await import("./inbox-runner")
        // A synchronous wait may have collected this run during worktree inspection.
        if (input.isConsumed()) return
        SessionInboxRunner.enqueueAndWake({
          directory: parent.directory,
          sessionID: parent.id,
          requestID,
          lane: "next_turn",
          sourceKind: "subagent",
          author: "subagent",
          agent: turnAuthority.agent,
          ...(turnAuthority.model ? { model: turnAuthority.model } : {}),
          parts: [{ type: "text", text: lines.join("\n") }],
          metadata: {
            backgroundWakeup: {
              kind: "subagent",
              childSessionID: input.snapshot.sessionID,
              status: input.snapshot.status,
              ...(input.snapshot.finalMessageID ? { finalMessageID: input.snapshot.finalMessageID } : {}),
            },
          },
        })
      },
    }).catch((error) => {
      log.debug("background subagent wakeup skipped", {
        parentSessionID: input.parentSessionID,
        childSessionID: input.snapshot.sessionID,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }

  export function notifyBackgroundProcessExited(input: {
    directory: string
    sessionID: string
    originMessageID: string
    snapshot: BackgroundProcessSnapshot
    consumedByReader: boolean
    activeWaiters: number
    outputTail: string
  }): void {
    if (input.consumedByReader || input.activeWaiters > 0) return
    if (input.snapshot.status !== "exited") return

    void reenterActiveInstance({
      directory: input.directory,
      ifProcessClosing: "decline",
      fn: async () => {
        const session = await Session.getInProject({
          sessionID: input.sessionID,
          projectID: Instance.project.id,
        }).catch(() => undefined)
        if (!session || !isSessionWakeEligible(session)) return
        const turnAuthority = resolveOriginTurnAuthority(session.id, input.originMessageID)
        if (!turnAuthority) return

        const requestID = `${PROCESS_WAKE_PREFIX}${input.snapshot.id}`
        const preview = boundedPreview(input.outputTail, 1200)
        const lines = [
          `<background_process_settled process_id="${input.snapshot.id}" exit_code="${input.snapshot.exitCode ?? "null"}">`,
          `Background process ${input.snapshot.id} (${input.snapshot.description || input.snapshot.command}) exited with code ${input.snapshot.exitCode ?? "null"}.`,
          ...(preview ? [`Recent output tail:\n${preview}`] : []),
          `Call process(action="output", process_id="${input.snapshot.id}") if you need full retained output.`,
          "</background_process_settled>",
        ]

        const { SessionInboxRunner } = await import("./inbox-runner")
        SessionInboxRunner.enqueueAndWake({
          directory: session.directory,
          sessionID: session.id,
          requestID,
          lane: "next_turn",
          sourceKind: "tool_context",
          author: "process",
          agent: turnAuthority.agent,
          ...(turnAuthority.model ? { model: turnAuthority.model } : {}),
          parts: [{ type: "text", text: lines.join("\n") }],
          metadata: {
            backgroundWakeup: {
              kind: "process",
              processID: input.snapshot.id,
              exitCode: input.snapshot.exitCode,
            },
          },
        })
      },
    }).catch((error) => {
      log.debug("background process wakeup skipped", {
        sessionID: input.sessionID,
        processID: input.snapshot.id,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }

  export function notifyPersistentShellSettled(input: {
    directory: string
    originMessageID: string
    event: PersistentShellBackgroundSettledEvent
  }): void {
    if (input.event.activeWaiters > 0) return

    void reenterActiveInstance({
      directory: input.directory,
      ifProcessClosing: "decline",
      fn: async () => {
        const session = await Session.getInProject({
          sessionID: input.event.sessionID,
          projectID: Instance.project.id,
        }).catch(() => undefined)
        if (!session || !isSessionWakeEligible(session)) return
        const turnAuthority = resolveOriginTurnAuthority(session.id, input.originMessageID)
        if (!turnAuthority) return

        const processRef = `shell:${input.event.shellID}`
        const requestID = `${SHELL_WAKE_PREFIX}${input.event.shellID}:${input.event.commandCount}`
        const preview = boundedPreview(input.event.outputTail, 1200)
        const lines = [
          `<background_process_settled process_id="${processRef}" exit_code="${input.event.exitCode ?? "null"}">`,
          `Background command in persistent shell ${processRef} finished with exit code ${input.event.exitCode ?? "null"} (cwd=${input.event.cwd}).`,
          ...(preview ? [`Recent output tail:\n${preview}`] : []),
          `Call process(action="output", process_id="${processRef}") if you need earlier retained output, or continue running commands on shell_id="${input.event.shellID}".`,
          "</background_process_settled>",
        ]

        const { SessionInboxRunner } = await import("./inbox-runner")
        SessionInboxRunner.enqueueAndWake({
          directory: session.directory,
          sessionID: session.id,
          requestID,
          lane: "next_turn",
          sourceKind: "tool_context",
          author: "process",
          agent: turnAuthority.agent,
          ...(turnAuthority.model ? { model: turnAuthority.model } : {}),
          parts: [{ type: "text", text: lines.join("\n") }],
          metadata: {
            backgroundWakeup: {
              kind: "persistent_shell",
              processID: processRef,
              shellID: input.event.shellID,
              commandCount: input.event.commandCount,
              exitCode: input.event.exitCode,
            },
          },
        })
      },
    }).catch((error) => {
      log.debug("persistent shell background wakeup skipped", {
        sessionID: input.event.sessionID,
        shellID: input.event.shellID,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }
}
