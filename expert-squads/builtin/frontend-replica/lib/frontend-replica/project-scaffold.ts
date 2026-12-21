import {
  type SourceProjectVisualIterationViewport,
  type SourceProjectLayoutWidthContract,
  type DocumentContext,
  type SourceDomRegionMetric,
  REGION_COMPLEXITIES,
  type SourceProjectVisualIteration,
} from "./project-model"
import { GENERATED_FRONTEND_PACKAGE_PROFILE } from "./frontend-package-profile"
import { renderHtmlAttributes, escapeHtmlText } from "./dom-policy"

export function buildSourceProjectVisualIterationViewports(primary: {
  width: number
  height: number
  evidenceSource: SourceProjectVisualIterationViewport["evidenceSource"]
}): SourceProjectVisualIterationViewport[] {
  return [
    {
      name: "desktop-reference",
      width: primary.width,
      height: primary.height,
      evidenceRole: "primary_reference",
      evidenceSource: primary.evidenceSource,
      comparison:
        "Capture and inspect a task-scoped preview screenshot against the exact named reference artifact for each changed region.",
    },
  ]
}

export function renderSourceProjectVisualIterationMatrix(
  viewports: readonly SourceProjectVisualIterationViewport[],
): string {
  return viewports
    .map(
      (viewport) =>
        `${viewport.name} ${viewport.width}x${viewport.height} (${viewport.evidenceRole}, ${viewport.evidenceSource}): ${viewport.comparison}`,
    )
    .join(" ")
}

export function renderSourceProjectLayoutWidthContract(contract: SourceProjectLayoutWidthContract): string {
  const reference = contract.referenceImageWidth ? ` reference=${contract.referenceImageWidth}px` : ""
  const evidence = contract.evidence.length > 0 ? ` evidence=${contract.evidence.join("; ")}` : ""
  return `${contract.mode} viewport=${contract.viewportWidth}px${reference} full_width_elements=${contract.fullWidthElementCount} centered_elements=${contract.centeredElementCount}: ${contract.rule}${evidence}`
}

export function renderPackageJson(packageName: string): string {
  return `${JSON.stringify(
    {
      name: packageName,
      private: true,
      version: "0.0.0",
      type: "module",
      scripts: {
        dev: GENERATED_FRONTEND_PACKAGE_PROFILE.scripts.viteDev,
        typecheck: GENERATED_FRONTEND_PACKAGE_PROFILE.scripts.typecheck,
        build: GENERATED_FRONTEND_PACKAGE_PROFILE.scripts.viteBuild,
        preview: GENERATED_FRONTEND_PACKAGE_PROFILE.scripts.vitePreview,
      },
      packageManager: GENERATED_FRONTEND_PACKAGE_PROFILE.packageManager,
      dependencies: {
        "@vitejs/plugin-react": "^5.0.0",
        typescript: "^5.8.0",
        vite: "^7.0.0",
        react: GENERATED_FRONTEND_PACKAGE_PROFILE.runtimeDependencies.react,
        "react-dom": GENERATED_FRONTEND_PACKAGE_PROFILE.runtimeDependencies.reactDom,
      },
      devDependencies: {
        "@types/react": "^19.0.0",
        "@types/react-dom": "^19.0.0",
      },
    },
    null,
    2,
  )}\n`
}

export function renderTsconfigJson(): string {
  return `${JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        useDefineForClassFields: true,
        lib: ["DOM", "DOM.Iterable", "ES2022"],
        allowJs: false,
        skipLibCheck: true,
        esModuleInterop: true,
        allowSyntheticDefaultImports: true,
        strict: true,
        forceConsistentCasingInFileNames: true,
        module: "ESNext",
        moduleResolution: "Bundler",
        resolveJsonModule: true,
        isolatedModules: true,
        noEmit: true,
        jsx: "react-jsx",
      },
      include: ["src"],
    },
    null,
    2,
  )}\n`
}

export function renderViteConfigTs(): string {
  return [
    'import react from "@vitejs/plugin-react"',
    'import { defineConfig } from "vite"',
    "",
    "export default defineConfig({",
    "  plugins: [react()],",
    "  build: {",
    "    cssMinify: false,",
    "  },",
    "})",
    "",
  ].join("\n")
}

export function renderIndexHtml(documentContext: DocumentContext): string {
  const hasTitle = documentContext.headMarkup.some((line) => /<title(?:\s|>)/i.test(line))
  return [
    "<!doctype html>",
    `<html${renderHtmlAttributes(documentContext.htmlAttrs)}>`,
    "  <head>",
    ...documentContext.headMarkup,
    ...(hasTitle ? [] : [`    <title>${escapeHtmlText(documentContext.title ?? "Web Clone Source Project")}</title>`]),
    "  </head>",
    `  <body${renderHtmlAttributes(documentContext.bodyAttrs)}>`,
    '    <script type="module" src="/src/main.tsx"></script>',
    "  </body>",
    "</html>",
    "",
  ].join("\n")
}

export function renderViteEnvDts(): string {
  return ['/// <reference types="vite/client" />', ""].join("\n")
}

