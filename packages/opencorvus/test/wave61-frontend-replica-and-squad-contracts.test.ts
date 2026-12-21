import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { crc32, deflateSync } from "node:zlib"
import ts from "typescript"
import {
  ArtifactResourceBindingError,
  EngineArtifactEnvelopeSchema,
  EngineArtifactLocatorSchema,
  TaskArtifactSnapshotLocatorSchema,
  compiledWebpageReactAttribute,
  decodePngEvidence,
  readExactArtifact,
  type EngineArtifactLocator,
  type ToolContext,
} from "@opencorvus-ai/plugin"
import { compileArchivedWebpageHtml, writeCompiledWebpageEvidence } from "../src/browser/webpage/compiled-html"
import { ExpertSquadRegistry } from "../src/expert-squad/registry"
import { executePackageToolInCapsule } from "../src/expert-squad/package-tool-capsule"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { ProjectRuntimePaths } from "../src/project/runtime-paths"
import { Session } from "../src/session"
import { publishTaskArtifactProjectFiles } from "../src/task-artifact/execution"
import { withTaskScopedPluginToolHost } from "../src/tool/plugin-tool-host"
import type { TaskToolExecutionScope } from "../src/tool/task-tool-execution-scope"
import { prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import {
  renderSourceDomProject,
  renderSourceDomRuntimeTs,
} from "@squads/frontend-replica/lib/frontend-replica/jsx-renderer"
import {
  renderSourceDomRegionsTs,
  renderTsconfigJson,
} from "@squads/frontend-replica/lib/frontend-replica/project-scaffold"
import { resolveProjectPath } from "@squads/frontend-replica/lib/frontend-replica/project-path"
import { parseDataUrl } from "@squads/frontend-replica/lib/frontend-replica/project-values"
import { buildWebCloneHandoff } from "@squads/frontend-replica/lib/frontend-replica/source-context/handoff"
import { buildSourceIr } from "@squads/frontend-replica/lib/frontend-replica/source-context/source-ir"
import { flattenElements } from "@squads/frontend-replica/lib/frontend-replica/source-context/source-tree"
import { renderSkeletonCssBundle } from "@squads/frontend-replica/lib/frontend-replica/source-context/skeleton-css"
import {
  readCompiledWebpageEvidence,
  resolveCompiledPageIr,
} from "@squads/frontend-replica/lib/frontend-replica/compiled-assets"

import analysisPublisher from "@squads/data-analysis/tools/publish-data-analysis-artifact"
import { samples as analysis } from "./expert-squad/data-analysis-samples"
import hrPublisher from "@squads/hr-operations/tools/publish-hr-operations-artifact"
import { samples as hr } from "./expert-squad/hr-operations-samples"
import salesPublisher from "@squads/sales-strategy/tools/publish-sales-strategy-artifact"
import { samples as sales } from "./expert-squad/sales-strategy-samples"
import legalPublisher from "@squads/commercial-legal/tools/publish-commercial-legal-artifact"
import { values as legal } from "./expert-squad/commercial-legal-samples"
import taxPublisher from "@squads/tax-compliance/tools/publish-tax-compliance-artifact"
import { values as tax } from "./expert-squad/tax-compliance-samples"
import distributionPublisher from "@squads/omnichannel-distribution/tools/publish-omnichannel-artifact"
import { samples as distribution } from "./expert-squad/omnichannel-distribution-samples"
import viralPublisher from "@squads/viral-content/tools/publish-viral-content-artifact"
import { samples as viral } from "./expert-squad/viral-content-samples"
import marketingPublisher from "@squads/marketing-growth/tools/publish-marketing-growth-artifact"
import { MarketingGrowthArtifactTypes as marketingTypes } from "@squads/marketing-growth/lib/marketing-growth/artifacts"
import seoPublisher from "@squads/seo-geo/tools/publish-seo-geo-artifact"
import { SeoGeoArtifactTypes as seoTypes } from "@squads/seo-geo/lib/seo-geo/artifacts"

afterAll(resetMemoryDatabase)

type Invocation = {
  scope: TaskToolExecutionScope
  context: ToolContext
  execute(input: unknown): Promise<string>
}
type Invoke = <T>(agent: string, ref: string, fn: (invocation: Invocation) => Promise<T>) => Promise<T>

async function withPackageTask(id: string, run: (invoke: Invoke, directory: string, taskID: string) => Promise<void>) {
  await using project = await memoryDirectory()
  const directory = project.path
  await Instance.provide({
    directory,
    fn: async () => {
      const loaded = await ExpertSquadRegistry.loadSourcePackage(
        path.resolve(import.meta.dir, "../../../expert-squads/builtin", id),
      )
      const title = id + " package publication"
      const session = Session.prepareRootNext({ kind: "root", directory, title })
      const taskID = Identifier.ascending("task")
      const now = Date.now()
      const projectID = Instance.project.id
      const packageRevision = {
        scope: "project" as const,
        projectID,
        namespace: "builtin",
        id,
        version: loaded.manifest.version,
        packageDigest: loaded.packageDigest,
      }
      persistEstablishedTask({
        taskID,
        rootSession: session,
        now,
        title,
        request: title,
        productPillar: loaded.manifest.product_pillars[0]!,
        source: "test",
        priority: "normal",
        metadata: { actor: "user" },
        projectID,
        packageRevision,
        executionCapsuleBinding: await prepareDirectoryTaskBinding({
          mode: "native",
          taskID,
          projectID,
          rootDirectory: directory,
          packageRevisionSHA256: loaded.packageDigest,
          timeCreated: now,
        }),
      })
      const sessionID = session.id
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID,
        role: "user",
        author: "user",
        time: { created: now },
        agent: "user",
        model: { providerID: "test", modelID: "test" },
      })
      const invoke: Invoke = async (agent, ref, fn) => {
        const prepared = loaded.packageToolBundles.get(ref)
        if (!prepared) throw new Error("Missing package tool " + ref)
        const created = Date.now()
        const messageID = Identifier.ascending("message")
        await Session.updateMessage({
          id: messageID,
          sessionID,
          role: "assistant",
          author: agent,
          time: { created },
          parentID: user.id,
          modelID: "test",
          providerID: "test",
          agent,
          path: { cwd: directory, root: directory },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        await Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID, type: "step-start" })
        const callID = Identifier.ascending("tool")
        const part = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID,
          messageID,
          type: "tool",
          callID,
          tool: ref,
          state: { status: "running", input: {}, time: { start: created } },
        })
        const scope: TaskToolExecutionScope = {
          packageToolRef: ref,
          kind: "task",
          projectID,
          projectDirectory: directory,
          taskID,
          taskRuntimeDirectory: ProjectRuntimePaths.taskRoot(directory, taskID),
          sessionID,
          messageID,
          toolCallID: callID,
          toolPartID: part.id,
          executionSurface: { toolIDs: [ref], permission: [] },
          owner: {
            kind: "projected-worker",
            expertSquadID: id,
            packageRevision,
            agentID: agent,
            projectionHash: "a".repeat(64),
            workerTurnDescriptorID: Identifier.ascending("artifact"),
            workerTurnDescriptorHash: "b".repeat(64),
          },
        }
        return withTaskScopedPluginToolHost(scope, async (host) => {
          const abort = new AbortController().signal
          const context = { sessionID, messageID, agent, directory, worktree: directory, configuration: {} }
          return fn({
            scope,
            context: { ...context, host, abort, metadata() {} },
            async execute(args) {
              return (
                await executePackageToolInCapsule({ prepared, taskID, cwd: directory, host, context, args, abort })
              ).output
            },
          })
        })
      }
      await run(invoke, directory, taskID)
    },
  })
}

