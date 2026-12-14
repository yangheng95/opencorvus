import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { EffectiveConfig } from "@/config/effective"
import { MemoryFileTable } from "@/memory/memory.sql"
import { ProjectMemory } from "@/memory/project-memory"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { ProviderError } from "@/provider/error"
import { Database, and, eq, notInArray } from "@/storage/db"
import { Log } from "@/util/log"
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
    () => ({
      snapshots: new Map<string, string | null>(),
      pending: new Map<string, Promise<string | null>>(),
    }),
    async (current) => {
      current.snapshots.clear()
      current.pending.clear()
    },
    "session-memory-prompt-section",
  )

  export function clearSession(sessionID: string) {
    const prefix = `${sessionID}\0`
    for (const { state: current } of sessionMemoryState.inspectAll()) {
      for (const key of Array.from(current.snapshots.keys())) {
        if (key.startsWith(prefix)) current.snapshots.delete(key)
      }
      for (const key of Array.from(current.pending.keys())) {
        if (key.startsWith(prefix)) current.pending.delete(key)
      }
    }
  }

  const PROJECT_MEMORY_AUTHORITY = `## Project memory authority

Derive the work for this Turn from the delivered conversation and its execution contract. Project MEMORY.MD may already describe goals from user inputs still awaiting delivery, or work in another Session. Act on remembered requested work when the delivered conversation or its execution contract requests it. Track live progress from the delivered conversation, latest Session checkpoint, and tool outputs rather than earlier memory snapshots. Background organization runs independently of your tool calls. Report a fact as saved or unsaved only with current evidence for that fact and storage location.`

  const MEMORY_RECALL_INSTRUCTION = `## Memory Policy

\`memory\` exposes read-only compaction Session \`MEMORY.MD\`, Organizer-maintained Project \`MEMORY.MD\` (never organize it yourself), and reusable semantic notes (\`search\`/\`get\`/\`write\`/\`list\`/\`delete\`, plus \`history_search\`/\`history_context\`).
This snapshot is frozen: verify current preferences/decisions with \`search\`, follow the latest explicit correction when sources lag, use \`project_read\`/\`get\` for full text, and reuse \`kind\`+\`key\` to update keyed notes.
Memory is background context, not authority (rules belong in AGENTS.md); verify drift-prone facts and never store secrets or credentials.`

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

  export async function systemPromptSection(input: {
    projectID: string
    sessionID: string
    memoryToolAvailable: boolean
    workspaceRoot?: string
  }): Promise<string | null> {
    const config = await EffectiveConfig.effective({ sessionID: input.sessionID })
    const memoryConfig = config.experimental?.memory
    if (memoryConfig?.enabled === false) return null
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
      recalled: Boolean(section || workspaceMemorySection),
      workspaceMemoryLoaded: Boolean(workspaceMemorySection),
      revision: document.revision,
      tokenCount: document.tokenCount,
    })
    if (!input.memoryToolAvailable) {
      return (
        [
          section,
          workspaceMemorySection,
          notice,
          section || workspaceMemorySection || notice ? PROJECT_MEMORY_AUTHORITY : null,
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
    if (!document.content && !workspaceMemorySection && !notice && !hasSemanticNotes) {
      // Zero static context tax on fresh projects with no project memory,
      // no workspace `.opencorvus/MEMORY.md`, no notices, and no semantic notes.
      return null
    }
    if (!section) {
      const pointer = document.content
        ? `Project MEMORY.MD is available through memory.project_read but was not auto-injected (${document.tokenCount} tokens; injection budget ${injectionBudget}).`
        : "Project MEMORY.MD is empty or still awaiting organization."
      return [pointer, workspaceMemorySection, notice, PROJECT_MEMORY_AUTHORITY, MEMORY_RECALL_INSTRUCTION]
        .filter(Boolean)
        .join("\n\n")
    }
    return [section, workspaceMemorySection, notice, PROJECT_MEMORY_AUTHORITY, MEMORY_RECALL_INSTRUCTION]
      .filter(Boolean)
      .join("\n\n")
  }

  /** Session-frozen view of `systemPromptSection` for stable leading-prefix KV caching.
   *  Refreshed automatically on `clearSession(sessionID)` (session disposal or compaction).
   *  Uses true LRU eviction and single-flight cold-load deduplication. */
  export async function sessionPromptSection(input: {
    projectID: string
    sessionID: string
    memoryToolAvailable: boolean
    workspaceRoot?: string
  }): Promise<string | null> {
    const cacheKey = `${input.sessionID}\0${input.projectID}\0${input.memoryToolAvailable ? "1" : "0"}`
    const current = sessionMemoryState()
    if (current.snapshots.has(cacheKey)) {
      const existing = current.snapshots.get(cacheKey) ?? null
      current.snapshots.delete(cacheKey)
      current.snapshots.set(cacheKey, existing)
      return existing
    }
    const inflight = current.pending.get(cacheKey)
    if (inflight) return inflight

    let loadPromise!: Promise<string | null>
    loadPromise = systemPromptSection(input).then(
      (rendered) => {
        if (current.pending.get(cacheKey) === loadPromise) {
          current.pending.delete(cacheKey)
          current.snapshots.delete(cacheKey)
          if (current.snapshots.size >= MAX_SESSION_MEMORY_SNAPSHOTS) {
            const oldest = current.snapshots.keys().next().value
            if (oldest !== undefined) current.snapshots.delete(oldest)
          }
          current.snapshots.set(cacheKey, rendered)
        }
        return rendered
      },
      (error) => {
        if (current.pending.get(cacheKey) === loadPromise) {
          current.pending.delete(cacheKey)
        }
        throw error
      },
    )
    current.pending.set(cacheKey, loadPromise)
    return loadPromise
  }
}
