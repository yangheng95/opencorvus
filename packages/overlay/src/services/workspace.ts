import { batch } from "solid-js"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { saveSettings, settingsStore, setSettingsStore } from "../store/settings"
import { openFileReference, type FileDocumentOrigin } from "./file-workbench"
import { fileReferenceReveal, type FileReference, type FileReferenceLocation } from "../utils/file-reference"
import { projectDirectoryKey } from "../utils/project-directory"
import {
  isMissingProjectDirectoryError,
  readWorkspaceDirectoryFailure,
} from "../utils/project-directory-error"
export { isMissingProjectDirectoryError, readWorkspaceDirectoryFailure }
import {
  isAbsoluteServerPath, normalizeWorkspaceDirectoryInput, pathWithForwardSeparators,
} from "../utils/server-path"
import { AppLog } from "../utils/log"
import { formatErrorSummary } from "../utils/error-details"
import { t } from "../utils/i18n"
import { apiJson, captureApiAuthority, assertApiAuthorityCurrent, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { getHostTransport } from "./host-transport-runtime"
import { type ProjectEditorID } from "./host-transport"
import { nativeMessage, showAppDialog, type AppDialogOpenOptions } from "./app-dialog"
import { nativeOpen } from "../utils/native"
import { setProjectDirectoryContext } from "./project-directory"
import {
  activeDirectory, enterDirectoryFreeWorkspace, ownsWorkspaceSelection, refreshDirectoryFreeConfig,
} from "./workspace/scope"
import {
  admitWorkspaceSelection, applyDirectory, beginWorkspaceSelection, requestWorkspaceSelection,
  type ApplyDirectoryOptions,
} from "./workspace/selection"

export {
  workspaceMode,
  clearProjectScopeData, activeDirectory, syncActiveDirectoryApiContext,
  ownsWorkspaceSelection,
} from "./workspace/scope"

export {
  type ApplyDirectoryOptions, beginWorkspaceSelection, supersedePendingWorkspaceSelection,
  createWorkspaceDepartureIntent, commitWorkspaceDeparture, isWorkspaceSelectionReady,
  requestWorkspaceSelection, applyDirectory,
} from "./workspace/selection"

export {
  type ComposerProjectOperation,
  resolveGlobalComposerProject,
  resolveGlobalComposerSubmissionContext,
  promoteAnonymousProject,
  renameProjectRecord, deleteProjectState,
} from "./workspace/projects"

export interface ProjectEditor {
  id: ProjectEditorID
  label: string
}

export interface DiscoveredProject {
  id?: string
  directory: string
  name: string
  marker: string
}

export interface ProjectDiscovery {
  root: string
  defaultDirectory: string
  projects: DiscoveredProject[]
}

// IDE means Integrated Development Environment; these IDs are the public
// choices surfaced by the workspace UI and handled by the native host.
export const PROJECT_EDITORS: ProjectEditor[] = [
  { id: "vscode", label: "VS Code" },
  { id: "pycharm", label: "PyCharm" },
  { id: "webstorm", label: "WebStorm" },
  { id: "intellij", label: "IntelliJ IDEA" },
  { id: "cursor", label: "Cursor" },
]

/**
 * Close the current project selection without deleting project data.
 * This is the single lifecycle path for Project -> Close Project.
 */
export async function closeProject(): Promise<void> {
  const authority = captureApiAuthority()
  const admission = await admitWorkspaceSelection(undefined, {
    committed: (epoch) => enterDirectoryFreeWorkspace("", epoch),
  })
  if (admission.kind === "unchanged") return
  if (!ownsWorkspaceSelection(admission.epoch)) throw new DOMException("Project closing superseded", "AbortError")
  await saveSettings({ fields: ["directory", "workspaceTaskID", "workspaceDirectory"] })
  if (!ownsWorkspaceSelection(admission.epoch)) throw new DOMException("Project closing superseded", "AbortError")
  if (isApiAuthorityCurrent(authority)) refreshDirectoryFreeConfig(authority, admission.epoch)
}

/**
 * Enter the directory-free global launcher. Durable Project ownership begins
 * only when the operator submits actual content.
 */
export async function openGlobalChatLauncher(selectionEpoch: number): Promise<void> {
  const authority = captureApiAuthority()
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Global launcher superseded", "AbortError")
  enterDirectoryFreeWorkspace(settingsStore.savedDirectory, selectionEpoch)
  refreshDirectoryFreeConfig(authority, selectionEpoch)
}

export function workspaceDirectoryCheckSummary(error: unknown): string {
  switch (readWorkspaceDirectoryFailure(error)?.kind) {
    case "missing":
      return t("cwd.path_missing")
    case "not-directory":
      return t("cwd.path_not_directory")
    case "host-path":
      return t("cwd.path_host_mismatch")
    default:
      return t("cwd.path_check_failed")
  }
}

/**
 * Leave a Project that no longer exists in the backend or on disk. Both an
 * in-app deletion and startup recovery use this single state transition so a
 * removed Project cannot remain the persisted API request context.
 */
export async function leaveUnavailableProject(directory: string): Promise<void> {
  const authority = captureApiAuthority()
  let recoveryEpoch: number | undefined
  const unavailableDirectory = directory.trim()
  if (!unavailableDirectory) return
  const unavailableKey = projectDirectoryKey(unavailableDirectory)
  const ownsRuntimeDirectory = projectDirectoryKey(activeDirectory()) === unavailableKey
  const ownsPersistedDirectory = projectDirectoryKey(settingsStore.directory) === unavailableKey
  const ownsSavedDirectory = projectDirectoryKey(settingsStore.savedDirectory) === unavailableKey
  const ownsWorkspaceDirectory = projectDirectoryKey(settingsStore.workspaceDirectory) === unavailableKey
  if (!ownsRuntimeDirectory && !ownsPersistedDirectory && !ownsSavedDirectory && !ownsWorkspaceDirectory) return
  const savedDirectory = ownsSavedDirectory ? "" : settingsStore.savedDirectory
  if (ownsRuntimeDirectory) {
    recoveryEpoch = batch(() => {
      const epoch = beginWorkspaceSelection()
      enterDirectoryFreeWorkspace(savedDirectory, epoch)
      return epoch
    })
    await saveSettings({ fields: ["directory", "workspaceTaskID", "workspaceDirectory"] })
  } else {
    // A selected Task or Session can temporarily own another live Project
    // while settings still retain this removed directory. Clear only the
    // persisted restore fields referencing the removed project so the
    // unrelated live selection is preserved.
    const fields: ("directory" | "workspaceTaskID" | "workspaceDirectory")[] = []
    const updates: Partial<
      Pick<typeof settingsStore, "directory" | "savedDirectory" | "workspaceTaskID" | "workspaceDirectory">
    > = {}
    if (ownsPersistedDirectory) updates.directory = ""
    if (ownsSavedDirectory) {
      updates.savedDirectory = ""
      fields.push("directory")
    }
    if (ownsPersistedDirectory || ownsWorkspaceDirectory) {
      updates.workspaceTaskID = ""
      updates.workspaceDirectory = ""
      fields.push("workspaceTaskID", "workspaceDirectory")
    }
    setSettingsStore(updates)
    if (fields.length > 0) await saveSettings({ fields })
  }
  if (recoveryEpoch !== undefined && ownsWorkspaceSelection(recoveryEpoch) && isApiAuthorityCurrent(authority))
    refreshDirectoryFreeConfig(authority, recoveryEpoch)
}

/** Produce a user-facing error message: translated key + error summary (with cause, without JS stack frames). */
function errorText(key: string, error: unknown): string {
  const detail = formatErrorSummary(error)
  return detail ? `${t(key)}: ${detail}` : t(key)
}

// ── Path utilities (internal) ──

function absolutePath(value: string): boolean {
  return /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(value)
}

function joinPath(base: string, value: string): string {
  if (!base) return value
  if (absolutePath(value)) return value
  if (/[\\/]$/.test(base)) return `${base}${value}`
  const sep = base.includes("\\") ? "\\" : "/"
  return `${base}${sep}${value}`
}

// ── Tauri file / directory pickers ──

/** Open a native directory picker. Returns the selected path, or an empty string when cancelled. */
export async function pickDirectory(start?: string): Promise<string> {
  const selected = await getHostTransport().native({ kind: "workspace.pickDir", start })
  if (selected === null || selected === undefined) return ""
  if (typeof selected !== "string") throw new Error("workspace.pickDir returned a non-string payload")
  return selected
}

export async function checkWorkspaceDirectory(path: string, authority: ApiAuthority, signal?: AbortSignal): Promise<string> {
  assertApiAuthorityCurrent(authority)
  const query = new URLSearchParams({ path })
  const checked = await apiJson<{ directory: string }>(`global/projects/check-directory?${query}`, { authority, signal })
  assertApiAuthorityCurrent(authority)
  return checked.directory
}

/** Choose a server-side directory through this host's declared UI capability. */
export async function chooseWorkspaceDirectory(options: {
  title: string
  message: string
  start?: string
  okLabel?: string
  presentation?: Pick<AppDialogOpenOptions, "openingGuard" | "returnFocusTarget">
}): Promise<string> {
  if (!getHostTransport().capabilities.ui.manualWorkspacePathEntry) return pickDirectory(options.start)
  const authority = captureApiAuthority()
  let checkedDirectory = ""
  const result = await showAppDialog({
    ...options.presentation,
    title: options.title,
    message: options.message,
    input: true,
    inputLabel: t("cwd.path_label"),
    inputPlaceholder: t("cwd.path_placeholder"),
    inputValue: options.start,
    inputRequired: true,
    inputRequiredMessage: t("cwd.path_required"),
    validateInput: (value) =>
      isAbsoluteServerPath(normalizeWorkspaceDirectoryInput(value)) ? undefined : t("cwd.path_absolute_required"),
    submittingLabel: t("cwd.path_checking"),
    cancelWhileSubmitting: true,
    confirmErrorSummary: workspaceDirectoryCheckSummary,
    onConfirm: async (value, signal) => {
      if (!signal) throw new Error("Cancellable directory check requires its dialog signal")
      const directory = normalizeWorkspaceDirectoryInput(String(value ?? ""))
      checkedDirectory = await checkWorkspaceDirectory(directory, authority, signal)
    },
    cancel: true,
    okLabel: options.okLabel,
  })
  return result.confirmed ? checkedDirectory : ""
}

export async function loadDiscoveredProjects(authority = captureApiAuthority(), signal?: AbortSignal): Promise<ProjectDiscovery> {
  const result = await apiJson<ProjectDiscovery>("global/projects/discover", { authority, signal })
  const root = typeof result?.root === "string" ? result.root : ""
  const defaultDirectory = typeof result?.defaultDirectory === "string" ? result.defaultDirectory.trim() : ""
  const projects = Array.isArray(result?.projects)
    ? result.projects
        .filter((item) => item && typeof item.directory === "string" && typeof item.name === "string")
        .map((item) => ({
          id: typeof item.id === "string" ? item.id : undefined,
          directory: String(item.directory),
          name: String(item.name),
          marker: typeof item.marker === "string" ? item.marker : "",
        }))
    : []
  return { root, defaultDirectory, projects }
}

// ── browseDirectory ──

/**
 * Open a native directory picker and apply the selected directory.
 */
export async function browseDirectory(options?: {
  returnFocusTarget?: HTMLElement | null
  /** Settings can choose a project scope without navigating the main workspace. */
  openProjectHome?: boolean
}): Promise<void> {
  const authority = captureApiAuthority()
  try {
    const selected = await chooseWorkspaceDirectory({
      title: t("cwd.title"),
      message: t("work_ledger.tooltip.create.existing_folder"),
      start: activeDirectory(),
      okLabel: t("cwd.choose_level"),
      ...(options?.returnFocusTarget
        ? { presentation: { returnFocusTarget: () => options.returnFocusTarget! } }
        : {}),
    })
    if (!selected) return
    assertApiAuthorityCurrent(authority)
    await setDirectory(selected, { authority, openProjectHome: options?.openProjectHome ?? true })
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return
    AppLog.error("ui", "Failed to set working directory", { error: String(e) })
    await nativeMessage(errorText("cwd.set_failed", e), {
      title: t("cwd.title"),
      kind: "error",
    })
  }
}

// ── revealPath ──

/** What actually happened when a path was surfaced to the user. */
export type PathRevealOutcome = "opened" | "copied"

/**
 * Hand a filesystem path to the user through whatever this host can really do.
 *
 * The desktop host opens the OS file manager. A browser cannot — no page may
 * drive Explorer or Finder — so there the same intent becomes "put the path on
 * the clipboard", which the browser host does support.
 *
 * This is a capability-selected *action*, not a fallback inside an action:
 * `nativeOpen` keeps throwing on hosts without `open-path` (see the note in
 * utils/native.ts), and `open-path` stays false for the browser. The choice
 * lives here, at the point where the UI decides what to offer, the same way
 * `manualWorkspacePathEntry` and `projectEditors: []` already work.
 */
export async function revealPath(target: string): Promise<PathRevealOutcome> {
  const path = typeof target === "string" ? target : ""
  if (!path.trim()) throw new Error("revealPath requires a non-empty path")
  if (getHostTransport().capabilities.nativeCommands["open-path"]) {
    const opened = await nativeOpen(path)
    if (!opened) throw new Error("native open returned false")
    return "opened"
  }
  await getHostTransport().native({ kind: "clipboard.writeText", text: path })
  return "copied"
}

/** The i18n key naming the path action this host offers. */
export function pathRevealLabelKey(): "cwd.open" | "cwd.copy_path" {
  return getHostTransport().capabilities.nativeCommands["open-path"] ? "cwd.open" : "cwd.copy_path"
}

/** The i18n key confirming a completed reveal, or "" when none is needed. */
export function pathRevealNoticeKey(outcome: PathRevealOutcome): "" | "cwd.path_copied" {
  return outcome === "copied" ? "cwd.path_copied" : ""
}

/** The i18n key describing a failed reveal on this host. */
export function pathRevealFailureKey(): "cwd.open_failed" | "cwd.copy_failed" {
  return getHostTransport().capabilities.nativeCommands["open-path"] ? "cwd.open_failed" : "cwd.copy_failed"
}

/**
 * Ready-to-show wording for a failed reveal, cause included. These keys carry
 * no `{{error}}` placeholder — they are appended to, the way every other
 * `cwd.*_failed` message in this module is — so callers must not try to
 * interpolate one.
 */
export function pathRevealFailureText(error: unknown): string {
  return errorText(pathRevealFailureKey(), error)
}

// ── openDirectory ──

/**
 * Surface the given directory (or the current active directory): the OS file
 * manager on desktop, the clipboard in the browser.
 */
export async function openDirectory(target?: string): Promise<void> {
  const dir = target ?? activeDirectory()
  if (!dir) return
  try {
    const outcome = await revealPath(dir)
    const notice = pathRevealNoticeKey(outcome)
    if (notice) await nativeMessage(t(notice, { path: dir }), { title: t("cwd.title") })
  } catch (e) {
    AppLog.error("ui", "Failed to reveal working directory", { error: String(e) })
    await nativeMessage(pathRevealFailureText(e), {
      title: t("cwd.title"),
      kind: "error",
    })
  }
}

// ── openDirectoryInEditor ──

/**
 * Open the given directory or file path (or the current active directory) with
 * the requested project editor.
 */
export async function openDirectoryInEditor(editor: ProjectEditorID, target?: string): Promise<void> {
  await openProjectPathInEditor(editor, target ?? activeDirectory())
}

/**
 * Open a project path (directory or file) in the selected IDE.
 * Relative paths are resolved against the active project directory.
 */
export async function openProjectPathInEditor(
  editor: ProjectEditorID,
  target?: string,
  location?: Partial<FileReferenceLocation>,
): Promise<void> {
  const rawTarget = typeof target === "string" ? target : ""
  if (!rawTarget) return
  const baseDirectory = activeDirectory()
  const resolvedTarget = absolutePath(rawTarget) ? rawTarget : baseDirectory ? joinPath(baseDirectory, rawTarget) : ""
  if (!resolvedTarget) return
  try {
    await getHostTransport().native({
      kind: "workspace.openProjectEditor",
      editor,
      path: resolvedTarget,
      ...(location?.line === undefined ? {} : { line: location.line }),
      ...(location?.line === undefined || location.column === undefined ? {} : { column: location.column }),
    })
  } catch (e) {
    const label = PROJECT_EDITORS.find((item) => item.id === editor)?.label ?? editor
    AppLog.error("ui", "Failed to open workspace path in editor", {
      editor,
      path: resolvedTarget,
      error: String(e),
    })
    await nativeMessage(errorText("cwd.open_editor_failed", e), {
      title: t("cwd.open_in_editor", { name: label }),
      kind: "error",
    })
  }
}

function isHomeRelativePath(path: string): boolean {
  return path === "~" || path.startsWith("~/") || path.startsWith("~\\")
}

export async function openPathInSelectedEditor(
  target: string,
  location?: Partial<FileReferenceLocation>,
  document?: FileDocumentOrigin,
): Promise<void> {
  const path = editorTargetPath(target)
  if (!path) {
    if (typeof target === "string" && target.trim()) {
      await nativeMessage(t("cwd.path_required"), {
        title: t("cwd.title"),
        kind: "error",
      })
    }
    return
  }
  const directory = document ? document.target.directory : activeDirectory().trim()
  if (directory && !isHomeRelativePath(path)) {
    await openProjectPathInWorkbench(target, location, document)
    return
  }
  if (!getHostTransport().capabilities.nativeCommands["workspace.openProjectEditor"]) {
    await openProjectPathInWorkbench(target, location, document)
    return
  }
  await openProjectPathInEditor(settingsStore.projectEditor, path, location)
}

export async function openProjectFile(target: string, location?: Partial<FileReference>): Promise<void> {
  const path = editorTargetPath(target)
  if (!path) {
    if (typeof target === "string" && target.trim()) {
      await nativeMessage(t("cwd.path_required"), {
        title: t("cwd.title"),
        kind: "error",
      })
    }
    return
  }
  const directory = activeDirectory().trim()
  if (directory && !isHomeRelativePath(path)) {
    await openProjectPathInWorkbench(target, location)
    return
  }
  if (
    location?.workbenchOnly ||
    location?.line !== undefined ||
    location?.markdownSection ||
    !getHostTransport().capabilities.nativeCommands["open-path"]
  ) {
    await openProjectPathInWorkbench(target, location)
    return
  }
  await nativeOpen(path)
}

async function openProjectPathInWorkbench(
  target: string,
  location?: Partial<FileReference>,
  document?: FileDocumentOrigin,
): Promise<void> {
  const authority = captureApiAuthority()
  const directory = document ? document.target.directory : activeDirectory().trim()
  const rawTarget = typeof target === "string" ? target : ""
  if (!directory || !rawTarget) return
  assertApiAuthorityCurrent(authority)
  await openFileReference(rawTarget, { directory, authority }, fileReferenceReveal(location), document)
}

export function editorTargetPath(target: string): string {
  const path = typeof target === "string" ? target : ""
  if (!path || isAbsoluteServerPath(path) || path === "~" || path.startsWith("~/") || path.startsWith("~\\")) {
    return path
  }
  const base = activeDirectory().trim()
  if (!base) return ""
  return `${pathWithForwardSeparators(base, base).replace(/\/+$/, "")}/${pathWithForwardSeparators(path, base).replace(/^\/+/, "")}`
}

// ── setDirectory ──

/**
 * Set the working directory to `value`. `value` must be a non-empty path the
 * user explicitly chose; passing an empty string throws rather than silently
 * creating a temp workspace (that fallback was removed — see CHANGELOG for
 * the temp-workspace deletion rationale).
 */
export async function setDirectory(
  value: string,
  options: Omit<ApplyDirectoryOptions, "selectionEpoch"> = {},
): Promise<void> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const next = typeof value === "string" ? value.trim() : ""
  if (!next) throw new Error(t("cwd.path_required"))
  // Admit and register the target project directory with the backend before
  // switching active directory state so project-scoped observers (such as RSI
  // overview) never race ahead of SQLite project identity registration.
  const admission = await requestWorkspaceSelection({ kind: "project", directory: next }, async () => {
    if (!appStore.connected) return
    try {
      await apiJson(`project/current?${new URLSearchParams({ directory: next })}`, {
        authority,
        signal: options.signal,
      })
    } catch (error) {
      if (isMissingProjectDirectoryError(error, next)) {
        throw new Error(`${t("cwd.path_missing")}: ${next}`, { cause: error })
      }
      throw error
    }
  })
  if (admission.kind === "unchanged") return
  const applied = await applyDirectory(next, { ...options, authority, save: true, selectionEpoch: admission.epoch })
  if (!applied) throw new DOMException("Project navigation superseded", "AbortError")
}