function pngChunk(name: string, data: Buffer) {
  const chunk = Buffer.alloc(data.length + 12)
  chunk.writeUInt32BE(data.length)
  chunk.write(name, 4, "ascii")
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return chunk
}

// A 3 x 3 grayscale raster exercises five nonempty Adam7 passes. Indexed rows use one bit per pixel.
function png(interlaced = false, indexed = false, filter = 0) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(3, 0)
  header.writeUInt32BE(3, 4)
  header[8] = indexed ? 1 : 8
  header[9] = indexed ? 3 : 0
  header[12] = Number(interlaced)
  const rows = interlaced ? [1, 1, 2, 1, 1, 3] : [3, 3, 3]
  const raster = Buffer.concat(
    rows.map((n) => Buffer.from([filter, ...Array(indexed ? 1 : n).fill(indexed ? 0xa0 : 120)])),
  )
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", header),
    ...(indexed ? [pngChunk("PLTE", Buffer.from([0, 0, 0, 255, 255, 255]))] : []),
    pngChunk("IDAT", deflateSync(raster)),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}

test("Portable Network Graphics evidence verifies scanlines, Adam7 and palette indices", () => {
  for (const interlaced of [false, true])
    for (const indexed of [false, true]) {
      expect(decodePngEvidence(png(interlaced, indexed))).toEqual({
        width: 3,
        height: 3,
        pixels: 9,
        indexed,
        interlaced,
      })
    }
  expect(() => decodePngEvidence(png(false, false, 5))).toThrow("invalid scanline filter")
})

const image = "data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E"
const attributes =
  '<input checked tabindex="-1" data-source="test" custom-mode="opaque"><table><tbody><tr><td rowspan="2">A</td></tr></tbody></table><img loading="lazy" decoding="async" alt="sample">'
