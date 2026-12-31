import {
  DesktopUpdatePayloadError,
  decodeDesktopUpdateCommandError,
  parseDesktopUpdateProgress,
  type DesktopUpdateProgress,
  type DesktopUpdateInfo,
} from "@opencorvus-ai/transport-protocol"
import { createSignal, onCleanup } from "solid-js"
import { captureApiAuthority } from "./api-state"
import { publishManagedServerOutcome } from "./connection"
import { showAppDialog } from "./app-dialog"
import { getHostTransport } from "./host-transport-runtime"
import { createVisibilityInterval, type VisibilityInterval } from "../utils/visibility-interval"
import { formatNumber, t } from "../utils/i18n"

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
const [activeDownload, setActiveDownload] = createSignal<{ id: number; version: string; unlisten?: () => void }>()
const desktopUpdateDownloading = () => activeDownload() !== undefined
const [desktopUpdateInstalling, setDesktopUpdateInstalling] = createSignal(false)
const [desktopUpdateProgress, setDesktopUpdateProgress] = createSignal<DesktopUpdateProgress | null>(null)
const [operationError, setOperationError] = createSignal<unknown>()
function desktopUpdateError(): string {
  const check = desktopUpdateCheck()
  const error = check.status === "failed" ? check.error : operationError()
  if (error instanceof DesktopUpdatePayloadError) return t("about.update_invalid_response", { field: error.message })
  return error == null ? "" : errorMessage(error)
}

let nextDownloadID = 0
let updateMonitor: VisibilityInterval | undefined
let lastAutomaticCheck = 0
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000

function errorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const input = error
    if (typeof input.message === "string" && input.message.trim()) {
      return "code" in input && typeof input.code === "string" && input.code.trim()
        ? `${input.code.trim()}: ${input.message.trim()}`
        : input.message.trim()
    }
  }
  return error instanceof Error ? error.message : String(error)
}

function observeProgress(id: number, payload: unknown) {
  const owner = activeDownload()
  const previous = desktopUpdateProgress()
  if (!owner || owner.id !== id || !previous || previous.finished) return
  try {
    const next = parseDesktopUpdateProgress(payload)
    if (next.version !== owner.version || next.downloadedBytes < previous.downloadedBytes) return
    const totalBytes = next.totalBytes ?? previous.totalBytes
    if (totalBytes !== undefined && (next.downloadedBytes > totalBytes ||
      (previous.totalBytes !== undefined && previous.totalBytes !== totalBytes))) return
    setDesktopUpdateProgress({ ...next, totalBytes })
  } catch (error) {
    setOperationError(() => error)
  }
}

function retireDownload() {
  const owner = activeDownload()
  setActiveDownload(undefined)
  owner?.unlisten?.()
}

export function desktopUpdateSupported(): boolean {
  return getHostTransport().capabilities.nativeCommands["desktopUpdate.check"]
}

export async function checkDesktopUpdate(): Promise<void> {
  if (!desktopUpdateSupported() || desktopUpdateChecking() || desktopUpdateDownloading() || desktopUpdateInstalling()) return
  setDesktopUpdateCheck({ status: "checking" })
  setOperationError(undefined)
  try {
    const info = await getHostTransport().native({ kind: "desktopUpdate.check" })
    publishUpdateInfo(info, Date.now())
  } catch (error) {
    setDesktopUpdateCheck({ status: "failed", checkedAt: Date.now(), error })
  }
}

export async function downloadDesktopUpdate(): Promise<void> {
  if (desktopUpdateChecking() || desktopUpdateDownloading() || desktopUpdateInstalling()) return
  const version = desktopUpdateInfo()?.version
  if (!version) throw new DesktopUpdatePayloadError("version")
  const id = ++nextDownloadID
  const owner: NonNullable<ReturnType<typeof activeDownload>> = { id, version }
  setActiveDownload(owner)
  setDesktopUpdateProgress({ version, downloadedBytes: 0, finished: false })
  setOperationError(undefined)
  try {
    const host = getHostTransport()
    if (!host.listen) throw new Error("Desktop update progress listener unavailable")
    const unlisten = await host.listen<unknown>("overlay:desktop-update-progress", event => observeProgress(id, event.payload))
    if (activeDownload()?.id !== id) return unlisten()
    owner.unlisten = unlisten
    const response = await host.native({ kind: "desktopUpdate.download", expectedVersion: version })
    if (activeDownload()?.id !== id) return
    if (response.version !== version || !response.available || response.downloadedBytes === undefined)
      throw new DesktopUpdatePayloadError("prepared update")
    publishUpdateInfo(response, desktopUpdateCheck().checkedAt ?? Date.now())
  } catch (error) {
    if (activeDownload()?.id === id) setOperationError(() => error)
  } finally {
    if (activeDownload()?.id === id) retireDownload()
  }
}

