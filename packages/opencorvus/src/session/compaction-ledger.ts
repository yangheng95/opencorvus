import { Message } from "./message"
import { reusableReadPaths } from "./attachment-index"
import { Snapshot } from "@/snapshot"
import { Patch } from "@/patch"
import { shellTermination, type ShellTermination } from "@opencorvus-ai/util/shell-result"
import { sliceUtf16 } from "@/util/utf8"
import { LruCache } from "@/util/lru-cache"
import { canonicalWireSha256 } from "@/util/canonical-digest"
import { toolFailureModelText } from "./tool-failure-cause"
import { inspectedImagePaths, readInputPaths, returnedReadPaths, scriptReadPaths } from "./tool-input-norm"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { SubagentRuntime } from "@/runtime/subagent-runtime"

export function patchEvidence(messages: Message.WithParts[]) {
  const lines: string[] = []
  for (const msg of messages) {
    for (const part of msg.parts) {
      if (part.type !== "patch") continue
      lines.push(`- ${Snapshot.formatPatchEvidence(part)}`)
    }
  }
  return lines.length ? ["<patch-evidence>", ...lines, "</patch-evidence>"].join("\n") : undefined
}

export interface DeterministicExecutionLedger {
  readonly filesRead: ReadonlyArray<{ path: string; reads: number }>
  readonly filesMutated: readonly string[]
  readonly recentCommands: ReadonlyArray<{
    command: string
    exit: number | null | "error" | "refused"
    termination?: ShellTermination
    shellID?: string
    background?: boolean
    tty?: boolean
  }>
  readonly unresolvedErrors: ReadonlyArray<{ tool: string; target: string; detail: string }>
  readonly activeBackgroundProcesses: ReadonlyArray<{ id: string; pid: number | null; tty: boolean; command: string }>
  readonly activePersistentShells: ReadonlyArray<{
    shellID: string
    cwd: string
    commandCount: number
    busy?: boolean
    lastExitCode?: number | null
  }>
  readonly managedSubagents: ReadonlyArray<{
    sessionID: string
    agentID: string
    status: string
    title?: string
    readOnly?: boolean
  }>
}

function failureLabel(part: Message.ToolPart, rec: Record<string, unknown>): string {
  if (typeof rec.filePath === "string" && rec.filePath) return rec.filePath
  if (typeof rec.path === "string" && rec.path) return rec.path
  if (part.tool === "apply_patch" && typeof rec.patchText === "string") {
    try {
      return Patch.parsePatch(rec.patchText).hunks[0]?.path ?? part.callID
    } catch {
      return part.callID
    }
  }
  if (typeof rec.command === "string" && rec.command) return sliceUtf16(rec.command.trim(), 0, 120)
  if (typeof rec.pattern === "string" && rec.pattern) return rec.pattern
  if (typeof rec.url === "string" && rec.url) return rec.url
  if (typeof rec.action === "string" && rec.action) return rec.action
  return part.callID
}

export function extractDeterministicExecutionLedger(input: {
  sessionID: string
  selectedHead: readonly Message.WithParts[]
}): DeterministicExecutionLedger {
  const fileLimit = 40
  const readCounts = new Map<string, { path: string; reads: number }>()
  const writes = new LruCache<string, true>(fileLimit)
  const commands: Array<DeterministicExecutionLedger["recentCommands"][number]> = []
  const unresolvedByKey = new Map<string, DeterministicExecutionLedger["unresolvedErrors"][number]>()

  for (const msg of input.selectedHead) {
    for (const part of msg.parts) {
      if (part.type === "patch") {
        for (const f of part.files) {
          if (typeof f === "string" && f) writes.set(f, true)
        }
        continue
      }
      if (part.type !== "tool") continue
      const toolInput =
        part.state.input && typeof part.state.input === "object" && !Array.isArray(part.state.input)
          ? (part.state.input as Record<string, unknown>)
          : {}
      const state = part.state
      if (state.status !== "completed" && state.status !== "error") continue
      const changes = Message.observedFileChanges(part)
      for (const change of changes ?? []) {
        writes.set(change.filePath, true)
        if (change.movePath) writes.set(change.movePath, true)
      }

      if (state.status === "error" || unresolvedByKey.size) {
        // Labels are lossy. Only an identical invocation can supersede a failed attempt.
        const key = canonicalWireSha256("compaction-tool-call", [part.tool, state.input])
        unresolvedByKey.delete(key)
        if (state.status === "error") unresolvedByKey.set(key, {
          tool: part.tool,
          target: failureLabel(part, toolInput),
          detail: sliceUtf16(toolFailureModelText(part, state, changes), 0, 240),
        })
      }

      if ((part.tool === "read" || part.tool === "vision_inspect" || part.tool === "run_script") && state.status === "completed") {
        const paths = part.tool === "run_script" ? scriptReadPaths(state.metadata)
          : part.tool === "vision_inspect" ? inspectedImagePaths(state.metadata)
          : returnedReadPaths(readInputPaths(toolInput, state.metadata.redirectedReadPaths), state.metadata.missingIndexes)
        const bound = reusableReadPaths(part, state, paths)
        for (const file of paths) {
          if (typeof file !== "string" || !file) continue
          // Count by the executed path, but expose the latest reusable receipt.
          const prior = readCounts.get(file)
          if (prior) readCounts.delete(file)
          readCounts.set(file, { path: bound?.get(file) ?? prior?.path ?? file, reads: (prior?.reads ?? 0) + 1 })
        }
      } else if (part.tool === "bash") {
        // A before-hook may have rewritten the command. Pair each result with its own receipt.
        const reported = state.status === "completed" ? state.metadata.command : toolInput.command
        const command = typeof reported === "string" ? sliceUtf16(reported.trim(), 0, 160) : ""
        if (!command) continue
        if (state.status === "error" || state.metadata.refused === true) {
          commands.push({ command, exit: state.status === "error" ? "error" : "refused" })
          continue
        }
        const meta = state.metadata
        const termination = shellTermination(meta)
        commands.push({
          command,
          exit: typeof meta.exit === "number" ? meta.exit : null,
          ...(termination && { termination }),
          ...(typeof meta.shell_id === "string" && meta.shell_id ? { shellID: meta.shell_id } : {}),
          ...(meta.background === true ? { background: true } : {}),
          ...(meta.tty === true ? { tty: true } : {}),
        })
      }
    }
  }

  const activeBackgroundProcesses = BackgroundProcessRegistry.list(input.sessionID)
    .filter((proc) => proc.status === "running")
    .map((proc) => ({
      id: proc.id,
      pid: proc.pid,
      tty: proc.tty,
      command: sliceUtf16(proc.command, 0, 140),
    }))

  const activePersistentShells = PersistentShellRegistry.list(input.sessionID).map((sh) => ({
    shellID: sh.shellID,
    cwd: sh.cwd,
    commandCount: sh.commandCount,
    busy: sh.busy,
    lastExitCode: sh.lastExitCode ?? null,
  }))

  const managedSubagents = SubagentRuntime.listManagedRuns(input.sessionID).map((run) => ({
    sessionID: run.sessionID,
    agentID: run.agent,
    status: run.status,
    title: sliceUtf16(run.title, 0, 120),
    readOnly: run.readOnly,
  }))

  const filesRead: Array<DeterministicExecutionLedger["filesRead"][number]> = []
  let skip = readCounts.size - fileLimit
  for (const row of readCounts.values()) {
    if (skip-- > 0) continue
    filesRead.push(row)
  }
  return {
    filesRead,
    filesMutated: Array.from(writes.entries(), ([path]) => path),
    recentCommands: commands.slice(-12),
    unresolvedErrors: [...unresolvedByKey.values()].slice(-10),
    activeBackgroundProcesses,
    activePersistentShells,
    managedSubagents,
  }
}

