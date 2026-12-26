import { shellTermination } from "@opencorvus-ai/util/shell-result"
import { Identifier } from "@/id/id"
import { sliceUtf16 } from "@/util/utf8"
import { CompactionHandoff } from "./compaction-handoff"
import type { Message } from "./message"
import { readSubagentReport } from "./tool-output-authority"
import { EPHEMERAL_HANDLES_CONTEXT_METADATA_KEY, isHostRuntimeContextPart } from "./runtime-context-part"

export interface LiveEphemeralProcessSummary {
  readonly id: string
  readonly status: "running" | "exited" | "stopped"
  readonly command: string
}

export interface LiveEphemeralShellSummary {
  readonly shellID: string
  readonly cwd: string
  readonly busy: boolean
  readonly commandCount: number
}

export interface LiveEphemeralSubagentSummary {
  readonly sessionID: string
  readonly agent: string
  readonly status: string
}

export function readEphemeralHandlesSnapshot(metadata: Record<string, unknown> | undefined): string | undefined {
  const raw = metadata?.[EPHEMERAL_HANDLES_CONTEXT_METADATA_KEY]
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const snap = (raw as { snapshot?: unknown }).snapshot
  return typeof snap === "string" && snap.length > 0 ? snap : undefined
}

export function buildEphemeralHandlesContextPart(input: {
  sessionID: string
  messageID: string
  snapshot: string
  text: string
}): Message.TextPart {
  return {
    id: Identifier.ascending("part"),
    sessionID: input.sessionID,
    messageID: input.messageID,
    type: "text",
    kind: "context",
    source: "system",
    text: input.text,
    metadata: {
      [EPHEMERAL_HANDLES_CONTEXT_METADATA_KEY]: {
        version: 1,
        snapshot: input.snapshot,
      },
    },
  }
}

/** Inbox admission preserves the sender and places its receipt directly in extra. */
export function backgroundHandoff(user: Message.User) {
  const receipt = user.extra?.backgroundWakeup
  if (user.author === "subagent" && receipt?.kind === "subagent" && typeof receipt.childSessionID === "string") {
    return { kind: "subagent", childSessionID: receipt.childSessionID } as const
  }
  if (user.author === "process" && receipt?.kind === "process" && typeof receipt.processID === "string") {
    return { kind: "process", processID: receipt.processID } as const
  }
  if (user.author === "process" && receipt?.kind === "persistent_shell" && receipt.closed === true &&
      typeof receipt.shellID === "string" && typeof receipt.commandID === "string" && receipt.commandID) {
    return { kind: "persistent_shell", shellID: receipt.shellID, commandID: receipt.commandID } as const
  }
}

/**
 * Deterministic reconciliation between active conversation history and live
 * in-memory registries (`BackgroundProcessRegistry`, `PersistentShellRegistry`,
 * `SubagentRuntime`):
 * 1. After a cold process restart (or idle lease eviction), reports any
 *    ephemeral `bg_*`, `shell:*`, or background `subagent` handles that were
 *    last recorded as active in the visible window but are no longer live in
 *    process memory, so the model does not waste a tool call polling a dead handle.
 * 2. After compaction, surface live handles missing from the retained
 *    receipts. Ordinary prose is not evidence of a resource lifetime.
 */