test("project containment, parameterized image bytes and native React property values", () => {
  expect(resolveProjectPath(process.cwd(), "..draft/out", "output")).toBe(path.resolve("..draft/out"))
  expect(() => resolveProjectPath(process.cwd(), "../escape", "output")).toThrow(
    "output must resolve to a child of the active project directory",
  )
  expect(parseDataUrl(image)).toEqual({ mime: "image/svg+xml", bytes: Buffer.from("<svg/>") })
  expect(parseDataUrl("data:image/png;base64,AP8=")?.bytes).toEqual(Buffer.from([0, 255]))
  expect(compiledWebpageReactAttribute("html", "input", "checked", "")).toEqual({ name: "checked", value: true })
  expect(compiledWebpageReactAttribute("html", "input", "tabindex", "-1")).toEqual({ name: "tabIndex", value: -1 })
  expect(compiledWebpageReactAttribute("html", "td", "rowspan", "2")).toEqual({ name: "rowSpan", value: 2 })
  expect(compiledWebpageReactAttribute("html", "img", "loading", "lazy")).toEqual({ name: "loading", value: "lazy" })
})

test("archive compilation decodes embedded CSV data and preserves the owning attribute spelling", () => {
  const { assetGraph, assetContents } = compileArchivedWebpageHtml({
    html: '<a download="明细.csv" HREF="data:text/csv,region,company%0A&#x5317;,A&amp;B">CSV</a>',
  })
  expect(assetGraph.assets).toMatchObject([
    { kind: "data-uri", mime: "text/csv", usedBy: [{ attribute: "HREF", role: "attribute-data-uri" }] },
  ])
  expect(assetContents[assetGraph.assets[0]!.id]).toBe("data:text/csv,region,company%0A北,A&B")
})

function capture() {
  const html =
    '<style>main { color: red }</style><script>throw Error("inert")</script><main title="' +
    "x".repeat(600) +
    '"><img src="' +
    image +
    '"><span data-info="data:text/plain,abc">Details</span><svg><path d="M0 0L1 1"/></svg>' +
    attributes +
    "<p>" +
    "Article ".repeat(90) +
    "</p></main>"
  const compiled = compileArchivedWebpageHtml({ html, title: "Article" })
  const main = flattenElements(compiled.pageIr.root).find((node) => node.tag === "main")!
  main.layout = { bounds: { x: 0, y: 0, w: 1280, h: 650 }, styles: { display: "block", color: "red" } }
  return { html, compiled }
}

test("source quality reports the missing resource and its invalid relationship", async () => {
  await using project = await memoryDirectory()
  const { compiled } = capture()
  await writeCompiledWebpageEvidence(project.path, compiled, fs)
  const { pageIr, assetGraph } = compiled
  const { segments } = buildWebCloneHandoff(pageIr, assetGraph)
  const { usedSelectors } = await renderSkeletonCssBundle(project.path, assetGraph, pageIr.root)
  const missing = assetGraph.assets.find((asset) => asset.kind === "image-data-uri")!
  const broken = { ...assetGraph, assets: assetGraph.assets.filter((asset) => asset !== missing) }
  expect(buildSourceIr(pageIr, broken, segments, usedSelectors).sourceQualityAudit).toMatchObject({
    passed: false,
    findings: expect.arrayContaining([
      { code: "missing_asset", subject: missing.id },
      { code: "invalid_segment_asset", subject: missing.id },
    ]),
  })
})

