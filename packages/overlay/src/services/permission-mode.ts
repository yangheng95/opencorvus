import { createEffect, createRoot, createSignal, untrack } from "solid-js"
import { formatErrorSummary } from "../utils/error-details"
// Authorization-mode read/write shared by the settings Permissions group and
// the composer's permission icon control. The write path is serialized through
// a single tail so two surfaces racing on the same config key cannot land out
// of order, and a generation guard drops responses that lost their Project.
// When the active directory is a linked Git worktree (e.g. a worktree fork),
// EffectiveConfig on the server reads and enforces permission_mode from the
// owning project's primary worktree; resolve and target that same owner here.

import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { apiJson, captureApiAuthority, assertApiAuthorityCurrent, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { t } from "../utils/i18n"
import { patchConfig, patchGlobalConfig, sessionConfigRefreshToken } from "./config"
import { activeProjectDirectory } from "./project-directory"
import { formatErrorDetails, reportError } from "./diagnostics"
import { projectDirectoryKey } from "../utils/project-directory"

export type PermissionMode = "ask" | "workspace_auto" | "full_access"

function parsePermissionMode(value: unknown): PermissionMode | undefined {
  return value === "ask" || value === "workspace_auto" || value === "full_access" ? value : undefined
}

interface LinkedWorktreePermissionOwner {
  activeKey: string
  authorityRevision: number
  ownerDirectory: string
  mode: PermissionMode | undefined
  ready: boolean
}

const [linkedOwner, setLinkedOwner] = createSignal<LinkedWorktreePermissionOwner | undefined>()
const ownerDirectoryCache = new Map<string, string>()
let ownerResolveSequence = 0

async function resolveProjectOwnerDirectory(directory: string, authority: ApiAuthority): Promise<string> {
  const trimmed = directory.trim()
  if (!trimmed) return ""
  const cacheKey = `${authority.revision}\u0000${projectDirectoryKey(trimmed)}`
  const cached = ownerDirectoryCache.get(cacheKey)
  if (cached) return cached
  try {
    const project = await apiJson<{ worktree?: unknown }>(
      `project/current?directory=${encodeURIComponent(trimmed)}`,
      { authority },
    )
    const worktree = typeof project?.worktree === "string" ? project.worktree.trim() : ""
    const owner = worktree && worktree !== "/" ? worktree : trimmed
    ownerDirectoryCache.set(cacheKey, owner)
    return owner
  } catch {
    return trimmed
  }
}

export function isManagedWorktreePath(directory: string): boolean {
  const normalized = directory.replaceAll("\\", "/")
  return /\/\.opencorvus\/(?:\.r\/project\/)?worktrees\//i.test(normalized)
}

createRoot(() => {
  createEffect(() => {
    const connected = appStore.connected
    const activeDir = activeProjectDirectory().trim()
    // Re-sync when session or project config commits advance.
    const _refreshToken = sessionConfigRefreshToken()
    const _config = appStore.config
    void _refreshToken
    void _config
    if (!connected || !activeDir) {
      setLinkedOwner(undefined)
      return
    }
    const authority = captureApiAuthority()
    const activeKey = projectDirectoryKey(activeDir)
    const seq = ++ownerResolveSequence
    const currentLinked = untrack(linkedOwner)
    if (isManagedWorktreePath(activeDir) && (!currentLinked || currentLinked.activeKey !== activeKey || currentLinked.authorityRevision !== authority.revision)) {
      // Avoid flashing the fork worktree's default permission_mode before the owning project responds.
      setLinkedOwner({
        activeKey,
        authorityRevision: authority.revision,
        ownerDirectory: activeDir,
        mode: undefined,
        ready: false,
      })
    }
    void (async () => {
      const ownerDirectory = await resolveProjectOwnerDirectory(activeDir, authority)
      if (seq !== ownerResolveSequence || !isApiAuthorityCurrent(authority) || projectDirectoryKey(activeProjectDirectory().trim()) !== activeKey) {
        return
      }
      if (projectDirectoryKey(ownerDirectory) === activeKey) {
        setLinkedOwner(undefined)
        return
      }
      try {
        const ownerConfig = await apiJson<{ permission_mode?: unknown }>(
          `config?directory=${encodeURIComponent(ownerDirectory)}`,
          { authority },
        )
        if (seq !== ownerResolveSequence || !isApiAuthorityCurrent(authority) || projectDirectoryKey(activeProjectDirectory().trim()) !== activeKey) {
          return
        }
        setLinkedOwner({
          activeKey,
          authorityRevision: authority.revision,
          ownerDirectory,
          mode: parsePermissionMode(ownerConfig?.permission_mode),
          ready: true,
        })
      } catch {
        if (seq !== ownerResolveSequence || !isApiAuthorityCurrent(authority) || projectDirectoryKey(activeProjectDirectory().trim()) !== activeKey) {
          return
        }
        setLinkedOwner({
          activeKey,
          authorityRevision: authority.revision,
          ownerDirectory,
          mode: undefined,
          ready: true,
        })
      }
    })()
  })
})

/** Canonical project directory that owns permission_mode for the active session/worktree. */
export function permissionOwnerDirectory(): string {
  const activeDir = activeProjectDirectory().trim()
  if (!activeDir) return ""
  const owner = linkedOwner()
  const authority = captureApiAuthority()
  if (
    owner &&
    owner.authorityRevision === authority.revision &&
    owner.activeKey === projectDirectoryKey(activeDir)
  ) {
    return owner.ownerDirectory
  }
  return activeDir
}

/** Only an accepted configuration can identify the current authorization mode. */
export function currentPermissionMode(): PermissionMode | undefined {
  const activeDir = activeProjectDirectory().trim()
  if (activeDir) {
    const owner = linkedOwner()
    const authority = captureApiAuthority()
    if (
      owner &&
      owner.authorityRevision === authority.revision &&
      owner.activeKey === projectDirectoryKey(activeDir)
    ) {
      return owner.ready ? owner.mode : undefined
    }
  }
  return parsePermissionMode((appStore.config as { permission_mode?: unknown } | null)?.permission_mode)
}

let permissionWriteTail = Promise.resolve()
let permissionWriteGeneration = 0

export function setPermissionMode(mode: PermissionMode): void {
  const authority = captureApiAuthority()
  const selectionEpoch = boardStore.selectEpoch
  const activeDir = activeProjectDirectory().trim()
  const generation = ++permissionWriteGeneration
  const ownsResponse = () =>
    permissionWriteGeneration === generation &&
    isApiAuthorityCurrent(authority) &&
    boardStore.selectEpoch === selectionEpoch &&
    activeProjectDirectory().trim() === activeDir
  permissionWriteTail = permissionWriteTail.then(async () => {
    try {
      assertApiAuthorityCurrent(authority)
      const diff = { permission_mode: mode }
      if (activeDir) {
        const ownerDir = await resolveProjectOwnerDirectory(activeDir, authority)
        if (!ownsResponse()) return
        if (projectDirectoryKey(ownerDir) !== projectDirectoryKey(activeDir)) {
          const updated = await apiJson<{ permission_mode?: unknown }>(
            `config?directory=${encodeURIComponent(ownerDir)}`,
            {
              authority,
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(diff),
            },
          )
          if (!ownsResponse()) return
          setLinkedOwner({
            activeKey: projectDirectoryKey(activeDir),
            authorityRevision: authority.revision,
            ownerDirectory: ownerDir,
            mode: parsePermissionMode(updated?.permission_mode) ?? mode,
            ready: true,
          })
          return
        }
        await patchConfig(diff, {
          authority,
          directory: activeDir,
          isCurrentDirectory: (candidate) => activeProjectDirectory().trim() === candidate,
          ownsResponse,
        })
      } else {
        await patchGlobalConfig(diff, { ownsResponse, authority })
      }
    } catch (error) {
      if (!ownsResponse()) return
      reportError({
        id: "permissions:mode",
        title: t("permissions.title"),
        message: formatErrorSummary(error),
        details: formatErrorDetails(error),
      })
    }
  })
}
