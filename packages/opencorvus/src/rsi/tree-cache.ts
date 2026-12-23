import { ProjectReplayContext } from "@/project/instance-context"
import { execFileSync } from "node:child_process"
import fsSync from "node:fs"
import path from "node:path"
import { Global } from "@/global"
import { Context } from "@/util/context"
import { FactoryGenomeAssets } from "./factory-assets"
import { GenomeRepositoryCorruptError, RsiDomainError, rsiScopeKey, type RsiPointerState, type RsiScope } from "./types"

export const COMMIT_SHA_REGEX = /^[a-f0-9]{40}$/
const MAX_CACHED_TREES = 64
const MAX_CACHED_TREE_BYTES = 64 * 1024 * 1024

export interface SessionGenomePin {
  readonly globalActivationID?: string | null
  readonly projectActivationID?: string | null
  readonly globalCommit: string
  readonly projectCommit: string
  readonly projectID: string | null
  readonly modelID?: string
  readonly apiModelID?: string
  readonly configRevision?: string
  readonly replayRunID?: string
  readonly modelFamily: string
  readonly factoryRevision: string
}

export interface SessionGenomePinProvider {
  readSessionPin(sessionID?: string): SessionGenomePin | undefined
  ensureSessionPin(input: {
    sessionID?: string
    projectID?: string | null
    providerID?: string | null
    apiModelID?: string | null
    catalogFamily?: string | null
    modelID?: string | null
  }): SessionGenomePin
}

const activePinContext = Context.create<SessionGenomePin>("rsi-session-genome-pin")
const treeMemoryCache = new Map<string, { tree: ReadonlyMap<string, string>; bytes: number }>()
let totalCachedTreeBytes = 0

function treeByteSize(tree: ReadonlyMap<string, string>): number {
  let bytes = 0
  for (const [k, v] of tree.entries()) {
    bytes += Buffer.byteLength(k, "utf8") + Buffer.byteLength(v, "utf8")
  }
  return bytes
}

function isMaxBufferError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
}
export interface DeploymentIdentitySummary {
  scopeKey: string
  scope: RsiScope
  projectID: string | null
  repoPath: string
  factoryMode: boolean
  deployment: { scopeKey: string; activationID: string; commitSha: string; revision: number }
  activeCommit: string
  allowBuiltinToolEvolution: boolean
}

interface DeploymentProvider {
  read(scope: RsiScope, projectID?: string | null): RsiPointerState | undefined
  readDeployment?: (scope: RsiScope, projectID?: string | null) => DeploymentIdentitySummary | undefined
  integrityFault(scopeKey: string, activationID: string, commit: string): void
  hookFault?: (input: { scopeKey: string; activationID: string; occurrenceID: string; detail: string }) => void
}
let deploymentProvider: DeploymentProvider | undefined
let sessionPinProvider: SessionGenomePinProvider | undefined

function safeScopeDirName(projectID: string): string {
  return projectID.replace(/[^a-zA-Z0-9._-]/g, "_")
}

