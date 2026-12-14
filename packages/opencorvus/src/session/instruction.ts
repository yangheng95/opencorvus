import path from "path"
import os from "os"
import { readdir } from "fs/promises"
import { Global } from "../global"
import { Filesystem } from "../util/filesystem"
import { redactInlinePayloads } from "../util/inline-base64"
import { abortAfterAny } from "../util/abort"
import { disposeHttpResponseBody, readHttpResponseBody } from "../util/http-response-body"
import { proxiedFetchInit, resolveNetworkProxy } from "../util/network-proxy"
import { Sandbox } from "../sandbox"
import { EffectiveConfig } from "../config/effective"
import type { Config } from "../config/config"
import { Instance } from "../project/instance"
import { createInstanceState } from "../project/instance-state"
import { Flag } from "@/flag/flag"
import { Log } from "../util/log"
import { Glob } from "../util/glob"
import { Database, eq } from "../storage/db"
import { SessionTable } from "./session.sql"
import type { Message } from "./message"
import { ConfigMarkdown } from "@/config/markdown"

const log = Log.create({ service: "instruction" })

const FILES = ["AGENTS.md", "AGENT.md", "CLAUDE.md"]

function isEnoent(error: unknown) {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT"
}

async function findNamedFilesInDir(
  dir: string,
  filenames: readonly string[],
  options?: { firstOnly?: boolean },
): Promise<string[]> {
  if (filenames.length === 0) return []
  const lowerOrder = filenames.map((name) => name.toLowerCase())
  const byLower = new Map<string, string[]>()
  for (const lower of lowerOrder) {
    if (!byLower.has(lower)) byLower.set(lower, [])
  }

  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (isEnoent(error)) return undefined
    throw error
  })
  if (!entries) return []

  for (const entry of entries) {
    if (!entry.isFile()) continue
    const bucket = byLower.get(entry.name.toLowerCase())
    if (!bucket) continue
    bucket.push(Filesystem.normalizePath(path.join(dir, entry.name)))
  }

  const result: string[] = []
  for (let i = 0; i < filenames.length; i += 1) {
    const bucket = byLower.get(lowerOrder[i]!)
    if (!bucket || bucket.length === 0) continue
    bucket.sort((a, b) => a.localeCompare(b))
    // Preserve exact-case preference when multiple case variants coexist on case-sensitive filesystems.
    const exactPath = Filesystem.normalizePath(path.join(dir, filenames[i]!))
    const exactIndex = bucket.indexOf(exactPath)
    if (exactIndex > 0) {
      bucket.splice(exactIndex, 1)
      bucket.unshift(exactPath)
    }
    if (options?.firstOnly) return [bucket[0]!]
    result.push(...bucket)
  }
  return result
}

async function findNamedFiles(dir: string, filename: string): Promise<string[]> {
  const exact = path.join(dir, filename)
  if (await Filesystem.exists(exact)) return [Filesystem.normalizePath(exact)]
  return findNamedFilesInDir(dir, [filename])
}

async function findInstructionFilesInDir(dir: string, files = FILES): Promise<string[]> {
  return findNamedFilesInDir(dir, files)
}

