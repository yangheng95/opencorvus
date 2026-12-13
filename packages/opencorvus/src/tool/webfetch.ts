import z from "zod"
import { MIMEType } from "node:util"
import sniffEncoding from "html-encoding-sniffer"
import { labelToName, legacyHookDecode } from "@exodus/bytes/encoding.js"
import { Tool } from "./tool"
import TurndownService from "turndown"
import DESCRIPTION from "./webfetch.txt"
import { abortAfterAny } from "../util/abort"
import { Truncate } from "./truncation"
import { Config } from "../config/config"
import { Instance } from "../project/instance"
import { Sandbox } from "../sandbox"
import { proxiedFetchInit, resolveNetworkProxy } from "../util/network-proxy"
import { assertTaskNetworkCapability } from "@/engine/task-execution-capsule-binding"
import { urlSource } from "./source"
import { createDocument } from "@mixmark-io/domino"
import { compile as compileHtmlToText } from "html-to-text"
import { YAMLException } from "js-yaml"
import { parseFrontmatter } from "../util/frontmatter"
import { readHttpResponseBody, disposeHttpResponseBody, fetchHttpResponseOwner } from "../util/http-response-body"
import { decodeUtf8Prefix } from "../util/utf8"
import { isHttpWebpageUrl } from "../util/web-url"

const MAX_RESPONSE_SIZE = 5 * 1024 * 1024 // 5MB
const MAX_REDIRECT_HOPS = 10
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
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
  { selector: "table", options: { uppercaseHeaderCells: false } },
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

export const WebFetchParameters = z.object({
  url: z.string().describe("The URL to fetch content from"),
  format: z
    .enum(["text", "markdown", "html"])
    .default("markdown")
    .describe("The format to return the content in (text, markdown, or html). Defaults to markdown."),
  timeout: z.number().positive().describe("Optional timeout in seconds (max 120)").optional(),
})

export const WebFetchTool = Tool.define("webfetch", {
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
  const config = await Config.get()
  let workspaceRoot = process.cwd()
  try {
    workspaceRoot = Instance.directory
  } catch {
    // Standalone tool invocation outside Instance context still enforces env/global sandbox policy.
  }
  const sandboxPolicy = Sandbox.resolvePolicy(workspaceRoot, {
    config: config.sandbox,
    securityPreset: config.security_preset,
  })
  Sandbox.assertNetworkUrlAllowed(sandboxPolicy, params.url)
  const proxyUrl = resolveNetworkProxy(config, "webResearch")
  ctx.abort.throwIfAborted()

  const { signal, clearTimeout } = abortAfterAny(timeout, ctx.abort)

  const fetchHopValidated = async (startUrl: string, requestHeaders: Record<string, string>) => {
    let currentUrl = startUrl
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      if (!isHttpWebpageUrl(currentUrl)) {
        throw new Error(`Redirect target must start with http:// or https://: ${currentUrl}`)
      }
      Sandbox.assertNetworkUrlAllowed(sandboxPolicy, currentUrl)
      if (!proxyUrl) {
        await Sandbox.assertNetworkHostResolvedAllowed(sandboxPolicy, currentUrl)
      }
      ctx.abort.throwIfAborted()
      const owner = await fetchHttpResponseOwner(
        (requestSignal) =>
          fetch(
            currentUrl,
            proxiedFetchInit(
              { signal: requestSignal, headers: requestHeaders, redirect: "manual" },
              proxyUrl,
              "webResearch",
            ),
          ),
        signal,
      )
      const { response } = owner
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get("location")?.trim()
        if (!location) {
          return { owner, finalUrl: response.url || currentUrl }
        }
        let nextUrl: string
        try {
          nextUrl = new URL(location, currentUrl).toString()
        } catch {
          const invalid = new Error(`Invalid redirect location header: ${location}`)
          await disposeHttpResponseBody(owner, invalid)
          throw invalid
        }
        await disposeHttpResponseBody(owner)
        if (hop === MAX_REDIRECT_HOPS) {
          throw new Error(`Too many redirects (exceeded ${MAX_REDIRECT_HOPS} hops)`)
        }
        currentUrl = nextUrl
        continue
      }
      return { owner, finalUrl: response.url || currentUrl }
    }
    throw new Error(`Too many redirects (exceeded ${MAX_REDIRECT_HOPS} hops)`)
  }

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
      const base64Content = Buffer.from(arrayBuffer).toString("base64")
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
    const externalized = externalizeEmbeddedDataUrls([formatted, excerptText])
    const excerpt = decodeUtf8Prefix(Buffer.from(externalized.outputs[1]!, "utf8"), SOURCE_EXCERPT_MAX_BYTES).trim()
    if (excerpt) source.snippet = excerpt
    return {
      ...formatFetchedText(externalized.outputs[0]!, externalized.attachments),
      title,
      sources: [source],
    }
  } finally {
    clearTimeout()
  }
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

