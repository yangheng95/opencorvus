import { isTaskArtifactRef } from "./persist.resources"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import path from "node:path"

function stripBrowserPreviewCaptureTransport(input: unknown): unknown {
  if (Array.isArray(input)) return input.map((item) => stripBrowserPreviewCaptureTransport(item))
  if (!input || typeof input !== "object") return input
  if (isTaskArtifactRef(input)) return undefined
  const output: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (key === "source_artifact" || isPathRefKey(key) || key === "artifactPaths" || key === "artifact_paths") {
      continue
    }
    const child = stripBrowserPreviewCaptureTransport(value)
    if (child !== undefined) output[key] = child
  }
  return output
}

function toRuntimeRelativePath(projectRoot: string, input: string): string {
  const normalized = input.replaceAll("\\", "/")
  if (
    normalized === ProjectRuntimePaths.relativeRuntimeRoot() ||
    normalized.startsWith(`${ProjectRuntimePaths.relativeRuntimeRoot()}/`)
  ) {
    return normalized
  }
  if (!path.isAbsolute(input)) {
    throw new Error(`Browser preview artifact path must be runtime-relative or absolute: ${input}`)
  }
  const absolute = path.resolve(input)
  const runtimeRoot = path.resolve(ProjectRuntimePaths.projectRuntimeRoot(projectRoot))
  if (absolute !== runtimeRoot && !absolute.startsWith(runtimeRoot + path.sep)) {
    throw new Error(`Browser preview artifact path is outside task runtime: ${input}`)
  }
  return path.relative(path.resolve(projectRoot), absolute).replaceAll(path.sep, "/")
}

function toBrowserPreviewRuntimeRelativePath(projectRoot: string, taskID: string, input: string): string {
  const normalized = input.replaceAll("\\", "/")
  const browserPreviewRoot = ProjectRuntimePaths.taskRelative(taskID, "browser-preview").replaceAll("\\", "/")
  if (normalized === browserPreviewRoot || normalized.startsWith(`${browserPreviewRoot}/`)) {
    return normalized
  }
  if (
    normalized === ProjectRuntimePaths.relativeRuntimeRoot() ||
    normalized.startsWith(`${ProjectRuntimePaths.relativeRuntimeRoot()}/`)
  ) {
    throw new Error(`Browser preview artifact path must be under task browser-preview job root: ${input}`)
  }
  if (!path.isAbsolute(input)) {
    throw new Error(`Browser preview artifact path must be runtime-relative or absolute: ${input}`)
  }
  const absolute = path.resolve(input)
  const absoluteBrowserPreviewRoot = path.resolve(
    ProjectRuntimePaths.taskAbsolute(projectRoot, taskID, "browser-preview"),
  )
  if (absolute !== absoluteBrowserPreviewRoot && !absolute.startsWith(absoluteBrowserPreviewRoot + path.sep)) {
    throw new Error(`Browser preview artifact path must be under task browser-preview job root: ${input}`)
  }
  return path.relative(path.resolve(projectRoot), absolute).replaceAll(path.sep, "/")
}

export function resolveRuntimeRelativePath(projectRoot: string, input: string): string {
  const normalized = input.replaceAll("\\", "/")
  if (
    !(
      normalized === ProjectRuntimePaths.relativeRuntimeRoot() ||
      normalized.startsWith(`${ProjectRuntimePaths.relativeRuntimeRoot()}/`)
    )
  ) {
    throw new Error(`Browser preview artifact path is not a runtime-relative path: ${input}`)
  }
  if (normalized.split("/").includes("..")) {
    throw new Error(`Browser preview artifact path escapes runtime root: ${input}`)
  }
  return path.resolve(projectRoot, ...normalized.split("/"))
}

