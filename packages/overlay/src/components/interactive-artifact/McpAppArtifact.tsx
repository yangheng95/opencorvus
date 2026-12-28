import { type McpUiDownloadFileRequest } from "@modelcontextprotocol/ext-apps/app-bridge"
import { createUniqueId, createMemo, For, Show } from "solid-js"
import { captureApiAuthority, type ApiAuthority } from "../../services/api"
import { topLayerPortalMount } from "../../utils/top-layer"
import { formatNumber, t } from "../../utils/i18n"
import { Dialog } from "../ui/Dialog"
import { Button } from "../ui/Button"
import { ArtifactFrame } from "./ArtifactFrame"
import { Icon } from "../ui/Icon"
import { DropdownMenu } from "../ui/DropdownMenu"
import { artifactFilename } from "../../services/artifact-export"
import { hostErrorDetail, confirmationTitle, confirmationDetail, type McpAppArtifactProps } from "./McpAppArtifact.host"

import { createMcpRuntime } from "./McpAppArtifact.runtime"

export function McpAppArtifact(props: McpAppArtifactProps) {
  const scope = createMemo(() => ({
    sessionID: props.sessionID,
    artifactID: props.artifactID,
    directory: props.directory,
    authority: captureApiAuthority(),
  }))
  return (
    <Show when={scope()} keyed>
      {(current) => <McpAppInstance {...current} payload={props.payload} />}
    </Show>
  )
}