export function ephemeralHandlesUpdate(input: {
  messages: readonly Message.WithParts[]
  liveProcesses: readonly LiveEphemeralProcessSummary[]
  liveShells: readonly LiveEphemeralShellSummary[]
  resolveSubagents: (referenced: ReadonlySet<string>) => readonly LiveEphemeralSubagentSummary[]
}): { snapshot: string; text: string } | undefined {
  const expectedProcesses = new Set<string>()
  // A delayed close only settles the command observed before this handoff.
  const expectedShells = new Map<string, unknown>()
  const expectedRunningSubagents = new Set<string>()
  const deliveredHandoffs = new Set<string>()
  const observeRunning = (id: string) => {
    deliveredHandoffs.delete(id)
    expectedRunningSubagents.add(id)
  }
  let hasCompactionSummary = false

  for (const msg of input.messages) {
    // Forks copy the transcript, while handles belong to the session that opened them.
    if (msg.info.copySources !== undefined) continue
    if (CompactionHandoff.isCheckpoint(msg)) {
      hasCompactionSummary = true
    }
    if (msg.info.role === "user") {
      const wakeMeta = backgroundHandoff(msg.info)
      if (wakeMeta?.kind === "subagent") {
        // This handoff may predate a resume of the same child. Resolve the current run.
        deliveredHandoffs.add(wakeMeta.childSessionID)
      } else if (wakeMeta?.kind === "process") {
        expectedProcesses.delete(wakeMeta.processID)
      } else if (wakeMeta?.kind === "persistent_shell" && expectedShells.get(wakeMeta.shellID) === wakeMeta.commandID) {
        expectedShells.delete(wakeMeta.shellID)
      }
    }
    for (const part of msg.parts) {
      if (part.type === "text") {
        if (msg.info.role !== "user") continue
        const snapshot = readEphemeralHandlesSnapshot(part.metadata)
        if (!snapshot || !isHostRuntimeContextPart(part)) continue
        // A delivered update may be the only remaining observation after a fold.
        let observed: Record<string, unknown>
        try {
          observed = JSON.parse(snapshot)
        } catch {
          continue
        }
        // Consume each reported loss at its position in the conversation.
        // A later launch can reuse the same name and needs its own notice.
        for (const [lost, live, target] of [
          [observed?.lostProcesses, observed?.unmentionedLiveProcesses, expectedProcesses],
          [observed?.lostShells, observed?.unmentionedLiveShells, expectedShells],
          [observed?.lostSubagents, observed?.unmentionedLiveSubagents, expectedRunningSubagents],
        ] as const) {
          if (Array.isArray(lost)) {
            for (const id of lost) if (typeof id === "string") target.delete(id)
          }
          if (Array.isArray(live)) {
            for (const id of live) {
              if (typeof id !== "string") continue
              if (target === expectedRunningSubagents) observeRunning(id)
              else if (target === expectedShells) expectedShells.set(id, undefined)
              else expectedProcesses.add(id)
            }
          }
        }
        continue
      }
      if (part.type !== "tool" || part.state.status !== "completed") continue
      const meta = (part.state.metadata ?? {}) as Record<string, unknown>

      if (part.tool === "bash" || part.tool === "process") {
        // Refusals echo the requested options without touching a shell.
        if (meta.refused === true) continue
        if (typeof meta.stoppedPersistentShellID === "string") {
          expectedShells.delete(meta.stoppedPersistentShellID)
        } else if (part.tool === "bash") {
          const shellID = typeof meta.shell_id === "string" ? meta.shell_id.trim() : ""
          const processID = typeof meta.process_id === "string" ? meta.process_id.trim() : ""
          if (shellID) expectedShells.set(shellID, meta.commandID)
          else if (meta.background === true && processID && typeof meta.exit !== "number" && !shellTermination(meta)) {
            expectedProcesses.add(processID)
          }
        } else if (Array.isArray(meta.processes) && Array.isArray(meta.persistentShells)) {
          // A complete session listing can outlive the launches that preceded it.
          expectedProcesses.clear()
          expectedShells.clear()
          for (const process of meta.processes) {
            if (process?.status === "running" && typeof process.id === "string") expectedProcesses.add(process.id)
          }
          for (const shell of meta.persistentShells) {
            if (typeof shell?.shellID === "string") expectedShells.set(shell.shellID, shell.commandID)
          }
        } else {
          const snapshot = meta.snapshot as { id?: unknown; status?: unknown; commandID?: unknown } | undefined
          if (typeof snapshot?.id !== "string") continue
          if (snapshot.id.startsWith("shell:")) {
            // An exited command leaves its persistent shell idle.
            const id = snapshot.id.slice("shell:".length)
            if (snapshot.status === "stopped") expectedShells.delete(id)
            else if (snapshot.status === "running" || snapshot.status === "exited") expectedShells.set(id, snapshot.commandID)
          } else if (snapshot.status === "running") expectedProcesses.add(snapshot.id)
          else if (snapshot.status === "exited" || snapshot.status === "stopped") expectedProcesses.delete(snapshot.id)
        }
      } else if (part.tool === "delegate_agent") {
        // Only background launches return a live single-child receipt.
        if (typeof meta.childSessionID === "string") {
          if (meta.background === true) observeRunning(meta.childSessionID)
          else expectedRunningSubagents.delete(meta.childSessionID)
          continue
        }
        // The receipt names the children actually observed after argument
        // normalization and deduplication, including fully settled waits.
        const receipt = readSubagentReport(part.state.output, part.state.metadata)
        if (!receipt || !("subagents" in receipt)) continue
        if (meta.truncated === true && receipt.truncated !== true) continue
        // A retained observation can outlive the launch. Lists are bounded,
        // so only the children named by this receipt change state.
        for (const run of receipt.subagents) {
          if (typeof run?.sessionID !== "string") continue
          if (run.status === "running") observeRunning(run.sessionID)
          else if (run.status === "completed" || run.status === "error" || run.status === "aborted") {
            expectedRunningSubagents.delete(run.sessionID)
          }
        }
      }
    }
  }

  if (!hasCompactionSummary && !expectedProcesses.size && !expectedShells.size && !expectedRunningSubagents.size) return

  // Read a registry once, only if a handle needs reconciliation or a fold may
  // have hidden a launch. Unmatched observations are the lost handles.
  const unmentionedLiveProcesses: LiveEphemeralProcessSummary[] = []
  const unmentionedLiveShells: LiveEphemeralShellSummary[] = []
  const unmentionedLiveSubagents: LiveEphemeralSubagentSummary[] = []
  if (hasCompactionSummary || expectedProcesses.size) {
    for (const proc of input.liveProcesses) {
      if (!expectedProcesses.delete(proc.id) && hasCompactionSummary && proc.status === "running") {
        unmentionedLiveProcesses.push(proc)
      }
    }
  }
  if (hasCompactionSummary || expectedShells.size) {
    for (const shell of input.liveShells) {
      if (!expectedShells.delete(shell.shellID) && hasCompactionSummary) unmentionedLiveShells.push(shell)
    }
  }
  if (hasCompactionSummary || expectedRunningSubagents.size) {
    for (const run of input.resolveSubagents(expectedRunningSubagents)) {
      if (run.status === "aborted") {
        // The current interruption takes precedence over a prior handoff.
        deliveredHandoffs.delete(run.sessionID)
      } else if (!expectedRunningSubagents.delete(run.sessionID) && hasCompactionSummary && run.status === "running") {
        unmentionedLiveSubagents.push(run)
      }
    }
  }
  const lostProcesses = [...expectedProcesses].sort()
  const lostShells = [...expectedShells.keys()].sort()
  const lostSubagents = [...expectedRunningSubagents].filter(id => !deliveredHandoffs.has(id)).sort()

  if (
    lostProcesses.length === 0 &&
    lostShells.length === 0 &&
    lostSubagents.length === 0 &&
    unmentionedLiveProcesses.length === 0 &&
    unmentionedLiveShells.length === 0 &&
    unmentionedLiveSubagents.length === 0
  ) {
    return undefined
  }

  const snapshot = JSON.stringify({
    lostProcesses,
    lostShells,
    lostSubagents,
    unmentionedLiveProcesses: unmentionedLiveProcesses.map((p) => p.id).sort(),
    unmentionedLiveShells: unmentionedLiveShells.map((s) => s.shellID).sort(),
    unmentionedLiveSubagents: unmentionedLiveSubagents.map((s) => s.sessionID).sort(),
  })

  const lines: string[] = ["<ephemeral_handles_update>"]
  if (lostProcesses.length > 0 || lostShells.length > 0 || lostSubagents.length > 0) {
    lines.push(
      "In-memory runtime handles from earlier in this session are no longer active:",
    )
    if (lostProcesses.length > 0) {
      lines.push(`- Terminated background processes (do not poll via process): ${lostProcesses.join(", ")}`)
    }
    if (lostShells.length > 0) {
      lines.push(
        `- Closed persistent shells (re-calling bash with shell_id will start a fresh shell): ${lostShells
          .map((s) => `shell:${s}`)
          .join(", ")}`,
      )
    }
    if (lostSubagents.length > 0) {
      lines.push(
        `- Interrupted background subagent runs (call delegate_agent with action='list' or 'resume' if needed): ${lostSubagents.join(", ")}`,
      )
    }
  }
  if (
    unmentionedLiveProcesses.length > 0 ||
    unmentionedLiveShells.length > 0 ||
    unmentionedLiveSubagents.length > 0
  ) {
    lines.push("Active in-memory runtime handles still running in this session:")
    for (const proc of unmentionedLiveProcesses) {
      lines.push(`- Background process process_id=${proc.id}: ${sliceUtf16(proc.command, 0, 120)}`)
    }
    for (const sh of unmentionedLiveShells) {
      lines.push(
        `- Persistent shell shell_id=${sh.shellID} (cwd=${sh.cwd}, busy=${sh.busy}, commands=${sh.commandCount})`,
      )
    }
    for (const sub of unmentionedLiveSubagents) {
      lines.push(`- Managed subagent session_id=${sub.sessionID} (agent=${sub.agent}, status=${sub.status})`)
    }
  }
  lines.push("</ephemeral_handles_update>")

  return {
    snapshot,
    text: lines.join("\n"),
  }
}
