import { Show, createEffect, createSignal, onCleanup } from "solid-js"
import {
  captureApiAuthority,
  fetchResourceAsBlob,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "../services/api"
import { artifactExportBlob, downloadBlob } from "../services/file-download"
import { boardStore } from "../store/board"
import { formatErrorDetails } from "../utils/error-details"
import { t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { Feedback } from "./ui/Feedback"

type DownloadActionLabel = { text: string; accessibleName: string }

/** Download the original bytes through the same authorized resource cache as previews. */
export function OriginalFileDownload(props: {
  url: string
  name: string
  displayLabel?: string
  authority?: ApiAuthority
  actionLabel?: DownloadActionLabel
  trigger?: HTMLAnchorElement
  primary?: boolean
  compact?: boolean
}) {
  type Action = {
    url: string
    name: string
    authority: ApiAuthority
    suppliedAuthority?: ApiAuthority
    selection: number
    controller: AbortController
    trigger?: HTMLAnchorElement
  }
  type Result = { action: Action; kind: "started" } | { action: Action; kind: "failed"; cause: unknown }
  const authed = () => props.url.startsWith("/")
  const [operation, setOperation] = createSignal<Action>()
  const [result, setResult] = createSignal<Result>()
  const failure = () => {
    const value = result()
    return value?.kind === "failed" ? value : undefined
  }
  let reset: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  const matchesCurrent = (action: Action) => !disposed && props.url === action.url && props.name === action.name &&
    props.trigger === action.trigger && (!action.trigger || action.trigger.isConnected) &&
    props.authority === action.suppliedAuthority && boardStore.selectEpoch === action.selection &&
    isApiAuthorityCurrent(action.authority)
  const owns = (action: Action) => operation() === action && !action.controller.signal.aborted && matchesCurrent(action)
  const retire = (action: Action) => {
    action.controller.abort()
    if (operation() === action) setOperation(undefined)
  }
  createEffect(() => {
    const action = operation()
    if (action && !matchesCurrent(action)) retire(action)
    const value = result()
    if (value && !matchesCurrent(value.action)) {
      clearTimeout(reset)
      setResult(undefined)
    }
  })
  createEffect(() => {
    const trigger = props.trigger
    if (!trigger) return
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented) return
      event.preventDefault()
      void download()
    }
    trigger.addEventListener("click", click)
    onCleanup(() => trigger.removeEventListener("click", click))
  })
  createEffect(() => {
    const trigger = props.trigger
    const busy = Boolean(operation())
    if (!trigger) return
    if (busy) {
      trigger.setAttribute("aria-busy", "true")
      trigger.setAttribute("aria-disabled", "true")
    } else {
      trigger.removeAttribute("aria-busy")
      trigger.removeAttribute("aria-disabled")
    }
    onCleanup(() => {
      trigger.removeAttribute("aria-busy")
      trigger.removeAttribute("aria-disabled")
    })
  })
  onCleanup(() => {
    disposed = true
    clearTimeout(reset)
    const action = operation()
    if (action) retire(action)
  })
  async function download() {
    if (operation() || !authed() || !props.url) return
    clearTimeout(reset)
    if (result()?.kind === "started") setResult(undefined)
    const action: Action = {
      url: props.url, name: props.name, authority: props.authority ?? captureApiAuthority(),
      suppliedAuthority: props.authority, selection: boardStore.selectEpoch, controller: new AbortController(),
      trigger: props.trigger,
    }
    setOperation(action)
    try {
      const blob = await artifactExportBlob(
        { url: action.url, filename: action.name, mime: "application/octet-stream" },
        { authority: action.authority, signal: action.controller.signal },
      )
      if (!owns(action)) return
      const saved = await downloadBlob(blob, action.name)
      if (!owns(action)) return
      if (saved) {
        const value: Result = { action, kind: "started" }
        setResult(value)
        reset = setTimeout(() => {
          if (result() === value) setResult(undefined)
        }, 2000)
      }
    } catch (cause) {
      if (owns(action)) setResult({ action, kind: "failed", cause })
    } finally {
      if (operation() === action) setOperation(undefined)
    }
  }
  const errorFeedback = () => <Show when={failure()}>
    {(error) => <Feedback tone="error" details={formatErrorDetails(error().cause)}>{t("file.download_failed")}</Feedback>}
  </Show>

  return (
    <Show when={props.url}>
      <Show when={authed()} fallback={
        <DownloadLink href={props.url} name={props.name} displayLabel={props.displayLabel ?? props.name}
          actionLabel={props.actionLabel} />
      }>
        <Show when={props.trigger} fallback={
          <div class="original-file-download" data-failed={Boolean(failure()) || undefined}>
            <Button
              type="button" class={props.primary || props.compact ? undefined : "msg-file-download"}
              variant={props.primary ? "solid" : props.compact ? "ghost" : "outline"}
              size={props.compact ? "icon" : "sm"} tone={props.primary ? "accent" : "neutral"}
              aria-disabled={Boolean(operation()) || undefined}
              aria-busy={Boolean(operation()) || undefined}
              aria-label={failure()
                ? `${t("file.retry_download")}: ${props.displayLabel ?? props.name}`
                : props.actionLabel?.accessibleName ?? t("file.download_named", { name: props.displayLabel ?? props.name })}
              onClick={() => void download()}
            >
              {props.compact ? <Icon name={operation() ? "loading" : failure() ? "refresh" : "download"} size="compact" />
                : operation()
                ? t(failure() ? "common.retrying" : "file.downloading")
                : failure() ? t("file.retry_download")
                : props.primary && result()?.kind === "started" ? t("artifact.actions.download_started")
                : props.actionLabel?.text ?? t("file.download")}
            </Button>
            {errorFeedback()}
          </div>
        }>
          <span class="original-file-download original-file-download--inline" data-failed={Boolean(failure()) || undefined}>
            <span class="md-original-download-status" role="status" aria-atomic="true">
              {operation() ? t("file.downloading") : result()?.kind === "started" ? t("artifact.actions.download_started") : ""}
            </span>
            {errorFeedback()}
          </span>
        </Show>
      </Show>
    </Show>
  )
}

