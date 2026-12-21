import z from "zod"
import { find, hastToReact, html, svg } from "property-information"

export function compiledWebpageReactProperty(
  namespace: "html" | "svg" | "mathml",
  attributeName: string,
): { property: string; boolean: boolean; overloadedBoolean: boolean; defined: boolean } {
  const info = find(namespace === "svg" ? svg : html, attributeName)
  const reactProperty = /^(?:aria|data)-/i.test(info.attribute)
    ? info.attribute
    : (hastToReact[info.property] ?? info.property)
  return {
    property: reactProperty,
    boolean: info.boolean,
    overloadedBoolean: info.overloadedBoolean,
    defined: info.defined,
  }
}

// The package bundler exposes the plugin tool entry, which exports this evidence surface.
export { bindArtifactDeliveryResources, ArtifactResourceBindingError, validateArtifactEvidence } from "./artifact-evidence.js"
export { decodePngEvidence } from "./png-evidence.js"

type ReactValue = string | boolean | number
const numbers: Record<string, readonly string[]> = {
  rowSpan: ["td", "th"], colSpan: ["td", "th"], span: ["col", "colgroup"], start: ["ol"],
  rows: ["textarea"], cols: ["textarea"], size: ["input", "select"],
  maxLength: ["input", "textarea"], minLength: ["input", "textarea"],
}
const flags: Record<string, readonly string[]> = {
  checked: ["input"], selected: ["option"], multiple: ["input", "select"],
  disabled: ["button", "fieldset", "input", "optgroup", "option", "select", "textarea"],
  readOnly: ["input", "textarea"], required: ["input", "select", "textarea"],
  controls: ["audio", "video"], autoPlay: ["audio", "video"], muted: ["audio", "video"],
  loop: ["audio", "video"], playsInline: ["video"], open: ["details", "dialog"],
  reversed: ["ol"], noValidate: ["form"], allowFullScreen: ["iframe"],
}
const strings: Record<string, readonly string[]> = {
  src: ["img", "video", "audio", "iframe", "source", "track", "input", "embed"],
  href: ["a", "area"], alt: ["img", "input", "area"], htmlFor: ["label", "output"],
  name: ["input", "form", "textarea", "button", "select", "iframe"],
  value: ["input", "option", "button", "select", "textarea"], placeholder: ["input", "textarea"],
  width: ["canvas", "img", "video", "iframe", "input"], height: ["canvas", "img", "video", "iframe", "input"],
  srcSet: ["img", "source"], sizes: ["img", "source"], target: ["a", "area", "form"], rel: ["a", "area"],
}

/** Only emit properties with a known React contract for this element. Preserve other values on the element. */
export function compiledWebpageReactAttribute(
  namespace: "html" | "svg" | "mathml", tag: string, attributeName: string, value: string,
): { name: string; value: ReactValue } | undefined {
  const { property: name, overloadedBoolean } = compiledWebpageReactProperty(namespace, attributeName)
  if (/^data-[a-z0-9_-]+$/i.test(attributeName)) return { name: attributeName, value }
  if (["className", "id", "role", "lang", "aria-label"].includes(name)) return { name, value }
  if (name === "tabIndex" || (namespace === "html" && Object.hasOwn(numbers, name) && numbers[name]?.includes(tag))) {
    const number = Number(value)
    return /^[+-]?\d+$/.test(value.trim()) && Number.isSafeInteger(number) ? { name, value: number } : undefined
  }
  if (namespace === "svg" && ["viewBox", "d", "fill", "stroke", "strokeWidth", "width", "height", "x", "y", "cx", "cy", "r", "transform", "points", "xmlns"].includes(name))
    return { name, value }
  if (namespace !== "html") return undefined
  if (["hidden", "inert", "itemScope", "autoFocus"].includes(name) || (Object.hasOwn(flags, name) && flags[name]?.includes(tag)))
    return { name, value: true }
  if (["title", "dir", "accessKey"].includes(name) || (Object.hasOwn(strings, name) && strings[name]?.includes(tag)))
    return { name, value }
  if (overloadedBoolean && name === "download" && ["a", "area"].includes(tag)) return { name, value: value || true }
  if (name === "loading" && ["img", "iframe"].includes(tag) && ["eager", "lazy"].includes(value)) return { name, value }
  if (name === "decoding" && tag === "img" && ["async", "auto", "sync"].includes(value)) return { name, value }
  if (name === "type" && (tag === "input" || (tag === "button" && ["button", "submit", "reset"].includes(value)))) return { name, value }
  return undefined
}

