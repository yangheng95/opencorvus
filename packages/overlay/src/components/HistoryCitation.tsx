import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import type { SessionMessageResponse } from "@opencorvus-ai/sdk"
import {
  isOriginalUserMessage,
  isUserTextPart,
  parseHistoryCitation,
  type HistoryCitation,
} from "@opencorvus-ai/util/conversation-history"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { activeProjectDirectory } from "../services/project-directory"
import { directoryScopedPath } from "../services/task-path"
import { boardStore } from "../store/board"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

type CitationRequest = HistoryCitation & { directory: string; authority: ApiAuthority; selection: number }

const [request, setRequest] = createSignal<CitationRequest>()

export function openHistoryCitation(trigger: HTMLElement) {
  const citation = parseHistoryCitation(trigger.dataset.historyCitation ?? "")
  if (!citation) return
  trigger.focus({ preventScroll: true })
  setRequest({
    ...citation,
    directory: activeProjectDirectory(),
    selection: boardStore.selectEpoch,
    authority: captureApiAuthority(),
  })
}

async function readOriginal({ sessionID, messageID, directory, authority }: CitationRequest, signal: AbortSignal) {
  const path = `session/${encodeURIComponent(sessionID)}/message/${encodeURIComponent(messageID)}`
  const { info, parts } = await apiJson<SessionMessageResponse>(directoryScopedPath(path, directory), { authority, signal })
  if (info.sessionID !== sessionID || info.id !== messageID || !isOriginalUserMessage(info)) {
    throw new Error("History citation does not identify an original user message")
  }
  const text = parts.flatMap((part) => {
    if (part.sessionID !== sessionID || part.messageID !== messageID) throw new Error("History citation part mismatch")
    return isUserTextPart(part) ? [part.text] : []
  }).join("\n")
  if (!text.trim()) throw new Error("Missing cited message text")
  return { text, created: info.time.created }
}

export function HistoryCitationHost() {
  const [message, setMessage] = createSignal<Awaited<ReturnType<typeof readOriginal>>>()
  const [failed, setFailed] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [attempt, retry] = createSignal(0)
  let retryButton: HTMLButtonElement | undefined
  let closeButton: HTMLButtonElement | undefined
  const close = () => setRequest(undefined)
  const clipboard = createClipboardCopy({
    text: () => message()?.text ?? "",
    label: () => t("common.copy"),
    diagnosticID: "history-citation",
  })

  createEffect(() => {
    request()
    setMessage(undefined)
    setFailed(false)
  })
  createEffect(() => {
    const entry = request()
    attempt()
    if (!entry) return
    if (boardStore.selectEpoch !== entry.selection || !isApiAuthorityCurrent(entry.authority)) {
      close()
      return
    }
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    setLoading(true)
    void readOriginal(entry, controller.signal).then(
      (value) => {
        if (controller.signal.aborted) return
        if (document.activeElement === retryButton) closeButton?.focus({ preventScroll: true })
        setMessage(value)
        setFailed(false)
        setLoading(false)
      },
      () => {
        if (controller.signal.aborted) return
        setFailed(true)
        setLoading(false)
      },
    )
  })

  return (
    <Dialog
      open={!!request()}
      title={t("chat.history_citation_title")}
      onClose={close}
      wide
      footer={
        <>
          <Show when={message()}>
            <Button type="button" variant="ghost" size="sm" tone="neutral" aria-busy={clipboard.pending() || undefined}
              onClick={() => void clipboard.copy()}>
              <Icon name={clipboard.copied() ? "check" : "copy"} size="compact" />
              {clipboard.label()}
            </Button>
          </Show>
          <Button ref={closeButton} type="button" variant="outline" size="sm" tone="neutral" onClick={close}>
            {t("common.close")}
          </Button>
        </>
      }
    >
      <Show when={!failed()} fallback={
        <Feedback tone="error" actions={
          <Button ref={retryButton} type="button" variant="outline" size="sm" tone="neutral"
            aria-disabled={loading() || undefined} aria-busy={loading() || undefined}
            onClick={() => { if (!loading()) retry(n => n + 1) }}>
            {t(loading() ? "common.loading" : "common.retry")}
          </Button>
        }>{t("chat.history_citation_error")}</Feedback>
      }>
        <Show when={message()} fallback={<p role="status">{t("common.loading")}</p>}>
          {(original) => (
            <>
              <p class="msg-source-excerpt__location">
                {t("chat.history_citation_time", {
                  time: new Intl.DateTimeFormat(localeTag(), { dateStyle: "medium", timeStyle: "short" }).format(original().created),
                })}
              </p>
              <div class="msg-source-excerpt__body" role="region" tabIndex={0} aria-label={t("chat.history_citation_title")}>
                {original().text}
              </div>
            </>
          )}
        </Show>
      </Show>
    </Dialog>
  )
}
