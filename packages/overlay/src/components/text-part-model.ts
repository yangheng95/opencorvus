import { batch, createEffect, createSignal, onCleanup } from "solid-js"
import { createMarkdownRenderer, type MarkdownOutput } from "../services/markdown-render"
import { localeTag } from "../utils/i18n"
import { appStore } from "../store/app"

export const STREAMING_ACTIVE_TEXT_LIMIT = 12_000

export function visibleStreamingText(text: string, limit = STREAMING_ACTIVE_TEXT_LIMIT): string {
  const source = String(text || "")
  const n = Math.max(0, Math.floor(Number(limit) || 0))
  return source.length <= n ? source : `... ${source.slice(-n)}`
}

/** Restore finished artifacts before paint; parse/highlight misses off-thread
 * and commit bounded batches. Each block updates at its existing position. */
export function createStreamingTextPartModel(props: { text: string; streaming?: boolean; userInput?: boolean; windowed?: boolean; document?: boolean }) {
  const [frozenHtml, setFrozenHtml] = createSignal<MarkdownOutput[]>([])
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal("")
  let revision = 0
  let mountFrame = 0
  let target: MarkdownOutput[] = []
  let complete = false
  let receivedRevision = 0
  let disposed = false
  let latestText = ""
  let latestLocale = ""
  let latestLocaleSeq = -1
  let latestStreaming = false
  let latestUserInput = false

  const mount = () => {
    mountFrame = 0
    if (disposed) return
    const current = frozenHtml()
    let prefix = 0
    while (prefix < current.length && prefix < target.length && current[prefix] === target[prefix]) prefix++
    // One signal write per worker batch, even when many completed tokens
    // arrive within a single frame. Index preserves unchanged block owners.
    const index = Math.min(target.length, prefix + (props.windowed ? 96 : 16))
    if (index > prefix || (complete && current.length !== target.length)) {
      const next = target.slice(0, index)
      if (!complete || index < target.length) next.push(...current.slice(index))
      setFrozenHtml(next)
    }
    if (index < target.length) mountFrame = requestAnimationFrame(mount)
    else if (complete) setPending(false)
  }
  const renderer = createMarkdownRenderer((reply, request) => {
    if (disposed) return
    const currentSource =
      request.locale === latestLocale &&
      request.localeSeq === latestLocaleSeq &&
      request.userInput === latestUserInput &&
      latestText.startsWith(request.text) &&
      request.streaming === latestStreaming
    if (reply.revision !== -1 && !currentSource) return
    if (reply.revision !== -1 && reply.revision < receivedRevision) return
    if (reply.error) {
      setError(reply.error)
      setPending(false)
      return
    }
    // Older append-only snapshots still contain valid completed blocks. Keep
    // displaying them while the coalesced latest request finishes off-thread.
    setError("")
    if (receivedRevision !== reply.revision) {
      target = []
      receivedRevision = reply.revision
    }
    target.splice(reply.start, target.length - reply.start, ...reply.html)
    complete = reply.done && reply.revision === revision
    if (!mountFrame) mountFrame = requestAnimationFrame(mount)
  })

  createEffect(() => {
    const text = props.text || ""
    const streaming = props.streaming === true
    const userInput = props.userInput === true
    const localeSeq = appStore.localeSeq
    const locale = localeTag()
    if (
      text === latestText &&
      userInput === latestUserInput &&
      streaming === latestStreaming &&
      locale === latestLocale &&
      localeSeq === latestLocaleSeq
    )
      return
    latestLocale = locale
    latestLocaleSeq = localeSeq
    latestStreaming = streaming
    const append = userInput === latestUserInput && text.startsWith(latestText)
    latestUserInput = userInput
    latestText = text
    revision++
    complete = false
    if (!append && mountFrame) {
      cancelAnimationFrame(mountFrame)
      mountFrame = 0
    }
    batch(() => {
      setPending(Boolean(text))
      setError("")
      if (!text) {
        target = []
        setFrozenHtml([])
      }
    })
    if (!text) return
    try {
      const artifact = renderer.render(text, streaming, revision, localeSeq, userInput, !!props.windowed, props.document)
      if (artifact) {
        if (mountFrame) cancelAnimationFrame(mountFrame)
        mountFrame = 0
        target = artifact.html.slice()
        receivedRevision = revision
        complete = true
        batch(() => {
          setFrozenHtml(target.slice())
          setError("")
          setPending(false)
        })
      }
    } catch (reason) {
      setError(String(reason))
      setPending(false)
    }
  })

  onCleanup(() => {
    disposed = true
    cancelAnimationFrame(mountFrame)
    renderer.dispose()
  })
  return { frozenHtml, pending, error }
}
