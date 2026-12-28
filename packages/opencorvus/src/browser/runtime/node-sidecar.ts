import { createRequire } from "node:module"
import path from "node:path"
import {
  isBunExecutable,
  nodeExecutableName,
  packagedNodeRuntimePaths,
  pathExists,
} from "@opencorvus-ai/util/node-runtime"

export { isBunExecutable }

export interface BrowserNodeSidecarRuntime {
  nodeExecutable: string
  playwrightRequirePath: string
  packaged: boolean
}

// The host computes <distribution>/browser-runtime-node/node[.exe]. The
// packaged worker already has that same executable as process.execPath.
export function packagedPlaywrightPaths(nodeExecutable: string) {
  const root = path.dirname(path.dirname(nodeExecutable))
  const playwright = path.join(root, "node_modules", "playwright")
  return {
    playwrightRequirePath: path.join(playwright, "index.js"),
    playwrightImportPath: path.join(playwright, "index.mjs"),
  }
}

export function packagedBrowserNodeRuntimePaths(
  input: {
    execPath?: string
    platform?: NodeJS.Platform
  } = {},
) {
  const packaged = packagedNodeRuntimePaths(input)
  return {
    nodeExecutable: packaged.nodeExecutable,
    ...packagedPlaywrightPaths(packaged.nodeExecutable),
    workerBundle: path.join(packaged.directory, "worker.mjs"),
  }
}

export async function resolveBrowserNodeSidecarRuntime(
  input: {
    execPath?: string
    platform?: NodeJS.Platform
  } = {},
): Promise<BrowserNodeSidecarRuntime> {
  if (isBunExecutable(input.execPath ?? process.execPath)) {
    return {
      nodeExecutable: process.env.OPENCORVUS_BROWSER_NODE ?? browserNodeExecutableName(input.platform ?? process.platform),
      playwrightRequirePath: createRequire(import.meta.url).resolve("playwright"),
      packaged: false,
    }
  }

  const packaged = packagedBrowserNodeRuntimePaths(input)
  if ((await pathExists(packaged.nodeExecutable)) && (await pathExists(packaged.playwrightRequirePath))) {
    return {
      nodeExecutable: packaged.nodeExecutable,
      playwrightRequirePath: packaged.playwrightRequirePath,
      packaged: true,
    }
  }

  throw new Error(
    `Browser Node sidecar runtime is missing. Expected ${packaged.nodeExecutable} and ${packaged.playwrightRequirePath} beside the opencorvus executable.`,
  )
}

export function browserNodeExecutableName(platform: NodeJS.Platform) {
  return nodeExecutableName(platform)
}