export const CompiledWebpageAssetKindSchema = z.enum([
  "css",
  "script",
  "svg-path-data",
  "data-uri",
  "image-data-uri",
  "large-attribute",
  "large-text",
])

export const CompiledWebpageAssetUseSchema = z.strictObject({
  nodeId: z.string(),
  tag: z.string().optional(),
  attribute: z.string().optional(),
  role: z.string().optional(),
})

export const CompiledWebpageAssetSchema = z.strictObject({
  id: z.string(),
  kind: CompiledWebpageAssetKindSchema,
  path: z.string(),
  sha256: z.string().length(64),
  bytes: z.number().int().nonnegative(),
  chars: z.number().int().nonnegative(),
  mime: z.string().optional(),
  semanticRole: z.string(),
  preview: z.string(),
  usedBy: z.array(CompiledWebpageAssetUseSchema),
})

export const CompiledWebpageAttributeSchema = z.strictObject({
  name: z.string(),
  value: z.string().optional(),
  assetId: z.string().optional(),
  classTokens: z.array(z.string()).optional(),
})

export const CompiledWebpageBoundsSchema = z.strictObject({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
})

export const CompiledWebpageLayoutSchema = z.strictObject({
  selector: z.string().optional(),
  role: z.string().optional(),
  bounds: CompiledWebpageBoundsSchema.optional(),
  styles: z.record(z.string(), z.string()).optional(),
  text: z.string().optional(),
  imageSrc: z.string().optional(),
  imageAlt: z.string().optional(),
  href: z.string().optional(),
  matchConfidence: z.number().min(0).max(1).optional(),
})

export const CompiledWebpageNamespaceSchema = z.enum([
  "http://www.w3.org/1999/xhtml",
  "http://www.w3.org/2000/svg",
  "http://www.w3.org/1998/Math/MathML",
])

export const CompiledWebpageNodeSchema: z.ZodType<{
  id: string
  type: "document" | "element" | "text" | "comment" | "directive"
  sourcePath?: string
  tag?: string
  namespace?: z.infer<typeof CompiledWebpageNamespaceSchema>
  text?: string
  assetId?: string
  attrs?: z.infer<typeof CompiledWebpageAttributeSchema>[]
  layout?: z.infer<typeof CompiledWebpageLayoutSchema>
  children?: CompiledWebpageNode[]
}> = z.lazy(() =>
  z.strictObject({
    id: z.string(),
    type: z.enum(["document", "element", "text", "comment", "directive"]),
    sourcePath: z.string().optional(),
    tag: z.string().optional(),
    namespace: CompiledWebpageNamespaceSchema.optional(),
    text: z.string().optional(),
    assetId: z.string().optional(),
    attrs: z.array(CompiledWebpageAttributeSchema).optional(),
    layout: CompiledWebpageLayoutSchema.optional(),
    children: z.array(CompiledWebpageNodeSchema).optional(),
  }).superRefine((node, ctx) => {
    if (node.type === "element" && !node.namespace) {
      ctx.addIssue({ code: "custom", path: ["namespace"], message: "Compiled webpage element requires namespace" })
    }
    if (node.type !== "element" && node.namespace) {
      ctx.addIssue({ code: "custom", path: ["namespace"], message: "Only compiled webpage elements carry namespace" })
    }
  }),
)

