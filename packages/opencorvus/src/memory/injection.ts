import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { EffectiveConfig } from "@/config/effective"
import type { Config } from "@/config/config"
import { MemoryFileTable } from "@/memory/memory.sql"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { ProjectMemory } from "@/memory/project-memory"
import { SessionRolloutMemory } from "@/memory/rollout-summary"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { ProviderError } from "@/provider/error"
import { Database, and, eq, notInArray } from "@/storage/db"
import { Log } from "@/util/log"
import { AsyncLruCache } from "@/util/lru-cache"
import { decodeUtf8Prefix } from "@/util/utf8"

const WORKSPACE_MEMORY_MAX_LINES = 200
const WORKSPACE_MEMORY_MAX_BYTES = 25 * 1024

const workspaceMemoryWriteLocks = new Map<string, Promise<void>>()

async function withWorkspaceMemoryLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(filePath)
  const previous = workspaceMemoryWriteLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => current)
  workspaceMemoryWriteLocks.set(key, tail)
  await previous
  try {
    return await fn()
  } finally {
    release()
    if (workspaceMemoryWriteLocks.get(key) === tail) {
      workspaceMemoryWriteLocks.delete(key)
    }
  }
}

function truncateUtf8Bytes(text: string, maxBytes: number): { value: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8")
  if (buf.byteLength <= maxBytes) return { value: text, truncated: false }
  return { value: decodeUtf8Prefix(buf, maxBytes), truncated: true }
}

export namespace MemoryInjection {
  const log = Log.create({ service: "memory.injection" })

  // Freeze per-session memory prompt sections once per (sessionID, projectID,
  // memoryToolAvailable) so Project MEMORY.MD updates mid-session never mutate
  // the leading static KV prefix or force a trailing developer message. Cleared
  // on Session.remove, Compaction checkpoint publication, and Instance disposal.
  const MAX_SESSION_MEMORY_SNAPSHOTS = 256
  const sessionMemoryState = createInstanceState(
    () => new AsyncLruCache<string, string | null>(MAX_SESSION_MEMORY_SNAPSHOTS),
    async (current) => current.clear(),
    "session-memory-prompt-section",
  )

  export function clearSession(sessionID: string) {
    const prefix = `${sessionID}\0`
    for (const { state: current } of sessionMemoryState.inspectAll()) {
      for (const key of current.keys()) {
        if (key.startsWith(prefix)) current.delete(key)
      }
    }
  }

  const MEMORY_AUTHORITY_NOTE = `## Memory Policy

Memory is frozen background context, not execution authority (rules belong in AGENTS.md). Derive work and live progress from the delivered conversation, latest explicit user corrections, Session checkpoint, and tool outputs. Report saved status only with current evidence from the named store.`

  const MEMORY_TOOL_POLICY = `${MEMORY_AUTHORITY_NOTE}
\`memory\` reads Session/Project MEMORY.MD, Global USER_MEMORY.MD, and session rollout summaries. Background organization runs independently of semantic note writes. When continuing prior work or matching a \`rollout:<sessionID>\` entry in Project MEMORY.MD, call \`rollout_read\` (or \`rollout_search\` / \`rollout_list\`) for full verified handoff evidence, and re-verify volatile code state with codebase tools. Use \`global_note\` only for cross-project user preferences (\`global_read\` to inspect). For current conventions, use \`search\` with a short distinctive term. Compare notes and any \`projectDocument\` excerpt (full text via \`get\`/\`project_read\`), following the latest applicable explicit correction. Reuse \`kind\`+\`key\` for edits. Never organize Project MEMORY.MD yourself or store secrets.`