test("all seven compiler sidecars survive immutable Task Artifact publication, materialization and project generation", async () => {
  await withPackageTask("frontend-replica", async (invoke, directory, taskID) => {
    const { html, compiled } = capture()
    const evidence = ProjectRuntimePaths.webpageEvidencePaths(directory, taskID)
    const root = evidence.absolute
    await writeCompiledWebpageEvidence(root, compiled, fs)
    await fs.mkdir(path.join(root, "source-ir"))
    await fs.mkdir(path.join(root, "interaction-states"))
    await fs.writeFile(path.join(root, "capture.html"), html)
    await fs.writeFile(
      path.join(root, "extracted-page.json"),
      JSON.stringify({ viewport: { width: 1280, height: 720 } }),
    )
    const states = ["initial", "scroll-25", "scroll-50", "scroll-75"]
    await fs.writeFile(path.join(root, "source-ir/interaction-state-snapshots.json"), JSON.stringify({ states }))
    await fs.writeFile(path.join(root, "reference.png"), png(true))
    for (const state of states) await fs.writeFile(path.join(root, "interaction-states", state + ".png"), png())
    const researcher = "frontend-replica-source-researcher"
    const locator = await invoke(
      researcher,
      "frontend-replica/" + researcher + "/prepare-source-context",
      async ({ execute }) =>
        TaskArtifactSnapshotLocatorSchema.parse(
          JSON.parse(await execute({ webpage_evidence_path: evidence.relative })),
        ),
    )
    const modeler = "frontend-replica-interface-modeler"
    await invoke(modeler, "frontend-replica/" + modeler + "/generate-source-project", async ({ execute, context }) => {
      const tree = { snapshot: locator.snapshot, tree: "source-context" }
      const resources = await context.host.taskArtifacts.resources(tree)
      const media = {
        css: "text/css",
        script: "text/javascript",
        "svg-path-data": "text/plain",
        "image-data-uri": "text/plain",
        "data-uri": "text/plain",
        "large-attribute": "text/plain",
        "large-text": "text/plain",
      }
      const { assets } = compiled.assetGraph
      expect(Object.keys(media).sort()).toEqual(assets.map((asset) => asset.kind).sort())
      for (const asset of assets) {
        const ref = resources.find((item) => item.path === asset.path)!
        expect(ref).toMatchObject({ ...tree, media_type: media[asset.kind], path: asset.path })
        const read = await readExactArtifact(context.host.engineArtifacts, { source: "task_artifact_resource", ref })
        expect(Buffer.from(read.bytes).toString()).toBe(compiled.assetContents[asset.id]!)
      }
      const materialized = await context.host.taskArtifacts.materialize(tree)
      const read = await readCompiledWebpageEvidence(materialized.directory)
      expect(read.assetGraph).toEqual(compiled.assetGraph)
      const resolved = flattenElements(resolveCompiledPageIr(read).root)
      expect(resolved.find((node) => node.tag === "img")!.attrs).toContainEqual({
        name: "src",
        value: image,
        assetId: undefined,
      })
      const json = (name: string) => Bun.file(path.join(materialized.directory, name)).json()
      expect(await json("source-ir/source-quality-audit.json")).toMatchObject({
        passed: true,
        findings: [],
        metrics: { layoutElements: 1, reachableCssRules: 1 },
      })
      expect(await json("source-skeleton/source-skeleton-audit.json")).toMatchObject({
        passed: true,
        computedStyleRuleCount: 1,
      })
      const receipt = JSON.parse(
        await execute({
          source_context_locator: locator,
          output_project_path: "..draft/out",
          package_name: "article",
          replace_existing: false,
        }),
      )
      expect(receipt).toMatchObject({
        kind: "frontend-replica-source-project",
        source: { locator },
        output: { path: "..draft/out" },
      })
      await installTypes(directory)
      expect(compileSources(path.join(directory, receipt.output.path))).toBeGreaterThan(5)
      const manifest = await Bun.file(path.join(directory, receipt.output.manifest_path)).json()
      expect(manifest).toMatchObject({
        generatedFrom: expect.arrayContaining(assets.map((asset) => asset.path)),
        sourceContext: {
          manifest: { ...tree, path: "web-clone-source-manifest.json" },
          referenceImage: { ...tree, path: "reference.png" },
        },
        visualIteration: { layoutWidthContract: { fullWidthElementCount: 1, mode: "unknown" } },
        inertSourceProjection: { scripts: [{ assetId: assets.find((asset) => asset.kind === "script")!.id }] },
      })
    })
  })
}, 120_000)