function McpAppInstance(props: McpAppArtifactProps & { authority: ApiAuthority }) {
  const {
    owns, lifecyclePayload, closed, displayMode, availableModes, applyDisplayMode, download, hostError, setHostError,
    confirmation, answerConfirmation, streamError, refreshError, deliveryFailure, deliverToolLifecycle, height,
    bindFrame, bindShell, shell,
  } = createMcpRuntime(props)
  const descriptionID = createUniqueId()
  let cancelButton: HTMLButtonElement | undefined

  return (
    <ArtifactFrame
      payload={lifecyclePayload()}
      title={props.payload.title}
      kind="MCP App"
      expandable={false}
      artifactID={props.artifactID}
      class={`msg-artifact--mcp-${displayMode()}`}
      elementRef={bindShell}
      headerActions={
        <Show when={!closed()}>
          <div class="msg-artifact-app__modes" aria-label={t("artifact.mcp_app.display_modes")}>
            <Show
              when={(() => {
                const lifecycle = lifecyclePayload().tool.lifecycle
                return lifecycle.status === "completed"
                  ? lifecycle.result.content.filter((item) => item.type === "resource" || item.type === "resource_link")
                  : []
              })()}
            >
              {(resources) => (
                <Show when={resources().length > 0}>
                  <DropdownMenu.Root placement="bottom-end" gutter={4} fitViewport>
                    <DropdownMenu.Trigger as={Button} variant="ghost" size="sm" tone="neutral">
                      <Icon name="attach" size="compact" />
                      {t("artifact.actions.resources", { count: formatNumber(resources().length) })}
                      <Icon name="chevron-down" size="compact" />
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal mount={displayMode() !== "inline" ? shell() : undefined}>
                      <DropdownMenu.Content class="msg-artifact__download-menu">
                        <For each={resources() as McpUiDownloadFileRequest["params"]["contents"]}>
                          {(resource) => (
                            <DropdownMenu.Item
                              onSelect={() =>
                                void download([resource]).catch((error) => {
                                  if (owns() && !(error instanceof DOMException && error.name === "AbortError"))
                                    setHostError({ cause: error })
                                })
                              }
                            >
                              <Icon name="download" size="compact" />
                              <span>
                                {artifactFilename(
                                  resource.type === "resource_link" ? resource.name : resource.resource.uri,
                                )}
                              </span>
                            </DropdownMenu.Item>
                          )}
                        </For>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </Show>
              )}
            </Show>
            <Button
              variant="ghost"
              size="mini"
              tone="neutral"
              aria-pressed={displayMode() === "inline"}
              aria-label={t("artifact.mcp_app.inline")}
              onClick={() => void applyDisplayMode("inline")}
            >
              <Icon name="restore" size="compact" />
            </Button>
            <Button
              variant="ghost"
              size="mini"
              tone="neutral"
              aria-pressed={displayMode() === "fullscreen"}
              disabled={!availableModes().includes("fullscreen")}
              aria-label={t("artifact.mcp_app.fullscreen")}
              onClick={() => void applyDisplayMode("fullscreen")}
            >
              <Icon name="maximize" size="compact" />
            </Button>
            <Button
              variant="ghost"
              size="mini"
              tone="neutral"
              aria-pressed={displayMode() === "pip"}
              disabled={!availableModes().includes("pip")}
              aria-label={t("artifact.mcp_app.pip")}
              onClick={() => void applyDisplayMode("pip")}
            >
              <Icon name="open-external" size="compact" />
            </Button>
          </div>
        </Show>
      }
    >
      <Show when={hostError()}>
        {(issue) => (
          <div class="msg-artifact-app__error" role="alert">
            <strong>{t("artifact.mcp_app.request_failed")}</strong>
            <span>{hostErrorDetail(issue().cause)}</span>
          </div>
        )}
      </Show>
      <Show when={!closed()} fallback={<div class="msg-artifact-state">{t("artifact.mcp_app.closed")}</div>}>
        <Dialog
          open={Boolean(confirmation())}
          role="alertdialog"
          mount={displayMode() === "inline" ? topLayerPortalMount(shell()) : shell()}
          title={<Show when={confirmation()}>{pending => confirmationTitle(pending())}</Show>}
          aria-describedby={descriptionID}
          formClass="app-dialog-form"
          backdropClose={false}
          onOpenAutoFocus={(event) => {
            if (!cancelButton) return
            event.preventDefault()
            cancelButton.focus({ preventScroll: true })
          }}
          onCloseAutoFocus={(event) => {
            if (!owns()) event.preventDefault()
          }}
          onClose={() => answerConfirmation(false)}
          footer={
            <div class="msg-artifact-app__confirmation-actions">
              <Button ref={cancelButton} variant="ghost" size="sm" tone="neutral" onClick={() => answerConfirmation(false)}>
                {t("common.cancel")}
              </Button>
              <Button variant="solid" size="sm" tone="accent" onClick={() => answerConfirmation(true)}>
                {t("common.continue")}
              </Button>
            </div>
          }
        >
          <div class="app-dialog-body msg-artifact-app__confirmation">
            <p id={descriptionID}><Show when={confirmation()}>{pending => confirmationDetail(pending())}</Show></p>
          </div>
        </Dialog>
        <Show when={(() => {
          const lifecycle = lifecyclePayload().tool.lifecycle
          return lifecycle.status === "error" && lifecycle.message
        })()}>
          {(message) => <div class="msg-artifact-app__error" role="alert">{message()}</div>}
        </Show>
        <Show when={streamError() ?? refreshError()}>
          {(issue) => (
            <div class="msg-artifact-app__error" role="alert">
              <strong>{t("artifact.mcp_app.refresh_failed")}</strong>
              <span>{hostErrorDetail(issue().cause)}</span>
            </div>
          )}
        </Show>
        <Show when={deliveryFailure()}>
          {(issue) => (
            <div class="msg-artifact-app__error" role="alert">
              <strong>{t("artifact.mcp_app.delivery_failed")}</strong>
              <span>{hostErrorDetail(issue().cause)}</span>
              <Button variant="outline" size="sm" tone="neutral" onClick={() => deliverToolLifecycle(lifecyclePayload())}>
                {t("artifact.mcp_app.redeliver")}
              </Button>
            </div>
          )}
        </Show>
        <iframe
          ref={bindFrame}
          class="msg-artifact-app"
          style={{ "--mcp-app-height": height() }}
          title={props.payload.title}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts"
          data-mcp-app="true"
        />
      </Show>
    </ArtifactFrame>
  )
}