  export async function readWorkspaceMemoryMarkdown(workspaceRoot?: string): Promise<string | null> {
    let root = workspaceRoot
    if (!root) {
      try {
        root = Instance.directory
      } catch {
        return null
      }
    }
    const filePath = path.join(root, ".opencorvus", "MEMORY.md")
    let raw: string
    try {
      raw = await readFile(filePath, "utf8")
    } catch {
      return null
    }
    const trimmed = raw.trim()
    if (!trimmed) return null
    const allLines = trimmed.split(/\r?\n/)
    const slicedLines = allLines.slice(0, WORKSPACE_MEMORY_MAX_LINES)
    const byteBounded = truncateUtf8Bytes(slicedLines.join("\n"), WORKSPACE_MEMORY_MAX_BYTES)
    const bounded = byteBounded.value
    const truncated = allLines.length > WORKSPACE_MEMORY_MAX_LINES || byteBounded.truncated
    const safe = ProviderError.redactSensitiveProviderText(bounded)
    return [
      "## Workspace .opencorvus/MEMORY.md",
      "",
      safe,
      ...(truncated
        ? [
            "",
            `[Truncated to first ${WORKSPACE_MEMORY_MAX_LINES} lines / ${WORKSPACE_MEMORY_MAX_BYTES} bytes; read .opencorvus/MEMORY.md for full notes.]`,
          ]
        : []),
    ].join("\n")
  }

  /** Append one deduplicated, secret-redacted lesson into human-editable `.opencorvus/MEMORY.md`. */
  export async function appendWorkspaceMemoryEntry(input: {
    entry: string
    section?: string
    workspaceRoot?: string
  }): Promise<{ filePath: string; written: boolean; deduplicated: boolean }> {
    let root = input.workspaceRoot
    if (!root) {
      root = Instance.directory
    }
    const ocDir = path.join(root, ".opencorvus")
    const filePath = path.join(ocDir, "MEMORY.md")
    const cleaned = ProviderError.redactSensitiveProviderText(input.entry.trim()).replace(/\r?\n/g, " ")
    if (!cleaned) {
      return { filePath, written: false, deduplicated: false }
    }
    const bullet = cleaned.startsWith("- ") ? cleaned : `- ${cleaned}`
    return withWorkspaceMemoryLock(filePath, async () => {
      let existing = ""
      try {
        existing = await readFile(filePath, "utf8")
      } catch {
        existing = "# Workspace Memory\n\n"
      }
      const normalizedLines = new Set(existing.split(/\r?\n/).map((line) => line.trim()))
      if (normalizedLines.has(bullet.trim())) {
        return { filePath, written: false, deduplicated: true }
      }
      await mkdir(ocDir, { recursive: true })
      const heading = input.section ? `## ${input.section.trim()}` : undefined
      let next: string
      if (heading) {
        const lines = existing.replace(/\r\n/g, "\n").split("\n")
        const headingLineIdx = lines.findIndex((line) => line.trim() === heading)
        if (headingLineIdx === -1) {
          const base = existing.replace(/\r\n/g, "\n").trimEnd()
          next = `${base}\n\n${heading}\n${bullet}\n`
        } else {
          lines.splice(headingLineIdx + 1, 0, bullet)
          const joined = lines.join("\n")
          next = joined.endsWith("\n") ? joined : `${joined}\n`
        }
      } else {
        const normalized = existing.endsWith("\n") ? existing : `${existing}\n`
        next = `${normalized}${bullet}\n`
      }
      const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
      try {
        await writeFile(tmpPath, next, "utf8")
        await rename(tmpPath, filePath)
      } catch (error) {
        await unlink(tmpPath).catch(() => undefined)
        throw error
      }
      return { filePath, written: true, deduplicated: false }
    })
  }

  type PromptSectionInput = {
    projectID: string
    sessionID: string
    memoryToolAvailable: boolean
    workspaceRoot?: string
    config?: Config.Info
  }

  export function globalInjectionBudget(config?: Config.Info) {
    const policy = config?.experimental?.memory
    return policy?.global_enabled === false ? null : policy?.global_token_limit ?? GlobalUserMemory.defaultTokenLimit
  }

