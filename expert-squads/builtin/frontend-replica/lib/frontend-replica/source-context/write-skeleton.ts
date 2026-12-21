import path from "node:path"
import fs from "node:fs/promises"
import {
  type WriteWebCloneSourceSkeletonInput,
  type WriteWebCloneSourceSkeletonOutput,
  WebCloneSourceSkeletonManifestSchema,
} from "./skeleton-model"
import {
  buildSegmentLookup,
  findFirstElement,
  renderChildren,
  componentName,
  inferSkeletonKind,
  countRenderedElements,
  renderHtmlDocument,
  renderSkeletonReadme,
} from "./skeleton-html"
import { countComputedStyleRules, renderSkeletonCssBundle, renderStylesheetIndex } from "./skeleton-css"
import { buildSourceIr } from "./source-ir"
import { writeText } from "./skeleton-files"
import { auditWebCloneSourceSkeleton } from "./skeleton-audit"

export async function writeWebCloneSourceSkeleton(
  input: WriteWebCloneSourceSkeletonInput,
): Promise<WriteWebCloneSourceSkeletonOutput> {
  const skeletonDir = path.join(input.outputDir, "source-skeleton")
  const files: string[] = []
  const segmentByNode = buildSegmentLookup(input.segments.segments)
  const body = findFirstElement(input.pageIr.root, "body")
  if (!body) throw new Error("empty_webpage_capture: body element is missing")
  const renderRoot = body
  const htmlBody = renderChildren(renderRoot.children ?? [], input.assetGraph, segmentByNode, 2)
  const componentHints = input.segments.segments.map((segment) => ({
    name: componentName(segment),
    kind: inferSkeletonKind(segment),
    sourceSegmentId: segment.id,
    rootNodeId: segment.rootNodeId,
    textPreview: segment.textPreview.slice(0, 8),
  }))
  const cssBundle = await renderSkeletonCssBundle(input.outputDir, input.assetGraph, input.pageIr.root)
  const sourceIr = buildSourceIr(input.pageIr, input.assetGraph, input.segments, cssBundle.usedSelectors)
  const computedStyleRuleCount = countComputedStyleRules(cssBundle.criticalCss)
  const cssAssets = input.assetGraph.assets.filter((asset) => asset.kind === "css")
  const manifest = WebCloneSourceSkeletonManifestSchema.parse({
    version: 1,
    purpose: "web-clone-source-skeleton",
    sourceEvidence: {
      referenceImage: "../reference.png",
      pageIr: "../page.ir.json",
      assets: "../assets/manifest.json",
      segments: "../segments.json",
    },
    files: {
      html: "index.html",
      css: "styles.css",
      criticalCss: "critical.css",
      fullSourceCss: "full-source.css",
      usedSelectors: "used-selectors.json",
      readme: "README.md",
      sourceIr: {
        componentTree: "../source-ir/component-tree.json",
        contentModel: "../source-ir/content-model.json",
        layoutMap: "../source-ir/layout-map.json",
        styleTokens: "../source-ir/style-tokens.json",
        styleProfile: "../source-ir/style-profile.json",
        interactionHints: "../source-ir/interaction-hints.json",
        sourceQualityAudit: "../source-ir/source-quality-audit.json",
      },
    },
    policy: {
      intendedConsumer: "projected implementation consumers declared by the active expert-squad package",
      compileRequired: false,
      generatedFrontendRequired: false,
      sourceOfVisualTruth: "reference screenshot plus CSS-complete skeleton source",
    },
    stats: {
      htmlNodes: input.pageIr.stats.nodes,
      renderedElements: countRenderedElements(renderRoot),
      cssAssetCount: cssAssets.length,
      cssAssetBytes: cssAssets.reduce((sum, asset) => sum + asset.bytes, 0),
      computedStyleRuleCount,
      sourceSegmentCount: input.segments.segments.length,
      componentHintCount: componentHints.length,
      reachableCssRuleCount: cssBundle.usedSelectors.rules.filter((rule) => rule.reachable).length,
      fullSourceCssBytes: Buffer.byteLength(cssBundle.fullSourceCss, "utf8"),
      criticalCssBytes: Buffer.byteLength(cssBundle.criticalCss, "utf8"),
    },
    componentHints,
  })

  await fs.mkdir(skeletonDir, { recursive: true })
  await fs.mkdir(path.join(input.outputDir, "source-ir"), { recursive: true })
  await writeText(skeletonDir, files, "index.html", renderHtmlDocument(input.pageIr, htmlBody, componentHints))
  await writeText(skeletonDir, files, "styles.css", renderStylesheetIndex())
  await writeText(skeletonDir, files, "critical.css", cssBundle.criticalCss)
  await writeText(skeletonDir, files, "full-source.css", cssBundle.fullSourceCss)
  await writeText(skeletonDir, files, "used-selectors.json", JSON.stringify(cssBundle.usedSelectors, null, 2))
  await writeText(skeletonDir, files, "README.md", renderSkeletonReadme(input.pageIr, manifest))
  await writeText(skeletonDir, files, "skeleton-manifest.json", JSON.stringify(manifest, null, 2))
  await writeText(
    input.outputDir,
    files,
    "source-ir/component-tree.json",
    JSON.stringify(sourceIr.componentTree, null, 2),
  )
  await writeText(
    input.outputDir,
    files,
    "source-ir/content-model.json",
    JSON.stringify(sourceIr.contentModel, null, 2),
  )
  await writeText(input.outputDir, files, "source-ir/layout-map.json", JSON.stringify(sourceIr.layoutMap, null, 2))
  await writeText(input.outputDir, files, "source-ir/style-tokens.json", JSON.stringify(sourceIr.styleTokens, null, 2))
  await writeText(
    input.outputDir,
    files,
    "source-ir/style-profile.json",
    JSON.stringify(sourceIr.styleProfile, null, 2),
  )
  await writeText(
    input.outputDir,
    files,
    "source-ir/interaction-hints.json",
    JSON.stringify(sourceIr.interactionHints, null, 2),
  )
  await writeText(
    input.outputDir,
    files,
    "source-ir/source-quality-audit.json",
    JSON.stringify(sourceIr.sourceQualityAudit, null, 2),
  )

  const audit = await auditWebCloneSourceSkeleton(skeletonDir)
  await writeText(skeletonDir, files, "source-skeleton-audit.json", JSON.stringify(audit, null, 2))

  return { skeletonDir, files, manifest, audit }
}
