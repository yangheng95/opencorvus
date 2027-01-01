import { Match, Show, Switch, createEffect, createMemo, createResource, createUniqueId, lazy, onCleanup, useContext } from "solid-js"
import { parseConversationInteractiveArtifactMessagePart } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority } from "../services/api-state"
import { activeProjectDirectory } from "../services/project-directory"
import { loadSessionInteractiveArtifact, type InteractiveArtifactPayload } from "../services/interactive-artifact"
import { interactiveArtifactReaderStateKey } from "../services/artifact-quote"
import {
  focusRightDockArtifactTab,
  openInteractiveArtifactInRightDock,
  pinnedInteractiveArtifactTabID,
  requestCloseRightDockArtifactTab,
} from "../services/right-dock-artifact"
import { rightDockOpen } from "../store/right-dock"
import { ArtifactWorkspaceHostContext, InteractiveArtifactDockContext } from "./interactive-artifact/ArtifactFrame"
import { previewSubscription } from "./interactive-artifact/preview-lifetime"
import { formatErrorDetails } from "../utils/error-details"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { fileIconName } from "../utils/file-icon"
import { interactiveArtifactIconName } from "../utils/artifact-tab-presentation"
import { t } from "../utils/i18n"
// Every renderer here loads on the first artifact that needs it. These seven
// used to be static, which put CodeMirror and its Lezer grammars (via the code
// and notebook renderers), the candlestick charting library, and the table core
// into the startup bundle of a window that may never show an artifact at all.
const DocumentArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/DocumentArtifact")).DocumentArtifact,
}))
const TableArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/TableArtifact")).TableArtifact,
}))
const CandlestickArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/CandlestickArtifact")).CandlestickArtifact,
}))
const McpAppArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/McpAppArtifact")).McpAppArtifact,
}))
const CodeArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/CodeArtifact")).CodeArtifact,
}))
const MediaArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/MediaArtifact")).MediaArtifact,
}))
const NotebookArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/NotebookArtifact")).NotebookArtifact,
}))
const ChartArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/ChartArtifact")).ChartArtifact,
}))
const DiagramArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/DiagramArtifact")).DiagramArtifact,
}))
const DiffArtifact = lazy(async () => ({ default: (await import("./interactive-artifact/DiffArtifact")).DiffArtifact }))
const FilePreviewArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/FilePreviewArtifact")).FilePreviewArtifact,
}))
const MapArtifact = lazy(async () => ({ default: (await import("./interactive-artifact/MapArtifact")).MapArtifact }))
const PresentationArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/PresentationArtifact")).PresentationArtifact,
}))
const SpreadsheetArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/SpreadsheetArtifact")).SpreadsheetArtifact,
}))
const DashboardArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/DashboardArtifact")).DashboardArtifact,
}))
const TimelineArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/TimelineArtifact")).TimelineArtifact,
}))
const NetworkArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/NetworkArtifact")).NetworkArtifact,
}))
const TreeArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/TreeArtifact")).TreeArtifact,
}))
const TerminalArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/TerminalArtifact")).TerminalArtifact,
}))
const Model3dArtifact = lazy(async () => ({
  default: (await import("./interactive-artifact/Model3dArtifact")).Model3dArtifact,
}))

