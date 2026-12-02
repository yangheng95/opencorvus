import fs from "node:fs/promises"
import path from "node:path"
import { copyOfficeCliRuntime } from "./build-runtime-binaries"
import { finalizeWorkArtifactPackage } from "./finalize-work-artifact-package"
import {
  currentWorkArtifactRuntimeTarget,
  readSourceWorkArtifactRuntimeLock,
  sourceWorkArtifactRuntimeRoot,
} from "../src/work-artifact/runtime/location"
import { verifyWorkArtifactTargetPackageManifest } from "../src/work-artifact/runtime/package-manifest"

export async function prepareWorkArtifactRuntime(): Promise<string> {
  const target = currentWorkArtifactRuntimeTarget()
  const lock = await readSourceWorkArtifactRuntimeLock()
  const root = sourceWorkArtifactRuntimeRoot(target, lock)
  if ((await fs.stat(root).catch(() => undefined))?.isDirectory()) {
    await verifyWorkArtifactTargetPackageManifest({ root, target, lock })
    return root
  }
  const parent = path.dirname(root)
  await fs.mkdir(parent, { recursive: true })
  const staging = await fs.mkdtemp(path.join(parent, ".prepare-"))
  try {
    await copyOfficeCliRuntime({ outdir: staging, target })
    await finalizeWorkArtifactPackage({ root: staging, target, closure: "office-runtime" })
    await verifyWorkArtifactTargetPackageManifest({ root: staging, target, lock })
    try {
      await fs.rename(staging, root)
    } catch (error) {
      // Another preparation can publish the same immutable target first.
      if (!(await fs.stat(root).catch(() => undefined))?.isDirectory()) throw error
      await verifyWorkArtifactTargetPackageManifest({ root, target, lock })
    }
    return root
  } finally {
    const owned = path.resolve(staging)
    if (path.dirname(owned) !== path.resolve(parent) || !path.basename(owned).startsWith(".prepare-")) {
      throw new Error(`Work Artifact preparation directory is outside its owned cache: ${staging}`)
    }
    await fs.rm(owned, { recursive: true, force: true })
  }
}

if (import.meta.main) console.log(`Work Artifact runtime ready: ${await prepareWorkArtifactRuntime()}`)