function readGitTreeSync(scopeKey: string, repoDir: string, commitSha: string): ReadonlyMap<string, string> {
  if (!fsSync.existsSync(path.join(repoDir, ".git"))) {
    throw new GenomeRepositoryCorruptError({
      scopeKey,
      repoPath: repoDir,
      message: `Genome Git repository missing at ${repoDir} while resolving pinned commit ${commitSha}`,
    })
  }
  let lsOutput: string
  try {
    lsOutput = execFileSync("git", ["ls-tree", "-r", "-z", commitSha], {
      cwd: repoDir,
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    })
  } catch (error) {
    if (isMaxBufferError(error)) {
      throw new RsiDomainError(
        "genome_size_limit_exceeded",
        { scopeKey },
        `Genome commit ${commitSha} tree index exceeds git ls-tree buffer limit`,
      )
    }
    throw new GenomeRepositoryCorruptError({
      scopeKey,
      repoPath: repoDir,
      message: `Genome commit ${commitSha} is unreadable in ${repoDir}: ${error instanceof Error ? error.message : String(error)}`,
    })
  }

  const entries: Array<{ blobSha: string; filePath: string }> = []
  for (const record of lsOutput.split("\0")) {
    if (!record) continue
    const tabIdx = record.indexOf("\t")
    if (tabIdx <= 0) continue
    const meta = record.slice(0, tabIdx).split(" ")
    const type = meta[1]
    const blobSha = meta[2]
    const filePath = record.slice(tabIdx + 1).replaceAll("\\", "/")
    if (type !== "blob" || !blobSha || !filePath) continue
    entries.push({ blobSha, filePath })
  }

  const files = new Map<string, string>()
  if (entries.length === 0) return files

  // Single-subprocess batch blob extraction (zero working-tree touch, Git-authoritative!)
  const stdinPayload = `${entries.map((entry) => entry.blobSha).join("\n")}\n`
  let rawBatch: Buffer
  try {
    rawBatch = execFileSync("git", ["cat-file", "--batch"], {
      cwd: repoDir,
      input: stdinPayload,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    })
  } catch (error) {
    if (isMaxBufferError(error)) {
      throw new RsiDomainError(
        "genome_size_limit_exceeded",
        { scopeKey },
        `Genome commit ${commitSha} content exceeds git cat-file buffer limit`,
      )
    }
    throw new GenomeRepositoryCorruptError({
      scopeKey,
      repoPath: repoDir,
      message: `Failed reading Git blobs for ${commitSha} in ${repoDir}: ${error instanceof Error ? error.message : String(error)}`,
    })
  }

  let offset = 0
  for (const entry of entries) {
    const newlineIdx = rawBatch.indexOf(0x0a, offset)
    if (newlineIdx === -1) {
      throw new GenomeRepositoryCorruptError({
        scopeKey,
        repoPath: repoDir,
        message: `Truncated git cat-file --batch header for ${entry.filePath} in ${commitSha}`,
      })
    }
    const header = rawBatch.subarray(offset, newlineIdx).toString("utf8").trim()
    offset = newlineIdx + 1
    const parts = header.split(" ")
    if (parts[1] !== "blob") {
      throw new GenomeRepositoryCorruptError({
        scopeKey,
        repoPath: repoDir,
        message: `Missing Git blob ${entry.blobSha} (${entry.filePath}) in ${commitSha}: ${header}`,
      })
    }
    const size = Number.parseInt(parts[2] ?? "", 10)
    if (!Number.isFinite(size) || size < 0 || offset + size > rawBatch.length) {
      throw new GenomeRepositoryCorruptError({
        scopeKey,
        repoPath: repoDir,
        message: `Invalid blob byte length for ${entry.filePath} in ${commitSha}`,
      })
    }
    const content = rawBatch.subarray(offset, offset + size).toString("utf8")
    offset += size + 1 // trailing LF emitted by git cat-file --batch
    files.set(entry.filePath, content)
  }

  return files
}

export namespace GenomeTreeCache {
  export function isFactoryMode(): boolean {
    return process.env.OPENCORVUS_GENOME_MODE?.trim().toLowerCase() === "factory"
  }

  export function factoryRevision(): string {
    return FactoryGenomeAssets.revision()
  }

  export function providePin<R>(pin: SessionGenomePin, fn: () => R): R {
    return activePinContext.provide(pin, fn)
  }

  export function currentPin(): SessionGenomePin | undefined {
    const pin = activePinContext.tryUse()
    if (pin?.replayRunID && pin.replayRunID !== ProjectReplayContext.current()?.runID) return
    return pin
  }

  export function repoPath(scope: RsiScope, projectID?: string | null): string {
    if (scope === "global") {
      return path.join(Global.Path.data, "genome", "global")
    }
    if (!projectID) throw new Error("Project Genome repoPath requires projectID")
    return path.join(Global.Path.data, "genome", "projects", safeScopeDirName(projectID))
  }

  export function factoryContent(assetPath: string): string | null {
    return FactoryGenomeAssets.get(assetPath) ?? null
  }

  export function registerDeploymentProvider(provider: DeploymentProvider) {
    deploymentProvider = provider
  }

  export function reportIntegrityFault(scopeKey: string, activationID: string, commit: string) {
    deploymentProvider?.integrityFault(scopeKey, activationID, commit)
  }

  export function reportHookFault(input: { scopeKey: string; activationID: string; occurrenceID: string; detail: string }) {
    deploymentProvider?.hookFault?.(input)
  }

  export function registerSessionPinProvider(provider: SessionGenomePinProvider): void {
    sessionPinProvider = provider
  }

  export function getSessionPinProvider(): SessionGenomePinProvider | undefined {
    return sessionPinProvider
  }

  export function getDeploymentSync(scope: RsiScope, projectID?: string | null): DeploymentIdentitySummary | undefined {
    const normalizedProjectID = scope === "project" ? (projectID ?? null) : null
    if (scope === "project" && !normalizedProjectID) return undefined
    if (deploymentProvider?.readDeployment) return deploymentProvider.readDeployment(scope, normalizedProjectID)
    const full = deploymentProvider?.read(scope, normalizedProjectID)
    if (!full) return undefined
    return {
      scopeKey: full.scopeKey,
      scope: full.scope,
      projectID: full.projectID,
      repoPath: full.repoPath,
      factoryMode: full.factoryMode,
      deployment: full.deployment,
      activeCommit: full.activeCommit,
      allowBuiltinToolEvolution: full.allowBuiltinToolEvolution,
    }
  }

