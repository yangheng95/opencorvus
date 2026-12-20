import { tool, type CompiledWebpageStructure, type CompiledWebpageAssetGraph } from "@opencorvus-ai/plugin"
import { type WebCloneSegments } from "./schema"

const z = tool.schema

export const WebCloneSourceSkeletonManifestSchema = z.strictObject({
  version: z.literal(1),
  purpose: z.literal("web-clone-source-skeleton"),
  sourceEvidence: z.strictObject({
    referenceImage: z.literal("../reference.png"),
    pageIr: z.literal("../page.ir.json"),
    assets: z.literal("../assets/manifest.json"),
    segments: z.literal("../segments.json"),
  }),
  files: z.strictObject({
    html: z.literal("index.html"),
    css: z.literal("styles.css"),
    criticalCss: z.literal("critical.css"),
    fullSourceCss: z.literal("full-source.css"),
    usedSelectors: z.literal("used-selectors.json"),
    readme: z.literal("README.md"),
    sourceIr: z.strictObject({
      componentTree: z.literal("../source-ir/component-tree.json"),
      contentModel: z.literal("../source-ir/content-model.json"),
      layoutMap: z.literal("../source-ir/layout-map.json"),
      styleTokens: z.literal("../source-ir/style-tokens.json"),
      styleProfile: z.literal("../source-ir/style-profile.json"),
      interactionHints: z.literal("../source-ir/interaction-hints.json"),
      sourceQualityAudit: z.literal("../source-ir/source-quality-audit.json"),
    }),
  }),
  policy: z.strictObject({
    intendedConsumer: z.literal("projected implementation consumers declared by the active expert-squad package"),
    compileRequired: z.literal(false),
    generatedFrontendRequired: z.literal(false),
    sourceOfVisualTruth: z.literal("reference screenshot plus CSS-complete skeleton source"),
  }),
  stats: z.strictObject({
    htmlNodes: z.number().int().nonnegative(),
    renderedElements: z.number().int().nonnegative(),
    cssAssetCount: z.number().int().nonnegative(),
    cssAssetBytes: z.number().int().nonnegative(),
    computedStyleRuleCount: z.number().int().nonnegative(),
    sourceSegmentCount: z.number().int().nonnegative(),
    componentHintCount: z.number().int().nonnegative(),
    reachableCssRuleCount: z.number().int().nonnegative(),
    fullSourceCssBytes: z.number().int().nonnegative(),
    criticalCssBytes: z.number().int().nonnegative(),
  }),
  componentHints: z.array(
    z.strictObject({
      name: z.string(),
      kind: z.string(),
      sourceSegmentId: z.string(),
      rootNodeId: z.string(),
      textPreview: z.array(z.string()),
    }),
  ),
})

export const WebCloneSourceSkeletonAuditSchema = z.strictObject({
  version: z.literal(1),
  purpose: z.literal("web-clone-source-skeleton-audit"),
  passed: z.boolean(),
  hasHtml: z.boolean(),
  hasCss: z.boolean(),
  hasCriticalCss: z.boolean(),
  hasFullSourceCss: z.boolean(),
  hasUsedSelectors: z.boolean(),
  hasReadme: z.boolean(),
  hasSourceIr: z.boolean(),
  frameworkAgnostic: z.boolean(),
  referencesScreenshot: z.boolean(),
  cssAssetBytes: z.number().int().nonnegative(),
  criticalCssBytes: z.number().int().nonnegative(),
  computedStyleRuleCount: z.number().int().nonnegative(),
  replayFactoryDetected: z.boolean(),
  generatedProjectDetected: z.boolean(),
  placeholderTextDetected: z.boolean().default(false),
  hiddenSourceNodeDetected: z.boolean().default(false),
  findings: z.array(z.string()),
})

export type WebCloneSourceSkeletonManifest = ReturnType<typeof WebCloneSourceSkeletonManifestSchema.parse>
export type WebCloneSourceSkeletonAudit = ReturnType<typeof WebCloneSourceSkeletonAuditSchema.parse>

export interface WriteWebCloneSourceSkeletonInput {
  outputDir: string
  pageIr: CompiledWebpageStructure
  assetGraph: CompiledWebpageAssetGraph
  segments: WebCloneSegments
}

export interface WriteWebCloneSourceSkeletonOutput {
  skeletonDir: string
  files: string[]
  manifest: WebCloneSourceSkeletonManifest
  audit: WebCloneSourceSkeletonAudit
}

export const TRANSPARENT_TAGS = new Set(["html"])
export const SAFE_ATTRS = new Set([
  "id",
  "class",
  "role",
  "aria-label",
  "aria-expanded",
  "aria-controls",
  "aria-current",
  "href",
  "target",
  "rel",
  "src",
  "alt",
  "type",
  "name",
  "value",
  "placeholder",
  "title",
  "colspan",
  "rowspan",
  "scope",
  "viewBox",
  "viewbox",
  "d",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "width",
  "height",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "opacity",
  "transform",
  "points",
  "preserveAspectRatio",
  "preserveaspectratio",
])

export interface CssRuleEvidence {
  selector: string
  assetId: string
  assetPath: string
  reachable: boolean
  matchedBy: string[]
}

export interface CssSelectorReachability {
  version: 1
  purpose: "web-clone-css-selector-reachability"
  rules: CssRuleEvidence[]
  stats: {
    totalRules: number
    reachableRules: number
    unreachableRules: number
  }
}

export interface CssBundle {
  criticalCss: string
  fullSourceCss: string
  usedSelectors: CssSelectorReachability
}