export function formatDeterministicExecutionLedger(ledger: DeterministicExecutionLedger): string | undefined {
  const sections: string[] = []
  if (ledger.filesRead.length > 0) {
    sections.push(
      "Paths returned by read (pages or snapshots may be partial):",
      ...ledger.filesRead.map((item) => `- ${item.path}${item.reads > 1 ? ` (read ${item.reads}x)` : ""}`),
    )
  }
  if (ledger.filesMutated.length > 0) {
    sections.push("Files modified or written:", ...ledger.filesMutated.map((p) => `- ${p}`))
  }
  if (ledger.recentCommands.length > 0) {
    sections.push(
      "Recent shell commands & outcomes:",
      ...ledger.recentCommands.map((cmd) => {
        const tags = [
          ...(cmd.termination ? [`termination=${cmd.termination}`] : []),
          cmd.exit === "refused" ? "refused" : `exit=${cmd.exit ?? "unreported"}`,
          ...(cmd.shellID ? [`shell_id=${cmd.shellID}`] : []),
          ...(cmd.background ? ["background=true"] : []),
          ...(cmd.tty ? ["tty=true"] : []),
        ].join(", ")
        return `- [${tags}] ${cmd.command}`
      }),
    )
  }
  if (ledger.unresolvedErrors.length > 0) {
    sections.push(
      "Tool failures with no later completed call using the same arguments in this range:",
      ...ledger.unresolvedErrors.map((err) => `- ${err.tool} (${err.target}): ${err.detail}`),
    )
  }
  if (ledger.activeBackgroundProcesses.length > 0) {
    sections.push(
      "Live background processes (still running in BackgroundProcessRegistry):",
      ...ledger.activeBackgroundProcesses.map(
        (proc) => `- process_id=${proc.id} (pid=${proc.pid ?? "unknown"}, tty=${proc.tty}): ${proc.command}`,
      ),
    )
  }
  if (ledger.activePersistentShells.length > 0) {
    sections.push(
      "Live persistent shell sessions (still active in PersistentShellRegistry):",
      ...ledger.activePersistentShells.map(
        (sh) =>
          `- shell_id=${sh.shellID} (cwd=${sh.cwd}, busy=${sh.busy === true}, last_exit=${
            sh.lastExitCode ?? "n/a"
          }, commands=${sh.commandCount})`,
      ),
    )
  }
  if (ledger.managedSubagents.length > 0) {
    sections.push(
      "Managed child subagent sessions:",
      ...ledger.managedSubagents.map(
        (sub) =>
          `- session_id=${sub.sessionID} (agent=${sub.agentID}, status=${sub.status}${
            sub.readOnly !== undefined ? `, read_only=${sub.readOnly}` : ""
          })${sub.title ? `: ${sub.title}` : ""}`,
      ),
    )
  }
  if (sections.length === 0) return undefined
  return ["<deterministic-execution-ledger>", ...sections, "</deterministic-execution-ledger>"].join("\n")
}