type DocumentPayload = Extract<InteractiveArtifactPayload, { renderer: "document@1" }>
type TablePayload = Extract<InteractiveArtifactPayload, { renderer: "table@1" }>
type ChartPayload = Extract<InteractiveArtifactPayload, { renderer: "chart@1" }>
type DiagramPayload = Extract<InteractiveArtifactPayload, { renderer: "diagram@1" }>
type CodePayload = Extract<InteractiveArtifactPayload, { renderer: "code@1" }>
type DiffPayload = Extract<InteractiveArtifactPayload, { renderer: "diff@1" }>
type CandlestickPayload = Extract<InteractiveArtifactPayload, { renderer: "candlestick@1" }>
type MediaPayload = Extract<InteractiveArtifactPayload, { renderer: "media@1" }>
type FilePreviewPayload = Extract<InteractiveArtifactPayload, { renderer: "file-preview@1" }>
type MapPayload = Extract<InteractiveArtifactPayload, { renderer: "map@1" }>
type NotebookPayload = Extract<InteractiveArtifactPayload, { renderer: "notebook@1" }>
type PresentationPayload = Extract<InteractiveArtifactPayload, { renderer: "presentation@1" }>
type SpreadsheetPayload = Extract<InteractiveArtifactPayload, { renderer: "spreadsheet@1" }>
type DashboardPayload = Extract<InteractiveArtifactPayload, { renderer: "dashboard@1" }>
type TimelinePayload = Extract<InteractiveArtifactPayload, { renderer: "timeline@1" }>
type NetworkPayload = Extract<InteractiveArtifactPayload, { renderer: "network@1" }>
type TreePayload = Extract<InteractiveArtifactPayload, { renderer: "tree@1" }>
type TerminalPayload = Extract<InteractiveArtifactPayload, { renderer: "terminal@1" }>
type Model3dPayload = Extract<InteractiveArtifactPayload, { renderer: "model-3d@1" }>
type McpAppPayload = Extract<InteractiveArtifactPayload, { renderer: "mcp-app@1" }>