/** Human-readable byte count for update size and download progress. */
export function formatDesktopUpdateBytes(bytes: number): string {
  if (bytes < 1024) return `${formatNumber(bytes)} B`
  if (bytes < 1024 * 1024)
    return `${formatNumber(bytes / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KiB`
  return `${formatNumber(bytes / (1024 * 1024), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MiB`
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
async function runDesktopUpdateInstall(expectedVersion: string): Promise<void> {
  const info = desktopUpdateInfo()
  if (info?.version !== expectedVersion || info.downloadedBytes === undefined) {
    throw new DesktopUpdatePayloadError("downloadedBytes")
  }
  setOperationError(undefined)
  const authority = captureApiAuthority()
  try {
    await getHostTransport().native({ kind: "desktopUpdate.install", expectedVersion: info.version })
  } catch (error) {
    const failure = decodeDesktopUpdateCommandError(error)
    setOperationError(() => failure ?? error)
    if (failure?.recovery) {
      try {
        await publishManagedServerOutcome(failure.recovery, authority)
      } catch (projection) {
        setOperationError(() => new AggregateError([failure, projection], errorMessage(failure)))
      }
    }
    const code = failure?.code
    if (code !== "DESKTOP_UPDATE_SHUTDOWN_FAILED" && code !== "DESKTOP_UPDATE_INSTALL_FAILED") {
      const stale = desktopUpdateInfo()
      if (stale) publishUpdateInfo({ ...stale, downloadedBytes: undefined }, desktopUpdateCheck().checkedAt ?? Date.now())
      setDesktopUpdateProgress(null)
    }
  }
}

/** Bind the explicit action to its owner, which can close during the download. */
export function createDesktopUpdateAction() {
  let disposed = false
  onCleanup(() => {
    disposed = true
  })
  return async () => {
    const info = desktopUpdateInfo()
    if (disposed || !info?.available || !info.version || desktopUpdateDownloading() || desktopUpdateInstalling()) return
    if (info.downloadedBytes === undefined) await downloadDesktopUpdate()
    const prepared = desktopUpdateInfo()
    if (disposed || prepared?.version !== info.version || prepared.downloadedBytes === undefined) return
    await confirmAndInstallDesktopUpdate(info.version)
  }
}

async function confirmAndInstallDesktopUpdate(expectedVersion: string): Promise<void> {
  if (desktopUpdateInstalling()) return
  setDesktopUpdateInstalling(true)
  try {
    const result = await showAppDialog({
      title: t("about.update_install_title"),
      message: t("about.update_install_message", { version: expectedVersion }),
      okLabel: t("about.update_restart"),
      cancel: true,
      openingGuard: () =>
        desktopUpdateInfo()?.version === expectedVersion && desktopUpdateInfo()?.downloadedBytes !== undefined,
    })
    if (result.confirmed && desktopUpdateInfo()?.version === expectedVersion) {
      await runDesktopUpdateInstall(expectedVersion)
    }
  } finally {
    setDesktopUpdateInstalling(false)
  }
}

export async function installDesktopUpdate(expectedVersion: string): Promise<void> {
  if (desktopUpdateInstalling()) return
  setDesktopUpdateInstalling(true)
  try {
    await runDesktopUpdateInstall(expectedVersion)
  } finally {
    setDesktopUpdateInstalling(false)
  }
}

function automaticUpdateCheck(): void {
  if (!desktopUpdateSupported() || desktopUpdateChecking() || desktopUpdateDownloading() || desktopUpdateInstalling()) return
  const now = Date.now()
  if (now - lastAutomaticCheck < UPDATE_CHECK_INTERVAL_MS) return
  lastAutomaticCheck = now
  void checkDesktopUpdate()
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
  retireDownload()
  updateMonitor?.dispose()
  updateMonitor = undefined
  lastAutomaticCheck = 0
}

export {
  desktopUpdateChecking,
  desktopUpdateDownloading,
  desktopUpdateError,
  desktopUpdateInfo,
  desktopUpdateInstalling,
  desktopUpdateProgress,
}