function externalizeEmbeddedDataUrls(texts: readonly string[]) {
  const attachments: Array<{ type: "file"; mime: string; url: string }> = []
  const attachmentIndexByUrl = new Map<string, number>()
  const outputs = texts.map((text) =>
    text.replace(EMBEDDED_BASE64_DATA_URL, (dataUrl, mime: string) => {
      const existingIndex = attachmentIndexByUrl.get(dataUrl)
      if (existingIndex !== undefined) return `attachment:webfetch-embedded-${existingIndex}`

      const index = attachments.length + 1
      attachmentIndexByUrl.set(dataUrl, index)
      attachments.push({
        type: "file",
        mime: mime.toLowerCase(),
        url: dataUrl,
      })
      return `attachment:webfetch-embedded-${index}`
    }),
  )
  return { outputs, attachments }
}

function formatFetchedText(
  content: string,
  attachments: ReturnType<typeof externalizeEmbeddedDataUrls>["attachments"],
) {
  // Converters own formatting; native text owns its whitespace. The output
  // boundary applies the byte budget after the body and excerpt share attachment identities.
  const originalBytes = Buffer.byteLength(content, "utf8")
  if (originalBytes <= TEXT_OUTPUT_MAX_BYTES) {
    return {
      output: content,
      metadata: {
        originalBytes,
        shownBytes: originalBytes,
        webfetchOutputClipped: false,
        webfetchEmbeddedAttachmentCount: attachments.length,
      },
      ...(attachments.length > 0 ? { attachments } : {}),
    }
  }

  const lines = content.split("\n")
  const shown: string[] = []
  let shownBytes = 0
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, "utf8")
    const separatorBytes = shown.length === 0 ? 0 : 1
    if (shownBytes + separatorBytes + lineBytes > TEXT_OUTPUT_MAX_BYTES) break
    shown.push(line)
    shownBytes += separatorBytes + lineBytes
  }
  if (shown.length === 0) {
    const head = decodeUtf8Prefix(Buffer.from(content, "utf8"), TEXT_OUTPUT_MAX_BYTES)
    shown.push(head)
    shownBytes = Buffer.byteLength(head, "utf8")
  }
  const prefix = shown.join("\n")
  const omittedBytes = originalBytes - shownBytes
  return {
    output:
      prefix +
      `\n\n[webfetch output clipped: ${shownBytes} of ${originalBytes} bytes shown, ${omittedBytes} bytes omitted from model context]`,
    metadata: {
      originalBytes,
      shownBytes,
      omittedBytes,
      webfetchOutputClipped: true,
      webfetchEmbeddedAttachmentCount: attachments.length,
    },
    ...(attachments.length > 0 ? { attachments } : {}),
  }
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
  const turndownService = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
  })
  turndownService.remove(["script", "style", "meta", "link"])
  return turndownService.turndown(document.documentElement)
}