export function InteractiveArtifactPart(props: { part: unknown; directory?: string; inRightDock?: boolean }) {
  const reference = createMemo(() => parseConversationInteractiveArtifactMessagePart(props.part))
  const source = createMemo(
    () => {
      const sessionID = String((props.part as { sessionID?: unknown })?.sessionID || "").trim()
      const directory = (props.inRightDock ? props.directory ?? "" : activeProjectDirectory()).trim()
      if (!sessionID || !directory) return undefined
      return { sessionID, directory, authority: captureApiAuthority(), artifactID: reference().artifactID }
    },
    undefined,
    {
      equals: (previous, current) =>
        previous?.authority.revision === current?.authority.revision &&
        previous?.sessionID === current?.sessionID &&
        previous?.directory === current?.directory &&
        previous?.artifactID === current?.artifactID,
    },
  )
  const subscription = previewSubscription()
  onCleanup(() => subscription.retire())
  createEffect(() => {
    if (!source()) subscription.retire()
  })
  const [artifact, { refetch }] = createResource(source, (current) =>
    loadSessionInteractiveArtifact({ ...current, signal: subscription.replace() }),
  )
  const workspace = useContext(ArtifactWorkspaceHostContext)
  if (workspace) {
    onCleanup(workspace.registerPublished(() => {
      const current = source()
      if (!current || artifact.state !== "ready") return
      const record = artifact()
      if (record?.id === current.artifactID && record.sessionID === current.sessionID) return record.payload
    }))
  }
  const readingStateKey = () => {
    const current = artifact()!
    const currentSource = source()
    return interactiveArtifactReaderStateKey({
      authorityRevision: currentSource?.authority.revision ?? captureApiAuthority().revision,
      directory: currentSource?.directory ?? "",
      sessionID: current.sessionID,
      artifactID: current.id,
    })
  }
  const pinnedTabID = createMemo(() => {
    const current = source()
    return current ? pinnedInteractiveArtifactTabID(current.sessionID, current.artifactID, current.directory) : undefined
  })
  let returnFocusPending = false
  let returnFocusFrame: number | undefined
  let dockedCardEl: HTMLDivElement | undefined
  createEffect(() => {
    const pinned = pinnedTabID()
    if (pinned || !returnFocusPending) return
    returnFocusPending = false
    const artifactID = source()?.artifactID
    if (!artifactID) return
    if (returnFocusFrame !== undefined) cancelAnimationFrame(returnFocusFrame)
    const attemptReturnFocus = (remaining: number) => {
      returnFocusFrame = undefined
      const active = document.activeElement
      const hijackedByPassiveEditor = Boolean(
        active instanceof HTMLElement &&
          (active.id?.includes("__INTERNAL_EDITOR__") || active.closest("[data-u-comp='editor']")),
      )
      if (active && active !== document.body && !hijackedByPassiveEditor) return
      const anchor = document.querySelector<HTMLElement>(
        `.msg-artifact-anchor[data-artifact-anchor="${CSS.escape(artifactID)}"]`,
      )
      const target =
        anchor?.querySelector<HTMLElement>(".msg-artifact__immersive-action, .msg-artifact__dock-action") ??
        anchor?.querySelector<HTMLElement>(
          'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        )
      if (target && !target.closest("[inert]") && target.getClientRects().length > 0) {
        target.focus({ preventScroll: true })
        return
      }
      if (remaining > 0) {
        returnFocusFrame = requestAnimationFrame(() => attemptReturnFocus(remaining - 1))
      }
    }
    returnFocusFrame = requestAnimationFrame(() => attemptReturnFocus(20))
  })
  onCleanup(() => {
    if (returnFocusFrame !== undefined) cancelAnimationFrame(returnFocusFrame)
  })
  const openInRightDock = () => {
    const current = source()
    if (!current) return
    const loaded = artifact()
    const title = loaded?.payload.title || t("project_runtime.interactive_delivery")
    const renderer = loaded?.payload.renderer
    openInteractiveArtifactInRightDock({
      sessionID: current.sessionID,
      artifactID: current.artifactID,
      directory: current.directory,
      title,
      part: props.part,
      iconName: interactiveArtifactIconName(renderer, title),
      focus: true,
    })
  }

  return (
    <Show
      when={source()}
      fallback={<div class="msg-artifact-state msg-tool-error">{t("artifact.scope_required")}</div>}
    >
      <Show
        when={!props.inRightDock && pinnedTabID()}
        fallback={
          <Show
            when={!artifact.loading}
            fallback={
              <div class="msg-artifact-state" role="status" data-viewport-loading="true">
                {t("artifact.loading")}
              </div>
            }
          >
            <Show
              when={!artifact.error && artifact()}
              fallback={
                <Feedback
                  tone="error"
                  class="msg-artifact-state"
                  details={artifact.error ? formatErrorDetails(artifact.error) : undefined}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      aria-disabled={artifact.loading || undefined}
                      aria-busy={artifact.loading || undefined}
                      onClick={() => {
                        if (!artifact.loading) void refetch()
                      }}
                    >
                      {t(artifact.loading ? "common.retrying" : "common.retry")}
                    </Button>
                  }
                >
                  {t("artifact.load_failed")}
                </Feedback>
              }
            >
              {(record) => (
                <InteractiveArtifactDockContext.Provider value={{
                  artifactID: () => record().id,
                  inRightDock: () => Boolean(props.inRightDock),
                  openInRightDock,
                }}>
                  <Switch
                    fallback={
                      <div class="msg-artifact-state msg-tool-error" role="alert">
                        {t("artifact.renderer_unsupported")}
                      </div>
                    }
                  >
              <Match when={record().payload.renderer === "document@1"}>
                <DocumentArtifact stateKey={readingStateKey()} payload={record().payload as DocumentPayload} />
              </Match>
              <Match when={record().payload.renderer === "table@1"}>
                <TableArtifact
                  stateKey={readingStateKey()}
                  payload={record().payload as TablePayload}
                />
              </Match>
              <Match when={record().payload.renderer === "chart@1"}>
                <ChartArtifact stateKey={readingStateKey()} payload={record().payload as ChartPayload} />
              </Match>
              <Match when={record().payload.renderer === "diagram@1"}>
                <DiagramArtifact stateKey={readingStateKey()} payload={record().payload as DiagramPayload} />
              </Match>
              <Match when={record().payload.renderer === "code@1"}>
                <CodeArtifact stateKey={readingStateKey()} payload={record().payload as CodePayload} />
              </Match>
              <Match when={record().payload.renderer === "diff@1"}>
                <DiffArtifact stateKey={readingStateKey()} payload={record().payload as DiffPayload} />
              </Match>
              <Match when={record().payload.renderer === "candlestick@1"}>
                <CandlestickArtifact stateKey={readingStateKey()} payload={record().payload as CandlestickPayload} />
              </Match>
              <Match when={record().payload.renderer === "media@1"}>
                <MediaArtifact stateKey={readingStateKey()} payload={record().payload as MediaPayload} />
              </Match>
              <Match when={record().payload.renderer === "file-preview@1"}>
                <FilePreviewArtifact stateKey={readingStateKey()} payload={record().payload as FilePreviewPayload} downloads={record().downloads} />
              </Match>
              <Match when={record().payload.renderer === "map@1"}>
                <MapArtifact stateKey={readingStateKey()} payload={record().payload as MapPayload} />
              </Match>
              <Match when={record().payload.renderer === "notebook@1"}>
                <NotebookArtifact stateKey={readingStateKey()} payload={record().payload as NotebookPayload} />
              </Match>
              <Match when={record().payload.renderer === "presentation@1"}>
                <PresentationArtifact
                  stateKey={readingStateKey()}
                  payload={record().payload as PresentationPayload}
                  downloads={record().downloads}
                />
              </Match>
              <Match when={record().payload.renderer === "spreadsheet@1"}>
                <SpreadsheetArtifact stateKey={readingStateKey()} payload={record().payload as SpreadsheetPayload} />
              </Match>
              <Match when={record().payload.renderer === "dashboard@1"}>
                <DashboardArtifact stateKey={readingStateKey()} payload={record().payload as DashboardPayload} />
              </Match>
              <Match when={record().payload.renderer === "timeline@1"}>
                <TimelineArtifact stateKey={readingStateKey()} payload={record().payload as TimelinePayload} />
              </Match>
              <Match when={record().payload.renderer === "network@1"}>
                <NetworkArtifact stateKey={readingStateKey()} payload={record().payload as NetworkPayload} />
              </Match>
              <Match when={record().payload.renderer === "tree@1"}>
                <TreeArtifact stateKey={readingStateKey()} payload={record().payload as TreePayload} />
              </Match>
              <Match when={record().payload.renderer === "terminal@1"}>
                <TerminalArtifact stateKey={readingStateKey()} payload={record().payload as TerminalPayload} />
              </Match>
              <Match when={record().payload.renderer === "model-3d@1"}>
                <Model3dArtifact stateKey={readingStateKey()} payload={record().payload as Model3dPayload} />
              </Match>
              <Match when={record().payload.renderer === "mcp-app@1"}>
                <McpAppArtifact
                  payload={record().payload as McpAppPayload}
                  sessionID={record().sessionID}
                  artifactID={record().id}
                  directory={source()!.directory}
                />
              </Match>
                  </Switch>
                </InteractiveArtifactDockContext.Provider>
              )}
            </Show>
          </Show>
        }
      >
        {(tabID) => {
          const titleID = createUniqueId()
          const focusLabelID = createUniqueId()
          const returnLabelID = createUniqueId()
          return (
            <div
              ref={dockedCardEl}
              class="msg-artifact-docked"
              data-ui="interactive-artifact-docked"
              data-artifact-id={source()?.artifactID}
            >
              <div class="msg-artifact-docked__info">
                <Icon name="panel-right" size="compact" />
                <div class="msg-artifact-docked__copy">
                  <strong id={titleID}>{artifact()?.payload.title || t("project_runtime.interactive_delivery")}</strong>
                  <span>{t(rightDockOpen() ? "artifact.dock.opened_hint" : "artifact.dock.hidden_hint")}</span>
                </div>
              </div>
              <div class="msg-artifact-docked__actions">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  data-ui="artifact-dock-focus"
                  aria-labelledby={`${focusLabelID} ${titleID}`}
                  onClick={() => focusRightDockArtifactTab(tabID())}
                >
                  <span id={focusLabelID}>{t(rightDockOpen() ? "artifact.dock.focus" : "artifact.dock.show_panel")}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  data-ui="artifact-dock-return"
                  aria-labelledby={`${returnLabelID} ${titleID}`}
                  onClick={() => {
                    const active = document.activeElement
                    returnFocusPending = Boolean(!active || active === document.body || dockedCardEl?.contains(active))
                    requestCloseRightDockArtifactTab(tabID())
                  }}
                >
                  <span id={returnLabelID}>{t("artifact.dock.return_inline")}</span>
                </Button>
              </div>
            </div>
          )
        }}
      </Show>
    </Show>
  )
}
