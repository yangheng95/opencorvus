import { WEBPAGE_SOURCE_ONLY_TAGS } from "@opencorvus-ai/plugin"
import { type ExtractedElement, type ExtractedStyles } from "@/browser/webpage/extracted-page"

// ─── Extraction constants ────────────────────────────────────────────────

export const STYLE_PROPERTIES: (keyof ExtractedStyles)[] = [
  "display",
  "flexDirection",
  "flexWrap",
  "justifyContent",
  "alignItems",
  "gap",
  "gridTemplateColumns",
  "gridTemplateRows",
  "position",
  "overflow",
  "width",
  "height",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "margin",
  "padding",
  "backgroundColor",
  "backgroundImage",
  "border",
  "borderRadius",
  "boxShadow",
  "opacity",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "letterSpacing",
  "color",
  "textAlign",
  "textDecoration",
]

export const SKIP_TAGS = new Set(WEBPAGE_SOURCE_ONLY_TAGS.map(tag => tag.toUpperCase()))
export const MAX_DEPTH = 50
export const MAX_CHILDREN = 200
export const MAX_TEXT_LEN = 500

// ─── page.evaluate payload: DOM walker ───────────────────────────────────

/**
 * Runs inside the browser context via `page.evaluate()`. Must be
 * self-contained — NO references to outer scope. Return value must be
 * JSON-serialisable (no `Set`/`Map`).
 *
 * Keep screenshot/network-trigger timing stable so benchmark outputs are
 * reproducible across runs.
 */