// Provide deterministic offline React 19 JSX & DOM type declarations so isolated CI runs
// verify strict React property typing (numeric tabIndex/rowSpan, literal loading/decoding,
// boolean checked, Element | null refs, custom elements) without external package-cache access.
async function installTypes(directory: string) {
  const reactDir = path.join(directory, "node_modules", "react")
  const reactDomDir = path.join(directory, "node_modules", "react-dom")
  const viteDir = path.join(directory, "node_modules", "vite")
  await fs.mkdir(reactDir, { recursive: true })
  await fs.mkdir(reactDomDir, { recursive: true })
  await fs.mkdir(viteDir, { recursive: true })
  await fs.writeFile(
    path.join(reactDir, "package.json"),
    JSON.stringify({
      name: "react",
      version: "19.0.0",
      types: "index.d.ts",
      exports: { ".": { types: "./index.d.ts" }, "./jsx-runtime": { types: "./jsx-runtime.d.ts" } },
    }),
  )
  await fs.writeFile(
    path.join(reactDir, "index.d.ts"),
    [
      "export type ReactNode = string | number | boolean | null | undefined | ReactElement | Iterable<ReactNode>",
      "export interface ReactElement<P = unknown> { type: unknown; props: P; key: string | null }",
      "export function StrictMode(props: { children?: ReactNode }): ReactElement",
      "export function createElement(type: unknown, props?: Record<string, unknown> | null, ...children: ReactNode[]): ReactElement",
      "export interface BaseProps {",
      "  children?: ReactNode",
      "  key?: string | number | null",
      "  id?: string",
      "  className?: string",
      "  title?: string",
      "  role?: string",
      "  tabIndex?: number",
      "  style?: Record<string, string | number>",
      "  ref?: ((element: Element | null) => void) | null",
      "  dangerouslySetInnerHTML?: { __html: string }",
      "  [dataAttr: `data-${string}`]: string | undefined",
      "  [ariaAttr: `aria-${string}`]: string | number | boolean | undefined",
      "}",
      "export interface InputProps extends BaseProps { type?: string; checked?: boolean; defaultChecked?: boolean; disabled?: boolean; readOnly?: boolean; value?: string; name?: string }",
      "export interface ImgProps extends BaseProps { src?: string; alt?: string; loading?: 'eager' | 'lazy'; decoding?: 'async' | 'auto' | 'sync'; width?: number | string; height?: number | string }",
      "export interface TdProps extends BaseProps { rowSpan?: number; colSpan?: number }",
      "export interface ScriptProps extends BaseProps { type?: string; src?: string }",
      "export interface SvgProps extends BaseProps { viewBox?: string; width?: number | string; height?: number | string; xmlns?: string }",
      "export interface PathProps extends BaseProps { d?: string; fill?: string; stroke?: string }",
      "export namespace JSX {",
      "  export type Element = ReactElement",
      "  export interface ElementChildrenAttribute { children: {} }",
      "  export interface IntrinsicElements {",
      "    a: BaseProps & { href?: string; target?: string; rel?: string }",
      "    article: BaseProps",
      "    b: BaseProps",
      "    body: BaseProps",
      "    div: BaseProps",
      "    footer: BaseProps",
      "    h1: BaseProps; h2: BaseProps; h3: BaseProps; h4: BaseProps",
      "    header: BaseProps",
      "    html: BaseProps",
      "    img: ImgProps",
      "    input: InputProps",
      "    main: BaseProps",
      "    nav: BaseProps",
      "    p: BaseProps",
      "    path: PathProps",
      "    script: ScriptProps",
      "    section: BaseProps",
      "    span: BaseProps",
      "    svg: SvgProps",
      "    table: BaseProps",
      "    tbody: BaseProps",
      "    td: TdProps",
      "    th: TdProps",
      "    thead: BaseProps",
      "    tr: BaseProps",
      "    [customElement: `${string}-${string}`]: BaseProps",
      "  }",
      "}",
    ].join("\n"),
  )
  await fs.writeFile(
    path.join(reactDir, "jsx-runtime.d.ts"),
    [
      'import type { JSX as ReactJSX, ReactElement, ReactNode } from "./index"',
      "export const Fragment: unique symbol",
      "export function jsx(type: unknown, props: Record<string, unknown>, key?: string | number): ReactElement",
      "export function jsxs(type: unknown, props: Record<string, unknown>, key?: string | number): ReactElement",
      "export type { ReactNode }",
      "export namespace JSX {",
      "  export type Element = ReactJSX.Element",
      "  export type ElementChildrenAttribute = ReactJSX.ElementChildrenAttribute",
      "  export type IntrinsicElements = ReactJSX.IntrinsicElements",
      "}",
    ].join("\n"),
  )
  await fs.writeFile(
    path.join(reactDomDir, "package.json"),
    JSON.stringify({ name: "react-dom", version: "19.0.0", exports: { "./client": { types: "./client.d.ts" } } }),
  )
  await fs.writeFile(
    path.join(reactDomDir, "client.d.ts"),
    [
      'import type { ReactNode } from "react"',
      "export interface Root { render(children: ReactNode): void; unmount(): void }",
      "export function createRoot(container: Element | DocumentFragment): Root",
    ].join("\n"),
  )
  await fs.writeFile(
    path.join(viteDir, "package.json"),
    JSON.stringify({ name: "vite", version: "7.0.0", exports: { "./client": { types: "./client.d.ts" } } }),
  )
  await fs.writeFile(path.join(viteDir, "client.d.ts"), 'declare module "*.css" {}\n')
}

function compileSources(root: string) {
  const input = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile)
  if (input.error) throw new Error(ts.flattenDiagnosticMessageText(input.error.messageText, "\n"))
  const config = ts.parseJsonConfigFileContent(input.config, ts.sys, root, {
    strict: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    noUncheckedIndexedAccess: true,
    types: [],
  })
  const program = ts.createProgram(config.fileNames, config.options)
  const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)]
  expect(
    diagnostics.map((diagnostic) =>
      ts.formatDiagnostic(diagnostic, {
        getCurrentDirectory: () => root,
        getCanonicalFileName: (name) => name,
        getNewLine: () => "\n",
      }),
    ),
  ).toEqual([])
  return program.getRootFileNames().length
}

test("TypeScript 5.8.2 compiles raw and native attributes for all five region populations", async () => {
  expect(ts.version).toBe("5.8.2")
  await using project = await memoryDirectory()
  await installTypes(project.path)
  await fs.writeFile(path.join(project.path, "tsconfig.json"), renderTsconfigJson())
  const counts = { low: 42, medium: 90, high: 225 }
  const populations = [[], ["low"], ["medium"], ["high"], ["low", "medium", "high"]] as const
  let modules = 0
  for (const [index, population] of populations.entries()) {
    const dir = path.join(project.path, "src", "population-" + index)
    const sections = population.map(
      (level) =>
        "<section>" + (level === "medium" ? attributes : "") + "<span>x</span>".repeat(counts[level]) + "</section>",
    )
    const { pageIr } = compileArchivedWebpageHtml({
      html:
        (index % 2 === 0 ? attributes + '<sample-tag raw="value">text</sample-tag>' : "<p>Article</p>") +
        sections.join(""),
    })
    const result = renderSourceDomProject(pageIr, new Map(), [])
    expect(result.regionMetrics.map((region) => region.complexity).sort()).toEqual([...population].sort())
    const files = new Map(result.regionFiles)
    files.set("src/components/SourceDomPage.tsx", result.sourceDomPage)
    files.set("src/components/sourceDomRuntime.ts", renderSourceDomRuntimeTs())
    files.set("src/data/sourceDomRegions.ts", renderSourceDomRegionsTs(result.regionMetrics))
    for (const [relative, source] of files) {
      const file = path.join(dir, relative)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, source)
    }
    modules += files.size
    const data = await import(path.join(dir, "src/data/sourceDomRegions.ts"))
    expect(data.sourceDomRegions).toEqual(JSON.parse(JSON.stringify(result.regionMetrics)))
    expect(
      data.highComplexitySourceDomRegions.map((region: { componentName: string }) => region.componentName),
    ).toEqual(
      result.regionMetrics.filter((region) => region.complexity === "high").map((region) => region.componentName),
    )
  }
  expect(compileSources(project.path)).toBe(modules)
}, 90_000)

