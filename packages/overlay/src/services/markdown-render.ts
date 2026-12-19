import type { MarkdownBlockSource } from "../utils/markdown-source-map"
import type { readingStats } from "../utils/markdown-reading"
import { iconHtml } from "../utils/icon-html"
import { loadedLocaleCatalog, localeTag } from "../utils/i18n"
import MarkdownWorker from "./markdown-render.worker?worker&inline"

// A fenced block in a conversation keeps its source until it intersects the
// viewport. The same worker renders that source with normal Markdown rules.
export type MarkdownOutput = string | { code: string; lines: number } | {
  html: string
  images?: string[]
  source?: MarkdownBlockSource
  stats?: ReturnType<typeof readingStats>
}

export type MarkdownRenderRequest = {
  output?: boolean
  document?: boolean
  deferCode: boolean
  owner: number
  revision: number
  text: string
  streaming: boolean
  userInput: boolean
  locale: string
  localeSeq: number
  catalog?: ReturnType<typeof loadedLocaleCatalog>
  copyIcon: string
}

export type MarkdownRenderReply = {
  owner: number
  revision: number
  start: number
  html: MarkdownOutput[]
  done: boolean
  error?: string
}

export type MarkdownRenderArtifact = { readonly html: readonly MarkdownOutput[] }

const COMPLETED_RESULT_LIMIT = { entries: 32, codeUnits: 4_000_000 }
const completedResults = new Map<string, { artifact: MarkdownRenderArtifact; codeUnits: number }>()
let completedCodeUnits = 0

function completedResultKey(request: MarkdownRenderRequest): string {
  return JSON.stringify([
    request.output, request.document, request.text, request.deferCode, request.streaming, request.userInput, request.locale, request.localeSeq, request.copyIcon,
  ])
}

function retainCompletedResult(request: MarkdownRenderRequest, html: MarkdownOutput[]): void {
  const key = completedResultKey(request)
  const codeUnits = key.length + html.reduce((size, block) => {
    if (typeof block === "string") return size + block.length
    if ("code" in block) return size + block.code.length
    const images = block.images?.reduce((n, src) => n + src.length, 0) ?? 0
    return size + block.html.length + images + JSON.stringify(block.source ?? {}).length + 64
  }, 0)
  const previous = completedResults.get(key)
  if (previous) completedCodeUnits -= previous.codeUnits
  completedResults.delete(key)
  if (codeUnits > COMPLETED_RESULT_LIMIT.codeUnits) return
  completedResults.set(key, { artifact: Object.freeze({ html: Object.freeze(html.slice()) }), codeUnits })
  completedCodeUnits += codeUnits
  while (completedResults.size > COMPLETED_RESULT_LIMIT.entries || completedCodeUnits > COMPLETED_RESULT_LIMIT.codeUnits) {
    const oldest = completedResults.keys().next().value!
    completedCodeUnits -= completedResults.get(oldest)!.codeUnits
    completedResults.delete(oldest)
  }
}

let worker: Worker | undefined
const sentCatalogs = new Map<string, ReturnType<typeof loadedLocaleCatalog>>()
let workerFailure = ""
let nextOwner = 0
const subscribers = new Map<number, (reply: MarkdownRenderReply) => void>()

function rendererWorker(): Worker {
  if (workerFailure) throw new Error(workerFailure)
  if (worker) return worker
  // A tab can outlive a server update and recreate the worker after all text owners unmount.
  worker = new MarkdownWorker()
  worker.onmessage = (event: MessageEvent<MarkdownRenderReply>) => subscribers.get(event.data.owner)?.(event.data)
  worker.onerror = (event) => {
    workerFailure = event.message || "Markdown worker failed"
    completedResults.clear()
    completedCodeUnits = 0
    for (const [owner, receive] of subscribers) {
      receive({ owner, revision: -1, start: 0, html: [], done: true, error: workerFailure })
    }
  }
  return worker
}

/** One worker and one latest request per mounted text owner. No synchronous
 * parser path is used when worker rendering fails. */