export function renderMainTsx(): string {
  return [
    'import { StrictMode } from "react"',
    'import { createRoot } from "react-dom/client"',
    'import "./styles.css"',
    'import App from "./App"',
    "",
    "createRoot(document.body).render(",
    "  <StrictMode>",
    "    <App />",
    "  </StrictMode>,",
    ")",
    "",
  ].join("\n")
}

export function renderAppTsx(): string {
  return [
    'import { SourceClonePage } from "./components/SourceClonePage"',
    "",
    "export default function App() {",
    "  return <SourceClonePage />",
    "}",
    "",
  ].join("\n")
}

export function renderSourceClonePageTsx(): string {
  return [
    'import { SourceDomPage } from "./SourceDomPage"',
    "",
    "export function SourceClonePage() {",
    "  return <SourceDomPage />",
    "}",
    "",
  ].join("\n")
}

export function renderSourceDomRegionsTs(regions: SourceDomRegionMetric[]): string {
  return [
    "export interface SourceDomRegionMetric {",
    "  componentName: string",
    "  filePath: string",
    "  sourceNodeId?: string",
    "  sourceSegmentId?: string",
    "  sourceBounds?: { x: number, y: number, w: number, h: number }",
    "  sourceComponentPattern?: { nodeId: string, kind?: string, signals?: Record<string, unknown> }",
    "  tag: string",
    "  heading?: string",
    "  textPreview: string",
    "  elementCount: number",
    "  bytes: number",
    "  complexity: " + REGION_COMPLEXITIES.map(value => JSON.stringify(value)).join(" | "),
    "}",
    "",
    "export const sourceDomRegions: readonly SourceDomRegionMetric[] = " + JSON.stringify(regions, null, 2),
    "",
    'export const highComplexitySourceDomRegions = sourceDomRegions.filter((region) => region.complexity === "high")',
    "",
  ].join("\n")
}

export function renderStylesCss(input: { hasCriticalCss: boolean }): string {
  return [input.hasCriticalCss ? '@import "./styles/source-critical.css";' : "", "", ""].filter(Boolean).join("\n")
}

export function renderReadme(visualIteration: SourceProjectVisualIteration): string {
  return [
    "# Web Clone Source Project",
    "",
    "This project is generated from one immutable Frontend Replica source-context artifact set. It is the editable implementation seed for downstream React work, not a separate scoring artifact.",
    "",
    "Inputs consumed:",
    "- `source-skeleton/index.html` for visible text and DOM order hints",
    "- `source-skeleton/critical.css` and `source-skeleton/full-source.css` for CSS sidecars",
    "- `source-ir/content-model.json` for tables, lists, cards, and repeated groups",
    "- `source-ir/component-tree.json` for component boundary hints",
    "- `page.ir.json` and `source-ir/layout-map.json` for captured node styles and horizontal layout-width evidence",
    "- `assets/manifest.json` for sidecar asset references",
    "- `src/data/sourceDomRegions.ts` for generated-region size, source identity, and text-preview evidence",
    "- `src/data/sourceProjectManifest.json` for the desktop visual iteration viewport and generated-source ownership rules",
    "",
    "Implementation guidance:",
    "- The default app entrypoint renders `src/components/SourceDomPage.tsx` through `src/components/SourceClonePage.tsx`; this is the high-fidelity visual baseline, not a placeholder scaffold.",
    "- `src/components/source-dom/*Region.tsx` only splits the high-fidelity baseline into bounded files; every region retains the source DOM hierarchy and attributes.",
    "- Keep `src/styles/source-critical.css`, `src/styles/source-full.css`, and `public/assets/` together with the React entrypoints; they are required for visual parity.",
    "- Source scripts are retained in DOM order as inert evidence and are never executed by the generated project. Event-handler attributes are retained as inert data-source-event-* evidence.",
    "- Source style elements are represented once by source-critical.css; full-source.css remains evidence and is not imported into the runtime cascade.",
    "- Use the generated source DOM components, `src/data/sourceDomRegions.ts`, source IR, and component metadata as evidence when implementing maintainable application components; the generator does not prescribe a workflow or silently rewrite source structures.",
    "- Refine this baseline region by region using the exact `sourceContext.referenceImage` TaskArtifact ref in `src/data/sourceProjectManifest.json`.",
    `- Desktop visual iteration viewport: ${renderSourceProjectVisualIterationMatrix(visualIteration.viewportMatrix)}`,
    `- Layout width contract: ${renderSourceProjectLayoutWidthContract(visualIteration.layoutWidthContract)}`,
    "- Source-capture `x/y/w/h`, full-page height, scrollY, and footer transition coordinates are evidence-only crop/comparison facts. Do not convert them into CSS `top`, `height`, `min-height`, margin, padding, spacer, footer-y, or document-height implementation targets.",
    "- Use only that exact TaskArtifact ref for visual comparison. Do not render source-context screenshots, replay screenshots, or add hidden semantic coverage layers.",
    "- Use source evidence review and overlay/visual comparison as diagnostics; fix the implementation when their findings describe a real user-visible or maintainability defect.",
    "",
    "Canonical source-context provenance is recorded in `src/data/sourceProjectManifest.json` as exact manifest and reference-image TaskArtifact refs.",
    "",
  ].join("\n")
}