test("nested extraction reserves the parent within the eighty region limit", () => {
  const section = "<section>" + "<b>value</b>".repeat(42) + "</section>"
  const { pageIr } = compileArchivedWebpageHtml({ html: "<article>" + section.repeat(81) + "</article>" })
  const result = renderSourceDomProject(pageIr, new Map(), [])
  expect(result.regionMetrics).toHaveLength(80)
  expect(result.regionFiles.size).toBe(80)
  expect(result.regionMetrics.filter((item) => item.tag === "article")).toHaveLength(1)
})

function growthSamples(types: readonly string[], delivery: string) {
  return Object.fromEntries(
    types.map((stage) => [
      stage,
      {
        stage,
        scope: "Campaign",
        as_of: "2026-12-21",
        evidence: ["Reach", "Orders"].map((statement) => ({
          statement,
          source: statement + ".csv",
          source_url: null,
          as_of: "2026-12-21",
        })),
        findings: [{ finding: "Both measures are available", evidence_indexes: [0, 1], confidence: "high" }],
        decisions: [],
        unknowns: [],
        resource_roles: stage === types.at(-1) ? [{ role: "plan", path: delivery }] : [],
      },
    ]),
  )
}

const marketingPath = "launch/campaign-plan.md"
const seoPath = "launch/optimization-plan.md"
const marketing = growthSamples(marketingTypes, marketingPath)
const seo = growthSamples(seoTypes, seoPath)

for (const [id, schema, audit] of [
  ["data-analysis", analysisPublisher.inputSchema, analysis["data-analysis/audit"]],
  ["hr-operations", hrPublisher.inputSchema, hr["hr-operations/audit"]],
  ["sales-strategy", salesPublisher.inputSchema, sales["sales-strategy/audit"]],
] as const) {
  test(id + " binds each finding to distinct evidence identifiers", () => {
    const evidence = [...audit.evidence, { ...audit.evidence[0]!, id: "source-2", source: "second.csv" }]
    function validate(ids: string[], sources = evidence) {
      const fields = { predecessor_artifact_locators: [], resource_set: null }
      const payload = { ...audit, evidence: sources, findings: [{ ...audit.findings[0], evidence_ids: ids }] }
      const artifact = { artifact_type: id + "/audit", payload }
      return schema.safeParse(
        id === "data-analysis" ? { artifact: { ...artifact, ...fields } } : { artifact, ...fields },
      )
    }
    expect(validate(["source-1", "source-2"]).data?.artifact.payload.evidence).toEqual(evidence)
    expect(validate(["source-1", "missing"]).error?.issues).toContainEqual(
      expect.objectContaining({
        code: "custom",
        path: ["artifact", "payload", "findings", 0, "evidence_ids", 1],
        message: "Unresolved evidence reference missing in finding 0 (evidence count 2)",
      }),
    )
    expect(validate(["source-1"], [evidence[0]!, evidence[0]!]).error?.issues).toContainEqual(
      expect.objectContaining({
        code: "custom",
        path: ["artifact", "payload", "evidence", 1, "id"],
      }),
    )
  })
}

for (const [id, schema, samples] of [
  ["marketing-growth", marketingPublisher.inputSchema, marketing],
  ["seo-geo", seoPublisher.inputSchema, seo],
] as const) {
  test(id + " validates stage identity and bounded, unique evidence indexes", () => {
    const type = id + "/audit"
    const audit = samples[type]!
    function validate(indexes: number[], stage = type) {
      return schema.safeParse({
        artifact: {
          artifact_type: type,
          payload: { ...audit, stage, findings: [{ ...audit.findings[0], evidence_indexes: indexes }] },
        },
        predecessor_artifact_locators: [],
        resource_set: null,
      })
    }
    expect(validate([0, 1]).data?.artifact.payload).toMatchObject({
      stage: type,
      findings: [{ evidence_indexes: [0, 1] }],
    })
    for (const [ref, kind] of [
      [7, "Unresolved"],
      [0, "Duplicate"],
    ] as const) {
      expect(validate([0, ref]).error?.issues).toContainEqual(
        expect.objectContaining({
          code: "custom",
          path: ["artifact", "payload", "findings", 0, "evidence_indexes", 1],
          message: kind + " evidence reference " + ref + " in finding 0 (evidence count 2)",
        }),
      )
    }
    expect(validate([0], "wrong").error?.issues).toContainEqual(
      expect.objectContaining({
        code: "invalid_value",
        path: ["artifact", "payload", "stage"],
        values: [type],
      }),
    )
  })
}

