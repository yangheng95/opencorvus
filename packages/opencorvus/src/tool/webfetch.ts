import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import { MIMEType } from "node:util"
import sniffEncoding from "html-encoding-sniffer"
import { labelToName, legacyHookDecode } from "@exodus/bytes/encoding.js"
import { Tool } from "./tool"
import TurndownService from "turndown"
import DESCRIPTION from "./webfetch.txt"
import { abortAfterAny } from "../util/abort"
import { Truncate } from "./truncation"
import { Instance } from "../project/instance"
import { Sandbox } from "../sandbox"
import { proxiedFetchInit, resolveNetworkProxy } from "../util/network-proxy"
import { assertTaskNetworkCapability } from "@/engine/task-execution-capsule-binding"
import { urlSource } from "./source"
import { createDocument } from "@mixmark-io/domino"
import { compile as compileHtmlToText } from "html-to-text"
import { YAMLException } from "js-yaml"
import { parseFrontmatter } from "../util/frontmatter"
import { readHttpResponseBody, disposeHttpResponseBody } from "../util/http-response-body"
import { decodeUtf8Prefix } from "../util/utf8"
import { isHttpWebpageUrl } from "../util/web-url"
import { AttachmentStore } from "../storage/attachment-store"

const MAX_RESPONSE_SIZE = 5 * 1024 * 1024 // 5MB
const DEFAULT_TIMEOUT = 30 * 1000 // 30 seconds
const MAX_TIMEOUT = 120 * 1000 // 2 minutes
const TEXT_OUTPUT_MARKER_RESERVE_BYTES = 512
const TEXT_OUTPUT_MAX_BYTES = Truncate.MAX_BYTES - TEXT_OUTPUT_MARKER_RESERVE_BYTES
const SOURCE_EXCERPT_MAX_BYTES = 4 * 1024
const EMBEDDED_BASE64_DATA_URL = /data:([a-z0-9.+-]+\/[a-z0-9.+-]+)(?:;[^;,\s"'()<>]+)*;base64,[a-z0-9+/]+={0,2}/gi

const htmlTextSelectors = [
  ...["head", "title", "script", "style", "noscript", "iframe", "object", "embed", "img"].map((selector) => ({
    selector,
    format: "skip",
  })),
  { selector: "a", options: { ignoreHref: true } },
  ...["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({ selector, options: { uppercase: false } })),
  { selector: "table", format: "dataTable", options: { uppercaseHeaderCells: false, colSpacing: 2, rowSpacing: 0 } },
]
const extractTextFromHTML = compileHtmlToText({
  // Process the whole input, including fragments, through the same document path.
  baseElements: { selectors: [] },
  wordwrap: false,
  selectors: htmlTextSelectors,
})
const extractSourceTextFromHTML = compileHtmlToText({
  baseElements: { selectors: [] },
  wordwrap: false,
  selectors: [
    ...htmlTextSelectors,
    ...[
      "nav",
      "body > header",
      "body > footer",
      "aside",
      '[role="navigation"]',
      '[role="banner"]',
      '[role="contentinfo"]',
    ].map((selector) => ({
      selector,
      format: "skip",
    })),
  ],
})

const htmlToMarkdownService = (() => {
  const service = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
  })
  service.remove(["script", "style", "meta", "link"])
  service.addRule("gfmTable", {
    filter: "table",
    replacement(_content, node) {
      type DomLikeNode = {
        nodeType?: number
        tagName?: string
        nodeValue?: string | null
        textContent?: string | null
        childNodes?: Iterable<DomLikeNode>
        getAttribute?: (name: string) => string | null
      }
      const BLOCK_OR_TABLE_TAGS = new Set([
        "TABLE",
        "THEAD",
        "TBODY",
        "TFOOT",
        "TR",
        "TD",
        "TH",
        "P",
        "DIV",
        "LI",
        "UL",
        "OL",
        "BLOCKQUOTE",
        "PRE",
        "HR",
        "SECTION",
        "ARTICLE",
        "H1",
        "H2",
        "H3",
        "H4",
        "H5",
        "H6",
      ])
      const SECTION_TAGS = new Set(["THEAD", "TBODY", "TFOOT"])
      const CELL_TAGS = new Set(["TH", "TD"])
      const IGNORED_TAGS = new Set(["SCRIPT", "STYLE"])

      const upperTag = (el: DomLikeNode) => (el.tagName ?? "").toUpperCase()
      const childList = (el: DomLikeNode) => (el.childNodes ? Array.from(el.childNodes) : [])

      const directTableRows = (tableNode: DomLikeNode): DomLikeNode[] => {
        const rows: DomLikeNode[] = []
        for (const child of childList(tableNode)) {
          if (child.nodeType !== 1) continue
          const tag = upperTag(child)
          if (tag === "TR") {
            rows.push(child)
          } else if (SECTION_TAGS.has(tag)) {
            for (const sectionChild of childList(child)) {
              if (sectionChild.nodeType === 1 && upperTag(sectionChild) === "TR") {
                rows.push(sectionChild)
              }
            }
          }
        }
        return rows
      }

      const directRowCells = (rowNode: DomLikeNode): DomLikeNode[] =>
        childList(rowNode).filter((child) => child.nodeType === 1 && CELL_TAGS.has(upperTag(child)))

      const extractCellText = (current: DomLikeNode): string => {
        if (current.nodeType === 3) return current.nodeValue ?? current.textContent ?? ""
        if (current.nodeType !== 1) return ""
        const tag = upperTag(current)
        if (IGNORED_TAGS.has(tag)) return ""
        if (tag === "BR") return " "
        let inner = ""
        for (const child of childList(current)) inner += extractCellText(child)
        return BLOCK_OR_TABLE_TAGS.has(tag) ? ` ${inner} ` : inner
      }

      const table = node as unknown as DomLikeNode
      const trs = directTableRows(table)
      const grid: string[][] = []
      const occupied: boolean[][] = []
      let rowIndex = 0
      for (const tr of trs) {
        const cells = directRowCells(tr)
        if (cells.length === 0) continue
        grid[rowIndex] ??= []
        occupied[rowIndex] ??= []
        let colIndex = 0
        for (const cell of cells) {
          while (occupied[rowIndex]![colIndex]) colIndex++
          const text = extractCellText(cell)
            .replace(/\r?\n+/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .replace(/\|/g, "\\|")
          const rawRowSpan = Number.parseInt(cell.getAttribute?.("rowspan") ?? "1", 10)
          const rawColSpan = Number.parseInt(cell.getAttribute?.("colspan") ?? "1", 10)
          const rowSpan = Number.isFinite(rawRowSpan) && rawRowSpan > 0 ? Math.min(rawRowSpan, 100) : 1
          const colSpan = Number.isFinite(rawColSpan) && rawColSpan > 0 ? Math.min(rawColSpan, 100) : 1
          for (let dr = 0; dr < rowSpan; dr++) {
            const targetRow = rowIndex + dr
            grid[targetRow] ??= []
            occupied[targetRow] ??= []
            for (let dc = 0; dc < colSpan; dc++) {
              const targetCol = colIndex + dc
              occupied[targetRow]![targetCol] = true
              grid[targetRow]![targetCol] = dr === 0 && dc === 0 ? text : ""
            }
          }
          colIndex += colSpan
        }
        rowIndex++
      }
      const rows = grid.filter((row) => row.length > 0)
      if (rows.length === 0) return ""
      const width = Math.max(...rows.map((row) => row.length))
      const pad = (row: string[]) => Array.from({ length: width }, (_, i) => row[i] ?? "")
      const header = pad(rows[0]!)
      const separator = Array.from({ length: width }, () => "---")
      const body = rows.slice(1).map(pad)
      const lines = [
        `| ${header.join(" | ")} |`,
        `| ${separator.join(" | ")} |`,
        ...body.map((row) => `| ${row.join(" | ")} |`),
      ]
      return `\n\n${lines.join("\n")}\n\n`
    },
  })
  return service
})()

export const WebFetchParameters = z
  .object({
    url: z.string().refine(isHttpWebpageUrl, "URL must start with http:// or https://").describe("HTTP/HTTPS URL to fetch"),
    format: z
      .enum(["text", "markdown", "html"])
      .default("markdown")
      .describe("Output format: markdown (default), text, or html"),
    timeout: numericInput(z.number().finite().positive().describe("Timeout seconds (max 120)")).optional(),
  })
  .strict()

interface WebFetchMetadata {
  [key: string]: unknown
  binary?: boolean
  mime?: string
  originalBytes?: number
  shownBytes?: number
  omittedBytes?: number
  webfetchOutputClipped?: boolean
  webfetchEmbeddedAttachmentCount?: number
}

export const WebFetchTool = Tool.define<typeof WebFetchParameters, WebFetchMetadata>("webfetch", {
  description: DESCRIPTION,
  parameters: WebFetchParameters,
  execute: executeWebFetch,
})

export async function executeWebFetch(params: z.infer<typeof WebFetchParameters>, ctx: Tool.Context) {
  const executionAuthority = Tool.requireExecutionAuthority(ctx)
  if (executionAuthority.kind === "task") {
    assertTaskNetworkCapability({ taskID: executionAuthority.taskID, capability: "webfetch" })
  }
  // Validate URL
  if (!isHttpWebpageUrl(params.url)) {
    throw new Error("URL must start with http:// or https://")
  }
  const parsedRequestUrl = new URL(params.url)
  if (parsedRequestUrl.username || parsedRequestUrl.password) {
    throw new Error("URL must not contain embedded userinfo credentials")
  }

  if (params.timeout !== undefined && (!Number.isFinite(params.timeout) || params.timeout <= 0)) {
    throw new Error(`Invalid timeout value: ${params.timeout}. Timeout must be a positive number of seconds.`)
  }
  const timeout = Math.min((params.timeout ?? DEFAULT_TIMEOUT / 1000) * 1000, MAX_TIMEOUT)
  ctx.abort.throwIfAborted()

  // Build Accept header based on requested format with q-weighted alternatives.
  let acceptHeader = "*/*"
  switch (params.format) {
    case "markdown":
      acceptHeader = "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1"
      break
    case "text":
      acceptHeader = "text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1"
      break
    case "html":
      acceptHeader = "text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, text/markdown;q=0.7, */*;q=0.1"
      break
    default:
      acceptHeader =
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8"
  }
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
    Accept: acceptHeader,
    "Accept-Language": "en-US,en;q=0.9",
  }
  const { config } = await Tool.sessionOptions(ctx)
  const sandboxPolicy = Sandbox.resolvePolicy(Instance.directory, {
    config: config.sandbox,
    securityPreset: config.security_preset,
  })
  Sandbox.assertNetworkUrlAllowed(sandboxPolicy, params.url)
  const proxyUrl = resolveNetworkProxy(config, "webResearch")
  ctx.abort.throwIfAborted()

  const { signal, clearTimeout } = abortAfterAny(timeout, ctx.abort)

  const fetchHopValidated = (startUrl: string, requestHeaders: Record<string, string>) =>
    Sandbox.fetchWithRedirectGuard({
      policy: sandboxPolicy,
      url: startUrl,
      signal,
      skipDnsResolution: Boolean(proxyUrl),
      buildInit: (requestSignal) =>
        proxiedFetchInit(
          { signal: requestSignal, headers: requestHeaders, redirect: "manual" },
          proxyUrl,
          "webResearch",
        ),
    })

  try {
    let { owner, finalUrl } = await fetchHopValidated(params.url, headers)

    // Settle the original response before the existing honest-UA retry.
    if (owner.response.status === 403 && owner.response.headers.get("cf-mitigated") === "challenge") {
      await disposeHttpResponseBody(owner)
      ;({ owner, finalUrl } = await fetchHopValidated(params.url, { ...headers, "User-Agent": "opencorvus" }))
    }
    const { response } = owner
    if (!response.ok) {
      const error = new Error(`Request failed with status code: ${response.status}`)
      await disposeHttpResponseBody(owner, error)
      throw error
    }
    const oversized = () => new Error("Response too large (exceeds 5MB limit)")
    const contentLength = response.headers.get("content-length")?.trim() ?? ""
    const parsedContentLength = /^\d+$/.test(contentLength) ? Number(contentLength) : Number.NaN
    if (Number.isFinite(parsedContentLength) && parsedContentLength > MAX_RESPONSE_SIZE) {
      const error = oversized()
      await disposeHttpResponseBody(owner, error)
      throw error
    }
    const arrayBuffer = await readHttpResponseBody(owner, { maxBytes: MAX_RESPONSE_SIZE, error: oversized })
    const contentType = response.headers.get("content-type") || ""
    let mediaType: MIMEType | undefined
    try {
      mediaType = new MIMEType(contentType)
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
    }
    const mime = mediaType?.essence || ""
    const title = `${params.url} (${contentType})`
    const source = urlSource({
      url: finalUrl,
      provider: "opencorvus-webfetch",
    })

    // Check if response is an image
    const isImage = mime.startsWith("image/") && mime !== "image/svg+xml" && mime !== "image/vnd.fastbidsheet"

    if (isImage) {
      const imageBytes = Buffer.from(arrayBuffer)
      await AttachmentStore.validateUploadImageBytes(imageBytes, mime)
      const base64Content = imageBytes.toString("base64")
      return {
        title,
        output: "Image fetched successfully",
        metadata: {},
        attachments: [
          {
            type: "file" as const,
            mime,
            url: `data:${mime};base64,${base64Content}`,
          },
        ],
        sources: [source],
      }
    }

    if (mime === "application/pdf") {
      const base64Content = Buffer.from(arrayBuffer).toString("base64")
      return {
        title,
        output: `PDF document fetched successfully (${arrayBuffer.byteLength} bytes). Attached as application/pdf; do not treat raw PDF bytes as plain text.`,
        metadata: {
          binary: true,
          mime,
          originalBytes: arrayBuffer.byteLength,
        },
        attachments: [
          {
            type: "file" as const,
            mime,
            url: `data:${mime};base64,${base64Content}`,
          },
        ],
        sources: [source],
      }
    }

    if (isBinaryResponse(mime, arrayBuffer)) {
      const effectiveMime = mime || "application/octet-stream"
      return {
        title,
        output: `Binary response (${effectiveMime}, ${arrayBuffer.byteLength} bytes) cannot be rendered as ${params.format}.`,
        metadata: {
          binary: true,
          mime: effectiveMime,
          originalBytes: arrayBuffer.byteLength,
        },
        sources: [source],
      }
    }

    const content = decodeFetchedText(arrayBuffer, mediaType)
    const htmlDocument = isHtmlMime(mime) ? createDocument(content) : undefined
    const documentTitle = htmlDocument ? htmlDocument.title.trim() || undefined : fetchedMarkdownTitle(mime, content)
    if (documentTitle) source.title = documentTitle
    const formatted =
      params.format === "text"
        ? isHtmlMime(mime)
          ? extractTextFromHTML(content)
          : content
        : params.format === "markdown" && htmlDocument
          ? convertHTMLDocumentToMarkdown(htmlDocument, source.url)
          : content
    const excerptText = isHtmlMime(mime) ? extractSourceTextFromHTML(content).replace(/\n{3,}/g, "\n\n") : content
    const externalized = await externalizeEmbeddedDataUrls([formatted, excerptText])
    const excerpt = decodeUtf8Prefix(Buffer.from(externalized.outputs[1]!, "utf8"), SOURCE_EXCERPT_MAX_BYTES).trim()
    if (excerpt) source.snippet = excerpt
    const preview = await Truncate.formattedHead(
      externalized.outputs[0]!,
      { maxBytes: TEXT_OUTPUT_MAX_BYTES, sessionID: ctx.sessionID, executionAuthority },
      ctx.executionSurface,
      ({ originalBytes, shownBytes, omittedBytes }) =>
        `[webfetch output clipped: ${shownBytes} of ${originalBytes} bytes shown, ${omittedBytes} bytes omitted from model context]`,
    )
    return {
      output: preview.output,
      metadata: {
        ...preview.metadata,
        webfetchOutputClipped: preview.metadata.truncated,
        webfetchEmbeddedAttachmentCount: externalized.attachments.length,
      },
      ...(externalized.attachments.length ? { attachments: externalized.attachments } : {}),
      title,
      sources: [source],
    }
  } finally {
    clearTimeout()
  }
}

function isBinaryResponse(mime: string, bytes: Uint8Array): boolean {
  if (
    mime.startsWith("audio/") ||
    mime.startsWith("video/") ||
    mime.startsWith("font/") ||
    mime === "application/octet-stream" ||
    mime === "application/zip" ||
    mime === "application/gzip" ||
    mime === "application/x-gzip" ||
    mime === "application/x-tar" ||
    mime === "application/x-7z-compressed" ||
    mime === "application/wasm" ||
    mime === "application/msword" ||
    (mime.startsWith("application/vnd.") && !mime.endsWith("+xml") && !mime.endsWith("+json"))
  ) {
    return true
  }
  const explicitTextual =
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/xhtml+xml" ||
    mime === "application/javascript" ||
    mime === "application/typescript" ||
    mime === "application/ecmascript" ||
    mime === "application/yaml" ||
    mime === "application/x-yaml" ||
    mime === "application/toml" ||
    mime === "application/graphql" ||
    mime === "application/sql" ||
    mime === "application/x-www-form-urlencoded" ||
    mime === "image/svg+xml" ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  if (explicitTextual) return false
  const probeLength = Math.min(bytes.byteLength, 8192)
  for (let index = 0; index < probeLength; index += 1) {
    if (bytes[index] === 0) return true
  }
  return false
}

function decodeFetchedText(bytes: Uint8Array, mediaType: MIMEType | undefined): string {
  const mime = mediaType?.essence || ""
  const charset = mediaType?.params.get("charset") ?? undefined
  const xml = mime === "application/xml" || mime === "text/xml" || mime.endsWith("+xml")
  const options = { transportLayerEncodingLabel: charset, defaultEncoding: "UTF-8", xml }
  // Title extraction and every output format share the same decoded document.
  // HTML/XML declarations have meaning only for their corresponding media types.
  const encoding =
    mime === "text/html" || xml ? sniffEncoding(bytes, options) : (labelToName(charset ?? "utf-8") ?? "UTF-8")
  return legacyHookDecode(bytes, encoding.toLowerCase())
}

function isHtmlMime(mime: string): boolean {
  return mime === "text/html" || mime === "application/xhtml+xml"
}

function fetchedMarkdownTitle(mime: string, content: string): string | undefined {
  if (mime !== "text/markdown" && mime !== "text/x-markdown") return undefined
  // Remote metadata is YAML data. A language marker could select a script
  // engine in the frontmatter library, so only the default delimiter is read.
  if (!/^---\r?\n/.test(content)) return undefined
  try {
    const { data } = parseFrontmatter(content)
    const title = data && typeof data === "object" ? data.title : undefined
    return typeof title === "string" ? title.trim() || undefined : undefined
  } catch (error) {
    // Publisher metadata is optional; a malformed YAML header does not change
    // the body and canonical URL of the successful resource read.
    if (error instanceof YAMLException) return undefined
    throw error
  }
}

async function externalizeEmbeddedDataUrls(texts: readonly string[]) {
  const attachments: Array<{ type: "file"; mime: string; url: string }> = []
  const replacementByUrl = new Map<string, string>()

  for (const text of texts) {
    EMBEDDED_BASE64_DATA_URL.lastIndex = 0
    for (const match of text.matchAll(EMBEDDED_BASE64_DATA_URL)) {
      const dataUrl = match[0]
      if (replacementByUrl.has(dataUrl)) continue
      const mime = (match[1] ?? "").toLowerCase()
      const commaIndex = dataUrl.indexOf(",")
      const base64Body = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : ""
      if (mime.startsWith("image/")) {
        const bytes = Buffer.from(base64Body, "base64")
        try {
          await AttachmentStore.validateUploadImageBytes(bytes, mime)
        } catch {
          replacementByUrl.set(dataUrl, `[invalid embedded ${mime} data URL omitted]`)
          continue
        }
      }
      const index = attachments.length + 1
      attachments.push({
        type: "file",
        mime,
        url: dataUrl,
      })
      replacementByUrl.set(dataUrl, `attachment:webfetch-embedded-${index}`)
    }
  }

  const outputs = texts.map((text) =>
    text.replace(EMBEDDED_BASE64_DATA_URL, (dataUrl) => replacementByUrl.get(dataUrl) ?? dataUrl),
  )
  return { outputs, attachments }
}

function convertHTMLDocumentToMarkdown(document: ReturnType<typeof createDocument>, responseUrl: string): string {
  const baseHref = document.querySelector("base[href]")?.getAttribute("href")
  const declaredBase = typeof baseHref === "string" ? URL.parse(baseHref, responseUrl) : null
  // HTML uses the document address when its first base URL is invalid or uses
  // a scheme excluded by the document-base algorithm.
  const baseUrl =
    declaredBase && declaredBase.protocol !== "data:" && declaredBase.protocol !== "javascript:"
      ? declaredBase.href
      : responseUrl
  for (const [selector, attribute] of [
    ["a[href]", "href"],
    ["img[src]", "src"],
  ] as const) {
    for (const element of Array.from(document.querySelectorAll(selector))) {
      const target = URL.parse(element.getAttribute(attribute)!, baseUrl)
      if (target) element.setAttribute(attribute, target.href)
    }
  }
  return htmlToMarkdownService.turndown(document.documentElement)
}

export function convertHTMLToMarkdown(html: string, responseUrl = "https://example.invalid/"): string {
  return convertHTMLDocumentToMarkdown(createDocument(html), responseUrl)
}
