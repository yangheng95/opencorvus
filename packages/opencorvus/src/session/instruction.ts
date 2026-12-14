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
import { LruCache } from "../util/lru-cache"
import type { Message } from "./message"
import { ConfigMarkdown } from "@/config/markdown"

const log = Log.create({ service: "instruction" })

const FILES = ["AGENTS.md", "AGENT.md", "CLAUDE.md"]

function isEnoent(error: unknown) {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT"
}

async function findNamedFile(dir: string, filenames: readonly string[] = FILES) {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (isEnoent(error)) return undefined
    throw error
  })
  if (!entries) return
  for (const filename of filenames) {
    const lower = filename.toLowerCase()
    let best: string | undefined
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.toLowerCase() !== lower) continue
      if (entry.name === filename) return path.resolve(Filesystem.normalizePath(path.join(dir, filename)))
      if (!best || entry.name.localeCompare(best) < 0) best = entry.name
    }
    if (best) return path.resolve(Filesystem.normalizePath(path.join(dir, best)))
  }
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
    const match = await findNamedFile(root.dir, root.files)
    if (match) return match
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

  type Instruction = { filepath: string; content: string }
  type Snapshot = { sections: string[]; files: ReadonlySet<string> }
  type ReadContext = { sessionID: string; messageID: string; messages: Message.WithParts[] }

  const state = createInstanceState(
    () => ({
      claims: new LruCache<string, Set<string>>(MAX_SESSION_INSTRUCTION_SNAPSHOTS),
      sessions: new LruCache<string, Promise<Snapshot>>(MAX_SESSION_INSTRUCTION_SNAPSHOTS),
    }),
    async (current) => {
      current.claims.clear()
      current.sessions.clear()
    },
    "session-instruction",
  )

  export function clearSession(sessionID: string) {
    for (const { state: current } of state.inspectAll()) current.sessions.delete(sessionID)
  }

  export function clear(messageID: string) {
    state().claims.delete(messageID)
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
    return findNamedFile(path.dirname(target), [path.basename(target)])
  }

  async function renderInstructionFile(filepath: string, visited: Set<string>, result: Instruction[]) {
    const key = Filesystem.normalizeForCompare(filepath)
    if (visited.has(key)) return
    const content = await Filesystem.readText(filepath).catch((error) => {
      throw new Error(
        `Failed to read instruction file ${filepath}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    })
    if (!content) return
    visited.add(key)
    result.push({ filepath, content: "Instructions from: " + filepath + "\n" + content })

    for (const match of ConfigMarkdown.files(content)) {
      const ref = match[1]
      if (ref.startsWith("https://") || ref.startsWith("http://")) continue
      const resolved = await resolveReference(filepath, ref)
      if (resolved) await renderInstructionFile(resolved, visited, result)
    }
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

  async function loadSystem(sessionID: string): Promise<Snapshot> {
    const config = await EffectiveConfig.effective({ sessionID })
    const files = new Set<string>()
    const sections: string[] = []
    for (const filepath of await systemPaths(config)) {
      const rendered: Instruction[] = []
      await renderInstructionFile(filepath, files, rendered)
      if (rendered.length) sections.push(rendered.map((item) => item.content).join("\n"))
    }
    const urls = config.instructions?.filter((item) => item.startsWith("https://") || item.startsWith("http://")) ?? []
    const remote = await Promise.all(urls.map((url) => fetchRemoteInstruction(url, config)))
    return { sections: [...sections, ...remote.filter(Boolean)], files }
  }

  /** Freeze the actual rendered sources with the session prefix until its checkpoint. */
  export async function sessionSystem(sessionID: string): Promise<string[]> {
    const { sessions } = state()
    let snapshot = sessions.get(sessionID)
    if (!snapshot) {
      snapshot = loadSystem(sessionID)
      sessions.set(sessionID, snapshot)
      snapshot.catch(() => {
        if (sessions.peek(sessionID) === snapshot) sessions.delete(sessionID)
      })
    }
    return [...(await snapshot).sections]
  }

  export function carriesFileInstructions(tool: string) {
    return tool === "read" || tool === "run_script"
  }

  export async function deliver(ctx: ReadContext, tool: string, files: readonly string[], page: string) {
    // A script can summarize even the instruction file itself.
    const instructions = await resolve(ctx, files, tool === "read")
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

  export function find(dir: string) {
    return findNamedFile(dir)
  }

  export async function resolve(ctx: ReadContext, files: string | readonly string[], showingFiles = true) {
    const root = path.resolve(Instance.directory)
    const rootKey = Filesystem.normalizeForCompare(root)
    const candidateDirs = new Set<string>()
    const visited = new Set<string>()
    for (const file of typeof files === "string" ? [files] : files) {
      const target = path.resolve(file)
      if (showingFiles) visited.add(Filesystem.normalizeForCompare(target))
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
    const { claims, sessions } = state()
    const { messageID } = ctx
    // Input materialization can precede the first system request. Never start a
    // remote instruction load from a file read or infer what the model saw.
    const system = await sessions.get(ctx.sessionID)
    for (const key of system?.files ?? []) visited.add(key)
    for (const file of loaded(ctx.messages)) visited.add(Filesystem.normalizeForCompare(file))
    for (const key of claims.get(messageID) ?? []) visited.add(key)
    const results: Instruction[] = []
    for (const dir of candidateDirs) {
      const found = await find(dir)
      if (found) await renderInstructionFile(found, visited, results)
    }

    // A competing read may have finished during rendering. Claim only after
    // the entire batch succeeds, so failed reads can be retried.
    if (results.length === 0) return []
    const claimed = claims.get(messageID) ?? new Set<string>()
    claims.set(messageID, claimed)
    return results.filter(({ filepath }) => {
      const key = Filesystem.normalizeForCompare(filepath)
      if (claimed.has(key)) return false
      claimed.add(key)
      return true
    })
  }
}
