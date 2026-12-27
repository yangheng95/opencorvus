import {
  AppBridge, PostMessageTransport, buildAllowAttribute, type McpUiDisplayMode,
  type McpUiDownloadFileRequest,
} from "@modelcontextprotocol/ext-apps/app-bridge"
import {
  ListToolsRequestSchema, ListToolsResultSchema, ListResourcesResultSchema,
  ListResourceTemplatesResultSchema, ReadResourceResultSchema, ListPromptsResultSchema, ToolSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js"
import { createEffect, createUniqueId, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { createLifecycleRefresh } from "./lifecycle-refresh"
import { loadSessionInteractiveArtifact, openMcpAppHostEventStream } from "../../services/interactive-artifact"
import {
  assertApiAuthorityCurrent, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority,
} from "../../services/api"
import type { StreamHandle } from "../../services/host-transport"
import { getHostTransport } from "../../services/host-transport-runtime"
import { promptSessionMessage } from "../../services/chat"
import { appliedColorScheme, observeAppliedTheme } from "../../services/theme"
import { AppLog } from "../../utils/log"
import { closeArtifactWorkspace, openArtifactWorkspace, topLayerPortalMount } from "../../utils/top-layer"
import { formatNumber, getLocale, t } from "../../utils/i18n"
import { Dialog } from "../ui/Dialog"
import { OVERLAY_VERSION } from "../../utils/version"
import { Button } from "../ui/Button"
import { ArtifactFrame } from "./ArtifactFrame"
import { externalUrl } from "../../utils/external-url"
import { Icon } from "../ui/Icon"
import { DropdownMenu } from "../ui/DropdownMenu"
import { artifactFilename } from "../../services/artifact-export"
import {
  UnsupportedLinksError, type McpAppPayload, MCP_APP_MIN_HEIGHT, MCP_APP_DEFAULT_MAX_HEIGHT, DISPLAY_MODES,
  secureMcpAppHtml, hostErrorDetail, hostStyleContext, type ConfirmationInput, type Confirmation,
  confirmationTitle, confirmationDetail, type McpAppArtifactProps, createMcpHost, closeBridge,
} from "./McpAppArtifact.host"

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
  const authority = props.authority
  let disposed = false
  const owns = () => !disposed && isApiAuthorityCurrent(authority)
  const assertCurrent = () => {
    assertApiAuthorityCurrent(authority)
    if (disposed || teardownPromise) throw new DOMException(t("artifact.mcp_app.retired"), "AbortError")
  }
  let frame!: HTMLIFrameElement
  let shell!: HTMLElement
  let bridge: AppBridge | undefined
  let resizeObserver: ResizeObserver | undefined
  let eventStream: StreamHandle | undefined
  let stopThemeObserver: (() => void) | undefined
  let teardownPromise: Promise<void> | undefined
  let lifecycleQueue = Promise.resolve()
  let lifecycleFingerprint = ""
  let fullInputSent = false
  let streamConnected = false
  const refreshLifecycle = createLifecycleRefresh(() => owns() && !teardownPromise && streamConnected)
  const [streamError, setStreamError] = createSignal<{ cause: unknown }>()
  const [refreshError, setRefreshError] = createSignal<{ cause: unknown }>()
  const [delivery, setDelivery] = createSignal<
    { status: "pending" | "delivered" } | { status: "failed"; cause: unknown }
  >()
  const deliveryFailure = () => {
    const result = delivery()
    return result?.status === "failed" ? result : undefined
  }
  let appInitialized = false
  const [lifecyclePayload, setLifecyclePayload] = createSignal(props.payload)
  const [availableModes, setAvailableModes] = createSignal<McpUiDisplayMode[]>(["inline"])
  const maximumHeight = () => props.payload.presentation?.height ?? MCP_APP_DEFAULT_MAX_HEIGHT
  const [height, setHeight] = createSignal(Math.min(360, maximumHeight()))
  const [displayMode, setDisplayMode] = createSignal<McpUiDisplayMode>("inline")
  const [closed, setClosed] = createSignal(false)
  const [bridgeConnected, setBridgeConnected] = createSignal(false)
  const [confirmation, setConfirmation] = createSignal<Confirmation>()
  const descriptionID = createUniqueId()
  let cancelButton: HTMLButtonElement | undefined
  const [hostError, setHostError] = createSignal<{ cause: unknown }>()
  const lifetime = new AbortController()
  let lifecycleRead: AbortController | undefined
  const [hostTheme, setHostTheme] = createSignal<"light" | "dark">(appliedColorScheme())

  const setBridgeHostContext = (context: Parameters<AppBridge["sendHostContextChange"]>[0]) => {
    if (!owns() || !bridgeConnected() || teardownPromise) return
    try {
      bridge?.sendHostContextChange(context)
    } catch (error) {
      if (!owns() || teardownPromise) return
      setHostError({ cause: error })
      AppLog.warn("mcp-app", "Host context delivery failed", {
        artifactID: props.artifactID,
        error: String(error),
      })
    }
  }

  const askConfirmation = (input: ConfirmationInput): Promise<boolean> => {
    assertCurrent()
    if (confirmation()) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => setConfirmation({ ...input, resolve }))
  }

  const answerConfirmation = (approved: boolean) => {
    const pending = confirmation()
    if (!pending) return
    setConfirmation(undefined)
    pending.resolve(approved)
  }

  const { hostRequest, download } = createMcpHost(props, assertCurrent, owns, setHostError, askConfirmation, lifetime.signal)
  const leaveTopLayer = () => {
    if (shell) closeArtifactWorkspace(shell)
    setDisplayMode("inline")
  }

  const applyDisplayMode = async (requested: McpUiDisplayMode): Promise<McpUiDisplayMode> => {
    if (!owns() || teardownPromise) return "inline"
    const supported = bridge?.getAppCapabilities()?.availableDisplayModes ?? ["inline"]
    const mode = DISPLAY_MODES.includes(requested) && supported.includes(requested) ? requested : "inline"
    try {
      if (mode === "fullscreen") {
        leaveTopLayer()
        openArtifactWorkspace(shell)
        if (!owns() || teardownPromise) {
          leaveTopLayer()
          return "inline"
        }
      } else if (mode === "pip") {
        leaveTopLayer()
        assertCurrent()
        setDisplayMode("pip")
        shell.setAttribute("popover", "manual")
        shell.showPopover()
      } else {
        leaveTopLayer()
      }
      assertCurrent()
      setDisplayMode(mode)
      return mode
    } catch (error) {
      leaveTopLayer()
      if (!owns()) return "inline"
      setDisplayMode("inline")
      setHostError({ cause: error })
      return "inline"
    }
  }

  const deliverToolLifecycle = (payload: McpAppPayload) => {
    if (!owns() || teardownPromise) return
    setLifecyclePayload(payload)
    if (!appInitialized) return
    lifecycleQueue = lifecycleQueue
      .then(async () => {
        if (!bridge || !owns() || teardownPromise) return
        const lifecycle = payload.tool.lifecycle
        const fingerprint = JSON.stringify(lifecycle)
        if (fingerprint === lifecycleFingerprint) {
          setDelivery({ status: "delivered" })
          return
        }
        setDelivery({ status: "pending" })
        if (lifecycle.status === "input-streaming") {
          await bridge.sendToolInputPartial({ arguments: lifecycle.partialInput })
        } else {
          if (!fullInputSent) {
            await bridge.sendToolInput({ arguments: lifecycle.input })
            if (!owns() || teardownPromise) return
            fullInputSent = true
          }
          if (lifecycle.status === "completed") {
            await bridge.sendToolResult(lifecycle.result as CallToolResult)
          } else if (lifecycle.status === "cancelled") {
            await bridge.sendToolCancelled({ reason: lifecycle.reason })
          } else if (lifecycle.status === "error") {
            await bridge.sendToolCancelled({ reason: lifecycle.message })
          }
        }
        if (owns() && !teardownPromise) {
          lifecycleFingerprint = fingerprint
          setDelivery({ status: "delivered" })
        }
      })
      .catch((error) => {
        if (!owns() || teardownPromise) return
        setDelivery({ status: "failed", cause: error })
        AppLog.error("mcp-app", "Tool lifecycle delivery failed", {
          artifactID: props.artifactID,
          error: String(error),
        })
      })
  }

  const teardown = (): Promise<void> => {
    if (teardownPromise) return teardownPromise
    disposed = true
    // Keep the frame attached through the bounded guest teardown handshake.
    teardownPromise = Promise.resolve()
      .then(() => closeBridge(bridge, appInitialized, props.artifactID))
      .finally(() => setClosed(true))
    lifetime.abort()
    lifecycleRead?.abort()
    setBridgeConnected(false)
    answerConfirmation(false)
    for (const release of [
      () => resizeObserver?.disconnect(), stopThemeObserver, leaveTopLayer,
      () => eventStream?.close("consumer-dispose"),
    ]) {
      try {
        release?.()
      } catch (error) {
        AppLog.warn("mcp-app", "Resource cleanup failed", { artifactID: props.artifactID, error: String(error) })
      }
    }
    return teardownPromise
  }

  onCleanup(() => { void teardown() })
  const failInitialization = (cause: unknown) => {
    if (!owns()) return
    setHostError({ cause })
    void teardown()
  }
  const initialize = () => {
    stopThemeObserver = observeAppliedTheme(() => setHostTheme(appliedColorScheme()))
    const csp = props.payload.resource.metadata.csp
    const permissions = props.payload.resource.metadata.permissions
    const hostTransport = getHostTransport()
    const canOpenLinks = hostTransport.capabilities.nativeCommands["open-url"]
    const sourceDocument = secureMcpAppHtml(props.payload.resource.html, csp)
    bridge = new AppBridge(
      null,
      { name: "OpenCorvus Overlay", version: OVERLAY_VERSION },
      {
        ...(canOpenLinks ? { openLinks: {} } : {}),
        downloadFile: {},
        serverTools: { listChanged: true },
        serverResources: { listChanged: true },
        logging: {},
        sandbox: { permissions, csp },
        updateModelContext: { text: {}, structuredContent: {} },
        message: { text: {} },
      },
      {
        hostContext: {
          toolInfo: { tool: ToolSchema.parse(props.payload.tool.definition) },
          theme: hostTheme(),
          styles: hostStyleContext(),
          displayMode: "inline",
          availableDisplayModes: DISPLAY_MODES,
          containerDimensions: { maxWidth: frame.clientWidth, maxHeight: maximumHeight() },
          locale: getLocale(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          userAgent: `OpenCorvus Overlay/${OVERLAY_VERSION}`,
          platform: "desktop",
          deviceCapabilities: {
            touch: navigator.maxTouchPoints > 0,
            hover: matchMedia("(hover: hover)").matches,
          },
        },
      },
    )

    bridge.setRequestHandler(
      ListToolsRequestSchema,
      (request, extra) => hostRequest("tools/list", request.params, extra.signal).then((value) => ListToolsResultSchema.parse(value)),
    )
    bridge.oncalltool = (params, extra) => hostRequest<CallToolResult>("tools/call", params, extra.signal)
    bridge.onlistresources = (params, extra) =>
      hostRequest("resources/list", params, extra.signal).then((value) => ListResourcesResultSchema.parse(value))
    bridge.onlistresourcetemplates = (params, extra) =>
      hostRequest("resources/templates/list", params, extra.signal).then((value) => ListResourceTemplatesResultSchema.parse(value))
    bridge.onreadresource = (params, extra) =>
      hostRequest("resources/read", params, extra.signal).then((value) => ReadResourceResultSchema.parse(value))
    bridge.onlistprompts = (params, extra) =>
      hostRequest("prompts/list", params, extra.signal).then((value) => ListPromptsResultSchema.parse(value))
    bridge.onmessage = async ({ role, content }) => {
      assertCurrent()
      if (role !== "user" || content.some((item) => item.type !== "text")) {
        return { isError: true }
      }
      const text = content
        .map((item) => (item.type === "text" ? item.text : ""))
        .join("\n\n")
        .trim()
      if (!text) return { isError: true }
      await promptSessionMessage({
        authority,
        sessionID: props.sessionID,
        directory: props.directory,
        text,
        metadata: {
          source: "mcp-app",
          artifactID: props.artifactID,
          serverID: props.payload.server.id,
        },
      })
      return {}
    }
    bridge.onupdatemodelcontext = (params, extra) =>
      hostRequest("ui/update-model-context", params, extra.signal).then(() => ({}))
    bridge.onloggingmessage = (params) => {
      if (!owns()) return
      const level = params.level === "critical" ? "error" : params.level
      const method =
        level === "debug" || level === "info" || level === "warning" || level === "error"
          ? level === "warning"
            ? "warn"
            : level
          : "info"
      AppLog[method]("mcp-app", String(params.data), {
        artifactID: props.artifactID,
        logger: params.logger,
      })
    }
    bridge.onopenlink = async ({ url }) => {
      try {
        assertCurrent()
        if (!canOpenLinks) throw new UnsupportedLinksError()
        const parsed = externalUrl(url)
        const approved = await askConfirmation({
          kind: "link",
          href: parsed.href,
        })
        if (!approved) return { isError: true }
        assertCurrent()
        await hostTransport.native({ kind: "open-url", url: parsed.href })
        return {}
      } catch (error) {
        if (!owns()) return { isError: true }
        setHostError({ cause: error })
        AppLog.warn("mcp-app", "Open-link request rejected", {
          artifactID: props.artifactID,
          error: String(error),
        })
        return { isError: true }
      }
    }
    bridge.ondownloadfile = async ({ contents }) => {
      try {
        await download(contents)
        return {}
      } catch (error) {
        if (!owns()) return { isError: true }
        if (!(error instanceof DOMException && error.name === "AbortError")) setHostError({ cause: error })
        AppLog.warn("mcp-app", "Download request rejected", {
          artifactID: props.artifactID,
          error: String(error),
        })
        return { isError: true }
      }
    }
    bridge.onrequestdisplaymode = async ({ mode }) => ({ mode: await applyDisplayMode(mode) })
    bridge.onrequestteardown = () => {
      void teardown().catch((error) => {
        AppLog.warn("mcp-app", "View teardown failed", {
          artifactID: props.artifactID,
          error: String(error),
        })
      })
    }
    bridge.onsizechange = ({ height: requestedHeight }) => {
      if (!owns() || teardownPromise) return
      if (typeof requestedHeight !== "number" || !Number.isFinite(requestedHeight)) return
      setHeight(Math.max(MCP_APP_MIN_HEIGHT, Math.min(Math.ceil(requestedHeight), maximumHeight())))
    }
    bridge.oninitialized = () => {
      if (!owns() || teardownPromise) return
      appInitialized = true
      setBridgeConnected(true)
      setAvailableModes(bridge?.getAppCapabilities()?.availableDisplayModes ?? ["inline"])
      deliverToolLifecycle(lifecyclePayload())
    }

    const appTransport = new PostMessageTransport(frame.contentWindow!, frame.contentWindow!)
    void bridge.connect(appTransport).catch(failInitialization)
    frame.srcdoc = sourceDocument
    frame.allow = buildAllowAttribute(permissions)
    const owner = { authority, sessionID: props.sessionID, artifactID: props.artifactID, directory: props.directory }
    eventStream = openMcpAppHostEventStream({
      ...owner,
      onEvent(event) {
        if (!owns() || teardownPromise) return
        if (event.type === "mcp-app.connected" || event.type === "mcp-app.lifecycle_changed") {
          if (event.type === "mcp-app.lifecycle_changed" && event.artifactID !== owner.artifactID) return
          if (event.type === "mcp-app.connected") streamConnected = true
          if (!streamConnected) return
          lifecycleRead?.abort()
          const read = new AbortController()
          lifecycleRead = read
          void refreshLifecycle(
            () => loadSessionInteractiveArtifact({ ...owner, signal: read.signal }),
            (artifact) => {
              if (read.signal.aborted) return
              if (artifact.payload.renderer === "mcp-app@1") {
                setStreamError(undefined)
                setRefreshError(undefined)
                deliverToolLifecycle(artifact.payload)
              }
            },
            (error) => {
              if (read.signal.aborted) return
              setRefreshError({ cause: error })
              AppLog.warn("mcp-app", "Tool lifecycle refresh failed", {
                artifactID: props.artifactID,
                error: String(error),
              })
            },
          )
          return
        }
        if (event.type === "mcp-app.heartbeat" || event.serverID !== props.payload.server.id) return
        const notification =
          event.type === "tools/list_changed"
            ? bridge?.sendToolListChanged()
            : event.type === "resources/list_changed"
              ? bridge?.sendResourceListChanged()
              : event.type === "prompts/list_changed"
                ? bridge?.sendPromptListChanged()
                : undefined
        void notification?.catch((error) => {
          if (!owns() || teardownPromise) return
          AppLog.warn("mcp-app", "Capability list-changed delivery failed", {
            artifactID: props.artifactID,
            event: event.type,
            error: String(error),
          })
        })
      },
      onError(error) {
        if (!owns() || teardownPromise) return
        streamConnected = false
        lifecycleRead?.abort()
        setStreamError({ cause: error })
        AppLog.warn("mcp-app", "Capability event stream failed", {
          artifactID: props.artifactID,
          error: String(error),
        })
      },
    })

    resizeObserver = new ResizeObserver(() => {
      setBridgeHostContext({
        containerDimensions:
          displayMode() === "inline"
            ? { maxWidth: frame.clientWidth, maxHeight: maximumHeight() }
            : { width: frame.clientWidth, height: frame.clientHeight },
      })
    })
    resizeObserver.observe(frame)

    const syncTopLayer = () => {
      if (!owns()) return
      if (!shell.matches(":popover-open") && displayMode() !== "inline") {
        leaveTopLayer()
      }
    }
    shell.addEventListener("toggle", syncTopLayer, { signal: lifetime.signal })
  }
  onMount(() => {
    try {
      initialize()
    } catch (error) {
      failInitialization(error)
    }
  })

  createEffect(() => {
    setBridgeHostContext({
      locale: getLocale(),
      theme: hostTheme(),
      styles: hostStyleContext(),
      displayMode: displayMode(),
    })
  })

  return (
    <ArtifactFrame
      payload={lifecyclePayload()}
      title={props.payload.title}
      kind="MCP App"
      expandable={false}
      artifactID={props.artifactID}
      class={`msg-artifact--mcp-${displayMode()}`}
      elementRef={(element) => {
        shell = element
      }}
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
                    <DropdownMenu.Portal mount={displayMode() !== "inline" ? shell : undefined}>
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
          mount={displayMode() === "inline" ? topLayerPortalMount(shell) : shell}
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
          ref={frame}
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
