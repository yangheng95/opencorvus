import { inboxExecution } from "@/application/execution"
import { isDeepStrictEqual } from "node:util"
import { currentMissionExecutionClosure, currentMissionExecutionClosureInTransaction } from "@/mission/execution-closure"
import { Instance, reenterActiveInstance } from "@/project/instance"
import { SubagentRuntime, type ManagedSubagentRunSnapshot } from "@/runtime/subagent-runtime"
import type { BackgroundProcessExit } from "@/shell/background-registry"
import type { PersistentShellBackgroundSettledEvent } from "@/shell/persistent-shell"
import { Database, sql } from "@/storage/db"
import { SessionTable } from "./session.sql"
import { sessionNotDeletedSql } from "./retention-read"
import type { Tool } from "@/tool/tool"
import { redactInlinePayloads } from "@/util/inline-base64"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { Session } from "./index"
import { SessionInbox } from "./inbox"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import {
  inspectSubagentWorktree,
  readSessionDelegationMetadata,
  type SubagentWorktreeSummary,
} from "./subagent-worktree-inspection"

const log = Log.create({ service: "session.background-wakeup" })

const SUBAGENT_WAKE_PREFIX = "subagent-settled:"
const PROCESS_WAKE_PREFIX = "process-settled:"
const SHELL_WAKE_PREFIX = "shell-settled:"

