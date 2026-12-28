import path from "node:path"
import fs from "node:fs"
import { Filesystem } from "@/util/filesystem"
import { normalizeReportPath } from "./draft"
import { createHash } from "node:crypto"
import { type VisualRegionBindingManifest, VisualRegionBindingManifestSchema } from "../visual-region-binding-schema"
import { sharp } from "./model"

export function resolveWorkspaceReportPath(workspaceRoot: string, reportPath: string): string | undefined {
  const root = path.resolve(workspaceRoot)
  if (reportPath.replaceAll("\\", "/").trim().replace(/\/+$/, "") === ".") return root
  if (reportPath.replaceAll("\\", "/").trim().split("/").includes("..")) return undefined
  const normalized = normalizeReportPath(reportPath)
  if (!normalized) return undefined
  const absolute = path.isAbsolute(reportPath) ? path.resolve(reportPath) : path.resolve(root, ...normalized.split("/"))
  return Filesystem.contains(root, absolute) ? absolute : undefined
}

export function resolveProjectRootRelativeFile(projectRoot: string, reportPath: string): string | undefined {
  if (path.isAbsolute(reportPath)) return undefined
  if (reportPath.replaceAll("\\", "/").trim().split("/").includes("..")) return undefined
  const normalized = normalizeReportPath(reportPath)
  if (!normalized) return undefined
  const absolute = path.resolve(projectRoot, ...normalized.split("/"))
  return absolute !== path.resolve(projectRoot) && Filesystem.contains(projectRoot, absolute) ? absolute : undefined
}

export function isDirectory(file: string): boolean {
  try {
    return fs.statSync(file).isDirectory()
  } catch {
    return false
  }
}

export function readPackageDependencies(projectRoot: string): Set<string> {
  const packageFile = path.join(projectRoot, "package.json")
  if (!isReadableFile(packageFile)) return new Set()
  try {
    const parsed = JSON.parse(fs.readFileSync(packageFile, "utf8")) as {
      dependencies?: Record<string, unknown>
      devDependencies?: Record<string, unknown>
      peerDependencies?: Record<string, unknown>
      optionalDependencies?: Record<string, unknown>
    }
    return new Set([
      ...Object.keys(parsed.dependencies ?? {}),
      ...Object.keys(parsed.devDependencies ?? {}),
      ...Object.keys(parsed.peerDependencies ?? {}),
      ...Object.keys(parsed.optionalDependencies ?? {}),
    ])
  } catch {
    return new Set()
  }
}

export function reuseSourceNamesInstalledPackageOrExistingPath(
  reuseSource: string,
  projectRoot: string,
  packageDeps: ReadonlySet<string>,
): boolean {
  const projectFile = resolveProjectRootRelativeFile(projectRoot, reuseSource)
  if (projectFile && isReadableFile(projectFile)) return true
  const packageName = packageNameFromReuseSource(reuseSource)
  return packageName ? packageDeps.has(packageName) : false
}

function packageNameFromReuseSource(reuseSource: string): string | undefined {
  const trimmed = reuseSource.trim()
  const scoped = /^(@[a-z0-9._-]+\/[a-z0-9._-]+)/i.exec(trimmed)
  if (scoped) return scoped[1]
  const bare = /^([a-z0-9._-]+)(?:\/[a-z0-9._-]+)?$/i.exec(trimmed)
  return bare ? bare[1] : undefined
}

export function resolveEvidenceArtifactPath(
  options: { artifactRoot: string; artifactRootRelative?: string },
  artifactPath: string,
  expectedRoot?: "visual-html-skeleton",
): { absolutePath: string; relativePath: string } | undefined {
  const root = path.resolve(options.artifactRoot)
  const normalizedArtifactPath = normalizeReportPath(artifactPath)
  const normalizedArtifactRootRelative = options.artifactRootRelative
    ? normalizeReportPath(options.artifactRootRelative)
    : ""
  const rootRelativePath =
    normalizedArtifactRootRelative &&
    (normalizedArtifactPath === normalizedArtifactRootRelative ||
      normalizedArtifactPath.startsWith(`${normalizedArtifactRootRelative}/`))
      ? normalizeReportPath(normalizedArtifactPath.slice(normalizedArtifactRootRelative.length).replace(/^\/+/, ""))
      : normalizedArtifactPath
  const file = path.isAbsolute(artifactPath)
    ? path.resolve(artifactPath)
    : path.resolve(root, ...rootRelativePath.split("/"))
  const relative = path.relative(root, file)
  if (!relative || !Filesystem.contains(root, file)) return undefined
  const relativePath = normalizeReportPath(relative)
  if (expectedRoot && !isPathInsideExpectedEvidenceRoot(relativePath, expectedRoot)) return undefined
  return { absolutePath: file, relativePath }
}

