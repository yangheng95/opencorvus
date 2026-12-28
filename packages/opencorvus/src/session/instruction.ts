import path from "path"
import { readdir, stat } from "fs/promises"
import { Global } from "../global"
import { Filesystem } from "../util/filesystem"
import { redactInlinePayloads } from "../util/inline-base64"
import { abortAfter } from "../util/abort"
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
import { AsyncLruCache, LruCache } from "../util/lru-cache"
import { defer } from "../util/defer"
import type { Message } from "./message"
import { ConfigMarkdown } from "@/config/markdown"
import { claudeHome, codexHome, dshHome } from "@/util/external-homes"

const log = Log.create({ service: "instruction" })

const AGENT_FILES = ["AGENTS.md", "AGENT.md"]
const FILES = [...AGENT_FILES, "CLAUDE.md"]

function ignoreMissingPath(error: unknown): undefined {
  if (error && typeof error === "object" && "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")) return
  throw error
}

async function findNamedFile(dir: string, filenames: readonly string[] = Flag.OPENCORVUS_DISABLE_CLAUDE_CODE_PROMPT ? AGENT_FILES : FILES) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(ignoreMissingPath)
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

// The system prefix owns the working directory and its ancestors. A file
// observation extends it only with directories below that boundary.
function projectInstructionDirectories(file?: string, known?: ReadonlySet<string>): string[] {
  if (Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) return []
  const directory = path.resolve(Instance.directory)
  const system = file === undefined
  const start = system ? directory : path.dirname(path.resolve(file))
  // Every directory already collected for this batch includes its entire in-scope ancestry.
  if (!system && (start === directory || known?.has(start))) return []
  const boundary = system
    ? Filesystem.contains(Instance.project.worktree, directory) ? Instance.project.worktree : Instance.worktree
    : directory
  if (!Filesystem.contains(boundary, start)) return system ? [start] : []

  const dirs: string[] = []
  const root = Filesystem.normalizeForCompare(boundary)
  let current = start
  while (Filesystem.normalizeForCompare(current) !== root) {
    dirs.push(current)
    const parent = path.dirname(current)
    if (parent === current) return system ? [start] : []
    if (known?.has(parent)) break
    current = parent
  }
  if (system) dirs.push(current)
  return dirs.reverse()
}

type LocalInstructionSource = { filepath: string; ecosystem?: "Claude" | "Codex" | "DSH" }

function automaticSource(filepath: string, ecosystem?: LocalInstructionSource["ecosystem"]): LocalInstructionSource {
  return { filepath, ecosystem: path.basename(filepath).toLowerCase() === "claude.md" ? "Claude" : ecosystem }
}

async function firstGlobalInstructionFile(): Promise<LocalInstructionSource | undefined> {
  const roots: Array<{ dir: string; files?: string[]; ecosystem?: LocalInstructionSource["ecosystem"] }> = []
  if (Flag.OPENCORVUS_CONFIG_DIR) roots.push({ dir: Flag.OPENCORVUS_CONFIG_DIR })
  roots.push({ dir: Global.Path.config })
  if (!Flag.OPENCORVUS_DISABLE_CLAUDE_CODE_PROMPT) {
    roots.push({ dir: claudeHome(), files: ["CLAUDE.md"] })
  }
  roots.push({ dir: codexHome(), files: AGENT_FILES, ecosystem: "Codex" })
  roots.push({ dir: dshHome(), files: AGENT_FILES, ecosystem: "DSH" })
  for (const root of roots) {
    const match = await findNamedFile(root.dir, root.files)
    if (match) return automaticSource(match, root.ecosystem)
  }
}

export namespace InstructionPrompt {
  const MAX_SESSION_INSTRUCTION_SNAPSHOTS = 256
  export const MAX_REMOTE_INSTRUCTION_BYTES = 256 * 1024
  const REMOTE_INSTRUCTION_TIMEOUT_MS = 5000

  type Instruction = { filepath: string; content: string }
  type Snapshot = { sources: string[]; sections: string[]; files: ReadonlySet<string> }
  type ReadContext = { sessionID: string; messageID: string; messages: Message.WithParts[]; abort?: AbortSignal }

  function readAttempt(claimed = new Set<string>()) {
    // Zero retention shares overlapping I/O and lets later reads see new files and edits.
    return {
      claimed,
      readers: 0,
      history: new WeakMap<Message.WithParts[], Set<string>>(),
      directories: new AsyncLruCache<string, string | undefined>(0),
      references: new AsyncLruCache<string, string | undefined>(0),
      sources: new AsyncLruCache<string, Awaited<ReturnType<typeof readInstructionSource>>>(0),
    }
  }