export function createMarkdownRenderer(receive: (reply: MarkdownRenderReply, request: MarkdownRenderRequest) => void) {
  const owner = ++nextOwner
  let inFlight: MarkdownRenderRequest | undefined
  let queued: MarkdownRenderRequest | undefined
  let requestFrame = 0
  let scheduled: MarkdownRenderRequest | undefined
  let resultHtml: MarkdownOutput[] = []
  const send = (request: MarkdownRenderRequest) => {
    resultHtml = []
    const target = rendererWorker()
    const catalog = loadedLocaleCatalog(request.locale)
    if (sentCatalogs.get(request.locale) !== catalog) {
      target.postMessage({ ...request, catalog })
      sentCatalogs.set(request.locale, catalog)
    } else target.postMessage(request)
    inFlight = request
  }
  const schedule = (request: MarkdownRenderRequest) => {
    scheduled = request
    if (requestFrame) return
    requestFrame = requestAnimationFrame(() => {
      requestFrame = 0
      const next = scheduled
      scheduled = undefined
      if (!next) return
      try {
        send(next)
      } catch (reason) {
        receive({ owner, revision: -1, start: 0, html: [], done: true, error: String(reason) }, next)
      }
    })
  }
  subscribers.set(owner, (reply) => {
    if (!inFlight || (reply.revision !== inFlight.revision && reply.revision !== -1)) return
    if (!inFlight.streaming && !reply.error && reply.revision !== -1) {
      resultHtml.splice(reply.start, resultHtml.length - reply.start, ...reply.html)
    }
    receive(reply, inFlight)
    if (reply.done) {
      if (!inFlight.streaming && !reply.error && reply.revision !== -1) retainCompletedResult(inFlight, resultHtml)
      inFlight = undefined
      if (reply.revision === -1) queued = undefined
      if (queued) {
        const request = queued
        queued = undefined
        schedule(request)
      }
    }
  })
  return {
    render(text: string, streaming: boolean, revision: number, localeSeq: number, userInput: boolean, deferCode: boolean, document = false, output = false): MarkdownRenderArtifact | undefined {
      const request: MarkdownRenderRequest = {
        owner,
        revision,
        deferCode,
        document, output,
        text,
        streaming,
        userInput,
        locale: localeTag(),
        localeSeq,
        copyIcon: iconHtml("copy", "compact"),
      }
      if (workerFailure) throw new Error(workerFailure)
      if (!streaming) {
        const key = completedResultKey(request)
        const result = completedResults.get(key)
        if (result) {
          completedResults.delete(key)
          completedResults.set(key, result)
          queued = undefined
          scheduled = undefined
          if (requestFrame) cancelAnimationFrame(requestFrame)
          requestFrame = 0
          return result.artifact
        }
      }
      // Finish accepted work while retaining only the newest queued update.
      // Continuous deltas cannot repeatedly cancel the same long document.
      if (inFlight) queued = request
      else schedule(request)
    },
    dispose() {
      if (requestFrame) cancelAnimationFrame(requestFrame)
      scheduled = undefined
      queued = undefined
      subscribers.delete(owner)
      worker?.postMessage({ owner, dispose: true })
      if (subscribers.size === 0) {
        worker?.terminate()
        worker = undefined
        sentCatalogs.clear()
        workerFailure = ""
      }
    },
  }
}

/** One full non-streaming render. Never consume an append-only prefix or deferred code. */
export async function renderDocumentOutput(text: string, revision: number, localeSeq: number, signal: AbortSignal) {
  signal.throwIfAborted()
  const blocks: MarkdownOutput[] = []
  const result = Promise.withResolvers<readonly MarkdownOutput[]>()
  const abort = () => result.reject(signal.reason)
  const renderer = createMarkdownRenderer(reply => {
    if (reply.error || reply.revision !== revision || reply.start !== blocks.length) {
      result.reject(new Error(reply.error || "Incomplete Markdown render"))
      return
    }
    blocks.push(...reply.html)
    if (reply.done) result.resolve(blocks)
  })
  signal.addEventListener("abort", abort, { once: true })
  try {
    const cached = renderer.render(text, false, revision, localeSeq, false, false, true, true)
    const completed = cached?.html ?? await result.promise
    signal.throwIfAborted()
    return completed.map(block => {
      if (typeof block === "string" || "code" in block) throw new Error("Incomplete document block")
      return block
    })
  } finally {
    signal.removeEventListener("abort", abort)
    renderer.dispose()
  }
}