  export async function systemPromptSection(input: PromptSectionInput): Promise<string | null> {
    const config = input.config ?? await EffectiveConfig.effective({ sessionID: input.sessionID })
    const memoryConfig = config.experimental?.memory
    if (memoryConfig?.enabled === false) return null
    const globalBudget = globalInjectionBudget(config)
    const globalEnabled = globalBudget !== null
    const globalDoc = globalEnabled ? GlobalUserMemory.readForPrompt() : { content: "", revision: 0, tokenCount: 0 }
    const globalSection =
      memoryConfig?.auto_inject === false ||
      !globalEnabled ||
      !globalDoc.content ||
      globalDoc.tokenCount > globalBudget
        ? null
        : ["## Global USER_MEMORY.MD", "", globalDoc.content.trim()].join("\n")
    const document = ProjectMemory.readForPrompt(input.projectID)
    const injectionBudget = memoryConfig?.token_budget ?? document.tokenCount
    const section =
      memoryConfig?.auto_inject === false || !document.content || document.tokenCount > injectionBudget
        ? null
        : ["## Project MEMORY.MD", "", document.content.trim()].join("\n")
    const workspaceMemorySection =
      memoryConfig?.auto_inject === false ? null : await readWorkspaceMemoryMarkdown(input.workspaceRoot)
    const notice = document.notice
      ? [
          "## Project MEMORY.MD attention required",
          "",
          document.notice.message,
          ...(document.notice.status === "capacity_reached"
            ? [
                "Tell the user in your next visible response that Project MEMORY.MD is at capacity and ask whether to run the dedicated Memory Organizer. Do not organize it yourself.",
              ]
            : []),
        ].join("\n")
      : null
    log.info("project memory prompt section assembled", {
      sessionID: input.sessionID,
      recalled: Boolean(globalSection || section || workspaceMemorySection),
      globalMemoryLoaded: Boolean(globalSection),
      workspaceMemoryLoaded: Boolean(workspaceMemorySection),
      revision: document.revision,
      tokenCount: document.tokenCount,
    })
    if (!input.memoryToolAvailable) {
      return (
        [
          globalSection,
          section,
          workspaceMemorySection,
          notice,
          globalSection || section || workspaceMemorySection || notice ? MEMORY_AUTHORITY_NOTE : null,
        ]
          .filter(Boolean)
          .join("\n\n") || null
      )
    }
    const hasSemanticNotes = Boolean(
      Database.use((db) =>
        db
          .select({ id: MemoryFileTable.id })
          .from(MemoryFileTable)
          .where(
            and(
              eq(MemoryFileTable.project_id, input.projectID),
              notInArray(MemoryFileTable.kind, ["project_context", "user_message"]),
            ),
          )
          .limit(1)
          .get(),
      ),
    )
    const hasRolloutSummaries = SessionRolloutMemory.list(input.projectID, { limit: 1 }).length > 0
    if (
      !globalDoc.content &&
      !document.content &&
      !workspaceMemorySection &&
      !notice &&
      !hasSemanticNotes &&
      !hasRolloutSummaries
    ) {
      // Zero static context tax on fresh projects with no global/project memory,
      // no workspace `.opencorvus/MEMORY.md`, no notices, no rollouts, and no semantic notes.
      return null
    }
    const globalPointer =
      !globalSection && globalEnabled && globalDoc.content
        ? `Global USER_MEMORY.MD is available through memory.global_read but was not auto-injected (${globalDoc.tokenCount} tokens; global budget ${globalBudget}).`
        : null
    if (!section) {
      const pointer = document.content
        ? `Project MEMORY.MD is available through memory.project_read but was not auto-injected (${document.tokenCount} tokens; injection budget ${injectionBudget}).`
        : null
      return [globalSection ?? globalPointer, pointer, workspaceMemorySection, notice, MEMORY_TOOL_POLICY]
        .filter(Boolean)
        .join("\n\n")
    }
    return [globalSection ?? globalPointer, section, workspaceMemorySection, notice, MEMORY_TOOL_POLICY]
      .filter(Boolean)
      .join("\n\n")
  }

  /** Session-frozen view of `systemPromptSection` for stable leading-prefix KV caching.
   *  Refreshed automatically on `clearSession(sessionID)` (session disposal or compaction).
   *  Uses true LRU eviction and single-flight cold-load deduplication. */
  export async function sessionPromptSection(input: PromptSectionInput & {
    window?: { key: string; read(): string | null | undefined }
  }): Promise<string | null> {
    const policy = input.config?.experimental?.memory
    if (policy?.enabled === false) return null
    const scope = input.window?.key ?? JSON.stringify([
      input.projectID,
      input.memoryToolAvailable,
      input.workspaceRoot,
      policy?.auto_inject,
      policy?.token_budget,
      globalInjectionBudget(input.config),
    ])
    const cacheKey = `${input.sessionID}\0${scope}`
    return sessionMemoryState().load(cacheKey, async () => {
      const stored = input.window?.read()
      return stored === undefined ? systemPromptSection(input) : stored
    })
  }
}
