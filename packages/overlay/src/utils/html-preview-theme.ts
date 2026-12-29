import { parse, type DefaultTreeAdapterMap } from "parse5"
import parseCss from "css-tree/parser"
import walkCss from "css-tree/walker"

export const HTML_PREVIEW_THEME_MESSAGE = "opencorvus:theme"
export const HTML_PREVIEW_ESCAPE_MESSAGE = "opencorvus:escape"
export const HTML_PREVIEW_STATE_MESSAGE = "opencorvus:state"
export const HTML_PREVIEW_RESTORE_MESSAGE = "opencorvus:restore"

interface HtmlPreviewControlState {
  key: string
  tag: "input" | "textarea" | "select" | "details"
  value?: string
  checked?: boolean
  selectedIndices?: number[]
  open?: boolean
}

export interface HtmlPreviewInteractiveState {
  controls: HtmlPreviewControlState[]
  scrollX: number
  scrollY: number
}

const MAX_STATE_CONTROLS = 200
const MAX_STATE_VALUE_LENGTH = 16_000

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

/** Deterministic lightweight digest for invalidating cached preview state when HTML source changes. */
export function htmlPreviewSourceDigest(html: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < html.length; i++) {
    hash ^= html.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${html.length}:${(hash >>> 0).toString(16)}`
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

export function previewEscapeRequested(
  event: { source: unknown; data?: unknown },
  frameWindow: unknown,
): boolean {
  if (!frameWindow || event.source !== frameWindow) return false
  const data = event.data as { type?: unknown } | null | undefined
  return data?.type === HTML_PREVIEW_ESCAPE_MESSAGE
}

export function previewStateSnapshot(
  event: { source: unknown; data?: unknown },
  frameWindow: unknown,
): HtmlPreviewInteractiveState | undefined {
  if (!frameWindow || event.source !== frameWindow) return undefined
  const data = event.data as { type?: unknown; state?: unknown } | null | undefined
  if (data?.type !== HTML_PREVIEW_STATE_MESSAGE || !data.state || typeof data.state !== "object") return undefined
  const raw = data.state as { controls?: unknown; scrollX?: unknown; scrollY?: unknown }
  if (!Array.isArray(raw.controls)) return undefined
  const controls: HtmlPreviewControlState[] = []
  for (const entry of raw.controls.slice(0, MAX_STATE_CONTROLS)) {
    if (!entry || typeof entry !== "object") continue
    const item = entry as Record<string, unknown>
    const key = typeof item.key === "string" ? item.key.slice(0, 200) : ""
    const tag = item.tag
    if (!key || (tag !== "input" && tag !== "textarea" && tag !== "select" && tag !== "details")) continue
    const next: HtmlPreviewControlState = { key, tag }
    if (typeof item.value === "string") next.value = item.value.slice(0, MAX_STATE_VALUE_LENGTH)
    if (typeof item.checked === "boolean") next.checked = item.checked
    if (Array.isArray(item.selectedIndices)) {
      next.selectedIndices = item.selectedIndices.filter(
        (idx): idx is number => typeof idx === "number" && Number.isInteger(idx) && idx >= 0,
      )
    }
    if (typeof item.open === "boolean") next.open = item.open
    controls.push(next)
  }
  const scrollX = typeof raw.scrollX === "number" && Number.isFinite(raw.scrollX) ? Math.max(0, raw.scrollX) : 0
  const scrollY = typeof raw.scrollY === "number" && Number.isFinite(raw.scrollY) ? Math.max(0, raw.scrollY) : 0
  return { controls, scrollX, scrollY }
}

function previewBridgeScript(adaptive: boolean, initialScheme: "light" | "dark"): string {
  const themeStyle = adaptive
    ? `<style id="oc-theme-bridge">:root,body{color-scheme:${initialScheme} !important;}</style>`
    : ""
  const script =
    `<script>
      (function () {
        const themeStyle = ${adaptive ? 'document.getElementById("oc-theme-bridge")' : "null"}
        const schemeFor = (${previewThemeScheme.toString()})
        const SELECTOR = 'input:not([type="password"]):not([type="file"]):not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), textarea, select, details'
        let restoring = false
        let scrollTimer = 0
        function collectElements() {
          const list = Array.prototype.slice.call(document.querySelectorAll(SELECTOR), 0, ${MAX_STATE_CONTROLS})
          return list.map(function (el, index) {
            const tag = el.tagName.toLowerCase()
            const id = el.getAttribute("id") || ""
            const name = el.getAttribute("name") || ""
            return { el: el, tag: tag, key: tag + ":" + index + ":" + id + ":" + name }
          })
        }
        function captureState() {
          const controls = collectElements().map(function (entry) {
            const el = entry.el
            if (entry.tag === "details") return { key: entry.key, tag: "details", open: Boolean(el.open) }
            if (entry.tag === "select") {
              const selectedIndices = []
              for (let i = 0; i < el.options.length; i++) {
                if (el.options[i].selected) selectedIndices.push(i)
              }
              return { key: entry.key, tag: "select", selectedIndices: selectedIndices }
            }
            if (entry.tag === "input" && (el.type === "checkbox" || el.type === "radio")) {
              return { key: entry.key, tag: "input", checked: Boolean(el.checked) }
            }
            return { key: entry.key, tag: entry.tag, value: String(el.value || "").slice(0, ${MAX_STATE_VALUE_LENGTH}) }
          })
          return {
            controls: controls,
            scrollX: typeof window.scrollX === "number" ? window.scrollX : 0,
            scrollY: typeof window.scrollY === "number" ? window.scrollY : 0,
          }
        }
        function postState() {
          if (restoring) return
          try {
            window.parent.postMessage({ type: "${HTML_PREVIEW_STATE_MESSAGE}", state: captureState() }, "*")
          } catch (_) {}
        }
        function restoreState(state) {
          if (!state || !Array.isArray(state.controls)) return
          restoring = true
          try {
            const byKey = new Map()
            for (const item of state.controls) {
              if (item && typeof item.key === "string") byKey.set(item.key, item)
            }
            for (const entry of collectElements()) {
              const saved = byKey.get(entry.key)
              if (!saved || saved.tag !== entry.tag) continue
              const el = entry.el
              if (entry.tag === "details" && typeof saved.open === "boolean") {
                el.open = saved.open
              } else if (entry.tag === "select" && Array.isArray(saved.selectedIndices)) {
                const chosen = new Set(saved.selectedIndices)
                for (let i = 0; i < el.options.length; i++) {
                  el.options[i].selected = chosen.has(i)
                }
                el.dispatchEvent(new Event("change", { bubbles: true }))
              } else if (entry.tag === "input" && (el.type === "checkbox" || el.type === "radio") && typeof saved.checked === "boolean") {
                if (el.checked !== saved.checked) {
                  el.checked = saved.checked
                  el.dispatchEvent(new Event("change", { bubbles: true }))
                }
              } else if (typeof saved.value === "string" && el.value !== saved.value) {
                el.value = saved.value
                el.dispatchEvent(new Event("input", { bubbles: true }))
                el.dispatchEvent(new Event("change", { bubbles: true }))
              }
            }
            if (typeof state.scrollX === "number" || typeof state.scrollY === "number") {
              window.scrollTo(state.scrollX || 0, state.scrollY || 0)
            }
          } finally {
            restoring = false
          }
        }
        window.addEventListener("message", function (event) {
          if (themeStyle) {
            const scheme = schemeFor(event, window.parent, "${HTML_PREVIEW_THEME_MESSAGE}")
            if (scheme) {
              themeStyle.textContent = ":root,body{color-scheme:" + scheme + " !important;}"
              return
            }
          }
          if (event.source === window.parent && event.data && event.data.type === "${HTML_PREVIEW_RESTORE_MESSAGE}") {
            restoreState(event.data.state)
          }
        })
        window.addEventListener("keydown", function (event) {
          if (
            event.key === "Escape" &&
            !event.defaultPrevented &&
            !event.isComposing &&
            event.keyCode !== 229 &&
            !event.shiftKey &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey
          ) {
            try {
              window.parent.postMessage({ type: "${HTML_PREVIEW_ESCAPE_MESSAGE}" }, "*")
            } catch (_) {}
          }
        })
        function scrollToLocalFragment(rawFragment) {
          let decoded = rawFragment
          try {
            decoded = decodeURIComponent(rawFragment)
          } catch (_) {}
          const byId = decoded
            ? document.getElementById(decoded) || (decoded !== rawFragment ? document.getElementById(rawFragment) : null)
            : null
          const byName =
            !byId && decoded
              ? Array.from(document.querySelectorAll("a[name], area[name]")).find(function (node) {
                  return node.getAttribute("name") === decoded || node.getAttribute("name") === rawFragment
                })
              : null
          const target = byId || byName
          if (target instanceof HTMLElement) {
            target.scrollIntoView({ block: "start", inline: "nearest", behavior: "auto" })
            if (!target.hasAttribute("tabindex") && target.tabIndex < 0) target.setAttribute("tabindex", "-1")
            if (document.hasFocus()) target.focus({ preventScroll: true })
            postState()
            return
          }
          if (!decoded || decoded.toLowerCase() === "top") {
            window.scrollTo({ top: 0, behavior: "auto" })
            postState()
          }
        }
        document.addEventListener("click", function (event) {
          if (event.defaultPrevented || event.button !== 0) return
          const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null
          if (!(anchor instanceof HTMLAnchorElement)) return
          const rawHref = (anchor.getAttribute("href") || "").trim()
          if (!rawHref) return
          // Resolve same-document fragment links inside the srcdoc frame instead
          // of letting the browser navigate against the parent /ui/ URL.
          if (rawHref.startsWith("#")) {
            event.preventDefault()
            scrollToLocalFragment(rawHref.slice(1))
            return
          }
          // Keep the authored srcdoc document mounted inside the sandboxed
          // preview frame so same-frame external navigation cannot strip the
          // Escape dismissal and theme/state bridge.
          event.preventDefault()
        }, true)
        document.addEventListener("input", postState, true)
        document.addEventListener("change", postState, true)
        document.addEventListener("toggle", postState, true)
        window.addEventListener("scroll", function () {
          if (restoring) return
          if (scrollTimer) clearTimeout(scrollTimer)
          scrollTimer = setTimeout(postState, 120)
        }, { passive: true })
      })()
    </script>`
  return themeStyle + script
}

export function injectAdaptiveHtmlThemeBridge(html: string, initialScheme: "light" | "dark"): string {
  const metadata = previewMetadata(html)
  if (!metadata.adaptive) return html
  const bridge =
    `<style id="oc-theme-bridge">:root,body{color-scheme:${initialScheme} !important;}</style>` +
    `<script>(function(){const s=document.getElementById("oc-theme-bridge");const f=(${previewThemeScheme.toString()});window.addEventListener("message",function(e){const m=f(e,window.parent,"${HTML_PREVIEW_THEME_MESSAGE}");if(m&&s)s.textContent=":root,body{color-scheme:"+m+" !important;}"})})()</script>`
  return html.slice(0, metadata.offset) + bridge + html.slice(metadata.offset)
}

export function prepareHtmlPreviewDocument(html: string, initialScheme: "light" | "dark"): string {
  const metadata = previewMetadata(html)
  const csp = `<meta http-equiv="Content-Security-Policy" content="${policy}">`
  const bridge = previewBridgeScript(metadata.adaptive, initialScheme)
  return html.slice(0, metadata.offset) + csp + bridge + html.slice(metadata.offset)
}
