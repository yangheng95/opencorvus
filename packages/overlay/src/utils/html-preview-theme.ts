import { parse, type DefaultTreeAdapterMap } from "parse5"
import parseCss from "css-tree/parser"
import walkCss from "css-tree/walker"

export const HTML_PREVIEW_THEME_MESSAGE = "opencorvus:theme"

const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline' blob: data:",
  "style-src 'unsafe-inline' blob: data:",
  "img-src data: blob:",
  "font-src data: blob:",
  "media-src data: blob:",
  "worker-src blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ")

type Element = DefaultTreeAdapterMap["element"]
type Document = DefaultTreeAdapterMap["document"]

function adaptiveSchemes(names: string[]) {
  return names.length === 2 && names.includes("light") && names.includes("dark")
}

function adaptiveStyle(css: string, context: "stylesheet" | "declarationList") {
  let adaptive = false
  walkCss(parseCss(css, { context }), node => {
    if (node.type !== "Declaration" || node.property.toLowerCase() !== "color-scheme" || node.value.type !== "Value") return
    const names = node.value.children.toArray().map(value => value.type === "Identifier" ? value.name.toLowerCase() : "")
    if (adaptiveSchemes(names)) adaptive = true
  })
  return adaptive
}

function adaptiveElement(element: Element): boolean {
  const attribute = (name: string) => element.attrs.find(attr => attr.name === name)?.value
  if (element.tagName === "meta" && attribute("name")?.trim().toLowerCase() === "color-scheme") {
    return adaptiveSchemes((attribute("content") ?? "").trim().toLowerCase().split(/\s+/))
  }
  if (element.tagName === "style") {
    const css = element.childNodes.map(node => "value" in node ? node.value : "").join("")
    return adaptiveStyle(css, "stylesheet")
  }
  const style = attribute("style")
  return !!style && adaptiveStyle(style, "declarationList")
}

function previewMetadata(html: string) {
  const document: Document = parse(html, { sourceCodeLocationInfo: true })
  const root = document.childNodes.find((node): node is Element => "tagName" in node && node.tagName === "html")!
  const head = root.childNodes.find((node): node is Element => "tagName" in node && node.tagName === "head")
  const doctype = document.childNodes.find(node => node.nodeName === "#documentType")
  // An implicit head has no source location. Insert before the first authored resource in either form.
  const offset = head?.sourceCodeLocation?.startTag?.endOffset ?? root.sourceCodeLocation?.startTag?.endOffset ??
    doctype?.sourceCodeLocation?.endOffset ?? 0
  const pending = [root]
  while (pending.length) {
    const element = pending.pop()!
    if (["pre", "code", "template", "script"].includes(element.tagName)) continue
    if (adaptiveElement(element)) return { offset, adaptive: true }
    for (const child of element.childNodes) if ("tagName" in child) pending.push(child)
  }
  return { offset, adaptive: false }
}

/** This self-contained validator runs inside the isolated preview as well. */
export function previewThemeScheme(
  event: { source: unknown; data?: { type?: unknown; scheme?: unknown } },
  parent: unknown,
  messageType: string,
) {
  if (event.source !== parent || event.data?.type !== messageType) return
  const scheme = event.data.scheme
  return scheme === "light" || scheme === "dark" ? scheme : undefined
}

/** Fixed-palette documents receive no theme overrides. */
export function prepareThemedHtmlSrcdoc(html: string, initialScheme: "light" | "dark", metadata = previewMetadata(html)): string {
  if (!metadata.adaptive) return html
  const bridge =
    `<style id="oc-theme-bridge">:root,body{color-scheme:${initialScheme} !important;}</style>` +
    `<script>
      (function () {
        const style = document.currentScript.previousElementSibling
        const schemeFor = (${previewThemeScheme.toString()})
        window.addEventListener("message", function (event) {
          const scheme = schemeFor(event, window.parent, "${HTML_PREVIEW_THEME_MESSAGE}")
          if (scheme) {
            style.textContent = ":root,body{color-scheme:" + scheme + " !important;}"
          }
        })
      })()
    </script>`
  return html.slice(0, metadata.offset) + bridge + html.slice(metadata.offset)
}

export function prepareHtmlPreviewDocument(html: string, initialScheme: "light" | "dark"): string {
  const metadata = previewMetadata(html)
  const themed = prepareThemedHtmlSrcdoc(html, initialScheme, metadata)
  const csp = `<meta http-equiv="Content-Security-Policy" content="${policy}">`
  return themed.slice(0, metadata.offset) + csp + themed.slice(metadata.offset)
}
