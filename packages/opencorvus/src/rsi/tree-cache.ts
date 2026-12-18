import fsSync from "node:fs"
import path from "node:path"
import { Global } from "@/global"
import { FactoryGenomeAssets } from "./factory-assets"
import { rsiScopeKey, type RsiPointerSummary, type RsiScope } from "./types"

export const COMMIT_SHA_REGEX = /^[a-f0-9]{40}$/
const MAX_CACHED_TREES = 32

export interface SessionGenomePin {
  readonly globalCommit: string
  readonly projectCommit: string
  readonly projectID: string | null
  readonly modelFamily: string
}

export interface SessionGenomePinProvider {
  readSessionPin(sessionID?: string): SessionGenomePin | undefined
  ensureSessionPin(input: {
    sessionID?: string
    projectID?: string | null
    providerID?: string | null
    modelID?: string | null
  }): SessionGenomePin | undefined
}

const treeMemoryCache = new Map<string, ReadonlyMap<string, string>>()
const pointerMemoryCache = new Map<string, RsiPointerSummary>()
let coldPointerReader: ((scope: RsiScope, projectID?: string | null) => RsiPointerSummary | undefined) | undefined
let sessionPinProvider: SessionGenomePinProvider | undefined

function safeScopeDirName(projectID: string): string {
  return projectID.replace(/[^a-zA-Z0-9._-]/g, "_")
}

export namespace GenomeTreeCache {
  export function isFactoryMode(): boolean {
    return process.env.OPENCORVUS_GENOME_MODE?.trim().toLowerCase() === "factory"
  }

  export function repoPath(scope: RsiScope, projectID?: string | null): string {
    if (scope === "global") {
      return path.join(Global.Path.data, "genome", "global")
    }
    if (!projectID) throw new Error("Project Genome repoPath requires projectID")
    return path.join(Global.Path.data, "genome", "projects", safeScopeDirName(projectID))
  }

  export function snapshotFilePath(repoDir: string, commitSha: string): string {
    return path.join(repoDir, ".snapshots", `${commitSha}.json`)
  }

  export function factoryContent(assetPath: string): string | null {
    return FactoryGenomeAssets.get(assetPath) ?? null
  }

  export function registerPointerReader(
    reader: (scope: RsiScope, projectID?: string | null) => RsiPointerSummary | undefined,
  ): void {
    coldPointerReader = reader
  }

  export function registerSessionPinProvider(provider: SessionGenomePinProvider): void {
    sessionPinProvider = provider
  }

  export function getSessionPinProvider(): SessionGenomePinProvider | undefined {
    return sessionPinProvider
  }

  export function cachePointer(summary: RsiPointerSummary): RsiPointerSummary {
    pointerMemoryCache.set(summary.scopeKey, summary)
    return summary
  }

  export function invalidatePointer(scopeKey: string): void {
    pointerMemoryCache.delete(scopeKey)
  }

  export function getPointerSync(scope: RsiScope, projectID?: string | null): RsiPointerSummary | undefined {
    const normalizedProjectID = scope === "project" ? (projectID ?? null) : null
    if (scope === "project" && !normalizedProjectID) return undefined
    const scopeKey = rsiScopeKey(scope, normalizedProjectID)
    const targetRepoDir = repoPath(scope, normalizedProjectID)
    if (!fsSync.existsSync(targetRepoDir)) {
      pointerMemoryCache.delete(scopeKey)
      return undefined
    }
    if (coldPointerReader) {
      return coldPointerReader(scope, normalizedProjectID)
    }
    const mem = pointerMemoryCache.get(scopeKey)
    if (!mem) return undefined
    return isFactoryMode() ? { ...mem, factoryMode: true, activeCommit: "factory" } : mem
  }

  export function cacheTree(
    scopeKey: string,
    commitSha: string,
    files: Readonly<Record<string, string>> | ReadonlyMap<string, string>,
  ): ReadonlyMap<string, string> {
    const key = `${scopeKey}@${commitSha}`
    const frozen =
      files instanceof Map
        ? new Map(files)
        : new Map(Object.entries(files).map(([k, v]) => [k.replaceAll("\\", "/"), v]))
    if (treeMemoryCache.has(key)) treeMemoryCache.delete(key)
    treeMemoryCache.set(key, frozen)
    if (treeMemoryCache.size > MAX_CACHED_TREES) {
      const oldest = treeMemoryCache.keys().next().value
      if (oldest) treeMemoryCache.delete(oldest)
    }
    return frozen
  }

  export function readTreeSync(input: {
    scope: RsiScope
    commitSha: string
    projectID?: string | null
  }): ReadonlyMap<string, string> {
    if (isFactoryMode() || !input.commitSha || input.commitSha === "factory" || !COMMIT_SHA_REGEX.test(input.commitSha)) {
      return new Map()
    }
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const cacheKey = `${scopeKey}@${input.commitSha}`
    const cached = treeMemoryCache.get(cacheKey)
    if (cached) {
      treeMemoryCache.delete(cacheKey)
      treeMemoryCache.set(cacheKey, cached)
      return cached
    }
    const dir = repoPath(input.scope, projectID)
    const snap = snapshotFilePath(dir, input.commitSha)
    if (!fsSync.existsSync(snap)) return new Map()
    try {
      const parsed = JSON.parse(fsSync.readFileSync(snap, "utf8")) as Record<string, string>
      return cacheTree(scopeKey, input.commitSha, parsed)
    } catch {
      return new Map()
    }
  }

  export function clearCaches(): void {
    treeMemoryCache.clear()
    pointerMemoryCache.clear()
  }
}