function publisher<A>(tool: {
  inputSchema: { parse(value: unknown): A }
  execute(args: A, context: ToolContext): Promise<string>
}) {
  return (input: unknown, context: ToolContext) => tool.execute(tool.inputSchema.parse(input), context)
}

const reportChain = [[], [0], [1], [1], [2, 3], [4], [0, 1, 2, 3, 4, 5]]
const growthChain = [...reportChain.slice(0, 6), [5]]
const markdown = (file: string) => ({ path: file, mediaType: "text/markdown" })
const structured = (file: string) => ({ path: file, mediaType: "application/json" })

const families = [
  {
    id: "data-analysis",
    samples: analysis,
    publish: publisher(analysisPublisher),
    chain: reportChain,
    producers: [
      "data-analysis-planner",
      "data-analysis-data-steward",
      "data-analysis-performance-analyst",
      "data-analysis-segment-analyst",
      "data-analysis-insight-synthesizer",
      "data-analysis-fact-checker",
      "data-analysis-report-writer",
    ],
    files: [markdown("artifacts/data-analysis/report.md")],
  },
  {
    id: "hr-operations",
    samples: hr,
    publish: publisher(hrPublisher),
    chain: reportChain,
    producers: [
      "human-resources-operations-planner",
      "human-resources-evidence-curator",
      "workforce-analyst",
      "people-process-analyst",
      "organization-operations-synthesizer",
      "human-resources-fact-checker",
      "human-resources-operating-plan-writer",
    ],
    files: [markdown("artifacts/hr-operations/operating-plan.md")],
  },
  {
    id: "sales-strategy",
    samples: sales,
    publish: publisher(salesPublisher),
    chain: reportChain,
    producers: [
      "sales-strategy-planner",
      "sales-customer-researcher",
      "sales-opportunity-analyst",
      "sales-positioning-analyst",
      "sales-strategy-synthesizer",
      "sales-strategy-fact-checker",
      "sales-playbook-writer",
    ],
    files: [markdown("artifacts/sales-strategy/playbook.md")],
  },
  {
    id: "commercial-legal",
    samples: legal,
    publish: publisher(legalPublisher),
    chain: reportChain,
    producers: [
      "commercial-legal-matter-planner",
      "commercial-legal-authority-researcher",
      "commercial-legal-contract-analyst",
      "commercial-legal-regulatory-analyst",
      "commercial-legal-strategy-counsel",
      "commercial-legal-fact-checker",
      "commercial-legal-report-writer",
    ],
    files: [markdown("artifacts/commercial-legal/report.md")],
  },
  {
    id: "tax-compliance",
    samples: tax,
    publish: publisher(taxPublisher),
    chain: reportChain,
    producers: [
      "tax-compliance-engagement-planner",
      "tax-compliance-authority-researcher",
      "tax-compliance-accounting-controls-analyst",
      "tax-compliance-tax-obligation-analyst",
      "tax-compliance-remediation-analyst",
      "tax-compliance-fact-checker",
      "tax-compliance-report-writer",
    ],
    files: [markdown("artifacts/tax-compliance/report.md")],
  },
  {
    id: "marketing-growth",
    samples: marketing,
    publish: publisher(marketingPublisher),
    chain: growthChain,
    producers: [
      "marketing-growth-planner",
      "marketing-growth-evidence-researcher",
      "marketing-growth-audience-analyst",
      "marketing-growth-channel-analyst",
      "marketing-growth-strategist",
      "marketing-growth-fact-checker",
      "marketing-growth-campaign-writer",
    ],
    files: [markdown(marketingPath)],
  },
  {
    id: "seo-geo",
    samples: seo,
    publish: publisher(seoPublisher),
    chain: growthChain,
    producers: [
      "seo-geo-planner",
      "seo-geo-source-researcher",
      "seo-geo-search-analyst",
      "seo-geo-generative-analyst",
      "seo-geo-strategist",
      "seo-geo-fact-checker",
      "seo-geo-plan-writer",
    ],
    files: [markdown(seoPath)],
  },
  {
    id: "viral-content",
    samples: viral,
    publish: publisher(viralPublisher),
    chain: [[], [0], [0], [1, 2], [3], [4], [0, 1, 2, 3, 4, 5]],
    producers: [
      "viral-brief-strategist",
      "viral-audience-researcher",
      "viral-trend-researcher",
      "viral-concept-strategist",
      "viral-copy-producer",
      "viral-content-reviewer",
      "viral-delivery-owner",
    ],
    files: [markdown("artifacts/viral-content/campaign.md"), structured("artifacts/viral-content/campaign.json")],
  },
  {
    id: "omnichannel-distribution",
    samples: distribution,
    publish: publisher(distributionPublisher),
    chain: [[], [0], [0], [1, 2], [1, 2], [3, 4], [5], [0, 1, 2, 3, 4, 5, 6]],
    producers: [
      "distribution-brief-planner",
      "channel-spec-researcher",
      "rights-compliance-analyst",
      "channel-adaptation-producer",
      "distribution-measurement-planner",
      "distribution-plan-synthesizer",
      "distribution-readiness-reviewer",
      "omnichannel-delivery-owner",
    ],
    files: [
      structured("artifacts/omnichannel-distribution/manifest.json"),
      { path: "artifacts/omnichannel-distribution/schedule.csv", mediaType: "text/csv" },
      markdown("artifacts/omnichannel-distribution/blog/copy.md"),
      markdown("artifacts/omnichannel-distribution/linkedin/copy.md"),
    ],
  },
]