export function browserExtract(args: {
  scopeSelector: string | null
  maxDepth: number
  maxChildren: number
  maxTextLen: number
  styleProps: string[]
  skipTags: string[]
  captureHtml: boolean
}): {
  html?: string
  tree: ExtractedElement[]
  totalElements: number
  extractedElements: number
  colors: Record<string, number>
  fonts: string[]
  customProperties: Record<string, string>
  images: Array<{ src: string; alt?: string }>
  icons: Array<{ src: string; type: "svg" | "icon-font" | "img" }>
} {
  const { scopeSelector, maxDepth, maxChildren, maxTextLen, styleProps, skipTags } = args
  const skipSet = new Set(skipTags)
  let totalElements = 0
  let extractedElements = 0
  const colorFreq: Record<string, number> = {}
  const fontList: string[] = []
  const fontSeen: Record<string, boolean> = {}
  const imageList: Array<{ src: string; alt?: string }> = []
  const iconList: Array<{ src: string; type: "svg" | "icon-font" | "img" }> = []

  function addColor(c: string) {
    if (!c || c === "rgba(0, 0, 0, 0)" || c === "transparent") return
    colorFreq[c] = (colorFreq[c] || 0) + 1
  }

  function inferRole(el: Element): ExtractedElement["role"] | undefined {
    const tag = el.tagName.toLowerCase()
    if (tag === "header") return "header"
    if (tag === "nav") return "nav"
    if (tag === "main") return "main"
    if (tag === "section") return "section"
    if (tag === "aside") return "aside"
    if (tag === "footer") return "footer"
    if (tag === "form") return "form"
    if (tag === "ul" || tag === "ol") return "list"

    const cls = el.className?.toString?.() || ""
    if (/\b(card)\b/i.test(cls)) return "card"
    if (/\b(hero)\b/i.test(cls)) return "hero"
    if (/\b(grid)\b/i.test(cls)) return "grid"
    if (/\b(nav)\b/i.test(cls)) return "nav"
    if (/\b(footer)\b/i.test(cls)) return "footer"
    if (/\b(header)\b/i.test(cls)) return "header"
    if (/\b(form)\b/i.test(cls)) return "form"

    return undefined
  }

  function getSelector(el: Element): string {
    const tag = el.tagName.toLowerCase()
    const id = el.id ? `#${el.id}` : ""
    const cls =
      el.className
        ?.toString?.()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((c: string) => `.${c}`)
        .join("") || ""
    return `${tag}${id}${cls}`
  }

  function isVisible(el: Element, cs: CSSStyleDeclaration): boolean {
    if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse" || cs.opacity === "0") return false
    if (el.hasAttribute("hidden") || el.classList.contains("sf-hidden")) return false
    return true
  }

  function getDirectText(el: Element): string | undefined {
    let text = ""
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        text += child.textContent || ""
      }
    }
    text = text.trim()
    if (!text) return undefined
    return text.length > maxTextLen ? text.slice(0, maxTextLen) + "..." : text
  }

  function extractElement(el: Element, depth: number): ExtractedElement | null {
    totalElements++
    if (depth > maxDepth) return null
    if (skipSet.has(el.tagName)) return null

    const cs = window.getComputedStyle(el)
    if (!isVisible(el, cs)) return null

    extractedElements++
    const rect = el.getBoundingClientRect()
    const selector = getSelector(el)
    const tag = el.tagName.toLowerCase()

    const styles: Record<string, string | undefined> = {}
    for (const prop of styleProps) {
      const val = cs.getPropertyValue(prop.replace(/[A-Z]/g, (m: string) => `-${m.toLowerCase()}`))
      if (
        val &&
        val !== "" &&
        val !== "normal" &&
        val !== "none" &&
        val !== "auto" &&
        val !== "0px" &&
        val !== "rgba(0, 0, 0, 0)"
      ) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(styles as any)[prop] = val
      }
    }

    styles.display = cs.display
    if (cs.backgroundColor !== "rgba(0, 0, 0, 0)") styles.backgroundColor = cs.backgroundColor
    if (cs.color) styles.color = cs.color

    addColor(cs.backgroundColor)
    addColor(cs.color)

    const fontFamily = cs.fontFamily
    if (fontFamily) {
      const primary = fontFamily.split(",")[0].replace(/['"]/g, "").trim()
      if (primary && !fontSeen[primary]) {
        fontSeen[primary] = true
        fontList.push(primary)
      }
    }

    const role = inferRole(el)
    const text = getDirectText(el)

    const classes = el.className?.toString?.().split(/\s+/).filter(Boolean)

    let imageSrc: string | undefined
    let imageAlt: string | undefined
    if (tag === "img") {
      const imgEl = el as HTMLImageElement
      imageSrc =
        (imgEl.currentSrc && imgEl.currentSrc !== window.location.href ? imgEl.currentSrc : undefined) ||
        imgEl.getAttribute("data-src") ||
        imgEl.getAttribute("data-original") ||
        imgEl.getAttribute("data-lazy") ||
        imgEl.getAttribute("data-url") ||
        imgEl.getAttribute("data-img") ||
        imgEl.src ||
        undefined
      imageAlt = imgEl.alt
      if (imageSrc) imageList.push({ src: imageSrc, alt: imageAlt })
    }

    if (tag === "video") {
      const video = el as HTMLVideoElement
      const videoSrc = video.src || video.querySelector("source")?.src || undefined
      const videoPoster = video.poster || undefined
      imageSrc = videoPoster || videoSrc
      imageAlt = videoPoster ? `video: ${videoPoster}` : "video"
      if (videoSrc) imageList.push({ src: videoSrc, alt: imageAlt })
      if (videoPoster && videoPoster !== videoSrc) imageList.push({ src: videoPoster, alt: `poster: ${videoPoster}` })
    }

    if (tag === "canvas") {
      const canvas = el as HTMLCanvasElement
      if (canvas.width > 0 && canvas.height > 0) {
        try {
          const canvasUrl = canvas.toDataURL("image/png")
          if (canvasUrl && canvasUrl !== "data:,") {
            imageSrc = canvasUrl
            imageAlt = "canvas capture"
            imageList.push({ src: canvasUrl, alt: imageAlt })
          }
        } catch {
          // Tainted canvas: keep the measured canvas element in the tree.
        }
      }
    }

    if (!imageSrc) {
      const bgImage = cs.backgroundImage
      if (bgImage && bgImage !== "none") {
        const bgUrlMatch = bgImage.match(/url\(["']?(https?:\/\/[^"')]+)["']?\)/)
        if (bgUrlMatch) {
          imageSrc = bgUrlMatch[1]
          imageList.push({ src: imageSrc, alt: `bg: ${tag}` })
        }
      }
    }

    if (tag === "svg") {
      iconList.push({ src: selector, type: "svg" })
    }

    if (tag === "i" && classes && classes.length > 0) {
      const iconClass = classes.find((c: string) => /^fa[a-z]?-/.test(c))
      if (iconClass) {
        iconList.push({ src: iconClass, type: "icon-font" })
      }
    }

    let href: string | undefined
    if (tag === "a") {
      href = (el as HTMLAnchorElement).href
    }

    let aria: Record<string, string> | undefined
    const ariaAttrs = Array.from(el.attributes).filter((a) => a.name.startsWith("aria-"))
    if (ariaAttrs.length > 0) {
      aria = {}
      for (const a of ariaAttrs) aria[a.name] = a.value
    }

    let attrs: Record<string, string> | undefined
    for (const a of el.attributes) {
      if (a.name === "class" || a.name === "style" || a.name.startsWith("aria-")) continue
      if (a.value.length > 300) continue
      if (!attrs) attrs = {}
      attrs[a.name] = a.value
    }

    const visibleChildren = Array.from(el.children).filter((c) => !skipSet.has(c.tagName))
    let childElements: ExtractedElement[] | undefined

    if (visibleChildren.length > 0) {
      const processed: ExtractedElement[] = []
      const limit = Math.min(visibleChildren.length, maxChildren)
      for (let i = 0; i < limit; i++) {
        const child = extractElement(visibleChildren[i], depth + 1)
        if (child) processed.push(child)
      }
      if (processed.length > 0) childElements = processed
    }

    return {
      selector,
      tag,
      role: role || undefined,
      bounds: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      },
      styles: styles as ExtractedStyles,
      text: text || undefined,
      imageSrc,
      imageAlt,
      href,
      aria,
      attrs,
      classes: classes && classes.length > 0 ? classes : undefined,
      children: childElements,
    }
  }

  const customProperties: Record<string, string> = {}
  try {
    const sheets = document.styleSheets
    for (let i = 0; i < sheets.length; i++) {
      try {
        const rules = sheets[i].cssRules
        for (let j = 0; j < rules.length; j++) {
          const rule = rules[j] as CSSStyleRule
          if (rule.selectorText === ":root" || rule.selectorText === "html") {
            for (let k = 0; k < rule.style.length; k++) {
              const prop = rule.style[k]
              if (prop.startsWith("--")) {
                customProperties[prop] = rule.style.getPropertyValue(prop).trim()
              }
            }
          }
        }
      } catch {
        // Cross-origin stylesheet — skip.
      }
    }
  } catch {
    // Cannot access stylesheets at all.
  }

  const root = scopeSelector ? document.querySelector(scopeSelector) : document.body
  if (!root) {
    return {
      tree: [],
      totalElements,
      extractedElements,
      colors: colorFreq,
      fonts: fontList,
      customProperties,
      images: imageList,
      icons: iconList,
    }
  }

  const tree: ExtractedElement[] = []
  const topChildren = Array.from(root.children)
  for (const child of topChildren) {
    const extracted = extractElement(child, 0)
    if (extracted) tree.push(extracted)
  }

  // Archive computed exclusions on a detached copy, leaving the inspected page unchanged.
  let html: string | undefined
  if (args.captureHtml) {
    const copy = document.documentElement.cloneNode(true) as HTMLElement
    const originals = document.documentElement.querySelectorAll("*")
    copy.querySelectorAll("*").forEach((node, index) => {
      const original = originals[index]!
      node.removeAttribute("data-oc-visually-hidden")
      if (!skipSet.has(original.tagName) && original !== document.body && !isVisible(original, window.getComputedStyle(original)))
        node.setAttribute("data-oc-visually-hidden", "true")
    })
    html = (document.doctype ? new XMLSerializer().serializeToString(document.doctype) + "\n" : "") + copy.outerHTML
  }
  return {
    html,
    tree,
    totalElements,
    extractedElements,
    colors: colorFreq,
    fonts: fontList,
    customProperties,
    images: imageList,
    icons: iconList,
  }
}
