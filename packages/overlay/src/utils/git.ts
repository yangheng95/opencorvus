import { t } from "./i18n"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { showAppDialog } from "../services/app-dialog"
import { activeDirectory, clearProjectScopeData } from "../services/workspace"
import { reloadProjectScope } from "../services/config"
import { loadMeta } from "../services/meta"
import { initializeProjectDirectoryGit } from "../services/project-git"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { AppLog } from "./log"
import { formatErrorDetails, formatErrorSummary } from "./error-details"

// ── Git Init Utilities ──

const GIT_BRANCH_FORBIDDEN_CHAR = /[\x00-\x1f\x7f\s~^:?*[\]\\]/

/**
 * Pure client-side mirror of `git check-ref-format --branch` rules so invalid
 * branch names are rejected before firing a doomed write request.
 */
export function isValidGitBranchName(value: string): boolean {
  const name = value.trim()
  if (!name || name === "@") return false
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".")) return false
  if (name.includes("//") || name.includes("..") || name.includes("@{")) return false
  if (GIT_BRANCH_FORBIDDEN_CHAR.test(name)) return false
  for (const segment of name.split("/")) {
    if (!segment || segment.startsWith(".") || segment.endsWith(".lock")) return false
  }
  return true
}

/**
 * Formats a Git commit/stash ISO timestamp for the active UI locale while
 * preserving the original string if the timestamp cannot be parsed.
 */
export function formatGitTimestamp(stamp: string, locale: string): string {
  const parsed = new Date(stamp)
  if (Number.isNaN(parsed.getTime())) return stamp
  return parsed.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })
}

/**
 * Returns true when the current directory is set, the overlay is connected,
 * and the directory has no git VCS branch yet (i.e. git is not initialised).
 */
export function canInitGit(): boolean {
  const directory = activeDirectory().trim()
  return !!directory && appStore.connected &&
    boardStore.vcsDirectory === directory &&
    boardStore.metadataAuthorityRevision === captureApiAuthority().revision &&
    !boardStore.vcsLoading && !boardStore.vcsError && boardStore.vcs?.initialized === false
}

/**
 * Initialize Git for the API client's active directory through the canonical
 * project endpoint. This primitive has no reload, notification, or retry
 * behavior so startup can await it before any project-scoped load begins.
 */
export async function initializeActiveDirectoryGit(authority = captureApiAuthority()): Promise<{ created: boolean }> {
  assertApiAuthorityCurrent(authority)
  const directory = activeDirectory()
  if (!directory) throw new Error("Git initialization requires an active directory")
  return await initializeProjectDirectoryGit(directory, { authority })
}

/**
 * POST project/current/init-git to initialise a git repository in the active
 * directory. The endpoint is idempotent and is the single source of truth;
 * do not block it on boardStore.vcs because that metadata can still be null
 * immediately after switching to a new directory. Calls resetProjectScope +
 * reloadProjectScope on success and shows a native notification. Returns
 * true once initialization is accepted; secondary view failures retain that
 * accepted fact. Original request failures keep their existing error contract.
 */
export async function initGitCurrent(options: { notify?: boolean; authority?: ApiAuthority } = {}): Promise<boolean> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const dir = activeDirectory()
  const selectionEpoch = boardStore.selectEpoch
  const owns = () => isApiAuthorityCurrent(authority) && selectionEpoch === boardStore.selectEpoch && activeDirectory() === dir
  if (!dir) return false
  let result: { created: boolean }
  try {
    result = await initializeActiveDirectoryGit(authority)
  } catch (e) {
    if (e instanceof ApiAuthorityChangedError) throw e
    if (!isApiAuthorityCurrent(authority)) throw e
    if (owns()) console.error("[git] Failed to initialize Git", e)
    if (owns() && options.notify !== false) {
      await showAppDialog({ title: t("git.init"), message: formatErrorSummary(e), kind: "error", openingGuard: owns })
    }
    return false
  }
  if (!owns()) return true
  let phase: "refresh" | "notification" = "refresh"
  try {
    clearProjectScopeData()
    await reloadProjectScope({ restoreWorkspace: false, authority })
    if (!owns()) return true
    await loadMeta(dir, authority, { joinPending: true })
    if (!owns()) return true
    if (options.notify !== false) {
      phase = "notification"
      const msg = result.created ? t("git.init_done", { dir }) : t("git.init_exists", { dir })
      await showAppDialog({ title: t("git.init"), message: msg, kind: "info", openingGuard: owns })
    }
  } catch (cause) {
    if (owns()) AppLog.warn("git", "Git initialization accepted; view update failed", {
      accepted: true, directory: dir, phase, cause, details: formatErrorDetails(cause),
      diagnosticID: `git:init-${phase}-failed`,
      diagnosticTitle: "Git initialization accepted; view update failed",
      diagnosticMessage: cause instanceof Error ? cause.message : String(cause),
      diagnosticDetails: formatErrorDetails(cause),
    })
  }
  return true
}