  const state = createInstanceState(
    () => ({
      claims: new LruCache<string, Set<string>>(MAX_SESSION_INSTRUCTION_SNAPSHOTS),
      active: new Map<string, ReturnType<typeof readAttempt>>(),
      sessions: new AsyncLruCache<string, Snapshot>(MAX_SESSION_INSTRUCTION_SNAPSHOTS),
    }),
    async (current) => {
      current.claims.clear()
      current.active.clear()
      current.sessions.clear()
    },
    "session-instruction",
  )

  export function clearSession(sessionID: string) {
    for (const { state: current } of state.inspectAll()) current.sessions.delete(sessionID)
  }

  export function clear(messageID: string) {
    const { claims, active } = state()
    active.delete(messageID)
    claims.delete(messageID)
  }

  type RemoteInstruction = { url: string }

  async function systemSources(config: Config.Info) {
    const sources = new Map<string, LocalInstructionSource | RemoteInstruction>()
    const addPath = (candidate: LocalInstructionSource) => {
      const resolved = path.resolve(candidate.filepath)
      const key = Filesystem.normalizeForCompare(resolved)
      if (!sources.has(key)) sources.set(key, { ...candidate, filepath: resolved })
    }

    const globalFile = await firstGlobalInstructionFile()
    if (globalFile) addPath(globalFile)

    const directories = projectInstructionDirectories()
    for (const dir of directories) {
      const selected = await find(dir)
      if (selected) addPath(automaticSource(selected))
    }

    if (!config.instructions?.length) return sources.values()
    // A nested sandbox inherits its project's named rules. Relative patterns
    // stay inside the active worktree, searching from leaf to root.
    const roots = directories.filter((dir) => Filesystem.contains(Instance.worktree, dir)).reverse()
    if (Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG && Flag.OPENCORVUS_CONFIG_DIR) roots.push(Flag.OPENCORVUS_CONFIG_DIR)
    for (const instruction of config.instructions) {
      if (instruction.startsWith("https://") || instruction.startsWith("http://")) {
        sources.set(instruction, { url: instruction })
        continue
      }
      const expanded = Filesystem.expandHomePrefix(instruction, Global.Path.home)
      const absolute = path.isAbsolute(expanded)
      const pattern = expanded.split(path.sep).join("/")
      if (!absolute && !roots.length) {
        log.warn(`Skipping relative instruction "${instruction}" - no OPENCORVUS_CONFIG_DIR set while project config is disabled`)
      }
      for (const cwd of absolute ? [undefined] : roots) {
        const matches = await Glob.scan(pattern, { cwd, absolute: true, include: "file", dot: !absolute })
        for (const file of matches.sort()) addPath({ filepath: file })
      }
    }

    return sources.values()
  }

  export async function systemPaths(config: Config.Info) {
    const paths = new Set<string>()
    for (const source of await systemSources(config)) {
      if ("filepath" in source) paths.add(source.filepath)
    }
    return paths
  }

  async function resolveReference(target: string): Promise<string | undefined> {
    const entry = await stat(target).catch(ignoreMissingPath)
    if (entry) return entry.isFile() ? path.resolve(Filesystem.normalizePath(target)) : undefined
    return findNamedFile(path.dirname(target), [path.basename(target)])
  }

