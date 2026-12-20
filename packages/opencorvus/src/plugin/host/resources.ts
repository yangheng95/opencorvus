import type { PluginResources, PluginResourceManifestEntry, PluginResource } from "@opencorvus-ai/plugin"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { capturePluginResource, publishPluginResource } from "./artifacts"
import { canonicalDigestSource, compareCanonicalStrings } from "@/util/canonical-digest"

export function emptyResources(): PluginResources {
  return {
    all: () => [],
    get(id) {
      throw new Error(`Plugin resource not available: ${id}`)
    },
  }
}

export function pluginManifestPath(plugin: string) {
  return plugin.startsWith("file://") ? fileURLToPath(plugin) : plugin
}

function pluginManifestResourceRoot(manifestPath: string) {
  const segments = path.resolve(manifestPath).split(path.sep)
  const pluginSegment = segments.lastIndexOf("plugins")
  if (pluginSegment > 0) return segments.slice(0, pluginSegment).join(path.sep)
  return path.dirname(manifestPath)
}

function resourceManifestPath(resource: PluginResourceManifestEntry) {
  const osPath = resource.paths?.[process.platform as "win32" | "linux" | "darwin"]
  const selected = osPath ?? resource.path
  if (!selected) throw new Error(`Plugin resource ${resource.id} has no path for ${process.platform}`)
  return selected
}

export async function createPluginResources(
  manifestPath: string,
  resources: PluginResourceManifestEntry[],
): Promise<{ resources: PluginResources; revision: string }> {
  const root = pluginManifestResourceRoot(manifestPath)
  const seen = new Set<string>()
  const budget = { files: 0, bytes: 0 }
  const resolved: PluginResource[] = []
  const revisions: Array<{ id: string; kind: string; selected_path: string; artifact_digest: string }> = []
  for (const resource of resources) {
    if (seen.has(resource.id)) throw new Error(`Plugin resource ID is duplicated: ${resource.id}`)
    seen.add(resource.id)
    const selectedPath = resourceManifestPath(resource)
    const captured = await capturePluginResource(path.resolve(root, selectedPath), budget)
    const absolutePath = await publishPluginResource(captured, resource.id)
    resolved.push({
      id: resource.id,
      kind: resource.kind,
      path: selectedPath,
      absolutePath,
    })
    revisions.push({
      id: resource.id,
      kind: resource.kind,
      selected_path: selectedPath,
      artifact_digest: captured.digest,
    })
  }
  return {
    resources: {
      all: () => [...resolved],
      get(id) {
        const resource = resolved.find((item) => item.id === id)
        if (!resource) throw new Error(`Plugin resource not available: ${id}`)
        return resource
      },
    },
    revision: canonicalDigestSource("plugin-resource-snapshot-v1", {
      platform: process.platform,
      resources: revisions.sort((left, right) => compareCanonicalStrings(left.id, right.id)),
    }).sha256,
  }
}

export function pluginFailure(phase: string, specifier: string, cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause)
  return new Error(`Plugin ${phase} failed for ${specifier}: ${message}`, { cause })
}
