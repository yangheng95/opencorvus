import { resolveRuntimeProfile } from "@/runtime/extension-host"
import { type HookEntry, log, type RuntimeHooks, PluginManifest } from "./contracts"
import { credentials, sessions, INTERNAL_PLUGINS } from "./internal-providers"
import { Instance } from "../../project/instance"
import { IN_PROCESS_BASE_URL } from "@/server/in-process-client"
import type { PluginResources, PluginInput, Plugin as PluginInstance } from "@opencorvus-ai/plugin"
import { emptyResources, pluginFailure, pluginManifestPath, createPluginResources } from "./resources"
import { supervisedHostProcessFacade } from "@/util/process-facade"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { Installation } from "@/installation"
import z from "zod"
import {
  type PluginModuleArtifact,
  buildPluginModuleArtifact,
  TestHooks,
  publishPluginModuleArtifact,
} from "./artifacts"
import { pathToFileURL } from "node:url"
import { readFile } from "node:fs/promises"
import { type ParseError, parse as parseJsonc } from "jsonc-parser"
import { Config } from "../../config/config"
import { BunProc } from "../../bun"

export async function loadSelection(specifiers: readonly string[]) {
  const profile = resolveRuntimeProfile()
  const hooks: HookEntry[] = []
  const baseInput = {
    credentials,
    sessions,
    project: Instance.project,
    worktree: Instance.worktree,
    directory: Instance.directory,
    serverUrl: new URL(IN_PROCESS_BASE_URL),
  }

  function pluginInput(resources: PluginResources = emptyResources(), specifier = "anonymous"): PluginInput {
    return {
      ...baseInput,
      process: supervisedHostProcessFacade(`plugin:${specifier}`, false),
      resources,
    }
  }

  if (profile.features.authPlugins) {
    for (const plugin of INTERNAL_PLUGINS) {
      log.info("loading internal plugin", { name: plugin.name })
      const specifier = `internal:${plugin.name || "anonymous"}`
      try {
        hooks.push({
          owner: "internal",
          specifier,
          revision: canonicalDigestSource("internal-plugin-v1", {
            specifier,
            opencorvus_version: Installation.VERSION,
          }).sha256,
          hook: (await plugin(pluginInput(emptyResources(), specifier))) as RuntimeHooks,
        })
      } catch (cause) {
        throw pluginFailure("initialization", specifier, cause)
      }
    }
  }

  function manifestModuleSpecifier(manifest: z.infer<typeof PluginManifest>) {
    if (manifest.backendExport.startsWith("./")) {
      return `${manifest.packageSpecifier}/${manifest.backendExport.slice(2)}`
    }
    if (manifest.backendExport.startsWith("/")) {
      return `${manifest.packageSpecifier}${manifest.backendExport}`
    }
    return manifest.backendExport
  }

  async function loadPluginModule(
    plugin: string,
    diagnosticSpecifier = plugin,
    serviceID?: string,
    resources = emptyResources(),
    options: { artifact?: PluginModuleArtifact; revision?: string } = {},
  ) {
    try {
      const artifact = options.artifact ?? (await buildPluginModuleArtifact(plugin))
      const moduleRevision = options.revision ?? artifact.revision
      await TestHooks.afterModuleArtifactBuilt?.({
        specifier: diagnosticSpecifier,
        revision: artifact.revision,
      })
      const modulePath = await publishPluginModuleArtifact(artifact)
      const mod = await import(pathToFileURL(modulePath).href)
      const seen = new Set<PluginInstance>()
      const loaded: HookEntry[] = []
      for (const [_name, fn] of Object.entries<PluginInstance>(mod)) {
        if (seen.has(fn)) continue
        seen.add(fn)
        loaded.push({
          owner: "project",
          specifier: diagnosticSpecifier,
          serviceID,
          revision: moduleRevision,
          hook: await fn(pluginInput(resources, diagnosticSpecifier)),
        })
      }
      if (loaded.length === 0) throw new Error("Plugin module does not export a plugin factory")
      hooks.push(...loaded)
    } catch (cause) {
      throw pluginFailure("module load", diagnosticSpecifier, cause)
    }
  }

  async function loadPluginSpecifier(plugin: string) {
    if (plugin.endsWith(".json") || plugin.endsWith(".jsonc")) {
      try {
        const manifestPath = pluginManifestPath(plugin)
        const raw = await readFile(manifestPath, "utf8")
        const errors: ParseError[] = []
        const parsed = plugin.endsWith(".jsonc")
          ? parseJsonc(raw, errors, { allowTrailingComma: true })
          : JSON.parse(raw)
        if (errors.length) throw new Error(`Invalid plugin manifest ${plugin} at offset ${errors[0]!.offset}`)
        const manifest = PluginManifest.parse(parsed)
        const backend = manifestModuleSpecifier(manifest)
        const backendArtifact = await buildPluginModuleArtifact(backend)
        const resourceSnapshot = await createPluginResources(manifestPath, manifest.resources)
        log.info("loading plugin manifest", {
          path: plugin,
          packageSpecifier: manifest.packageSpecifier,
          backendExport: manifest.backendExport,
          serviceID: manifest.serviceID,
        })
        await loadPluginModule(backend, plugin, manifest.serviceID, resourceSnapshot.resources, {
          artifact: backendArtifact,
          revision: canonicalDigestSource("plugin-manifest-module-v2", {
            manifest_bytes: raw,
            backend_revision: backendArtifact.revision,
            resource_revision: resourceSnapshot.revision,
          }).sha256,
        })
      } catch (cause) {
        throw pluginFailure("manifest load", plugin, cause)
      }
      return
    }

    await loadPluginModule(plugin)
  }

  const plugins = profile.features.jsPlugins ? specifiers : ([] as const)
  if (plugins.length) await Config.waitForDependencies()

  for (let plugin of plugins) {
    log.info("loading plugin", { path: plugin })
    if (!plugin.startsWith("file://")) {
      const lastAtIndex = plugin.lastIndexOf("@")
      const pkg = lastAtIndex > 0 ? plugin.substring(0, lastAtIndex) : plugin
      const version = lastAtIndex > 0 ? plugin.substring(lastAtIndex + 1) : "latest"
      plugin = await BunProc.install(pkg, version)
    }
    // Prevent duplicate initialization when plugins export the same function
    // as both a named export and default export (e.g., `export const X` and `export default X`).
    // Object.entries(mod) would return both entries pointing to the same function reference.
    await loadPluginSpecifier(plugin)
  }

  return { hooks, profile, pluginInput }
}
