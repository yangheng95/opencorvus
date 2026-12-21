import { countComputedStyleRules } from "./skeleton-css"
import path from "node:path"
import { type WebCloneSourceSkeletonAudit, WebCloneSourceSkeletonAuditSchema } from "./skeleton-model"
import { readOptional, hasAllFiles } from "./skeleton-files"

export async function auditWebCloneSourceSkeleton(skeletonDir: string): Promise<WebCloneSourceSkeletonAudit> {
  const htmlPath = path.join(skeletonDir, "index.html")
  const cssPath = path.join(skeletonDir, "styles.css")
  const criticalCssPath = path.join(skeletonDir, "critical.css")
  const fullSourceCssPath = path.join(skeletonDir, "full-source.css")
  const usedSelectorsPath = path.join(skeletonDir, "used-selectors.json")
  const readmePath = path.join(skeletonDir, "README.md")
  const sourceIrDir = path.resolve(skeletonDir, "..", "source-ir")
  const [html, css, criticalCss, fullSourceCss, usedSelectors, readme] = await Promise.all([
    readOptional(htmlPath),
    readOptional(cssPath),
    readOptional(criticalCssPath),
    readOptional(fullSourceCssPath),
    readOptional(usedSelectorsPath),
    readOptional(readmePath),
  ])
  const allText = [html, css, criticalCss, fullSourceCss, usedSelectors, readme].join("\n")
  const findings: string[] = []
  const hasHtml = html.length > 0
  const hasCss = css.length > 0
  const hasCriticalCss = criticalCss.length > 0
  const hasFullSourceCss = fullSourceCss.length > 0
  const hasUsedSelectors = usedSelectors.length > 0
  const hasReadme = readme.length > 0
  const hasSourceIr = await hasAllFiles(sourceIrDir, [
    "component-tree.json",
    "content-model.json",
    "layout-map.json",
    "style-tokens.json",
    "style-profile.json",
    "interaction-hints.json",
    "source-quality-audit.json",
  ])
  const frameworkAgnostic =
    !/\bimport\s+.*\b(react|vue|svelte|solid-js)\b|from\s+["'](react|vue|svelte|solid-js)["']/.test(allText)
  const referencesScreenshot = readme.includes("../reference.png") && html.includes("../reference.png")
  const replayFactoryDetected = /\bel\s*\(|\{\s*["']?t["']?\s*:|document\.createElement|createRoot\(|createApp\(/.test(
    allText,
  )
  const generatedProjectDetected = /package\.json|node_modules|bun run dev|web-clone-generated-runtime/.test(allText)
  const placeholderTextDetected = /__COMPILED_WEBPAGE_[A-Z0-9_]+__/.test(html)
  const hiddenSourceNodeDetected = /(?:class\s*=\s*["'][^"']*\bsf-hidden\b|data-oc-visually-hidden\s*=)/i.test(html)
  const computedStyleRuleCount = countComputedStyleRules(criticalCss)
  const cssAssetBytes = Buffer.byteLength(fullSourceCss, "utf8")

  if (!hasHtml) findings.push("source-skeleton/index.html is missing or empty")
  if (!hasCss) findings.push("source-skeleton/styles.css is missing or empty")
  if (!hasCriticalCss) findings.push("source-skeleton/critical.css is missing or empty")
  if (!hasFullSourceCss) findings.push("source-skeleton/full-source.css is missing or empty")
  if (!hasUsedSelectors) findings.push("source-skeleton/used-selectors.json is missing or empty")
  if (!hasReadme) findings.push("source-skeleton/README.md is missing or empty")
  if (!hasSourceIr) findings.push("source-ir semantic files are missing or incomplete")
  if (!frameworkAgnostic) findings.push("source skeleton imports a concrete frontend framework")
  if (!referencesScreenshot) findings.push("source skeleton does not explicitly reference ../reference.png")
  if (replayFactoryDetected) findings.push("source skeleton contains generated runtime or DOM replay factory markers")
  if (generatedProjectDetected)
    findings.push("source skeleton looks like a generated runnable project instead of source-only files")
  if (placeholderTextDetected) findings.push("source skeleton leaks extracted asset placeholder text into visible HTML")
  if (hiddenSourceNodeDetected)
    findings.push("source skeleton includes hidden source-only duplicate nodes in visible HTML")

  return WebCloneSourceSkeletonAuditSchema.parse({
    version: 1,
    purpose: "web-clone-source-skeleton-audit",
    passed: findings.length === 0,
    hasHtml,
    hasCss,
    hasCriticalCss,
    hasFullSourceCss,
    hasUsedSelectors,
    hasReadme,
    hasSourceIr,
    frameworkAgnostic,
    referencesScreenshot,
    cssAssetBytes,
    criticalCssBytes: Buffer.byteLength(criticalCss, "utf8"),
    computedStyleRuleCount,
    replayFactoryDetected,
    generatedProjectDetected,
    placeholderTextDetected,
    hiddenSourceNodeDetected,
    findings,
  })
}