  async function readInstructionSource(filepath: string) {
    const content = await Filesystem.readText(filepath).catch((error) => {
      throw new Error(
        `Failed to read instruction file ${filepath}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    })
    if (!content) return
    const references = new Set<string>()
    const directory = path.dirname(filepath)
    for (const [, ref] of ConfigMarkdown.files(content)) {
      if (ref.startsWith("https://") || ref.startsWith("http://")) continue
      references.add(path.resolve(directory, Filesystem.expandHomePrefix(ref, Global.Path.home)))
    }
    return { content, references }
  }

  async function renderInstructionFile(
    filepath: string, visited: Set<string>, result: Instruction[], attempt?: ReturnType<typeof readAttempt>,
  ) {
    const key = Filesystem.normalizeForCompare(filepath)
    if (visited.has(key)) return
    // Traversal stays local. Sharing recursive promises would deadlock on cyclic imports.
    const source = await (attempt
      ? attempt.sources.load(filepath, () => readInstructionSource(filepath))
      : readInstructionSource(filepath))
    if (!source) return
    visited.add(key)
    result.push({ filepath, content: "Instructions from: " + filepath + "\n" + source.content })

    for (const target of source.references) {
      if (visited.has(Filesystem.normalizeForCompare(target))) continue
      const resolved = await (attempt
        ? attempt.references.load(target, () => resolveReference(target))
        : resolveReference(target))
      if (resolved) await renderInstructionFile(resolved, visited, result, attempt)
    }
  }

  async function fetchRemoteInstruction(url: string, config: Config.Info, signal: AbortSignal): Promise<string> {
    const sandboxPolicy = Sandbox.resolvePolicy(Instance.directory, {
      config: config.sandbox,
      securityPreset: config.security_preset,
    })
    const proxyUrl = resolveNetworkProxy(config, "webResearch")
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
    }
  }

  async function loadSystem(sessionID: string, owner: AbortSignal): Promise<Snapshot> {
    const config = await EffectiveConfig.effective({ sessionID })
    const files = new Set<string>()
    const sources: string[] = []
    const ordered: (string | RemoteInstruction)[] = []
    for (const source of await systemSources(config)) {
      owner.throwIfAborted()
      if ("url" in source) {
        sources.push(new URL(source.url).origin)
        ordered.push(source)
        continue
      }
      const rendered: Instruction[] = []
      await renderInstructionFile(source.filepath, files, rendered)
      // Annotate only automatically discovered sources. Explicit configuration
      // and referenced files keep their own paths and do not share the flag.
      const origin = source.ecosystem === "Claude"
        ? "Claude, automatic discovery, OPENCORVUS_DISABLE_CLAUDE_CODE_PROMPT=1 to disable"
        : source.ecosystem && `${source.ecosystem}, automatic discovery`
      sources.push(...rendered.map(item => origin && item.filepath === source.filepath
        ? `${item.filepath} [${origin}]` : item.filepath))
      if (rendered.length) ordered.push(rendered.map((item) => item.content).join("\n"))
    }
    if (ordered.every((item) => typeof item === "string")) return { sections: ordered, files, sources }

    owner.throwIfAborted()
    const batch = abortAfter(REMOTE_INSTRUCTION_TIMEOUT_MS)
    const signal = AbortSignal.any([owner, batch.signal])
    const requests = ordered.map((item) =>
      typeof item === "string" ? item : fetchRemoteInstruction(item.url, config, signal),
    )
    try {
      const sections = await Promise.all(requests)
      return { sections: sections.filter(Boolean), files, sources }
    } catch (error) {
      batch.controller.abort(error)
      await Promise.allSettled(requests)
      throw error
    } finally {
      batch.clearTimeout()
    }
  }

  /** Freeze the actual rendered sources with the session prefix until its checkpoint. */
  export async function sessionSystem(sessionID: string, signal?: AbortSignal): Promise<string[]> {
    const snapshot = await state().sessions.load(sessionID, owner => loadSystem(sessionID, owner), signal)
    return [...snapshot.sections]
  }

  export async function sessionSources(sessionID: string, signal?: AbortSignal) {
    const snapshot = await state().sessions.load(sessionID, owner => loadSystem(sessionID, owner), signal)
    return [...snapshot.sources]
  }

  export function carriesFileInstructions(tool: string) {
    return tool === "read" || tool === "run_script"
  }

  const reminderOpen = "\n\n<system-reminder>\n"
  const reminderClose = "\n</system-reminder>"

  export async function deliver(ctx: ReadContext, files: readonly string[], page: string) {
    const instructions = await resolve(ctx, files)
    if (!instructions.length) return { output: page, metadata: { loaded: [] as string[] } }
    const rules = redactInlinePayloads(instructions.map((item) => item.content).join("\n\n"))
    return {
      output: page + reminderOpen + rules + reminderClose,
      metadata: { loaded: instructions.map((item) => item.filepath), instructionStart: page.length },
    }
  }

  function deliveredRules(tool: string, result: Record<string, unknown>) {
    const output = result.output
    if (!carriesFileInstructions(tool) || typeof output !== "string") return
    const { loaded, instructionStart: start } = (result.metadata ?? {}) as Record<string, unknown>
    if (!Array.isArray(loaded) || !loaded.length || typeof start !== "number") return
    if (!Number.isSafeInteger(start) || start < 0 || !output.startsWith(reminderOpen, start)) return
    // A rule may quote the closing tag. Independent feedback can follow the block.
    const close = output.lastIndexOf(reminderClose)
    if (close <= start + reminderOpen.length) return
    const files = loaded.filter((file): file is string => typeof file === "string")
    return { output, files, start, end: close + reminderClose.length }
  }

  /** Keep ownership tied to the exact instruction block that survives output hooks. */
  export function captureDelivery(tool: string, messageID: string | undefined, result: Record<string, unknown>) {
    const receipt = deliveredRules(tool, result)
    if (!receipt) return
    const { output: original, files, start: instructionStart, end } = receipt
    // A late plugin completion can only release claims from its own attempt.
    const claimed = messageID === undefined ? undefined : state().active.get(messageID)?.claimed ?? state().claims.peek(messageID)
    return (final?: Record<string, unknown>) => {
      const start = final?.output === original ? instructionStart
        : typeof final?.output === "string" ? final.output.lastIndexOf(original.slice(instructionStart, end)) : -1
      if (start < 0 && claimed) {
        for (const file of files) claimed.delete(Filesystem.normalizeForCompare(file))
      }
      if (!final) return
      const metadata = (final.metadata ?? {}) as Record<string, unknown>
      if (start >= 0) {
        final.metadata = { ...metadata, loaded: files, instructionStart: start }
      } else {
        const { instructionStart: _start, ...rest } = metadata
        final.metadata = { ...rest, loaded: [] }
      }
    }
  }

  /** A prompt transform changes this request's view, never the original attempt's claims. */
  export function reconcileHistory(source: Message.WithParts[], projected: Message.WithParts[]) {
    const receipts = new Map<string, NonNullable<ReturnType<typeof captureDelivery>>>()
    for (const message of source) {
      for (const part of message.parts) {
        if (part.type !== "tool" || part.state.status !== "completed") continue
        const settle = captureDelivery(part.tool, undefined, part.state)
        if (settle) receipts.set(part.id, settle)
      }
    }
    if (!receipts.size) return
    for (const message of projected) {
      for (const part of message.parts) {
        if (part.type === "tool" && part.state.status === "completed") receipts.get(part.id)?.(part.state)
      }
    }
  }

  /** Compare delivered sources by the same path key used for imports and claims. */
  export function loaded(messages: Message.WithParts[]) {
    const paths = new Set<string>()
    for (const msg of messages) {
      for (const part of msg.parts) {
        if (part.type !== "tool" || part.state.status !== "completed") continue
        const receipt = deliveredRules(part.tool, part.state)
        if (!receipt) continue
        for (const file of receipt.files) paths.add(Filesystem.normalizeForCompare(file))
      }
    }
    return paths
  }

  export function find(dir: string) {
    return findNamedFile(dir)
  }

  export async function resolve(ctx: ReadContext, files: string | readonly string[]) {
    const candidateDirs = new Set<string>()
    for (const file of typeof files === "string" ? [files] : files) {
      for (const dir of projectInstructionDirectories(file, candidateDirs)) candidateDirs.add(dir)
    }
    if (candidateDirs.size === 0) return []
    const { claims, sessions, active } = state()
    const { messageID } = ctx
    // Claim ownership before the first await. A cleared attempt may still finish,
    // but must never publish its claims into a retry of the same Message.
    const attempt = active.get(messageID) ?? readAttempt(claims.get(messageID))
    if (attempt.readers++ === 0) {
      claims.delete(messageID)
      active.set(messageID, attempt)
    }
    using _release = defer(() => {
      if (--attempt.readers || active.get(messageID) !== attempt) return
      active.delete(messageID)
      if (attempt.claimed.size) claims.set(messageID, attempt.claimed)
    })
    const { claimed } = attempt
    // Input materialization can precede the first system request. Never start a
    // remote instruction load from a file read or infer what the model saw.
    const system = await sessions.get(ctx.sessionID, ctx.abort)
    let visited: Set<string> | undefined
    const results: Instruction[] = []
    for (const dir of candidateDirs) {
      const found = await attempt.directories.load(dir, () => find(dir))
      if (!found) continue
      const key = Filesystem.normalizeForCompare(found)
      if (claimed.has(key) || system?.files.has(key)) continue
      if (!visited) {
        // Share delivered paths only across overlapping readers of the same history.
        // Each reader still owns its import traversal and its current system snapshot.
        let prior = attempt.history.get(ctx.messages)
        if (!prior) {
          prior = loaded(ctx.messages)
          attempt.history.set(ctx.messages, prior)
        }
        if (prior.has(key)) continue
        visited = new Set(prior)
        for (const file of system?.files ?? []) visited.add(file)
        for (const file of claimed) visited.add(file)
      }
      await renderInstructionFile(found, visited, results, attempt)
    }

    // The batch must still belong to a live reader before it claims any rules.
    // A competing reader may have completed while the imports were loading.
    ctx.abort?.throwIfAborted()
    if (results.length === 0) return []
    return results.filter(({ filepath }) => {
      const key = Filesystem.normalizeForCompare(filepath)
      if (claimed.has(key)) return false
      claimed.add(key)
      return true
    })
  }
}