function isPathInsideExpectedEvidenceRoot(relativePath: string, expectedRoot: string): boolean {
  const normalized = normalizeReportPath(relativePath)
  return normalized === expectedRoot || normalized.startsWith(`${expectedRoot}/`)
}

export function verifyEvidenceFile(
  artifactRoot: string,
  resolved: { absolutePath: string; relativePath: string },
  expectedRoot?: "visual-html-skeleton",
): string | undefined {
  if (!isReadableFile(resolved.absolutePath)) return undefined
  let rootReal: string
  let fileReal: string
  try {
    rootReal = fs.realpathSync(artifactRoot)
    fileReal = fs.realpathSync(resolved.absolutePath)
  } catch {
    return undefined
  }
  const realRelativePath = normalizeReportPath(path.relative(rootReal, fileReal))
  if (!realRelativePath || !Filesystem.contains(rootReal, fileReal)) return undefined
  if (expectedRoot && !isPathInsideExpectedEvidenceRoot(realRelativePath, expectedRoot)) return undefined
  return fileReal
}

/** Resolve the nearest existing output parent before mkdir/write can follow a junction. */
export function verifiedEvidenceOutputPath(artifactRoot: string, outputPath: string): string | undefined {
  const rootReal = fs.realpathSync(artifactRoot)
  let parent = path.dirname(outputPath)
  const missing: string[] = []
  for (;;) {
    try {
      const parentReal = fs.realpathSync(parent)
      const target = path.join(parentReal, ...missing.reverse(), path.basename(outputPath))
      const relative = normalizeReportPath(path.relative(rootReal, target))
      return Filesystem.contains(rootReal, target) &&
        isPathInsideExpectedEvidenceRoot(relative, "visual-html-skeleton")
        ? target
        : undefined
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined
      const ancestor = path.dirname(parent)
      if (ancestor === parent) return undefined
      missing.push(path.basename(parent))
      parent = ancestor
    }
  }
}

export function isReadableFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

export function sha256File(file: string): string {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex")
}

function resolveProjectRootFile(projectRoot: string, artifactPath: string, label: string): string {
  const root = path.resolve(projectRoot)
  const resolved = path.isAbsolute(artifactPath)
    ? path.resolve(artifactPath)
    : path.resolve(root, ...normalizeReportPath(artifactPath).split("/"))
  const relative = path.relative(root, resolved)
  if (!relative || !Filesystem.contains(root, resolved)) {
    throw new Error(`${label} must stay inside the task project root: ${artifactPath}`)
  }
  if (!isReadableFile(resolved)) throw new Error(`${label} is not a readable file: ${artifactPath}`)
  return resolved
}

export function readVisualRegionBindingManifest(
  projectRoot: string,
  manifestPath: string,
): VisualRegionBindingManifest {
  const manifestFile = resolveProjectRootFile(projectRoot, manifestPath, "visual_region_binding manifest_path")
  const parsed = VisualRegionBindingManifestSchema.parse(JSON.parse(fs.readFileSync(manifestFile, "utf8")))
  if (normalizeReportPath(parsed.manifest_path) !== normalizeReportPath(manifestPath)) {
    throw new Error(
      `visual_region_binding manifest_path mismatch: expected ${manifestPath}, got ${parsed.manifest_path}`,
    )
  }
  resolveProjectRootFile(projectRoot, parsed.source_image, "visual_region_binding source_image")
  resolveProjectRootFile(projectRoot, parsed.bbox_overlay_artifact, "visual_region_binding bbox_overlay_artifact")
  resolveProjectRootFile(projectRoot, parsed.contact_sheet_artifact, "visual_region_binding contact_sheet_artifact")
  for (const region of parsed.regions) {
    resolveProjectRootFile(
      projectRoot,
      region.source_reference_artifact,
      `visual_region_binding ${region.reference_region_key} source_reference_artifact`,
    )
  }
  return parsed
}

export async function isDecodedRasterImageFile(file: string, kind: "reference" | "generated" = "reference"): Promise<boolean> {
  try {
    const metadata = await sharp(file).metadata()
    return (
      (kind === "generated"
        ? path.extname(file).toLowerCase() === ".png" && metadata.format === "png"
        : metadata.format === "png" || metadata.format === "jpeg" || metadata.format === "webp") &&
      typeof metadata.width === "number" &&
      metadata.width > 0 &&
      typeof metadata.height === "number" &&
      metadata.height > 0
    )
  } catch {
    return false
  }
}
