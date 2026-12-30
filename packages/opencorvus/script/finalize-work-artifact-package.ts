import fs from "node:fs/promises"
import path from "node:path"
import {
  MACOS_ENGINE_ENTITLEMENTS,
  MACOS_ENGINE_ENTITLEMENTS_PATH,
  macOSPolicy,
  macOSToolShell,
  signMacOSBinaries,
  type MacOSSignTarget,
} from "../../../script/macos-codesign"
import {
  artifactBrowserNodeExecutableName,
  artifactExecutableName,
  type ArtifactNodeRuntimeTarget,
} from "./build-artifact"
import { WORK_ARTIFACT_RUNTIME_LOCK } from "./work-artifact-runtime-lock"
import { inspectArtifactExecutableClosure, normalizeArtifactExecutablePermissions } from "./runtime-executable-contract"
import {
  writeWorkArtifactTargetPackageManifest,
  workArtifactManagedPackageFiles,
  type WorkArtifactPackageTarget,
} from "../src/work-artifact/runtime/package-manifest"

interface WorkArtifactPackageInput {
  root: string
  target: ArtifactNodeRuntimeTarget
  closure?: "application" | "office-runtime"
  env?: NodeJS.ProcessEnv
}

export function macOSSignTargetsForWorkArtifact(input: {
  root: string
  os: string
  files: readonly { path: string }[]
}): MacOSSignTarget[] {
  // Hardened Runtime JIT and native-addon loading exceptions belong only to the Bun and Node.js hosts.
  const engines = new Set([
    path.resolve(input.root, artifactExecutableName(input.os)),
    path.resolve(input.root, "browser-runtime-node", artifactBrowserNodeExecutableName(input.os)),
  ])
  return input.files.map((file) =>
    engines.has(path.resolve(file.path))
      ? {
          path: file.path,
          entitlements: MACOS_ENGINE_ENTITLEMENTS_PATH,
          requiredEntitlements: MACOS_ENGINE_ENTITLEMENTS,
        }
      : { path: file.path },
  )
}

export async function signWorkArtifactBinaries(input: WorkArtifactPackageInput): Promise<void> {
  if (input.target.os !== "darwin") return
  const env = input.env ?? process.env
  const policy = macOSPolicy(input.target.arch, env)
  const closure =
    input.closure === "office-runtime"
      ? workArtifactManagedPackageFiles({
          lock: WORK_ARTIFACT_RUNTIME_LOCK,
          target: input.target as WorkArtifactPackageTarget,
        })
          .filter((file) => file.kind === "executable")
          .map((file) => ({ path: path.join(input.root, file.path) }))
      : await inspectArtifactExecutableClosure({ root: input.root, os: input.target.os })
  const files = macOSSignTargetsForWorkArtifact({ root: input.root, os: input.target.os, files: closure })
  await signMacOSBinaries(macOSToolShell(env), files, policy)
}

export async function finalizeWorkArtifactPackage(input: WorkArtifactPackageInput): Promise<void> {
  if (input.closure !== "office-runtime") {
    await normalizeArtifactExecutablePermissions({ root: input.root, os: input.target.os })
  }
  await signWorkArtifactBinaries(input)
  await writeWorkArtifactTargetPackageManifest({
    root: input.root,
    target: input.target as WorkArtifactPackageTarget,
    lock: WORK_ARTIFACT_RUNTIME_LOCK,
    phase: "final",
  })
}

if (import.meta.main) {
  const root = process.argv[2]
  const os = process.argv[3]
  const arch = process.argv[4]
  const abi = process.argv[5]
  if (!root || !["darwin", "linux", "win32"].includes(os ?? "") || !["arm64", "x64"].includes(arch ?? "")) {
    throw new Error("Usage: finalize-work-artifact-package.ts ROOT <darwin|linux|win32> <arm64|x64> [musl]")
  }
  const resolved = path.resolve(root)
  if (!(await fs.stat(resolved)).isDirectory())
    throw new Error(`Work Artifact package root is not a directory: ${resolved}`)
  await finalizeWorkArtifactPackage({
    root: resolved,
    target: { os: os!, arch: arch!, ...(abi === "musl" ? { abi } : {}) },
  })
}
