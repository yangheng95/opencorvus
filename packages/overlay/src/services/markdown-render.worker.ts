import { walkTokens } from "marked"
import { markdownSourceMap } from "../utils/markdown-source-map"
import { readableMarkdown, readingStats } from "../utils/markdown-reading"
import { lexMarkdown, renderMarkdownToken } from "../utils/markdown"
import { installIconHtmlRenderer } from "../utils/icon-html"
import { setLocale, setLocaleData } from "../utils/i18n"
import type { MarkdownOutput, MarkdownRenderReply, MarkdownRenderRequest } from "./markdown-render.contract"

const scope = self as unknown as {
  onmessage: (event: MessageEvent<MarkdownRenderRequest & { dispose?: boolean }>) => void
  postMessage: (reply: MarkdownRenderReply) => void
}
const latest = new Map<number, MarkdownRenderRequest>()
const cache = new Map<string, string>()
let working = false
let copyIcon = ""
installIconHtmlRenderer(() => copyIcon)
const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

async function drain() {
  if (working) return
  working = true
  try {
    while (latest.size) {
      const request = latest.values().next().value!
      try {
        await setLocale(request.locale)
        copyIcon = request.copyIcon
        const tokens = lexMarkdown(request.text, request.userInput)
        const visible = tokens.filter((token) => token.type !== "space")
        const sources = request.document ? markdownSourceMap(request.text, tokens) : undefined
        const stats = request.document ? readingStats(visible.map(readableMarkdown).join("\n"), request.locale) : undefined
        const context = JSON.stringify([request.locale, request.localeSeq, request.copyIcon, request.userInput, tokens.links])
        let start = 0
        let html: MarkdownOutput[] = []
        let sliceStart = performance.now()
        for (let index = 0; index < visible.length; index++) {
          if (latest.get(request.owner) !== request) break
          const token = visible[index]
          // The growing final token uses the same parser without evicting
          // completed blocks from the cache on every streamed update.
          const growing = request.streaming && index === visible.length - 1
          // Preserve *every* image for output, including rejected preview URLs.
          // Only inert local ordinals enter the renderer. Resolution and parsing
          // of the completed HTML belong to the main thread.
          const images: string[] = []
          if (request.output) walkTokens([token], item => {
            if (item.type === "image") {
              images.push(item.href)
              item.href = "output-image-" + images.length
            }
          })
          const key = growing || images.length ? undefined : `${context}\u0000${token.raw}`
          let rendered: MarkdownOutput | undefined = request.deferCode && token.type === "code"
            ? { code: token.raw, lines: token.raw.split("\n").length }
            : key === undefined ? undefined : cache.get(key)
          if (rendered === undefined) {
            rendered = renderMarkdownToken(token, growing && !request.text.endsWith("\n"))
            if (key !== undefined) {
              cache.set(key, rendered)
              if (cache.size > 512) cache.delete(cache.keys().next().value!)
            }
          }
          html.push(sources && typeof rendered === "string"
            ? { html: rendered, images: images.length ? images : undefined, source: sources[index], stats: index === 0 ? stats : undefined }
            : rendered)
          if (html.length >= 16 || performance.now() - sliceStart >= 8) {
            scope.postMessage({
              owner: request.owner,
              revision: request.revision,
              start,
              html,
              done: false,
            })
            start += html.length
            html = []
            await yieldTask()
            sliceStart = performance.now()
          }
        }
        if (latest.get(request.owner) === request) {
          scope.postMessage({
            owner: request.owner,
            revision: request.revision,
            start,
            html,
            done: true,
          })
          latest.delete(request.owner)
        }
      } catch (error) {
        if (latest.get(request.owner) === request) {
          scope.postMessage({
            owner: request.owner,
            revision: request.revision,
            start: 0,
            html: [],
            done: true,
            error: String(error),
          })
          latest.delete(request.owner)
        }
      }
      await yieldTask()
    }
  } finally {
    working = false
  }
}

scope.onmessage = (event) => {
  if (event.data.dispose) latest.delete(event.data.owner)
  else {
    // Install before coalescing: another request can replace this owner before drain.
    if (event.data.catalog) setLocaleData(event.data.locale, event.data.catalog)
    latest.delete(event.data.owner)
    latest.set(event.data.owner, event.data)
  }
  void drain()
}
