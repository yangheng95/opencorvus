import { afterAll, expect, test } from "bun:test"
import os from "node:os"
import path from "node:path"
import { prepareWorkArtifactRuntime } from "../../script/prepare-work-artifact-runtime"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { defaultWorkArtifactPresentationDependencies } from "../../src/work-artifact/presentation"
import {
  currentWorkArtifactRuntimeTarget,
  readSourceWorkArtifactRuntimeLock,
  resolveWorkArtifactRuntimeLocation,
} from "../../src/work-artifact/runtime/location"
import { verifyWorkArtifactTargetPackageManifest } from "../../src/work-artifact/runtime/package-manifest"
import { officeCliRuntime } from "../../src/work-artifact/runtime/runtime-lock"

afterAll(resetMemoryDatabase)

test("compiled Office tools resolve the executable's complete runtime package", async () => {
  const root = path.join(os.tmpdir(), "compiled-office-package")
  const target = { os: "linux" as const, arch: "arm64" as const, abi: "musl" as const }
  expect(await resolveWorkArtifactRuntimeLocation({ compiled: true, execPath: path.join(root, "opencorvus"), target }))
    .toEqual({ root, target })
})

test("source Office tools execute the prepared, manifest-verified pinned runtime through default dependencies", async () => {
  const [root, concurrentRoot] = await Promise.all([prepareWorkArtifactRuntime(), prepareWorkArtifactRuntime()])
  expect(concurrentRoot).toBe(root)
  const location = await resolveWorkArtifactRuntimeLocation()
  const lock = await readSourceWorkArtifactRuntimeLock()
  expect(location).toEqual({ root, target: currentWorkArtifactRuntimeTarget(), sourceLock: lock })
  const manifest = await verifyWorkArtifactTargetPackageManifest({ root, target: location.target, lock })
  expect(manifest.phase).toBe("final")
  const executable = await defaultWorkArtifactPresentationDependencies.officeCliPath()
  expect(executable).toBe(path.join(root, "bin", location.target.os === "win32" ? "officecli.exe" : "officecli"))
  const runtime = officeCliRuntime(lock)
  const identity = await defaultWorkArtifactPresentationDependencies.runtimeIdentity()
  expect({ id: identity.id, version: identity.version }).toEqual({ id: "officecli", version: runtime.version })
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Source Office runtime smoke" })
    const executionAuthority = await resolveSessionExecutionAuthority({
      sessionID: session.id, projectID: Instance.project.id, expected: { kind: "conversation" },
    })
    const result = await defaultWorkArtifactPresentationDependencies.runOfficeCli({
      executionAuthority,
      args: runtime.smoke_argv,
      cwd: project.path,
      abort: AbortSignal.timeout(30_000),
      timeoutMs: 30_000,
      maxOutputBytes: 128 * 1024,
    })
    expect(result.code).toBe(0)
    expect(new TextDecoder().decode(result.stdout)).toContain(runtime.version)
  } })
}, 60_000)