function ancestorDirectoriesRootToLeaf(start: string, stop?: string): string[] {
  const resolvedStart = path.resolve(start)
  if (stop && !Filesystem.contains(stop, resolvedStart)) {
    // Linked worktrees or sandboxes outside `stop` stay bounded to their own
    // directory root instead of walking all the way up to the filesystem root.
    return [resolvedStart]
  }
  const dirs: string[] = []
  let current = resolvedStart
  const stopKey = stop ? Filesystem.normalizeForCompare(stop) : undefined
  while (true) {
    dirs.push(current)
    if (stopKey !== undefined && Filesystem.normalizeForCompare(current) === stopKey) break
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  dirs.reverse()
  return dirs
}

async function firstGlobalInstructionFile(): Promise<string | undefined> {
  const roots: Array<{ dir: string; files?: string[] }> = []
  if (Flag.OPENCORVUS_CONFIG_DIR) roots.push({ dir: Flag.OPENCORVUS_CONFIG_DIR })
  roots.push({ dir: Global.Path.config })
  if (!Flag.OPENCORVUS_DISABLE_CLAUDE_CODE_PROMPT) {
    roots.push({ dir: path.join(os.homedir(), ".claude"), files: ["CLAUDE.md"] })
  }
  for (const root of roots) {
    const matches = await findInstructionFilesInDir(root.dir, root.files)
    if (matches.length > 0) return matches[0]
  }
}

async function resolveRelative(instruction: string): Promise<string[]> {
  if (!Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
    return Filesystem.globUp(instruction, Instance.directory, Instance.worktree)
  }
  if (!Flag.OPENCORVUS_CONFIG_DIR) {
    log.warn(
      `Skipping relative instruction "${instruction}" - no OPENCORVUS_CONFIG_DIR set while project config is disabled`,
    )
    return []
  }
  return Filesystem.globUp(instruction, Flag.OPENCORVUS_CONFIG_DIR, Flag.OPENCORVUS_CONFIG_DIR).catch(() => [])
}

export namespace InstructionPrompt {
  const MAX_SESSION_INSTRUCTION_SNAPSHOTS = 256
  export const MAX_REMOTE_INSTRUCTION_BYTES = 256 * 1024
  const REMOTE_INSTRUCTION_TIMEOUT_MS = 5000

  const state = createInstanceState(
    () => {
      return {
        claims: new Map<string, Set<string>>(),
        messageSystemPathKeys: new Map<string, Promise<Set<string>>>(),
        sessionSnapshots: new Map<string, readonly string[]>(),
        pendingSessionSnapshots: new Map<string, Promise<readonly string[]>>(),
      }
    },
    async (current) => {
      current.claims.clear()
      current.messageSystemPathKeys.clear()
      current.sessionSnapshots.clear()
      current.pendingSessionSnapshots.clear()
    },
    "session-instruction",
  )

  export function clearSession(sessionID: string) {
    for (const { state: current } of state.inspectAll()) {
      current.sessionSnapshots.delete(sessionID)
      current.pendingSessionSnapshots.delete(sessionID)
    }
  }

  function isClaimed(messageID: string, filepath: string) {
    const current = state()
    const claimed = current.claims.get(messageID)
    if (!claimed) return false
    current.claims.delete(messageID)
    current.claims.set(messageID, claimed)
    return claimed.has(Filesystem.normalizeForCompare(filepath))
  }

  function claim(messageID: string, filepath: string) {
    const current = state()
    let claimed = current.claims.get(messageID)
    if (claimed) {
      current.claims.delete(messageID)
      current.claims.set(messageID, claimed)
    } else {
      claimed = new Set()
      if (current.claims.size >= MAX_SESSION_INSTRUCTION_SNAPSHOTS) {
        const oldest = current.claims.keys().next().value
        if (oldest !== undefined) current.claims.delete(oldest)
      }
      current.claims.set(messageID, claimed)
    }
    claimed.add(Filesystem.normalizeForCompare(filepath))
  }

  export function clear(messageID: string) {
    const current = state()
    current.claims.delete(messageID)
    current.messageSystemPathKeys.delete(messageID)
  }

  export async function systemPaths(resolvedConfig?: Config.Info) {
    const config = resolvedConfig ?? (await EffectiveConfig.effective())
    const paths = new Set<string>()
    const seen = new Set<string>()
    const addPath = (candidate: string) => {
      const resolved = path.resolve(candidate)
      const key = Filesystem.normalizeForCompare(resolved)
      if (seen.has(key)) return
      seen.add(key)
      paths.add(resolved)
    }

    const globalFile = await firstGlobalInstructionFile()
    if (globalFile) addPath(globalFile)

    if (!Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
      // Walk canonical root -> cwd directory cascade so deeper local instructions
      // deterministically extend and override shallower workspace rules.
      const workspaceBoundary = Filesystem.contains(Instance.project.worktree, Instance.directory)
        ? Instance.project.worktree
        : Instance.worktree
      for (const dir of ancestorDirectoriesRootToLeaf(Instance.directory, workspaceBoundary)) {
        const selected = await find(dir)
        if (selected) addPath(selected)
      }
    }

    if (config.instructions) {
      for (let instruction of config.instructions) {
        if (instruction.startsWith("https://") || instruction.startsWith("http://")) continue
        if (instruction.startsWith("~/")) {
          instruction = path.join(os.homedir(), instruction.slice(2))
        }
        const matches = path.isAbsolute(instruction)
          ? await Glob.scan(path.basename(instruction), {
              cwd: path.dirname(instruction),
              absolute: true,
              include: "file",
            })
          : await resolveRelative(instruction)
        for (const p of matches) {
          addPath(p)
        }
      }
    }

    return paths
  }

  async function resolveReference(filepath: string, reference: string): Promise<string | undefined> {
    const target = reference.startsWith("~/")
      ? path.join(os.homedir(), reference.slice(2))
      : path.isAbsolute(reference)
        ? reference
        : path.resolve(path.dirname(filepath), reference)
    if (await Filesystem.exists(target)) return path.resolve(Filesystem.normalizePath(target))
    const matches = await findNamedFiles(path.dirname(target), path.basename(target))
    return matches[0] ? path.resolve(matches[0]) : undefined
  }

  async function renderInstructionFile(filepath: string, visited = new Set<string>()): Promise<string> {
    const key = Filesystem.normalizeForCompare(filepath)
    if (visited.has(key)) return ""
    visited.add(key)

    const content = await Filesystem.readText(filepath).catch((error) => {
      throw new Error(
        `Failed to read instruction file ${filepath}: ${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      )
    })
    if (!content) return ""

    const includes: string[] = []
    const seenRefs = new Set<string>()
    for (const match of ConfigMarkdown.files(content)) {
      const ref = match[1]
      if (ref.startsWith("https://") || ref.startsWith("http://")) continue
      const resolved = await resolveReference(filepath, ref)
      if (!resolved) continue
      const refKey = Filesystem.normalizeForCompare(resolved)
      if (seenRefs.has(refKey)) continue
      seenRefs.add(refKey)
      const rendered = await renderInstructionFile(resolved, visited)
      if (rendered) includes.push(rendered)
    }

    return ["Instructions from: " + filepath, content, ...includes].filter(Boolean).join("\n")
  }

  async function fetchRemoteInstruction(url: string, config: Config.Info): Promise<string> {
    const sandboxPolicy = Sandbox.resolvePolicy(Instance.directory, {
      config: config.sandbox,
      securityPreset: config.security_preset,
    })
    const proxyUrl = resolveNetworkProxy(config, "webResearch")
    const { signal, clearTimeout } = abortAfterAny(REMOTE_INSTRUCTION_TIMEOUT_MS)
    try {
      const { owner } = await Sandbox.fetchWithRedirectGuard({
        policy: sandboxPolicy,
        url,
        signal,
        skipDnsResolution: Boolean(proxyUrl),
        buildInit: (requestSignal) =>
          proxiedFetchInit({ signal: requestSignal, redirect: "manual" }, proxyUrl, "webResearch"),
      })
      const { response } = owner
      if (!response.ok) {
        const error = new Error(`Instruction URL ${url} returned HTTP ${response.status}`)
        await disposeHttpResponseBody(owner, error)
        throw error
      }
      const oversized = () =>
        new Error(`Instruction URL ${url} exceeds ${MAX_REMOTE_INSTRUCTION_BYTES} byte limit`)
      const contentLength = response.headers.get("content-length")?.trim() ?? ""
      const parsedContentLength = /^\d+$/.test(contentLength) ? Number(contentLength) : Number.NaN
      if (Number.isFinite(parsedContentLength) && parsedContentLength > MAX_REMOTE_INSTRUCTION_BYTES) {
        const error = oversized()
        await disposeHttpResponseBody(owner, error)
        throw error
      }
      const bytes = await readHttpResponseBody(owner, { maxBytes: MAX_REMOTE_INSTRUCTION_BYTES, error: oversized })
      const text = new TextDecoder("utf-8").decode(bytes)
      return text ? "Instructions from: " + url + "\n" + text : ""
    } catch (error) {
      throw new Error(
        `Failed to load instruction URL ${url}: ${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      )
    } finally {
      clearTimeout()
    }
  }

  export async function system(sessionID?: string) {
    const hasPersistedSession =
      sessionID !== undefined &&
      Boolean(
        Database.use((db) =>
          db.select({ id: SessionTable.id }).from(SessionTable).where(eq(SessionTable.id, sessionID)).get(),
        ),
      )
    const config = await EffectiveConfig.effective(hasPersistedSession ? { sessionID } : undefined)
    const paths = await systemPaths(config)

    const visited = new Set<string>()
    const files: string[] = []
    for (const p of paths) {
      const rendered = await renderInstructionFile(p, visited)
      if (rendered) files.push(rendered)
    }

    const urls: string[] = []
    if (config.instructions) {
      for (const instruction of config.instructions) {
        if (instruction.startsWith("https://") || instruction.startsWith("http://")) {
          urls.push(instruction)
        }
      }
    }
    const fetches = urls.map((url) => fetchRemoteInstruction(url, config))

    return Promise.all([...files, ...fetches]).then((result) => result.filter(Boolean))
  }

  /**
   * Freeze instruction files and remote instruction URLs once per sessionID so
   * mid-session edits to AGENTS.md/CLAUDE.md or remote URL hiccups never drift
   * the leading static system[0] KV Cache prefix. Cleared on session removal
   * and after compaction checkpoints. Uses true LRU eviction and single-flight
   * cold-load deduplication.
   */
  export async function sessionSystem(sessionID: string): Promise<string[]> {
    const current = state()
    const existing = current.sessionSnapshots.get(sessionID)
    if (existing) {
      // Refresh recency for true LRU eviction so long-lived active sessions survive ephemeral children.
      current.sessionSnapshots.delete(sessionID)
      current.sessionSnapshots.set(sessionID, existing)
      return [...existing]
    }

    const inflight = current.pendingSessionSnapshots.get(sessionID)
    if (inflight) {
      return [...(await inflight)]
    }

    let loadPromise!: Promise<readonly string[]>
    loadPromise = system(sessionID).then(
      (loaded) => {
        if (current.pendingSessionSnapshots.get(sessionID) === loadPromise) {
          current.pendingSessionSnapshots.delete(sessionID)
          current.sessionSnapshots.delete(sessionID)
          if (current.sessionSnapshots.size >= MAX_SESSION_INSTRUCTION_SNAPSHOTS) {
            const oldest = current.sessionSnapshots.keys().next().value
            if (oldest !== undefined) current.sessionSnapshots.delete(oldest)
          }
          current.sessionSnapshots.set(sessionID, loaded)
        }
        return loaded
      },
      (error) => {
        if (current.pendingSessionSnapshots.get(sessionID) === loadPromise) {
          current.pendingSessionSnapshots.delete(sessionID)
        }
        throw error
      },
    )
    current.pendingSessionSnapshots.set(sessionID, loadPromise)
    return [...(await loadPromise)]
  }

  export function carriesFileInstructions(tool: string) {
    return tool === "read" || tool === "run_script"
  }

  export async function deliver(
    ctx: { messages: Message.WithParts[]; messageID: string },
    tool: string,
    files: readonly string[],
    page: string,
  ) {
    // A script can summarize even the instruction file itself.
    const instructions = await resolve(ctx.messages, files, ctx.messageID, tool === "read")
    if (!instructions.length) return { output: page, metadata: { loaded: [] as string[] } }
    const rules = redactInlinePayloads(instructions.map((item) => item.content).join("\n\n"))
    return {
      output: page + "\n\n<system-reminder>\n" + rules + "\n</system-reminder>",
      metadata: { loaded: instructions.map((item) => item.filepath), instructionStart: page.length },
    }
  }

  export function loaded(messages: Message.WithParts[]) {
    const paths = new Set<string>()
    for (const msg of messages) {
      for (const part of msg.parts) {
        if (part.type === "tool" && carriesFileInstructions(part.tool) && part.state.status === "completed") {
          const loaded = part.state.metadata?.loaded
          if (!Array.isArray(loaded) || typeof part.state.metadata?.instructionStart !== "number") continue
          for (const p of loaded) {
            if (typeof p === "string") paths.add(p)
          }
        }
      }
    }
    return paths
  }

  export async function find(dir: string) {
    const matches = await findNamedFilesInDir(dir, FILES, { firstOnly: true })
    return matches[0] ? path.resolve(matches[0]) : undefined
  }

  async function systemPathKeysForMessage(messageID: string): Promise<Set<string>> {
    const current = state()
    const existing = current.messageSystemPathKeys.get(messageID)
    if (existing) {
      current.messageSystemPathKeys.delete(messageID)
      current.messageSystemPathKeys.set(messageID, existing)
      return existing
    }

    let pending!: Promise<Set<string>>
    pending = systemPaths().then(
      (paths) => new Set(Array.from(paths, (p) => Filesystem.normalizeForCompare(p))),
      (error) => {
        if (current.messageSystemPathKeys.get(messageID) === pending) {
          current.messageSystemPathKeys.delete(messageID)
        }
        throw error
      },
    )
    if (current.messageSystemPathKeys.size >= MAX_SESSION_INSTRUCTION_SNAPSHOTS) {
      const oldest = current.messageSystemPathKeys.keys().next().value
      if (oldest !== undefined) current.messageSystemPathKeys.delete(oldest)
    }
    current.messageSystemPathKeys.set(messageID, pending)
    return pending
  }

  export async function resolve(messages: Message.WithParts[], files: string | readonly string[], messageID: string, showingFiles = true) {
    const root = path.resolve(Instance.directory)
    const rootKey = Filesystem.normalizeForCompare(root)
    const candidateDirs = new Set<string>()
    const targets = new Set<string>()
    for (const file of typeof files === "string" ? [files] : files) {
      const target = path.resolve(file)
      if (showingFiles) targets.add(Filesystem.normalizeForCompare(target))
      const dirs: string[] = []
      let current = path.dirname(target)
      while (Filesystem.contains(root, current) && Filesystem.normalizeForCompare(current) !== rootKey) {
        dirs.push(current)
        const parent = path.dirname(current)
        if (parent === current) break
        current = parent
      }
      for (const dir of dirs.reverse()) candidateDirs.add(dir)
    }
    if (candidateDirs.size === 0) return []
    const system = await systemPathKeysForMessage(messageID)
    const already = new Set(Array.from(loaded(messages), (p) => Filesystem.normalizeForCompare(p)))
    const results: { filepath: string; content: string }[] = []

    for (const dir of candidateDirs) {
      const found = await find(dir)
      if (!found) continue
      const foundKey = Filesystem.normalizeForCompare(found)
      if (targets.has(foundKey) || system.has(foundKey) || already.has(foundKey) || isClaimed(messageID, found)) {
        continue
      }
      const content = await renderInstructionFile(found)
      if (content) {
        results.push({ filepath: found, content })
      }
    }

    // Claim together only after every render succeeded. A failed batch must
    // not prevent another read from delivering its rules in the same step.
    return results.filter(({ filepath }) => {
      if (isClaimed(messageID, filepath)) return false
      claim(messageID, filepath)
      return true
    })
  }
}
