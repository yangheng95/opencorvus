import { createRenderer, RendererFailure } from "./RendererFailure"
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { appliedColorScheme, observeAppliedTheme } from "../../services/theme"
import { getLocale, t } from "../../utils/i18n"
import { ArtifactFrame } from "./ArtifactFrame"
import { mountUniverSpreadsheet } from "./univer-spreadsheet-adapter"
import { Button } from "../ui/Button"
import { captureApiAuthority, type ApiAuthority } from "../../services/api"
import {
  artifactSpreadsheetActiveSheet,
  artifactSpreadsheetSnapshot,
  setArtifactSpreadsheetActiveSheet,
  setArtifactSpreadsheetSnapshot,
} from "../../store/conversation-ui"
import { reportError } from "../../services/diagnostics"
import { attachEmbeddedSurfaceWheelGuard } from "./wheel-zoom-guard"

type SpreadsheetPayload = Extract<InteractiveArtifactPayload, { renderer: "spreadsheet@1" }>

export function SpreadsheetArtifact(props: { payload: SpreadsheetPayload; stateKey: string }) {
  const renderer = createRenderer()
  let host: HTMLDivElement | undefined
  let undoButton: HTMLButtonElement | undefined
  let redoButton: HTMLButtonElement | undefined
  let fitColumnsButton: HTMLButtonElement | undefined
  let stopWheelGuard: (() => void) | undefined
  let stopThemeObserver: (() => void) | undefined
  let stopHistoryObserver: (() => void) | undefined
  let stopActiveSheetObserver: (() => void) | undefined
  let draftOwner: { id: string; authority: ApiAuthority } | undefined
  let viewOwner: { id: string; authority: ApiAuthority } | undefined
  const [runtime, setRuntime] = createSignal<ReturnType<typeof mountUniverSpreadsheet>>()
  let pending: ReturnType<typeof mountUniverSpreadsheet> | undefined
  const [history, setHistory] = createSignal({ undos: 0, redos: 0 })

  async function runHistory(kind: "undo" | "redo", action: () => Promise<boolean>, trigger?: HTMLButtonElement) {
    const hadFocus = Boolean(trigger && document.activeElement === trigger)
    try {
      if (!(await action())) throw new Error(t("artifact.spreadsheet.history_failed"))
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
  createEffect(() => runtime()?.setLocale(getLocale(), t("common.close")))
  const hasUsableDimensions = () => {
    if (!host) return false
    const rect = host.getBoundingClientRect()
    return rect.width >= 24 && rect.height >= 24
  }
  const startMount = () => {
    if (disposed || mountStarted || !host) return
    mountStarted = true
    bootstrapResizeObserver?.disconnect()
    bootstrapResizeObserver = undefined
    try {
      const owner = { id: props.stateKey, authority: captureApiAuthority() }
      const mounted = mountUniverSpreadsheet(
        host,
        props.payload,
        getLocale(),
        appliedColorScheme() === "dark",
        props.payload.editable ? artifactSpreadsheetSnapshot(owner.id, owner.authority) : undefined,
        artifactSpreadsheetActiveSheet(owner.id, owner.authority),
        t("common.close"),
      )
      pending = mounted
      void mounted
        .ready()
        .then(() => {
          if (disposed) return
          stopHistoryObserver = mounted.observeHistory(setHistory)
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
  onMount(() => {
    if (!host) return
    stopWheelGuard = attachEmbeddedSurfaceWheelGuard(host)
    if (hasUsableDimensions()) {
      startMount()
      return
    }
    bootstrapResizeObserver = new ResizeObserver(() => {
      if (!disposed && !mountStarted && hasUsableDimensions()) startMount()
    })
    bootstrapResizeObserver.observe(host)
  })

  onCleanup(() => {
    disposed = true
    bootstrapResizeObserver?.disconnect()
    bootstrapResizeObserver = undefined
    stopWheelGuard?.()
    stopWheelGuard = undefined
    pending?.dispose()
    pending = undefined
    stopThemeObserver?.()
    stopHistoryObserver?.()
    stopActiveSheetObserver?.()
    const mounted = runtime()
    if (!mounted) return
    try {
      const sheetId = mounted.activeSheetId()
      if (viewOwner && sheetId) setArtifactSpreadsheetActiveSheet(viewOwner.id, sheetId, viewOwner.authority)
      if (draftOwner) setArtifactSpreadsheetSnapshot(draftOwner.id, mounted.snapshot(), draftOwner.authority)
    } finally {
      mounted.dispose()
    }
  })

  return (
    <ArtifactFrame
      payload={props.payload}
      exportFiles={() => {
        const mounted = runtime()
        if (!mounted) throw new Error(t("artifact.spreadsheet.load_failed"))
        return mounted.exportFiles()
      }}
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
            <p class="msg-artifact-spreadsheet__note">{t("artifact.spreadsheet.local_edits")}</p>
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