function resolveBrowserPreviewRuntimeRelativePath(projectRoot: string, taskID: string, input: string): string {
  const normalized = input.replaceAll("\\", "/")
  const browserPreviewRoot = ProjectRuntimePaths.taskRelative(taskID, "browser-preview").replaceAll("\\", "/")
  if (!(normalized === browserPreviewRoot || normalized.startsWith(`${browserPreviewRoot}/`))) {
    throw new Error(`Browser preview artifact path is outside task browser-preview job root: ${input}`)
  }
  if (normalized.split("/").includes("..")) {
    throw new Error(`Browser preview artifact path escapes runtime root: ${input}`)
  }
  return path.resolve(projectRoot, ...normalized.split("/"))
}

export function normalizeRuntimePathRefs(projectRoot: string, input: unknown): unknown {
  if (Array.isArray(input)) return input.map((item) => normalizeRuntimePathRefs(projectRoot, item))
  if (!input || typeof input !== "object") return input
  if (isTaskArtifactRef(input)) return input
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (key === "artifactPaths" && Array.isArray(value)) {
      out[key] = value.map((item) => (typeof item === "string" ? toRuntimeRelativePath(projectRoot, item) : item))
    } else if (typeof value === "string" && isPathRefKey(key)) {
      out[key] = toRuntimeRelativePath(projectRoot, value)
    } else {
      out[key] = normalizeRuntimePathRefs(projectRoot, value)
    }
  }
  return out
}

function normalizeBrowserPreviewRuntimePathRefs(projectRoot: string, taskID: string, input: unknown): unknown {
  if (Array.isArray(input))
    return input.map((item) => normalizeBrowserPreviewRuntimePathRefs(projectRoot, taskID, item))
  if (!input || typeof input !== "object") return input
  if (isTaskArtifactRef(input)) return input
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (key === "artifactPaths" && Array.isArray(value)) {
      out[key] = value.map((item) =>
        typeof item === "string" ? toBrowserPreviewRuntimeRelativePath(projectRoot, taskID, item) : item,
      )
    } else if (typeof value === "string" && isPathRefKey(key)) {
      out[key] = toBrowserPreviewRuntimeRelativePath(projectRoot, taskID, value)
    } else {
      out[key] = normalizeBrowserPreviewRuntimePathRefs(projectRoot, taskID, value)
    }
  }
  return out
}

export function stripRuntimePathRefs(input: unknown): unknown {
  if (Array.isArray(input)) return input.map((item) => stripRuntimePathRefs(item))
  if (!input || typeof input !== "object") return input
  if (isTaskArtifactRef(input)) return input
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (isPathRefKey(key) || key === "artifactPaths" || key === "artifact_paths") continue
    out[key] = stripRuntimePathRefs(value)
  }
  return out
}

export function collectRuntimePathRefs(input: unknown): string[] {
  const refs: string[] = []
  const seen = new Set<object>()
  const push = (value: string) => {
    const trimmed = value.trim()
    if (trimmed && !refs.includes(trimmed)) refs.push(trimmed)
  }
  const visit = (value: unknown, depth: number) => {
    if (!value || depth > 8) return
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    if (typeof value !== "object") return
    if (isTaskArtifactRef(value)) return
    if (seen.has(value)) return
    seen.add(value)
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === "string" && isPathRefKey(key)) push(child)
      if ((key === "artifactPaths" || key === "artifact_paths") && Array.isArray(child)) {
        for (const item of child) {
          if (typeof item === "string") push(item)
        }
      }
      visit(child, depth + 1)
    }
  }
  visit(input, 0)
  return refs
}

function isPathRefKey(key: string): boolean {
  return (
    key === "path" ||
    key === "screenshotPath" ||
    key === "screenshot_path" ||
    key === "implementationScreenshotPath" ||
    key === "implementation_screenshot_path" ||
    key === "manifestPath" ||
    key === "manifest_path" ||
    key === "diagnosticsPath" ||
    key === "source_crop" ||
    key === "implementation_crop" ||
    key === "module_comparison" ||
    key === "side_by_side" ||
    key === "diff"
  )
}

export {
  toBrowserPreviewRuntimeRelativePath,
  resolveBrowserPreviewRuntimeRelativePath,
  stripBrowserPreviewCaptureTransport,
}