async function currentFiles(scope: TaskToolExecutionScope, files: { path: string; mediaType: string }[]) {
  for (const file of files) {
    const target = path.join(scope.projectDirectory, file.path)
    await fs.mkdir(path.dirname(target), { recursive: true })
    const body =
      file.mediaType === "application/json"
        ? JSON.stringify({ file: file.path })
        : file.mediaType === "text/csv"
          ? "channel,day\nblog,1\nlinkedin,2\n"
          : "# Delivery for " + file.path + "\n"
    await fs.writeFile(target, body)
  }
  const { snapshot } = await publishTaskArtifactProjectFiles({ scope, files, source: { kind: "current_task_project" } })
  return { snapshot, tree: "resources" }
}

for (const { id, samples, publish, producers, files, chain } of families) {
  test(
    id + " persists exact typed predecessors and binds terminal delivery to current-task files",
    async () => {
      await withPackageTask(id, async (invoke) => {
        const name = id === "omnichannel-distribution" ? "omnichannel" : id
        const ref = id + "/shared/publish-" + name + "-artifact"
        const stages = Object.entries(samples)
        expect(stages).toHaveLength(producers.length)
        const locators: EngineArtifactLocator[] = []
        for (const [i, [artifact_type, payload]] of stages.entries()) {
          const agent = producers[i]!
          const predecessors = chain[i]!.map((index) => locators[index]!)
          const terminal = i === stages.length - 1
          const locator = await invoke(agent, ref, async ({ scope, context, execute }) => {
            const input = (resource_set: Awaited<ReturnType<typeof currentFiles>> | null) => {
              const artifact = { artifact_type, payload }
              const fields = { resource_set, predecessor_artifact_locators: predecessors }
              return id === "data-analysis" ? { artifact: { ...artifact, ...fields } } : { artifact, ...fields }
            }
            if (terminal) {
              const wrong = await currentFiles(scope, [markdown("different.md")])
              await expect(publish(input(wrong), context)).rejects.toMatchObject({
                name: ArtifactResourceBindingError.name,
                code: "ARTIFACT_RESOURCE_BINDING",
                artifactType: artifact_type,
                path: files[0]!.path,
              })
              if (files.length > 1) {
                // Keep the primary file intact so the publisher must validate the second role.
                const partial = await currentFiles(scope, [files[0]!])
                await expect(publish(input(partial), context)).rejects.toMatchObject({
                  code: "ARTIFACT_RESOURCE_BINDING",
                  artifactType: artifact_type,
                  path: files[1]!.path,
                })
              }
              if (id === "omnichannel-distribution") {
                const partial = await currentFiles(scope, files.slice(0, 2))
                await expect(publish(input(partial), context)).rejects.toMatchObject({
                  code: "ARTIFACT_RESOURCE_BINDING",
                  role: "channel_directories",
                  path: "artifacts/omnichannel-distribution/blog",
                })
              }
            }
            const resources = terminal ? await currentFiles(scope, files) : null
            const receipt = JSON.parse(await execute(input(resources)))
            const locator = EngineArtifactLocatorSchema.parse(receipt.locator)
            const read = await readExactArtifact(context.host.engineArtifacts, locator)
            const envelope = EngineArtifactEnvelopeSchema.parse(JSON.parse(Buffer.from(read.bytes).toString()))
            expect(envelope).toMatchObject({
              artifact_type,
              payload,
              producer: { expert_squad_id: id, agent_id: agent },
            })
            expect(envelope.source_artifact_locators).toHaveLength(predecessors.length)
            expect(envelope.source_artifact_locators).toEqual(expect.arrayContaining(predecessors))
            if (resources) {
              expect(envelope.resources).toHaveLength(files.length)
              for (const file of files) {
                expect(envelope.resources).toContainEqual(
                  expect.objectContaining({
                    ...resources,
                    path: file.path,
                    media_type: file.mediaType,
                  }),
                )
              }
            }
            return locator
          })
          locators.push(locator)
        }
      })
    },
    120_000,
  )
}
