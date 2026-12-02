import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { isCompiledBinaryRuntime } from "@/runtime/compiled-binary"
import type { WorkArtifactPackageTarget } from "./package-manifest"
import { parseWorkArtifactRuntimeLock, workArtifactRuntimeLockRevision, type WorkArtifactRuntimeLock } from "./runtime-lock"

declare const OPENCORVUS_LIBC: string | undefined

export const WORK_ARTIFACT_SOURCE_RUNTIME_LOCK_PATH = fileURLToPath(
  new URL("../../../runtime/work-artifact-runtimes.lock.json", import.meta.url),
)

export function currentWorkArtifactRuntimeTarget(): WorkArtifactPackageTarget {
  const libc = typeof OPENCORVUS_LIBC === "string" ? OPENCORVUS_LIBC : process.env.OPENCORVUS_LIBC
  return {
    os: process.platform as WorkArtifactPackageTarget["os"],
    arch: process.arch as WorkArtifactPackageTarget["arch"],
    ...(process.platform === "linux" && libc === "musl" ? { abi: "musl" as const } : {}),
  }
}

export async function readSourceWorkArtifactRuntimeLock(): Promise<WorkArtifactRuntimeLock> {
  return parseWorkArtifactRuntimeLock(JSON.parse(await fs.readFile(WORK_ARTIFACT_SOURCE_RUNTIME_LOCK_PATH, "utf8")))
}

export function sourceWorkArtifactRuntimeRoot(target: WorkArtifactPackageTarget, lock: WorkArtifactRuntimeLock): string {
  return path.resolve(
    path.dirname(WORK_ARTIFACT_SOURCE_RUNTIME_LOCK_PATH),
    "../.cache/work-artifact-runtime",
    workArtifactRuntimeLockRevision(lock),
    `${target.os}-${target.arch}${target.abi ? `-${target.abi}` : ""}`,
  )
}

export async function resolveWorkArtifactRuntimeLocation(input: {
  compiled?: boolean
  execPath?: string
  target?: WorkArtifactPackageTarget
} = {}): Promise<{ root: string; target: WorkArtifactPackageTarget; sourceLock?: WorkArtifactRuntimeLock }> {
  const target = input.target ?? currentWorkArtifactRuntimeTarget()
  if (input.compiled ?? isCompiledBinaryRuntime()) return { root: path.dirname(input.execPath ?? process.execPath), target }
  const sourceLock = await readSourceWorkArtifactRuntimeLock()
  return { root: sourceWorkArtifactRuntimeRoot(target, sourceLock), target, sourceLock }
}
