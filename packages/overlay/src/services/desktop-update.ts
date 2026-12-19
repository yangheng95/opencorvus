import { createSignal } from "solid-js"
import { showAppDialog } from "./app-dialog"
import { getHostTransport } from "./host-transport-runtime"
import { listenTauriEvent } from "./tauri-transport"
import { createVisibilityInterval, type VisibilityInterval } from "../utils/visibility-interval"
import { t } from "../utils/i18n"

export interface DesktopUpdateInfo {
  currentVersion: string
  available: boolean
  version?: string
  notes?: string
  publicationDate?: string
  downloadedBytes?: number
}

export interface DesktopUpdateProgress {
  version: string
  downloadedBytes: number
  totalBytes?: number
  finished: boolean
}

type UpdateCheck =
  | { status: "idle" | "checking"; checkedAt?: never; info?: never }
  | { status: "failed"; checkedAt: number; error: unknown; info?: never }
  | { status: "available" | "latest"; checkedAt: number; info: DesktopUpdateInfo }

const [desktopUpdateCheck, setDesktopUpdateCheck] = createSignal<UpdateCheck>({ status: "idle" })
export { desktopUpdateCheck }
const desktopUpdateChecking = () => desktopUpdateCheck().status === "checking"
const desktopUpdateInfo = () => desktopUpdateCheck().info ?? null
function publishUpdateInfo(info: DesktopUpdateInfo, checkedAt: number) {
  setDesktopUpdateCheck({ status: info.available ? "available" : "latest", checkedAt, info })
}
const [desktopUpdateDownloading, setDesktopUpdateDownloading] = createSignal(false)
const [desktopUpdateProgress, setDesktopUpdateProgress] = createSignal<DesktopUpdateProgress | null>(null)
const [operationError, setOperationError] = createSignal<unknown>()
function desktopUpdateError(): string {
  const check = desktopUpdateCheck()
  const error = check.status === "failed" ? check.error : operationError()
  if (error instanceof DesktopUpdatePayloadError) return t("about.update_invalid_response", { field: error.message })
  return error == null ? "" : errorMessage(error)
}

class DesktopUpdatePayloadError extends Error {}
let progressListener: Promise<void> | undefined
let updateMonitor: VisibilityInterval | undefined
let lastAutomaticCheck = 0
let installing = false
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000

function nonBlank(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new DesktopUpdatePayloadError(label)
  return value.trim()
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  return nonBlank(value, label)
}

function optionalText(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") throw new DesktopUpdatePayloadError(label)
  return value.trim() || undefined
}

function optionalBytes(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new DesktopUpdatePayloadError(label)
  }
  return value
}

function requiredBytes(value: unknown, label: string): number {
  const bytes = optionalBytes(value, label)
  if (bytes === undefined) throw new DesktopUpdatePayloadError(label)
  return bytes
}

function parseDesktopUpdateInfo(value: unknown): DesktopUpdateInfo {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopUpdatePayloadError("response")
  }
  const input = value as Record<string, unknown>
  const available = input.available
  if (typeof available !== "boolean") throw new DesktopUpdatePayloadError("available")
  const parsed: DesktopUpdateInfo = {
    currentVersion: nonBlank(input.currentVersion, "currentVersion"),
    available,
    version: optionalString(input.version, "version"),
    notes: optionalText(input.notes, "notes"),
    publicationDate: optionalString(input.publicationDate, "publicationDate"),
    downloadedBytes: optionalBytes(input.downloadedBytes, "downloadedBytes"),
  }
  if (available && !parsed.version) throw new DesktopUpdatePayloadError("version")
  return parsed
}

function parseDesktopUpdateProgress(value: unknown): DesktopUpdateProgress {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopUpdatePayloadError("progress")
  }
  const input = value as Record<string, unknown>
  if (typeof input.finished !== "boolean") throw new DesktopUpdatePayloadError("finished")
  return {
    version: nonBlank(input.version, "version"),
    downloadedBytes: requiredBytes(input.downloadedBytes, "downloadedBytes"),
    totalBytes: optionalBytes(input.totalBytes, "totalBytes"),
    finished: input.finished,
  }
}

function errorMessage(error: unknown): string {
  if (error && typeof error === "object") {
    const input = error as { message?: unknown; code?: unknown }
    if (typeof input.message === "string" && input.message.trim()) {
      return typeof input.code === "string" && input.code.trim()
        ? `${input.code.trim()}: ${input.message.trim()}`
        : input.message.trim()
    }
  }
  return error instanceof Error ? error.message : String(error)
}

async function ensureProgressListener(): Promise<void> {
  if (progressListener) return progressListener
  progressListener = listenTauriEvent<unknown>("overlay:desktop-update-progress", (event) => {
    try {
      setDesktopUpdateProgress(parseDesktopUpdateProgress(event.payload))
    } catch (error) {
      setOperationError(() => error)
    }
  })
    .then(() => undefined)
    .catch((error) => {
      progressListener = undefined
      throw error
    })
  return progressListener
}

