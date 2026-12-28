import { Global } from "../global"
import { ConfigPaths } from "./paths"
import { Lock } from "@/util/lock"
import { Info } from "./schema"
import {
  type SourceRevision,
  readSourceSnapshot,
  loadSourceSnapshot,
  sourceRevisionsAreCurrent,
  withConfigGenerationRead,
} from "./generation"
import { parseEffectiveConfig } from "./parse"

export function assertGlobalConfigFile() {
  return ConfigPaths.assertCanonicalDirectory(Global.Path.config, ["config.json"])
}

let globalState: Promise<{ config: Info; revision: SourceRevision; hookSourceFailures: string[] }> | undefined

async function loadStableGlobalState(): Promise<{ config: Info; revision: SourceRevision; hookSourceFailures: string[] }> {
  const filepath = await assertGlobalConfigFile()
  while (true) {
    const snapshot = await readSourceSnapshot(filepath)
    const hookFailures = new Set<string>()
    // File layers stay sparse; published global configuration is effective Info,
    // including schema defaults when the canonical file is absent or blank.
    const { config: layer, revision } = await loadSourceSnapshot(snapshot, {
      onInvalidHookEntry: () => {
        hookFailures.add("config.hooks")
      },
    })
    const config = parseEffectiveConfig(layer, filepath)
    if (await sourceRevisionsAreCurrent([revision])) {
      return { config, revision, hookSourceFailures: [...hookFailures] }
    }
  }
}

export async function currentGlobalState() {
  await assertGlobalConfigFile()
  const cached = await globalState
  if (cached && (await sourceRevisionsAreCurrent([cached.revision]))) return cached
  await using _owner = await Lock.write("config-global-source-cache")
  await assertGlobalConfigFile()
  const current = await globalState
  if (current && (await sourceRevisionsAreCurrent([current.revision]))) return current
  const next = loadStableGlobalState()
  globalState = next
  try {
    return await next
  } catch (error) {
    if (globalState === next) globalState = undefined
    throw error
  }
}

export const global = Object.assign(() => withConfigGenerationRead(async () => (await currentGlobalState()).config), {
  reset() {
    globalState = undefined
  },
})