  export function getPointerSync(scope: RsiScope, projectID?: string | null): RsiPointerState | undefined {
    const normalizedProjectID = scope === "project" ? (projectID ?? null) : null
    if (scope === "project" && !normalizedProjectID) return undefined
    return deploymentProvider?.read(scope, normalizedProjectID)
  }

  /**
   * Canonical cache identity for project/session-isolated caches (e.g. NativeAgentRegistryCache).
   * Guarantees two projects with identical config and different Project Genomes never share cached agents.
   */
  export function cacheIdentity(projectID?: string | null): string {
    if (isFactoryMode()) {
      return `factory:${factoryRevision()}:${projectID ?? "global"}`
    }
    const pin = currentPin()
    if (pin && (pin.replayRunID || !projectID || pin.projectID === projectID)) {
      return `pin:${pin.replayRunID ?? "live"}:${pin.factoryRevision}:${pin.globalCommit}:${pin.projectID ?? "global"}:${pin.projectCommit}:${pin.modelFamily}`
    }
    const globalCommit = getDeploymentSync("global")?.activeCommit ?? "factory"
    const effectiveProjectID = projectID ?? null
    const projectCommit = effectiveProjectID
      ? (getDeploymentSync("project", effectiveProjectID)?.activeCommit ?? "factory")
      : "factory"
    return `live:${factoryRevision()}:${globalCommit}:${effectiveProjectID ?? "global"}:${projectCommit}`
  }

  function cacheTree(
    scopeKey: string,
    commitSha: string,
    files: Readonly<Record<string, string>> | ReadonlyMap<string, string>,
  ): ReadonlyMap<string, string> {
    const key = `${scopeKey}@${commitSha}`
    const frozen =
      files instanceof Map
        ? new Map(files)
        : new Map(Object.entries(files).map(([k, v]) => [k.replaceAll("\\", "/"), v]))
    const bytes = treeByteSize(frozen)
    const previous = treeMemoryCache.get(key)
    if (previous) {
      totalCachedTreeBytes -= previous.bytes
      treeMemoryCache.delete(key)
    }
    treeMemoryCache.set(key, { tree: frozen, bytes })
    totalCachedTreeBytes += bytes
    while (treeMemoryCache.size > 1 && (treeMemoryCache.size > MAX_CACHED_TREES || totalCachedTreeBytes > MAX_CACHED_TREE_BYTES)) {
      const oldest = treeMemoryCache.keys().next().value
      if (!oldest) break
      const evicted = treeMemoryCache.get(oldest)
      if (evicted) totalCachedTreeBytes -= evicted.bytes
      treeMemoryCache.delete(oldest)
    }
    return frozen
  }

  /**
   * Git-authoritative synchronous commit-tree reader backed by an immutable bounded LRU map.
   * Never reads unverified mutable snapshot files; surfaces `GenomeRepositoryCorruptError` if Git cannot read a commit.
   */
  export function readTreeSync(input: {
    scope: RsiScope
    commitSha: string
    projectID?: string | null
  }): ReadonlyMap<string, string> {
    if (isFactoryMode() || !input.commitSha || input.commitSha === "factory") {
      return new Map()
    }
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    if (!COMMIT_SHA_REGEX.test(input.commitSha)) {
      throw new GenomeRepositoryCorruptError({
        scopeKey,
        repoPath: repoPath(input.scope, projectID),
        message: `Invalid non-hex commit reference ${JSON.stringify(input.commitSha)} for ${scopeKey}`,
      })
    }
    const cacheKey = `${scopeKey}@${input.commitSha}`
    const cached = treeMemoryCache.get(cacheKey)
    if (cached) {
      treeMemoryCache.delete(cacheKey)
      treeMemoryCache.set(cacheKey, cached)
      return cached.tree
    }
    const dir = repoPath(input.scope, projectID)
    const loaded = readGitTreeSync(scopeKey, dir, input.commitSha)
    return cacheTree(scopeKey, input.commitSha, loaded)
  }

  export function invalidateScope(scopeKey: string): void {
    const prefix = `${scopeKey}@`
    for (const [key, entry] of treeMemoryCache.entries()) {
      if (!key.startsWith(prefix)) continue
      totalCachedTreeBytes -= entry.bytes
      treeMemoryCache.delete(key)
    }
  }

  export function cacheStats(): { trees: number; bytes: number; maxTrees: number; maxBytes: number } {
    return {
      trees: treeMemoryCache.size,
      bytes: totalCachedTreeBytes,
      maxTrees: MAX_CACHED_TREES,
      maxBytes: MAX_CACHED_TREE_BYTES,
    }
  }

  export function clearCaches(): void {
    treeMemoryCache.clear()
    totalCachedTreeBytes = 0
  }
}
