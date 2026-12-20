import path from "node:path"
import fs from "node:fs/promises"
import {
  type GenerateWebCloneSourceProjectInput,
  type GenerateWebCloneSourceProjectOutput,
  type SourceInputProvenance,
} from "./project-model"
import { assertDirectoryTreeHasNoLinks } from "./project-path"
import {
  assertWebpageEvidenceInputs,
  readText,
  readJsonOptional,
  writeFile,
  consumedSourceInputs,
  writeJson,
} from "./project-files"
import { readCompiledWebpageEvidence, resolveCompiledPageIr, extractNodeBounds } from "./compiled-assets"
import { sanitizeCssSidecar, normalizePackageName } from "./project-values"
import { buildSourceProjectData } from "./project-data"
import { buildInertSourceProjection, extractDocumentContext } from "./document-context"
import { renderSourceDomProject, renderSourceDomRuntimeTs } from "./jsx-renderer"
import { buildSourceProjectVisualIteration } from "./visual-iteration"
import {
  renderPackageJson,
  renderTsconfigJson,
  renderIndexHtml,
  renderReadme,
  renderViteConfigTs,
  renderViteEnvDts,
  renderMainTsx,
  renderAppTsx,
  renderSourceClonePageTsx,
  renderSourceDomRegionsTs,
  renderStylesCss,
  renderSourceProjectVisualIterationMatrix,
} from "./project-scaffold"

export async function generateWebCloneSourceProject(
  input: GenerateWebCloneSourceProjectInput,
): Promise<GenerateWebCloneSourceProjectOutput> {
  const framework = input.framework ?? "react"
  if (framework !== "react") throw new Error(`Unsupported web clone source framework: ${framework}`)

  const webpageEvidenceDir = path.resolve(input.webpageEvidenceDir)
  const outputDir = path.resolve(input.outputDir)
  await assertDirectoryTreeHasNoLinks(webpageEvidenceDir, "webpageEvidenceDir")
  await assertWebpageEvidenceInputs(webpageEvidenceDir)
  await fs.mkdir(outputDir)
  const provenance: SourceInputProvenance = { rootDir: webpageEvidenceDir, consumedPaths: new Set() }

  const [sourceSkeleton, rawCriticalCss, rawFullSourceCss, contentModel, componentTree, compiledEvidence] =
    await Promise.all([
      readText(path.join(webpageEvidenceDir, "source-skeleton", "index.html"), provenance),
      readText(path.join(webpageEvidenceDir, "source-skeleton", "critical.css"), provenance),
      readText(path.join(webpageEvidenceDir, "source-skeleton", "full-source.css"), provenance),
      readJsonOptional(path.join(webpageEvidenceDir, "source-ir", "content-model.json"), provenance),
      readJsonOptional(path.join(webpageEvidenceDir, "source-ir", "component-tree.json"), provenance),
      readCompiledWebpageEvidence(webpageEvidenceDir, provenance),
    ])
  const criticalCss = sanitizeCssSidecar(rawCriticalCss)
  const fullSourceCss = sanitizeCssSidecar(rawFullSourceCss)
  const projectData = buildSourceProjectData({
    sourceSkeleton,
    contentModel,
    componentTree,
    assetManifest: compiledEvidence.assetGraph,
  })
  const inertSourceProjection = buildInertSourceProjection(compiledEvidence)
  const resolvedPageIr = resolveCompiledPageIr(compiledEvidence)
  const nodeBoundsById = extractNodeBounds(compiledEvidence.pageIr)
  const documentContext = extractDocumentContext(resolvedPageIr, compiledEvidence.pageIr.source.title)
  const sourceDomProject = renderSourceDomProject(resolvedPageIr, nodeBoundsById, projectData.sourceComponentPatterns)
  const visualIteration = await buildSourceProjectVisualIteration(webpageEvidenceDir, provenance)

  const packageName = normalizePackageName(input.packageName ?? `web-clone-${path.basename(outputDir)}`)
  const files = new Map<string, string>()
  files.set("package.json", renderPackageJson(packageName))
  files.set("tsconfig.json", renderTsconfigJson())
  files.set("index.html", renderIndexHtml(documentContext))
  files.set("README.md", renderReadme(visualIteration))
  files.set("vite.config.ts", renderViteConfigTs())
  files.set("src/vite-env.d.ts", renderViteEnvDts())
  files.set("src/main.tsx", renderMainTsx())
  files.set("src/App.tsx", renderAppTsx())
  files.set("src/components/SourceClonePage.tsx", renderSourceClonePageTsx())
  files.set("src/components/SourceDomPage.tsx", sourceDomProject.sourceDomPage)
  for (const [relativePath, content] of sourceDomProject.regionFiles) files.set(relativePath, content)
  files.set("src/components/sourceDomRuntime.ts", renderSourceDomRuntimeTs())
  files.set("src/data/sourceDomRegions.ts", renderSourceDomRegionsTs(sourceDomProject.regionMetrics))
  files.set(
    "src/styles.css",
    renderStylesCss({ hasCriticalCss: criticalCss.length > 0, hasFullCss: fullSourceCss.length > 0 }),
  )
  if (criticalCss.length > 0) files.set("src/styles/source-critical.css", criticalCss)
  if (fullSourceCss.length > 0) files.set("src/styles/source-full.css", fullSourceCss)

  for (const [relativePath, content] of files) {
    await writeFile(path.join(outputDir, relativePath), content)
  }
  const generatedFrom = consumedSourceInputs(provenance)
  await writeJson(path.join(outputDir, "src/data/sourceProjectManifest.json"), {
    version: 1,
    purpose: "web-clone-source-project",
    sourceContext: {
      manifest: input.sourceContextManifest,
      referenceImage: input.referenceArtifact,
    },
    generatedFrom,
    sourceDomRegions: {
      count: sourceDomProject.regionMetrics.length,
      largestBytes: Math.max(0, ...sourceDomProject.regionMetrics.map((region) => region.bytes)),
      highComplexityCount: sourceDomProject.regionMetrics.filter((region) => region.complexity === "high").length,
      metricsModule: "src/data/sourceDomRegions.ts",
    },
    visualIteration,
    inertSourceProjection,
    rules: [
      "Use the generated source DOM components and sourceProjectManifest.json as the editable implementation surface.",
      "Do not render source-context reference images, screenshot files, base64 payloads, or hidden semantic coverage layers as the clone.",
      "Use only sourceContext.referenceImage as the exact task-scoped desktop visual comparison identity.",
    ],
  })

  const writtenFiles = [...files.keys(), "src/data/sourceProjectManifest.json"].sort()

  return {
    framework,
    webpageEvidenceDir,
    outputDir,
    visualIterationMatrix: renderSourceProjectVisualIterationMatrix(visualIteration.viewportMatrix),
    files: writtenFiles.map((file) => path.join(outputDir, file)),
    stats: {
      textSignalCount: projectData.textSignals.length,
      componentCount: projectData.components.length,
      tableCount: projectData.tables.length,
      listCount: projectData.lists.length,
      cardCount: projectData.cards.length,
      repeatedGroupCount: projectData.repeatedGroups.length,
      assetRefCount: projectData.assets.length,
      copiedCssFiles: [criticalCss, fullSourceCss].filter(Boolean).length,
    },
  }
}
