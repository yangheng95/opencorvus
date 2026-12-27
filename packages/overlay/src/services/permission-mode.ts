import { createEffect, createRoot, createSignal, untrack } from "solid-js"
import { formatErrorSummary } from "../utils/error-details"
// Authorization-mode read/write shared by the settings Permissions group and
// the composer's permission icon control. The write path is serialized through
// a single tail so two surfaces racing on the same config key cannot land out
// of order, and a generation guard drops responses that lost their Project.
// When the active directory is a linked Git worktree (e.g. a worktree fork),
// EffectiveConfig on the server reads and enforces permission_mode from the
// owning project's primary worktree; resolve and target that same owner here.

import { appStore, type ConfigLoadIssue } from "../store/app"
import { loadConfigInfo, readConfigSnapshot } from "./config-load"
import { boardStore } from "../store/board"
import { apiJson, captureApiAuthority, assertApiAuthorityCurrent, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { t } from "../utils/i18n"
import { patchConfig, patchGlobalConfig, sessionConfigRefreshToken } from "./config"
import { activeProjectDirectory } from "./project-directory"
import { formatErrorDetails, reportError, reportWarning } from "./diagnostics"
import { projectDirectoryKey } from "../utils/project-directory"

export type PermissionMode = "ask" | "workspace_auto" | "full_access"

function parsePermissionMode(value: unknown): PermissionMode | undefined {
  return value === "ask" || value === "workspace_auto" || value === "full_access" ? value : undefined
}

interface LinkedWorktreePermissionOwner {
  activeKey: string
  authorityRevision: number
  selectionEpoch: number
  issue?: ConfigLoadIssue
  ownerDirectory: string
  mode: PermissionMode | undefined
  ready: boolean
}

const [linkedOwner, setLinkedOwner] = createSignal<LinkedWorktreePermissionOwner | undefined>()
let ownerResolveSequence = 0

async function resolveProjectOwnerDirectory(directory: string, authority: ApiAuthority): Promise<string> {
  const trimmed = directory.trim()
  if (!trimmed) return ""
  const project = await apiJson<{ worktree?: unknown }>(
    `project/current?directory=${encodeURIComponent(trimmed)}`,
    { authority },
  )
  const worktree = typeof project.worktree === "string" ? project.worktree.trim() : ""
  return worktree && worktree !== "/" ? worktree : trimmed
}

export function isManagedWorktreePath(directory: string): boolean {
  const normalized = directory.replaceAll("\\", "/")
  return /\/\.opencorvus\/(?:\.r\/project\/)?worktrees\//i.test(normalized)
}

createRoot(() => {
  createEffect(() => {
    sessionConfigRefreshToken()
    void appStore.config
    void refreshPermissionMode()
  })
})

function currentOwner() {
  const owner = linkedOwner()
  if (owner && owner.selectionEpoch === boardStore.selectEpoch &&
    owner.authorityRevision === captureApiAuthority().revision &&
    owner.activeKey === projectDirectoryKey(activeProjectDirectory())) return owner
}

export async function refreshPermissionMode({ reload = false } = {}): Promise<void> {
  const sequence = ++ownerResolveSequence
  const authority = captureApiAuthority()
  const selectionEpoch = boardStore.selectEpoch
  const active = activeProjectDirectory().trim()
  const activeKey = projectDirectoryKey(active)
  const owns = () => sequence === ownerResolveSequence && appStore.connected &&
    isApiAuthorityCurrent(authority) && boardStore.selectEpoch === selectionEpoch &&
    projectDirectoryKey(activeProjectDirectory()) === activeKey
  if (!appStore.connected || !active) {
    setLinkedOwner(undefined)
    if (appStore.connected && reload) await loadConfigInfo(undefined, { authority, directory: active })
    return
  }
  const scope = { activeKey, authorityRevision: authority.revision, selectionEpoch }
  const previous = untrack(currentOwner)
  if (!previous && isManagedWorktreePath(active)) {
    setLinkedOwner({ ...scope, ownerDirectory: active, mode: undefined, ready: false })
  }
  let ownerDirectory: string
  try {
    ownerDirectory = await resolveProjectOwnerDirectory(active, authority)
  } catch (cause) {
    if (owns()) setLinkedOwner({
      ...scope, ownerDirectory: previous?.ownerDirectory ?? active, mode: undefined, ready: false,
      issue: { resource: "config", message: formatErrorSummary(cause), cause },
    })
    return
  }
  if (!owns()) return
  if (projectDirectoryKey(ownerDirectory) === activeKey) {
    setLinkedOwner(undefined)
    if (reload) await loadConfigInfo(undefined, { authority, directory: active })
    return
  }
  if (previous?.ownerDirectory !== ownerDirectory) {
    setLinkedOwner({ ...scope, ownerDirectory, mode: undefined, ready: false })
  }
  const result = await readConfigSnapshot(`config?directory=${encodeURIComponent(ownerDirectory)}`, authority)
  if (!owns() || currentOwner()?.ownerDirectory !== ownerDirectory) return
  setLinkedOwner({
    ...scope, ownerDirectory, issue: result.issue,
    mode: parsePermissionMode(result.value?.permission_mode), ready: !!result.value,
  })
}

export function permissionOwnerDirectory(): string {
  return currentOwner()?.ownerDirectory ?? activeProjectDirectory().trim()
}

export function permissionModeIssue() {
  const owner = currentOwner()
  return owner ? owner.issue : appStore.configLoadIssues.find(issue => issue.resource === "config")
}

export function currentPermissionMode(): PermissionMode | undefined {
  const owner = currentOwner()
  if (owner) return owner.ready ? owner.mode : undefined
  return parsePermissionMode(appStore.config?.permission_mode)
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
          ++ownerResolveSequence
          const effectiveMode = parsePermissionMode(updated?.permission_mode)
          setLinkedOwner({
            selectionEpoch,
            activeKey: projectDirectoryKey(activeDir),
            authorityRevision: authority.revision,
            ownerDirectory: ownerDir,
            mode: effectiveMode ?? mode,
            ready: true,
          })
          if (effectiveMode && effectiveMode !== mode) {
            reportWarning({
              id: "permissions:mode-override",
              title: t("permissions.title"),
              message: t("permissions.mode_configuration_failed"),
              details: `Requested ${mode}, effective ${effectiveMode}`,
            })
          }
          return
        }
        const updated = await patchConfig(diff, {
          authority,
          directory: activeDir,
          isCurrentDirectory: (candidate) => activeProjectDirectory().trim() === candidate,
          ownsResponse,
        })
        if (!ownsResponse()) return
        const effectiveMode = parsePermissionMode(updated?.permission_mode)
        if (effectiveMode && effectiveMode !== mode) {
          reportWarning({
            id: "permissions:mode-override",
            title: t("permissions.title"),
            message: t("permissions.mode_configuration_failed"),
            details: `Requested ${mode}, effective ${effectiveMode}`,
          })
        }
      } else {
        const updated = await patchGlobalConfig(diff, { ownsResponse, authority })
        if (!ownsResponse()) return
        const effectiveMode = parsePermissionMode(updated?.permission_mode)
        if (effectiveMode && effectiveMode !== mode) {
          reportWarning({
            id: "permissions:mode-override",
            title: t("permissions.title"),
            message: t("permissions.mode_configuration_failed"),
            details: `Requested ${mode}, effective ${effectiveMode}`,
          })
        }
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
