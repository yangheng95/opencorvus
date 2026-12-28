import { globalMemoryPolicy, memoryPolicy } from "./policy"
import { createReadStream } from "node:fs"
import path from "node:path"
import { EffectiveConfig } from "@/config/effective"
import type { Config } from "@/config/config"
import { MemoryFileTable } from "@/memory/memory.sql"
import * as GlobalUserMemory from "@/memory/global-user-memory-facts"
import { ProjectMemory } from "@/memory/project-memory"
import * as SessionRolloutMemory from "@/memory/rollout-summary-facts"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { sanitizeMemoryText } from "./sanitize-text"
import { Database, and, eq, notInArray } from "@/storage/db"
import { Log } from "@/util/log"
import { AsyncLruCache } from "@/util/lru-cache"
import { decodeUtf8Prefix } from "@/util/utf8"
import z from "zod"

const WORKSPACE_MEMORY_MAX_LINES = 200
const WORKSPACE_MEMORY_MAX_BYTES = 25 * 1024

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
\`memory\` reads Session/Project MEMORY.MD, Global USER_MEMORY.MD, and session rollout summaries. Background organization runs independently of semantic note writes. When continuing prior work or matching a \`rollout:<sessionID>\` entry in Project MEMORY.MD, call \`rollout_read\` (or \`rollout_search\` / \`rollout_list\`) for full verified handoff evidence, and re-verify volatile code state with codebase tools. Use \`global_note\` only for cross-project user preferences (\`global_read\` to inspect). For a new task, verifying a standing convention includes checking the Project MEMORY.MD text supplied here. Use that evidence directly, including when a procedure asks you to verify the convention. Recheck the store after a project_memory_update, a conflict, an explicit refresh request, or when a fact is missing. Search for the specific fact and read only the relevant excerpt or page. Follow the latest applicable explicit correction. Reuse \`kind\`+\`key\` for edits. Never organize Project MEMORY.MD yourself or store secrets.`

  export async function readWorkspaceMemoryMarkdown(workspaceRoot?: string, signal?: AbortSignal): Promise<string | null> {
    let root = workspaceRoot
    if (!root) {
      try {
        root = Instance.directory
      } catch {
        return null
      }
    }
    const filePath = path.join(root, ".opencorvus", "MEMORY.md")
    let rawBytes: Buffer
    try {
      signal?.throwIfAborted()
      const chunks: Buffer[] = []
      // Inclusive end gives us one byte of lookahead for the truncation notice.
      for await (const chunk of createReadStream(filePath, { end: WORKSPACE_MEMORY_MAX_BYTES, signal })) {
        signal?.throwIfAborted()
        chunks.push(chunk)
      }
      rawBytes = Buffer.concat(chunks)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
      throw error
    }
    const byteOverflow = rawBytes.byteLength > WORKSPACE_MEMORY_MAX_BYTES
    const raw = rawBytes.toString("utf8")
    const prefixBounded = truncateUtf8Bytes(raw, WORKSPACE_MEMORY_MAX_BYTES)
    const trimmed = prefixBounded.value.trim()
    if (!trimmed) return null
    const allLines = trimmed.split(/\r?\n/)
    const slicedLines = allLines.slice(0, WORKSPACE_MEMORY_MAX_LINES)
    const byteBounded = truncateUtf8Bytes(slicedLines.join("\n"), WORKSPACE_MEMORY_MAX_BYTES)
    const bounded = byteBounded.value
    const truncated = byteOverflow || allLines.length > WORKSPACE_MEMORY_MAX_LINES || prefixBounded.truncated || byteBounded.truncated
    const safe = sanitizeMemoryText(bounded)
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

  type MemoryScope = {
    projectID: string
    memoryToolAvailable: boolean
    workspaceRoot?: string
  }

  type PromptSectionInput = MemoryScope & { sessionID: string; config?: Config.Info }

  export function globalInjectionBudget(config?: Config.Info) {
    const policy = globalMemoryPolicy(config?.experimental?.memory)
    return policy.enabled ? policy.tokenLimit : null
  }

  function projectPromptDocument(projectID: string, config: Config.Info) {
    const memory = config.experimental?.memory
    const document = ProjectMemory.readForPrompt(projectID)
    const injectionBudget = memory?.token_budget ?? document.tokenCount
    const included = memoryPolicy(memory).injection &&
      !!document.content && document.tokenCount <= injectionBudget
    return { document, injectionBudget, included }
  }

  // The persisted prefix is the only copy of an admitted window after restart.
  // Index the actual slices so headings inside user Markdown cannot add sources.
  const sourceIndex = "Memory sources (start, length, revision): "
  const range = z.tuple([z.int().nonnegative(), z.int().nonnegative(), z.int().nonnegative().nullable()])
  const ranges = z.strictObject({
    global_memory: range.optional(),
    project_memory: range.optional(),
    workspace_memory: range.optional(),
  })

  export function admittedDocuments(section: string | null) {
    if (!section) return []
    const start = section.lastIndexOf("\n") + 1
    if (!section.startsWith(sourceIndex, start)) return undefined
    const index = ranges.parse(JSON.parse(section.slice(start + sourceIndex.length)))
    return (["global_memory", "project_memory", "workspace_memory"] as const).flatMap(source => {
      const entry = index[source]
      if (!entry) return []
      const [offset, length, revision] = entry
      if (offset + length > start) throw new Error("Invalid memory source range")
      return [{ source, text: section.slice(offset, offset + length), revision }]
    })
  }

  export async function systemPromptSection(
    input: PromptSectionInput | (MemoryScope & { sessionID?: string; config: Config.Info }),
    signal?: AbortSignal,
  ): Promise<string | null> {
    const config = input.config ?? await EffectiveConfig.effective({ sessionID: input.sessionID })
    const memoryConfig = config.experimental?.memory
    if (!memoryPolicy(memoryConfig).enabled) return null
    const globalBudget = globalInjectionBudget(config)
    const globalEnabled = globalBudget !== null
    const globalDoc = globalEnabled ? GlobalUserMemory.readForPrompt() : { content: "", revision: 0, tokenCount: 0 }
    const globalText =
      memoryConfig?.auto_inject === false ||
      !globalEnabled ||
      !globalDoc.content ||
      globalDoc.tokenCount > globalBudget
        ? null
        : globalDoc.content.trim()
    const { document, injectionBudget, included } = projectPromptDocument(input.projectID, config)
    const projectText = included ? document.content.trim() : null
    const workspaceMemorySection =
      memoryConfig?.auto_inject === false ? null : await MemoryInjection.readWorkspaceMemoryMarkdown(input.workspaceRoot, signal)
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
      recalled: Boolean(globalText || projectText || workspaceMemorySection),
      globalMemoryLoaded: Boolean(globalText),
      workspaceMemoryLoaded: Boolean(workspaceMemorySection),
      revision: document.revision,
      tokenCount: document.tokenCount,
    })
    if (!input.memoryToolAvailable && !globalText && !projectText && !workspaceMemorySection && !notice) return null
    if (!globalDoc.content && !document.content && !workspaceMemorySection && !notice) {
      // An otherwise empty project only needs the policy when it has something to look up.
      const available = Database.readSnapshot(db =>
        db.select({ id: MemoryFileTable.id }).from(MemoryFileTable).where(and(
          eq(MemoryFileTable.project_id, input.projectID),
          notInArray(MemoryFileTable.kind, ["project_context", "user_message"]),
        )).limit(1).get() || SessionRolloutMemory.hasVisibleInProject(db, input.projectID),
      )
      if (!available) return null
    }
    let section = ""
    const index: z.infer<typeof ranges> = {}
    function append(text: string) {
      if (section) section += "\n\n"
      const start = section.length
      section += text
      return start
    }
    if (globalText) {
      append("## Global USER_MEMORY.MD")
      index.global_memory = [append(globalText), globalText.length, globalDoc.revision]
    } else if (input.memoryToolAvailable && globalEnabled && globalDoc.content) {
      append(`Global USER_MEMORY.MD is available through memory.global_read but was not auto-injected (${globalDoc.tokenCount} tokens; global budget ${globalBudget}).`)
    }
    if (projectText) {
      append("## Project MEMORY.MD")
      index.project_memory = [append(projectText), projectText.length, document.revision]
    } else if (input.memoryToolAvailable && document.content) {
      append(`Project MEMORY.MD is available through memory.project_read but was not auto-injected (${document.tokenCount} tokens; injection budget ${injectionBudget}).`)
    }
    if (workspaceMemorySection) {
      index.workspace_memory = [append(workspaceMemorySection), workspaceMemorySection.length, null]
    }
    if (notice) append(notice)
    append(input.memoryToolAvailable ? MEMORY_TOOL_POLICY : MEMORY_AUTHORITY_NOTE)
    if (memoryConfig?.auto_inject !== false) append(sourceIndex + JSON.stringify(index))
    return section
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
