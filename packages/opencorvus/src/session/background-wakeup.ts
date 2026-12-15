import { currentMissionExecutionClosure } from "@/mission/execution-closure"
import { Instance, reenterActiveInstance } from "@/project/instance"
import type { ManagedSubagentRunSnapshot } from "@/runtime/subagent-runtime"
import type { BackgroundProcessExit } from "@/shell/background-registry"
import type { PersistentShellBackgroundSettledEvent } from "@/shell/persistent-shell"
import { Database, and, eq } from "@/storage/db"
import { redactInlinePayloads } from "@/util/inline-base64"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { Session } from "./index"
import { SessionInbox } from "./inbox"
import { MessageTable } from "./session.sql"
import type { SubagentWorktreeSummary } from "./subagent-worktree"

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
  return clean.length <= maxChars ? clean : `...${sliceUtf16(clean, clean.length - maxChars)}`
}

export namespace BackgroundWakeup {
  function subagentRequestID(run: ManagedSubagentRunSnapshot): string {
    return `${SUBAGENT_WAKE_PREFIX}${run.sessionID}:${run.finalMessageID ?? run.endedAt ?? run.startedAt}`
  }

  export function retireCollectedSubagentWakes(sessionID: string, runs: readonly ManagedSubagentRunSnapshot[]) {
    const collected = new Set(runs.filter(run => run.status === "completed" || run.status === "error").map(subagentRequestID))
    if (!collected.size) return
    SessionInbox.removePendingRequests({
      sessionID,
      matches: (id, source) => source === "subagent" && collected.has(id),
    })
  }

  function retireToolWake(sessionID: string, requestID: string): void {
    try {
      SessionInbox.removePendingRequests({
        sessionID,
        matches: (id, source) => source === "tool_context" && id === requestID,
      })
    } catch {
      // Non-fatal cleanup if session was concurrently removed.
    }
  }

  export function notifySubagentSettled(input: {
    directory: string
    parentSessionID: string
    originMessageID: string
    inspectWorktree?: () => Promise<SubagentWorktreeSummary | undefined>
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

        const wtSummary = await input.inspectWorktree?.().catch(() => undefined)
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

  export function notifyProcessSettled(input: {
    directory: string
    originMessageID: string
    event: BackgroundProcessExit | PersistentShellBackgroundSettledEvent
  }): (() => void) | undefined {
    const { event } = input
    if (event.activeWaiters > 0) return
    const { sessionID, exitCode } = "snapshot" in event ? event.snapshot : event
    const shell = "shellID" in event
    const processID = shell ? `shell:${event.shellID}` : event.snapshot.id
    const requestID = shell
      ? `${SHELL_WAKE_PREFIX}${event.shellID}:${event.commandID}`
      : PROCESS_WAKE_PREFIX + processID
    let collected = false
    void reenterActiveInstance({
      directory: input.directory,
      ifProcessClosing: "decline",
      fn: async () => {
        const session = await Session.getInProject({ sessionID, projectID: Instance.project.id }).catch(() => undefined)
        if (!session || !isSessionWakeEligible(session)) return
        const turnAuthority = resolveOriginTurnAuthority(sessionID, input.originMessageID)
        if (!turnAuthority) return

        const { SessionInboxRunner } = await import("./inbox-runner")
        if (collected) return
        // The exit is durable evidence even when the handle changed during publication.
        const preview = boundedPreview(event.outputTail)
        const lines = [
          `<background_process_settled process_id="${processID}" exit_code="${exitCode ?? "null"}">`,
          shell
            ? `Background command in persistent shell ${processID} finished with exit code ${exitCode ?? "null"} (cwd=${event.cwd}).`
            : `Background process ${processID} (${event.snapshot.description || event.snapshot.command}) exited with code ${exitCode ?? "null"}.`,
          ...(preview ? [`Recent output tail:\n${preview}`] : []),
          !event.isCurrent()
            ? "This handle no longer identifies the completed command."
            : shell
              ? `Call process(action="output", process_id="${processID}") if you need earlier retained output, or continue running commands on shell_id="${event.shellID}".`
              : `Call process(action="output", process_id="${processID}") if you need full retained output.`,
          "</background_process_settled>",
        ]

        SessionInboxRunner.enqueueAndWake({
          directory: session.directory,
          sessionID,
          requestID,
          lane: "next_turn",
          sourceKind: "tool_context",
          author: "process",
          agent: turnAuthority.agent,
          ...(turnAuthority.model ? { model: turnAuthority.model } : {}),
          parts: [{ type: "text", text: lines.join("\n") }],
          metadata: {
            backgroundWakeup: shell
              ? { kind: "persistent_shell", processID, shellID: event.shellID, commandCount: event.commandCount, exitCode }
              : { kind: "process", processID, exitCode },
          },
        })
      },
    }).catch((error) => {
      log.debug("background process wakeup skipped", {
        sessionID, processID,
        error: error instanceof Error ? error.message : String(error),
      })
    })
    return () => {
      if (collected) return
      collected = true
      retireToolWake(sessionID, requestID)
    }
  }
}