function publish(input: {
  directory: string
  sessionID: string
  originMessageID: string
  requestID: string
  isConsumed: () => boolean
  inspectWorktree?: () => Promise<SubagentWorktreeSummary | undefined>
  message: (summary?: SubagentWorktreeSummary) => Pick<SessionInbox.EnqueueInput, "sourceKind" | "author" | "parts" | "metadata">
} & ({ childSessionID: string } | { openedEventID: string | undefined })) {
  const { directory, sessionID, originMessageID: messageID, requestID } = input
  if (!messageID) return
  function target(db: Database.TxOrDb) {
    const projectID = Instance.project.id
    const session = Session.readLiveInTransaction(db, { sessionID, projectID })
    if (session.time.archived !== undefined || (session.kind !== "assistant" && session.kind !== "mission")) return
    if ("childSessionID" in input) {
      const child = Session.readLiveInTransaction(db, { sessionID: input.childSessionID, projectID })
      if (child.parentID !== sessionID) return
    }
    const current = session.kind === "mission" ? currentMissionExecutionClosureInTransaction(db, sessionID) : undefined
    if (session.kind === "mission" && current?.state !== "opened") return
    // A detached command can outlive an entire stop and reopen before its exit.
    if ("openedEventID" in input && input.openedEventID !== current?.eventID) return
    const origin = MessageStore.info({ sessionID, messageID })
    return {
      openedEventID: current?.eventID,
      turn: {
        directory: session.directory, agent: origin.agent,
        model: origin.role === "user" ? origin.model : { providerID: origin.providerID, modelID: origin.modelID },
        ...(origin.variant ? { variant: origin.variant } : {}),
      },
    }
  }

  return reenterActiveInstance({
    directory,
    ifProcessClosing: "decline",
    fn: async () => {
      const initial = Database.transaction(target)
      if (!initial) return
      const summary = await input.inspectWorktree?.().catch(() => undefined)
      const SessionInboxRunner = await inboxExecution.get().runner()
      if (input.isConsumed()) return
      SessionInboxRunner.enqueueAndWake({
        sessionID, requestID, lane: "next_turn",
        ...initial.turn,
        ...input.message(summary),
        // Inspection can span deletion, archival, or a complete stop and reopen.
        admitNew: db => {
          if (!isDeepStrictEqual(target(db), initial)) throw new Error("Background wake target changed")
        },
      })
    },
  }).catch((error) => {
    log.debug("background wakeup skipped", {
      sessionID, requestID, error: error instanceof Error ? error.message : String(error),
    })
  })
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

  export function collectSubagentResults(
    sessionID: string,
    runs: readonly ManagedSubagentRunSnapshot[],
    markConsumed: (() => void) | undefined,
    delivery: Tool.Context["delivery"],
  ) {
    const requestIDs = runs.filter(run => run.status === "completed" || run.status === "error").map(subagentRequestID)
    if (!requestIDs.length) return
    const collect = () => {
      SessionInbox.removePendingRequests({ sessionID, sourceKind: "subagent", requestIDs })
      markConsumed?.()
    }
    if (delivery) delivery.onDelivered(collect)
    else collect()
  }

  function retireToolWake(sessionID: string, requestID: string): void {
    try {
      SessionInbox.removePendingRequests({ sessionID, sourceKind: "tool_context", requestIDs: [requestID] })
    } catch {
      // Non-fatal cleanup if session was concurrently removed.
    }
  }

  export function notifySubagentSettled(input: {
    directory: string
    originMessageID: string
    inspectWorktree?: () => Promise<SubagentWorktreeSummary | undefined>
    snapshot: ManagedSubagentRunSnapshot
    isConsumed: () => boolean
  }) {
    if (input.snapshot.status !== "completed" && input.snapshot.status !== "error") return

    return publish({
      directory: input.directory,
      sessionID: input.snapshot.parentSessionID,
      childSessionID: input.snapshot.sessionID,
      originMessageID: input.originMessageID,
      requestID: subagentRequestID(input.snapshot),
      isConsumed: input.isConsumed,
      inspectWorktree: input.inspectWorktree,
      message: wtSummary => {
        const lines: string[] = [
          `<background_subagent_settled session_id="${input.snapshot.sessionID}" agent="${input.snapshot.agent}" status="${input.snapshot.status}">`,
          `Background subagent "${input.snapshot.title}" (${input.snapshot.sessionID}) finished with status=${input.snapshot.status}.`,
        ]
        if (input.snapshot.status === "completed" && input.snapshot.handoff) {
          lines.push(`Handoff summary:\n${boundedPreview(input.snapshot.handoff, 2400) ?? "(empty)"}`)
        } else if (input.snapshot.error) {
          lines.push(`Error: ${boundedPreview(input.snapshot.error, 1200)}`)
        }
        if (input.snapshot.hookFeedback?.length) {
          lines.push(`Hook feedback:\n${boundedPreview(input.snapshot.hookFeedback.join("\n"), 1200)}`)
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
        return {
          sourceKind: "subagent",
          author: "subagent",
          parts: [{ type: "text", text: lines.join("\n") }],
          metadata: {
            backgroundWakeup: {
              kind: "subagent",
              childSessionID: input.snapshot.sessionID,
              status: input.snapshot.status,
              ...(input.snapshot.finalMessageID ? { finalMessageID: input.snapshot.finalMessageID } : {}),
            },
          },
        }
      },
    })
  }

  /**
   * Durable settlement wake reconciliation for background subagents recovered
   * across process restarts (e.g. cold-recovered permission continuation where
   * the parent's in-memory `registerManagedRun` observer no longer exists).
   * Shares the exact deterministic `subagentRequestID` idempotency key with
   * live `notifySubagentSettled`, so duplicate or already-collected settlements
   * produce at most one parent wakeup.
   */
  export async function reconcileSubagentSettlement(input: { childSessionID: string }): Promise<void> {
    const projectID = Instance.project.id
    let child: Session.Info
    try {
      child = Database.use((db) => Session.readLiveInTransaction(db, { sessionID: input.childSessionID, projectID }))
    } catch {
      return
    }
    if (!child.parentID) return
    const delegation = readSessionDelegationMetadata(child)
    if (!delegation || delegation.kind !== "session-local" || delegation.background !== true) return
    const originMessageID =
      typeof delegation.parentMessageID === "string" ? delegation.parentMessageID.trim() : ""
    if (!originMessageID) return
    const parentDirectory =
      typeof delegation.parentDirectory === "string" && delegation.parentDirectory.trim()
        ? delegation.parentDirectory
        : child.directory
    const rawSnapshot = SubagentRuntime.getManagedRun(child.parentID, child.id)
    if (!rawSnapshot) return
    let snapshot = rawSnapshot
    if (snapshot.status === "aborted" && snapshot.finalMessageID) {
      const finalInfo = (() => {
        try {
          return MessageStore.info({ sessionID: child.id, messageID: snapshot.finalMessageID })
        } catch {
          return undefined
        }
      })()
      if (finalInfo?.role === "assistant" && Message.ProcessExecutionInterruptedError.isInstance(finalInfo.error)) {
        snapshot = {
          ...snapshot,
          status: "error",
          error: snapshot.error ?? finalInfo.error.data.message,
        }
      }
    }
    if (snapshot.status !== "completed" && snapshot.status !== "error") return
    if (SubagentRuntime.isManagedRunConsumed(child.parentID, child.id)) return
    await notifySubagentSettled({
      directory: parentDirectory,
      originMessageID,
      inspectWorktree: () => inspectSubagentWorktree(delegation),
      snapshot,
      isConsumed: () => SubagentRuntime.isManagedRunConsumed(child.parentID!, child.id),
    })
  }

  /**
   * Discover settled, unarchived `session-local` background subagents whose
   * live parent has not yet received a durable `subagent-settled:` inbox wake.
   * Used by startup host recovery so even a crash between terminal commit and
   * parent inbox admission still converges to exactly one wakeup.
   */
  export function listUnreconciledSettledBackgroundSubagents(projectID?: string): Array<{
    projectID: string
    directory: string
    childSessionID: string
  }> {
    return Database.readSnapshot((db) =>
      db.all<{ projectID: string; directory: string; childSessionID: string }>(sql`
        SELECT
          child.project_id AS projectID,
          COALESCE(
            NULLIF(trim(json_extract(child.metadata, '$.delegation.parentDirectory')), ''),
            parent.directory,
            child.directory
          ) AS directory,
          child.id AS childSessionID
        FROM ${SessionTable} AS child
        INNER JOIN ${SessionTable} AS parent
          ON parent.id = child.parent_id
          AND parent.project_id = child.project_id
        WHERE child.parent_id IS NOT NULL
          AND (${projectID ?? null} IS NULL OR child.project_id = ${projectID ?? null})
          AND child.time_archived IS NULL
          AND parent.time_archived IS NULL
          AND parent.kind IN ('assistant', 'mission')
          AND ${sessionNotDeletedSql(sql`child.id`)}
          AND ${sessionNotDeletedSql(sql`parent.id`)}
          AND json_extract(child.metadata, '$.delegation.kind') = 'session-local'
          AND json_extract(child.metadata, '$.delegation.background') = 1
          AND NOT EXISTS (
            SELECT 1
            FROM message AS open_msg
            WHERE open_msg.session_id = child.id
              AND ${sql`json_extract(open_msg.data, '$.role') = 'assistant'`}
              AND ${sql`json_extract(open_msg.data, '$.time.completed') IS NULL`}
              AND ${sql`json_extract(open_msg.data, '$.copySources') IS NULL`}
          )
          AND COALESCE((
            SELECT COALESCE(json_extract(latest_done.data, '$.error.name'), '')
            FROM message AS latest_done
            WHERE latest_done.session_id = child.id
              AND json_extract(latest_done.data, '$.role') = 'assistant'
              AND json_extract(latest_done.data, '$.time.completed') IS NOT NULL
              AND json_extract(latest_done.data, '$.copySources') IS NULL
            ORDER BY latest_done.time_created DESC, latest_done.id DESC
            LIMIT 1
          ), '__none__') NOT IN ('__none__', 'MessageAbortedError')
          AND NOT EXISTS (
            SELECT 1
            FROM session_inbox_item AS wake_item
            WHERE wake_item.session_id = parent.id
              AND wake_item.source_kind = 'subagent'
              AND wake_item.request_id = 'subagent-settled:' || child.id || ':' || (
                SELECT latest_done.id
                FROM message AS latest_done
                WHERE latest_done.session_id = child.id
                  AND json_extract(latest_done.data, '$.role') = 'assistant'
                  AND json_extract(latest_done.data, '$.time.completed') IS NOT NULL
                  AND json_extract(latest_done.data, '$.copySources') IS NULL
                ORDER BY latest_done.time_created DESC, latest_done.id DESC
                LIMIT 1
              )
          )
      `),
    )
  }

  export async function reconcileProjectSettledBackgroundSubagents(projectID: string): Promise<void> {
    const candidates = listUnreconciledSettledBackgroundSubagents(projectID)
    for (const candidate of candidates) {
      await reconcileSubagentSettlement({ childSessionID: candidate.childSessionID }).catch((error) => {
        log.debug("settled background subagent reconciliation skipped", {
          childSessionID: candidate.childSessionID,
          error: error instanceof Error ? error.message : String(error),
        })
      })
    }
  }

  type ProcessExit = BackgroundProcessExit | PersistentShellBackgroundSettledEvent
  type ProcessOrigin = { directory: string; originMessageID: string; openedEventID: string | undefined }

  export function bindProcessSettlement(
    { sessionID, messageID }: { sessionID: string; messageID: string },
    handedOff?: () => boolean,
  ) {
    const origin = {
      directory: Instance.directory,
      originMessageID: messageID,
      openedEventID: currentMissionExecutionClosure(sessionID)?.eventID,
    }
    return (event: ProcessExit) => {
      if (handedOff && !handedOff()) return
      return notifyProcessSettled(origin, event)
    }
  }

  function notifyProcessSettled(origin: ProcessOrigin, event: ProcessExit) {
    const { sessionID, exitCode, termination } = "snapshot" in event ? event.snapshot : event
    const shell = "shellID" in event
    const processID = shell ? `shell:${event.shellID}` : event.snapshot.id
    const requestID = shell
      ? `${SHELL_WAKE_PREFIX}${event.shellID}:${event.commandID}`
      : PROCESS_WAKE_PREFIX + processID
    let collected = false
    publish({
      ...origin, sessionID, requestID,
      isConsumed: () => collected,
      message: () => {
        // The exit is durable evidence even when the handle changed during publication.
        const preview = boundedPreview(event.outputTail)
        const lines = [
          `<background_process_settled process_id="${processID}" exit_code="${exitCode ?? "null"}" origin_message_id="${origin.originMessageID}"${shell ? ` command_id="${event.commandID}"` : ""}>`,
          "Process notification for an earlier command. Compare this exit and output with the tool results and updates already delivered for that command.",
          "Act on new results, failures or unfinished work. If the outcome was already reported and nothing changed, avoid repeating the update.",
          termination === "timeout"
            ? `The background lease expired for ${processID} (exit code ${exitCode ?? "unavailable"}).`
            : shell
              ? `Background command in persistent shell ${processID} finished with exit code ${exitCode ?? "null"} (cwd=${event.cwd}).`
              : `Background process ${processID} (${event.snapshot.description || event.snapshot.command}) exited with code ${exitCode ?? "null"}.`,
          ...(preview ? [`Output tail (may overlap earlier reads):\n${preview}`] : []),
          !event.isCurrent()
            ? "This handle no longer identifies the completed command."
            : shell
              ? event.closed
                ? `Call process(action="output", process_id="${processID}") to read retained output. This shell closed. Reusing its name starts a new shell.`
                : `Call process(action="output", process_id="${processID}") if you need earlier retained output, or continue running commands on shell_id="${event.shellID}".`
              : `Call process(action="output", process_id="${processID}") if you need full retained output.`,
          "</background_process_settled>",
        ]
        return {
          sourceKind: "tool_context",
          author: "process",
          parts: [{ type: "text", text: lines.join("\n") }],
          metadata: {
            backgroundWakeup: {
              ...(shell
                ? { kind: "persistent_shell", shellID: event.shellID, commandCount: event.commandCount,
                    commandID: event.commandID, closed: event.closed }
                : { kind: "process" }),
              processID, exitCode,
              ...(termination && { termination }),
            },
          },
        }
      },
    })
    return () => {
      if (collected) return
      collected = true
      retireToolWake(sessionID, requestID)
    }
  }
}