export const CompiledWebpageStructureSchema = z.strictObject({
  version: z.literal(1),
  purpose: z.literal("compiled-webpage-structure"),
  source: z.strictObject({
    url: z.string().optional(),
    title: z.string().optional(),
    inputSha256: z.string().length(64),
  }),
  policy: z.strictObject({
    preserved: z.string(),
    sidecar: z.string(),
  }),
  stats: z.strictObject({
    nodes: z.number().int().nonnegative(),
    elements: z.number().int().nonnegative(),
    textNodes: z.number().int().nonnegative(),
    comments: z.number().int().nonnegative(),
    directives: z.number().int().nonnegative(),
    attributes: z.number().int().nonnegative(),
    sidecarAssets: z.number().int().nonnegative(),
    layoutElements: z.number().int().nonnegative().optional(),
    layoutMatchedElements: z.number().int().nonnegative().optional(),
  }),
  root: CompiledWebpageNodeSchema,
})

export const CompiledWebpageAssetGraphSchema = z.strictObject({
  version: z.literal(1),
  purpose: z.literal("compiled-webpage-asset-graph"),
  sourceIr: z.string(),
  assets: z.array(CompiledWebpageAssetSchema),
})

export type CompiledWebpageAssetKind = z.infer<typeof CompiledWebpageAssetKindSchema>
export type CompiledWebpageAssetUse = z.infer<typeof CompiledWebpageAssetUseSchema>
export type CompiledWebpageAsset = z.infer<typeof CompiledWebpageAssetSchema>
export type CompiledWebpageAttribute = z.infer<typeof CompiledWebpageAttributeSchema>
export type CompiledWebpageBounds = z.infer<typeof CompiledWebpageBoundsSchema>
export type CompiledWebpageLayout = z.infer<typeof CompiledWebpageLayoutSchema>
export type CompiledWebpageNamespace = z.infer<typeof CompiledWebpageNamespaceSchema>
export type CompiledWebpageNode = z.infer<typeof CompiledWebpageNodeSchema>
export type CompiledWebpageStructure = z.infer<typeof CompiledWebpageStructureSchema>
export type CompiledWebpageAssetGraph = z.infer<typeof CompiledWebpageAssetGraphSchema>

/** Logical pixels supported by extraction, static capture and replica generation. */
export const WebpageCaptureViewport = z.strictObject({
  width: z.number().int().min(240).max(10_000),
  height: z.number().int().min(180).max(10_000),
})

export const WEBPAGE_SOURCE_ONLY_TAGS = ["head", "meta", "link", "style", "script", "title", "noscript", "template"] as const

/** Accessibility exclusion never establishes visual invisibility. */
export function webpageRenderFacts(node: Pick<CompiledWebpageNode, "tag" | "attrs" | "layout">) {
  const attrs = node.attrs ?? []
  const sourceOnly = WEBPAGE_SOURCE_ONLY_TAGS.some(tag => tag === node.tag?.toLowerCase()) ||
    attrs.some(attr => attr.classTokens?.includes("sf-hidden") || (attr.name === "class" && attr.value?.split(/\s+/).includes("sf-hidden")))
  const styles = node.layout?.styles
  const visuallyHidden = attrs.some(attr => attr.name === "hidden" || attr.name === "data-oc-visually-hidden") ||
    styles?.display === "none" || styles?.visibility === "hidden" || styles?.visibility === "collapse" || styles?.opacity === "0"
  const accessibilityHidden = attrs.some(attr => attr.name === "aria-hidden" && attr.value?.toLowerCase() === "true")
  return { sourceOnly, visuallyHidden, accessibilityHidden, render: !sourceOnly && !visuallyHidden }
}

export function requireRenderableCapture(present: boolean): void {
  if (!present) throw new Error("empty_webpage_capture: body has no renderable children")
}