export function DownloadLink(props: {
  href: string
  name: string
  blob?: Blob
  displayLabel?: string
  actionLabel?: DownloadActionLabel
}) {
  type LinkAction = {
    href: string
    name: string
    blob?: Blob
    authority: ApiAuthority
    controller: AbortController
  }
  const [operation, setOperation] = createSignal<LinkAction>()
  const [failure, setFailure] = createSignal<unknown>()
  let disposed = false
  const matchesCurrent = (action: LinkAction) =>
    !disposed &&
    props.href === action.href &&
    props.name === action.name &&
    props.blob === action.blob &&
    isApiAuthorityCurrent(action.authority)
  const owns = (action: LinkAction) =>
    operation() === action && !action.controller.signal.aborted && matchesCurrent(action)
  const retire = (action: LinkAction) => {
    action.controller.abort()
    if (operation() === action) setOperation(undefined)
  }
  createEffect(() => {
    void props.href
    void props.name
    void props.blob
    const action = operation()
    if (action && !matchesCurrent(action)) retire(action)
    setFailure(undefined)
  })
  onCleanup(() => {
    disposed = true
    const action = operation()
    if (action) retire(action)
  })
  async function save(event: MouseEvent) {
    if (event.defaultPrevented) return
    event.preventDefault()
    if (operation()) return
    const action: LinkAction = {
      href: props.href,
      name: props.name,
      blob: props.blob,
      authority: captureApiAuthority(),
      controller: new AbortController(),
    }
    setFailure(undefined)
    setOperation(action)
    try {
      const blob =
        action.blob ??
        (await fetchResourceAsBlob(action.href, {
          signal: action.controller.signal,
          authority: action.authority,
        }))
      if (!owns(action)) return
      await downloadBlob(blob, action.name)
    } catch (cause) {
      if (owns(action)) setFailure(cause)
    } finally {
      if (operation() === action) setOperation(undefined)
    }
  }
  const busy = () => Boolean(operation())
  return (
    <>
      <a class="msg-file-download" href={props.href} download={props.name}
        aria-busy={busy() || undefined}
        aria-disabled={busy() || undefined}
        aria-label={props.actionLabel?.accessibleName ??
          (props.displayLabel ? t("file.download_named", { name: props.displayLabel }) : undefined)}
        rel="noopener noreferrer"
        onClick={(event) => void save(event)}>
        {busy() ? t("file.downloading") : props.actionLabel?.text ?? t("file.download")}
      </a>
      <Show when={failure()}>
        {(error) => <Feedback tone="error" details={formatErrorDetails(error())}>{t("file.download_failed")}</Feedback>}
      </Show>
    </>
  )
}