// ── ensureDefaultDirectory ──

/**
 * Preserve the current runtime directory, restore the user's last explicit
 * directory, or select the server's explicit launch directory. A directory-free
 * startup remains write-free until the operator submits real work.
 */
export async function ensureDefaultDirectory(authority = captureApiAuthority()): Promise<boolean> {
  assertApiAuthorityCurrent(authority)
  const workspaceEpoch = settingsStore.workspaceEpoch
  const directoryEpoch = settingsStore.directoryEpoch
  if (settingsStore.directory) return true
  const selectionEpoch = boardStore.selectEpoch
  const saved = settingsStore.savedDirectory.trim()
  const current = () => ownsWorkspaceSelection(selectionEpoch) && workspaceEpoch === settingsStore.workspaceEpoch &&
    directoryEpoch === settingsStore.directoryEpoch && !settingsStore.directory && saved === settingsStore.savedDirectory.trim()
  const target = saved || (await loadDiscoveredProjects(authority)).defaultDirectory
  assertApiAuthorityCurrent(authority)
  if (!current() || !target) return false
  try {
    await apiJson(`project/current?${new URLSearchParams({ directory: target })}`, { authority })
  } catch (error) {
    assertApiAuthorityCurrent(authority)
    if (!current()) return false
    if (!isMissingProjectDirectoryError(error, target)) throw error
    await leaveUnavailableProject(target)
    return false
  }
  assertApiAuthorityCurrent(authority)
  if (!current()) return false
  setProjectDirectoryContext(target, false)
  return true
}

/**
 * Ensure the workspace directory is resolved. Returns the active directory
 * resolved by `ensureDefaultDirectory()` from the current runtime, an explicit
 * saved choice, or the server's explicit launch directory. An unscoped startup
 * remains directory-free.
 */
export async function ensureWorkspaceDirectory(): Promise<string> {
  return activeDirectory()
}