export function desktopUpdateSupported(): boolean {
  return getHostTransport().capabilities.nativeCommands["desktopUpdate.check"]
}

export async function checkDesktopUpdate(options: { background?: boolean; download?: boolean } = {}): Promise<void> {
  if (!desktopUpdateSupported() || desktopUpdateChecking() || desktopUpdateDownloading() || installing) return
  setDesktopUpdateCheck({ status: "checking" })
  setOperationError(undefined)
  try {
    const response = await getHostTransport().native({ kind: "desktopUpdate.check" })
    const info = parseDesktopUpdateInfo(response)
    publishUpdateInfo(info, Date.now())
    if (options.download && info.available && info.downloadedBytes === undefined) await downloadDesktopUpdate()
  } catch (error) {
    setDesktopUpdateCheck({ status: "failed", checkedAt: Date.now(), error })
  }
}

export async function downloadDesktopUpdate(): Promise<void> {
  if (desktopUpdateDownloading() || installing) return
  const version = desktopUpdateInfo()?.version
  if (!version) throw new DesktopUpdatePayloadError("version")
  setDesktopUpdateDownloading(true)
  setDesktopUpdateProgress({ version, downloadedBytes: 0, finished: false })
  setOperationError(undefined)
  try {
    await ensureProgressListener()
    const response = await getHostTransport().native({ kind: "desktopUpdate.download", expectedVersion: version })
    publishUpdateInfo(parseDesktopUpdateInfo(response), desktopUpdateCheck().checkedAt!)
  } catch (error) {
    setOperationError(() => error)
  } finally {
    setDesktopUpdateDownloading(false)
  }
}

/** Human-readable byte count for update size and download progress. */
export function formatDesktopUpdateBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

/** Live download description, shared by the sidebar affordance and the About panel. */
export function desktopUpdateProgressLabel(): string {
  const progress = desktopUpdateProgress()
  if (!progress) return t("about.update_downloading")
  const downloaded = formatDesktopUpdateBytes(progress.downloadedBytes)
  return progress.totalBytes === undefined
    ? t("about.update_progress_unknown", { downloaded })
    : t("about.update_progress", { downloaded, total: formatDesktopUpdateBytes(progress.totalBytes) })
}

/**
 * Confirm the restart, then install. Installing stops the local service and
 * relaunches the app, so this confirmation is the one gate that stays no
 * matter where the install was triggered from.
 */
export async function confirmAndInstallDesktopUpdate(): Promise<void> {
  if (installing) return
  const info = desktopUpdateInfo()
  if (!info?.version || info.downloadedBytes === undefined) return
  installing = true
  try {
    const result = await showAppDialog({
      title: t("about.update_install_title"),
      message: t("about.update_install_message", { version: info.version }),
      okLabel: t("about.update_restart"),
      cancel: true,
    })
    if (result.confirmed) await installDesktopUpdate(info.version)
  } finally {
    installing = false
  }
}

async function installDesktopUpdate(expectedVersion: string): Promise<void> {
  const info = desktopUpdateInfo()
  if (info?.version !== expectedVersion || info.downloadedBytes === undefined) {
    throw new DesktopUpdatePayloadError("downloadedBytes")
  }
  setOperationError(undefined)
  try {
    await getHostTransport().native({ kind: "desktopUpdate.install", expectedVersion: info.version })
  } catch (error) {
    setOperationError(() => error)
    const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined
    if (code !== "DESKTOP_UPDATE_SHUTDOWN_FAILED" && code !== "DESKTOP_UPDATE_INSTALL_FAILED") {
      const stale = desktopUpdateInfo()
      if (stale) publishUpdateInfo({ ...stale, downloadedBytes: undefined }, desktopUpdateCheck().checkedAt!)
      setDesktopUpdateProgress(null)
    }
  }
}

function automaticUpdateCheck(): void {
  if (!desktopUpdateSupported() || desktopUpdateChecking() || desktopUpdateDownloading() || installing) return
  const now = Date.now()
  if (now - lastAutomaticCheck < UPDATE_CHECK_INTERVAL_MS) return
  lastAutomaticCheck = now
  void checkDesktopUpdate({ background: true, download: true })
}

export function startDesktopUpdateMonitor(): void {
  if (updateMonitor || !desktopUpdateSupported()) return
  updateMonitor = createVisibilityInterval(automaticUpdateCheck, UPDATE_CHECK_INTERVAL_MS, {
    onVisible: automaticUpdateCheck,
  })
  updateMonitor.start()
  automaticUpdateCheck()
}

export function stopDesktopUpdateMonitor(): void {
  updateMonitor?.dispose()
  updateMonitor = undefined
  lastAutomaticCheck = 0
}

export { desktopUpdateChecking, desktopUpdateDownloading, desktopUpdateError, desktopUpdateInfo }
