import { type SourceNodeNamespace } from "./project-model"
import { compiledWebpageReactProperty } from "@opencorvus-ai/plugin"

export function renderHtmlAttributes(attrs: Record<string, string>): string {
  const parts = Object.entries(attrs)
    .filter(([name]) => /^[A-Za-z_:][A-Za-z0-9_.:-]*$/.test(name))
    .map(([name, value]) =>
      HTML_BOOLEAN_ATTRIBUTES.has(name.toLowerCase()) ? ` ${name}` : ` ${name}="${escapeHtmlAttribute(value)}"`,
    )
  return parts.join("")
}

export function inertSourceAttributes(
  namespace: SourceNodeNamespace,
  tag: string,
  attrs: Record<string, string>,
): Record<string, string> {
  const inert: Record<string, string> = {}
  for (const [name, value] of Object.entries(attrs)) {
    if (isEventHandlerAttribute(namespace, name)) {
      inert[inertAttributeName("data-source-event", name)] = value
      continue
    }
    if (isActiveSourceAttribute(namespace, tag, name, value)) {
      inert[inertAttributeName("data-source-inert", name)] = value
      continue
    }
    inert[name] = value
  }
  return inert
}

export function inertAttributeName(prefix: string, name: string): string {
  return `${prefix}-${name.toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-")}`
}

export function isEventHandlerAttribute(namespace: SourceNodeNamespace, name: string): boolean {
  const property = compiledWebpageReactProperty(namespace, name)
  return property.defined && /^on[A-Z]/.test(property.property)
}

export function isActiveSourceAttribute(
  namespace: SourceNodeNamespace,
  tag: string,
  name: string,
  value: string,
): boolean {
  const normalizedName = name.toLowerCase()
  if (normalizedName === "srcdoc") return true
  if (!ACTIVE_URL_ATTRIBUTES.has(normalizedName)) return false
  const scheme = sourceUrlScheme(value)
  if (scheme === "javascript") return true
  if (scheme !== "data") return false
  return !SAFE_DATA_URL_BINDINGS.has(`${namespace}:${tag}:${normalizedName}`)
}

function sourceUrlScheme(value: string): string | undefined {
  const normalized = value.replace(/[\u0009\u000a\u000d]/g, "").replace(/^[\u0000-\u0020]+/, "")
  const separator = normalized.indexOf(":")
  return separator >= 0 ? normalized.slice(0, separator).toLowerCase() : undefined
}

export function escapeHtmlAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

export function indent(level: number): string {
  return "  ".repeat(level)
}

export const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
])

export const HTML_BOOLEAN_ATTRIBUTES = new Set([
  "allowfullscreen",
  "async",
  "autofocus",
  "autoplay",
  "checked",
  "controls",
  "default",
  "defer",
  "disabled",
  "formnovalidate",
  "hidden",
  "inert",
  "ismap",
  "itemscope",
  "loop",
  "multiple",
  "muted",
  "nomodule",
  "novalidate",
  "open",
  "playsinline",
  "readonly",
  "required",
  "reversed",
  "selected",
])

export function isHtmlVoidElement(namespace: SourceNodeNamespace, tag: string): boolean {
  return namespace === "html" && VOID_TAGS.has(tag.toLowerCase())
}

const ACTIVE_URL_ATTRIBUTES = new Set(["action", "data", "formaction", "href", "poster", "src", "srcset", "xlink:href"])

const SAFE_DATA_URL_BINDINGS = new Set([
  "html:audio:src",
  "html:img:src",
  "html:img:srcset",
  "html:source:src",
  "html:source:srcset",
  "html:track:src",
  "html:video:poster",
  "html:video:src",
  "svg:image:href",
  "svg:image:xlink:href",
])

const SVG_TAG_NAME_MAP: Record<string, string> = {
  altglyph: "altGlyph",
  altglyphdef: "altGlyphDef",
  altglyphitem: "altGlyphItem",
  animatecolor: "animateColor",
  animatemotion: "animateMotion",
  animatetransform: "animateTransform",
  clippath: "clipPath",
  feblend: "feBlend",
  fecolormatrix: "feColorMatrix",
  fecomponenttransfer: "feComponentTransfer",
  fecomposite: "feComposite",
  feconvolvematrix: "feConvolveMatrix",
  fediffuselighting: "feDiffuseLighting",
  fedisplacementmap: "feDisplacementMap",
  fedistantlight: "feDistantLight",
  fedropshadow: "feDropShadow",
  feflood: "feFlood",
  fefunca: "feFuncA",
  fefuncb: "feFuncB",
  fefuncg: "feFuncG",
  fefuncr: "feFuncR",
  fegaussianblur: "feGaussianBlur",
  feimage: "feImage",
  femerge: "feMerge",
  femergenode: "feMergeNode",
  femorphology: "feMorphology",
  feoffset: "feOffset",
  fepointlight: "fePointLight",
  fespecularlighting: "feSpecularLighting",
  fespotlight: "feSpotLight",
  fetile: "feTile",
  feturbulence: "feTurbulence",
  foreignobject: "foreignObject",
  glyphref: "glyphRef",
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  textpath: "textPath",
}

export function toJsxTagName(tag: string, namespace: SourceNodeNamespace): string {
  const normalized = tag.toLowerCase()
  return namespace === "svg" ? (SVG_TAG_NAME_MAP[normalized] ?? normalized) : normalized
}
