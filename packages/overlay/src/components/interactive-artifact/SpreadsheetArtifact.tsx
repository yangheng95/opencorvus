import { createRenderer, RendererFailure } from "./RendererFailure"
import { createEffect, createSignal, onCleanup, onMount, Show, useContext } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { appliedColorScheme, observeAppliedTheme } from "../../services/theme"
import { getLocale, t } from "../../utils/i18n"
import { ArtifactFrame, ArtifactWorkspaceHostContext } from "./ArtifactFrame"
import { mountUniverSpreadsheet } from "./univer-spreadsheet-adapter"
import { Button } from "../ui/Button"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import {
  artifactSpreadsheetActiveSheet,
  artifactSpreadsheetDraftRecord,
  setArtifactSpreadsheetActiveSheet,
  setArtifactSpreadsheetSnapshot,
} from "../../store/conversation-ui"
import { reportError } from "../../services/diagnostics"
import { attachEmbeddedSurfaceWheelGuard } from "./wheel-zoom-guard"

type SpreadsheetPayload = Extract<InteractiveArtifactPayload, { renderer: "spreadsheet@1" }>
type WorkbookOwner = { id: string; authority: ApiAuthority }
type MountedWorkbook = ReturnType<typeof mountUniverSpreadsheet>

export function SpreadsheetArtifact(props: { payload: SpreadsheetPayload; stateKey: string }) {
  const renderer = createRenderer()
  let host: HTMLDivElement | undefined
  let undoButton: HTMLButtonElement | undefined
  let redoButton: HTMLButtonElement | undefined
  let fitColumnsButton: HTMLButtonElement | undefined
  let stopWheelGuard: (() => void) | undefined
  let stopThemeObserver: (() => void) | undefined
  let stopHistoryObserver: (() => void) | undefined
  let stopMutationObserver: (() => void) | undefined
  let stopActiveSheetObserver: (() => void) | undefined
  let draftOwner: WorkbookOwner | undefined
  let viewOwner: WorkbookOwner | undefined
  const instanceID = `sheet-${Math.random().toString(36).slice(2)}-${Date.now()}`
  let syncedRevision = 0
  let lastSnapshot = ""
  const [runtime, setRuntime] = createSignal<MountedWorkbook>()
  const workspace = useContext(ArtifactWorkspaceHostContext)
  let pending: MountedWorkbook | undefined
  const [history, setHistory] = createSignal({ undos: 0, redos: 0 })

  async function prepareExport() {
    const mounted = runtime()
    if (!mounted) throw new Error(t("artifact.spreadsheet.load_failed"))
    await mounted.commitEditing()
    if (disposed || runtime() !== mounted) throw new DOMException("Workbook changed", "AbortError")
    if (draftOwner) publishSnapshot(mounted, draftOwner)
  }

  function currentWorkbook() {
    const mounted = runtime()
    if (!mounted) throw new Error(t("artifact.spreadsheet.load_failed"))
    return mounted
  }

  const exportFiles = () => currentWorkbook().exportFiles()
  const copyActiveSheet = () => currentWorkbook().activeSheetText()

  createEffect(() => {
    if (!workspace || !runtime()) return
    onCleanup(workspace.registerWorkbook(async () => {
      await prepareExport()
      return exportFiles()
    }))
  })

  function publishSnapshot(mounted: MountedWorkbook, owner: WorkbookOwner) {
    if (!isApiAuthorityCurrent(owner.authority)) return
    const latest = artifactSpreadsheetDraftRecord(owner.id, owner.authority)
    if (latest && latest.publisherID !== instanceID && latest.revision > syncedRevision) return
    const snap = mounted.snapshot()
    if (snap === lastSnapshot) return
    syncedRevision = setArtifactSpreadsheetSnapshot(owner.id, snap, owner.authority, instanceID)
    lastSnapshot = snap
  }

  async function runHistory(kind: "undo" | "redo", action: () => Promise<boolean>, trigger?: HTMLButtonElement) {
    const hadFocus = Boolean(trigger && document.activeElement === trigger)
    try {
      if (!(await action())) throw new Error(t("artifact.spreadsheet.history_failed"))
      const mounted = runtime()
      if (mounted && draftOwner) publishSnapshot(mounted, draftOwner)
      if (hadFocus && !disposed) {
        requestAnimationFrame(() => {
          if (disposed) return
          const active = document.activeElement
          const focusLost =
            !active ||
            active === document.body ||
            active === document.documentElement ||
            (active === trigger && Boolean(trigger?.disabled))
          if (!focusLost) return
          const counterpart = kind === "undo" ? redoButton : undoButton
          const candidates = [trigger, counterpart, fitColumnsButton, host]
          for (const candidate of candidates) {
            if (
              candidate?.isConnected &&
              !("disabled" in candidate && candidate.disabled) &&
              candidate.getClientRects().length > 0 &&
              !candidate.closest('[inert], [hidden], [aria-hidden="true"]')
            ) {
              candidate.focus({ preventScroll: true })
              return
            }
          }
        })
      }
    } catch (error) {
      reportError({
        id: "spreadsheet-history",
        title: t("artifact.actions.failed"),
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  let disposed = false
  let mountStarted = false
  let bootstrapResizeObserver: ResizeObserver | undefined
  let frameElement: HTMLElement | undefined
  let portalInertObserver: MutationObserver | undefined
  let preOpenInteractivePortals = new WeakSet<HTMLElement>()
  const isSpreadsheetPortalRoot = (node: Element): node is HTMLElement =>
    node instanceof HTMLElement &&
    (node.className.includes("univer") ||
      node.hasAttribute("data-u-comp") ||
      Boolean(node.querySelector("[data-u-comp], [class*='univer-']")))
  const snapshotInteractivePortals = () => {
    const next = new WeakSet<HTMLElement>()
    for (const child of Array.from(document.body.children)) {
      if (isSpreadsheetPortalRoot(child) && !child.inert) next.add(child)
    }
    preOpenInteractivePortals = next
  }
  const clearMovedPortalInert = () => {
    if (!frameElement || !frameElement.matches(":popover-open")) return
    for (const candidate of Array.from(frameElement.querySelectorAll<HTMLElement>("[inert]"))) {
      if (candidate === host) continue
      if (preOpenInteractivePortals.has(candidate)) {
        candidate.inert = false
      }
    }
  }
  const handleFrameToggle = () => {
    portalInertObserver?.disconnect()
    portalInertObserver = undefined
    if (!frameElement || !frameElement.matches(":popover-open")) {
      runtime()?.dismissTransientMenus()
      preOpenInteractivePortals = new WeakSet<HTMLElement>()
      return
    }
    clearMovedPortalInert()
    queueMicrotask(clearMovedPortalInert)
    requestAnimationFrame(clearMovedPortalInert)
    portalInertObserver = new MutationObserver(() => clearMovedPortalInert())
    portalInertObserver.observe(frameElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["inert"],
    })
  }
  createEffect(() => runtime()?.setLocale(getLocale(), t("common.close")))
  const hasUsableDimensions = () => {
    if (!host) return false
    const rect = host.getBoundingClientRect()
    return rect.width >= 24 && rect.height >= 24
  }
  // Switching surfaces can hide a reader or detach it entirely. In either
  // case Univer still owns the active cell until recalculation settles.
  async function saveOnLeave(mounted: MountedWorkbook, owner: WorkbookOwner, retire: boolean) {
    const owns = () => retire || (!disposed && runtime() === mounted)
    try {
      await mounted.commitEditing()
      if (owns()) publishSnapshot(mounted, owner)
    } catch (error) {
      if (owns() && isApiAuthorityCurrent(owner.authority)) {
        reportError({
          id: "spreadsheet-commit",
          title: t("artifact.actions.failed"),
          message: t("artifact.spreadsheet.history_failed"),
          details: error instanceof Error ? error.message : String(error),
        })
      }
    } finally {
      if (retire) mounted.dispose()
    }
  }

  const teardownRuntime = (saveDraft: boolean) => {
    pending?.dispose()
    pending = undefined
    stopThemeObserver?.()
    stopThemeObserver = undefined
    stopHistoryObserver?.()
    stopHistoryObserver = undefined
    stopMutationObserver?.()
    stopMutationObserver = undefined
    stopActiveSheetObserver?.()
    stopActiveSheetObserver = undefined
    const mounted = runtime()
    setRuntime(undefined)
    if (!mounted) return
    try {
      const sheetId = mounted.activeSheetId()
      if (viewOwner && sheetId) setArtifactSpreadsheetActiveSheet(viewOwner.id, sheetId, viewOwner.authority)
    } finally {
      if (saveDraft && draftOwner) void saveOnLeave(mounted, draftOwner, true)
      else mounted.dispose()
    }
  }

  const scheduleMount = () => {
    if (disposed || mountStarted || !host) return
    if (hasUsableDimensions()) {
      startMount()
      return
    }
    bootstrapResizeObserver?.disconnect()
    bootstrapResizeObserver = new ResizeObserver(() => {
      if (!disposed && !mountStarted && hasUsableDimensions()) startMount()
    })
    bootstrapResizeObserver.observe(host)
  }

  const startMount = () => {
    if (disposed || mountStarted || !host) return
    mountStarted = true
    bootstrapResizeObserver?.disconnect()
    bootstrapResizeObserver = undefined
    try {
      const owner = { id: props.stateKey, authority: captureApiAuthority() }
      const initialRecord = props.payload.editable
        ? artifactSpreadsheetDraftRecord(owner.id, owner.authority)
        : undefined
      syncedRevision = initialRecord?.revision ?? 0
      lastSnapshot = initialRecord?.snapshot ?? ""
      const mounted = mountUniverSpreadsheet(
        host,
        props.payload,
        getLocale(),
        appliedColorScheme() === "dark",
        initialRecord?.snapshot,
        artifactSpreadsheetActiveSheet(owner.id, owner.authority),
        t("common.close"),
      )
      pending = mounted
      void mounted
        .ready()
        .then(() => {
          if (disposed || pending !== mounted) return
          if (props.payload.editable) {
            const latest = artifactSpreadsheetDraftRecord(owner.id, owner.authority)
            if (latest && latest.publisherID !== instanceID && latest.revision > syncedRevision) {
              pending = undefined
              mounted.dispose()
              mountStarted = false
              scheduleMount()
              return
            }
            if (!lastSnapshot) lastSnapshot = mounted.snapshot()
          }
          const publishChanges = () => {
            if (!disposed && props.payload.editable) publishSnapshot(mounted, owner)
          }
          stopHistoryObserver = mounted.observeHistory((nextHistory) => {
            setHistory(nextHistory)
            publishChanges()
          })
          stopMutationObserver = mounted.observeMutations(publishChanges, () => void saveOnLeave(mounted, owner, false))
          stopActiveSheetObserver = mounted.observeActiveSheet((sheetId) => {
            setArtifactSpreadsheetActiveSheet(owner.id, sheetId, owner.authority)
          })
          stopThemeObserver = observeAppliedTheme(() => mounted.setDarkMode(appliedColorScheme() === "dark"))
          viewOwner = owner
          if (props.payload.editable) draftOwner = owner
          host!.dataset.ready = "true"
          pending = undefined
          setRuntime(mounted)
          renderer.ready()
        })
        .catch((error) => {
          if (disposed) return
          renderer.fail(error)
          pending = undefined
          mounted.dispose()
        })
    } catch (error) {
      renderer.fail(error)
    }
  }

  // Synchronize live or hidden mounted instances when another reader of the
  // same reading key publishes a newer workbook revision.
  createEffect(() => {
    if (!props.payload.editable) return
    const record = artifactSpreadsheetDraftRecord(props.stateKey, captureApiAuthority())
    if (!record || record.publisherID === instanceID || record.revision <= syncedRevision) return
    if (!mountStarted && !runtime() && !pending) return
    teardownRuntime(false)
    mountStarted = false
    scheduleMount()
  })

  onMount(() => {
    if (!host) return
    stopWheelGuard = attachEmbeddedSurfaceWheelGuard(host)
    scheduleMount()
  })

  onCleanup(() => {
    disposed = true
    portalInertObserver?.disconnect()
    portalInertObserver = undefined
    frameElement?.removeEventListener("toggle", handleFrameToggle)
    frameElement = undefined
    preOpenInteractivePortals = new WeakSet<HTMLElement>()
    bootstrapResizeObserver?.disconnect()
    bootstrapResizeObserver = undefined
    stopWheelGuard?.()
    stopWheelGuard = undefined
    teardownRuntime(true)
  })

  return (
    <ArtifactFrame
      payload={props.payload}
      onBeforeOpenWorkspace={snapshotInteractivePortals}
      elementRef={(element) => {
        frameElement?.removeEventListener("toggle", handleFrameToggle)
        frameElement = element
        frameElement.addEventListener("toggle", handleFrameToggle)
      }}
      prepareExport={prepareExport}
      exportFiles={exportFiles}
      copyText={copyActiveSheet}
      title={props.payload.title}
      kind="Spreadsheet"
      headerActions={
        <Show when={runtime()}>
          {(mounted) => (
            <>
              <Show when={props.payload.editable}>
                <Button
                  ref={(element: HTMLButtonElement) => {
                    undoButton = element
                  }}
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  disabled={history().undos === 0}
                  onClick={(event) => void runHistory("undo", () => mounted().undo(), event.currentTarget)}
                >
                  {t("artifact.spreadsheet.undo")}
                </Button>
                <Button
                  ref={(element: HTMLButtonElement) => {
                    redoButton = element
                  }}
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  disabled={history().redos === 0}
                  onClick={(event) => void runHistory("redo", () => mounted().redo(), event.currentTarget)}
                >
                  {t("artifact.spreadsheet.redo")}
                </Button>
              </Show>
              <Button
                ref={(element: HTMLButtonElement) => {
                  fitColumnsButton = element
                }}
                variant="ghost"
                size="sm"
                tone="neutral"
                onClick={() => mounted().fitColumns()}
              >
                {t("artifact.spreadsheet.fit_columns")}
              </Button>
            </>
          )}
        </Show>
      }
    >
      <Show
        when={!renderer.failed()}
        fallback={<RendererFailure state={renderer.state()} title={t("artifact.spreadsheet.load_failed")} />}
      >
        <div class="msg-artifact-spreadsheet-workspace">
          <Show when={props.payload.editable}>
            <p class="msg-artifact-spreadsheet__note" title={t("artifact.spreadsheet.local_edits")}>
              {t("artifact.spreadsheet.local_edits")}
            </p>
          </Show>
          <div
            inert={!runtime()}
            aria-busy={!runtime()}
            class="msg-artifact-spreadsheet"
            role="region"
            tabIndex={0}
            aria-label={props.payload.title}
            data-editable={props.payload.editable}
            ref={(element) => {
              host = element
            }}
          />
        </div>
      </Show>
    </ArtifactFrame>
  )
}
