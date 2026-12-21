import {
  type TaskArtifactRef,
  type CompiledWebpageAsset,
  type CompiledWebpageStructure,
  type CompiledWebpageAssetGraph,
} from "@opencorvus-ai/plugin"

export interface GenerateWebCloneSourceProjectInput {
  webpageEvidenceDir: string
  sourceContextManifest: TaskArtifactRef
  referenceArtifact: TaskArtifactRef
  outputDir: string
  framework?: "react"
  packageName?: string
}

export interface GenerateWebCloneSourceProjectOutput {
  framework: "react"
  webpageEvidenceDir: string
  outputDir: string
  visualIterationMatrix: string
  files: string[]
  stats: {
    textSignalCount: number
    componentCount: number
    tableCount: number
    listCount: number
    cardCount: number
    repeatedGroupCount: number
    assetRefCount: number
    copiedCssFiles: number
  }
}

export interface SourceProjectVisualIterationViewport {
  name: string
  width: number
  height: number
  evidenceRole: "primary_reference" | "responsive_review"
  evidenceSource: "capture_viewport"
  comparison: string
}

export interface SourceProjectLayoutWidthContract {
  mode: "full_width" | "centered_container" | "unknown"
  viewportWidth: number
  referenceImageWidth?: number
  fullWidthElementCount: number
  centeredElementCount: number
  evidence: string[]
  rule: string
}

export interface SourceProjectVisualIteration {
  evidenceMethod: "task_scoped_preview_screenshots"
  viewportMatrix: SourceProjectVisualIterationViewport[]
  layoutWidthContract: SourceProjectLayoutWidthContract
  rule: string
}

export interface SourceTable {
  title?: string
  headers: string[]
  rows: string[][]
}

export interface SourceList {
  title?: string
  items: string[]
}

export interface SourceCard {
  title?: string
  fields: Array<{ label?: string; value: string }>
  text: string[]
}

export interface SourceRepeatedGroup {
  title?: string
  sampleTexts: string[]
}

export interface SourceComponentPattern {
  nodeId: string
  kind?: string
  signals?: Record<string, unknown>
}

export interface SourceComponent {
  name: string
  kind?: string
  tag?: string
  classNames: string[]
  textPreview: string[]
}

export interface SourceAssetRef {
  id: string
  kind: string
  path: string
  mime?: string
  semanticRole?: string
  preview?: string
  bytes?: number
}

export interface SourceProjectData {
  textSignals: string[]
  components: SourceComponent[]
  tables: SourceTable[]
  lists: SourceList[]
  cards: SourceCard[]
  repeatedGroups: SourceRepeatedGroup[]
  sourceComponentPatterns: SourceComponentPattern[]
  assets: SourceAssetRef[]
}

export interface DomNode {
  type?: string
  name?: string
  data?: string
  sourceNodeId?: string
  namespace?: SourceNodeNamespace
  attribs?: Record<string, string>
  children?: DomNode[]
}

export type SourceNodeNamespace = "html" | "svg" | "mathml"

export const SOURCE_NAMESPACE_URIS: Record<SourceNodeNamespace, string> = {
  html: "http://www.w3.org/1999/xhtml",
  svg: "http://www.w3.org/2000/svg",
  mathml: "http://www.w3.org/1998/Math/MathML",
}

export interface ResolvedCompiledWebpageAsset {
  manifest: CompiledWebpageAsset
  text: string
}

export interface CompiledWebpageEvidence {
  pageIr: CompiledWebpageStructure
  assetGraph: CompiledWebpageAssetGraph
  assetsById: Map<string, ResolvedCompiledWebpageAsset>
}

export interface DocumentContext {
  htmlAttrs: Record<string, string>
  bodyAttrs: Record<string, string>
  title?: string
  headMarkup: string[]
}

export interface SourceDomRenderProject {
  sourceDomPage: string
  regionFiles: Map<string, string>
  regionMetrics: SourceDomRegionMetric[]
}

export const REGION_COMPLEXITIES = ["low", "medium", "high"] as const

export interface SourceDomRegionMetric {
  componentName: string
  filePath: string
  sourceNodeId?: string
  sourceSegmentId?: string
  sourceBounds?: SourceBounds
  sourceComponentPattern?: SourceComponentPattern
  tag: string
  heading?: string
  textPreview: string
  elementCount: number
  bytes: number
  complexity: (typeof REGION_COMPLEXITIES)[number]
}

export interface SourceBounds {
  x: number
  y: number
  w: number
  h: number
}

export interface SourceDomRenderContext {
  nodeBoundsById: Map<string, SourceBounds>
  sourceComponentPatternsByNodeId: Map<string, SourceComponentPattern>
  regionFiles: Map<string, string>
  regionMetrics: SourceDomRegionMetric[]
  regionNameCounts: Map<string, number>
  currentImports: Map<string, string>
  currentImportPrefix: string
  regionDepth: number
  maxRegionDepth: number
  maxRegionCount: number
}

export interface SourceRegionRenderRef {
  componentName: string
  importPath: string
}

export interface SourceInputProvenance {
  rootDir: string
  consumedPaths: Set<string>
}
