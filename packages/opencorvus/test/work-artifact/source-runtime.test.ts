import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { prepareWorkArtifactRuntime } from "../../script/prepare-work-artifact-runtime"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import { defaultOfficeRuntimeDependencies, prepareWorkArtifactRuntimeEnvironment } from "../../src/work-artifact/office-runtime-base"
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
  const executable = await defaultOfficeRuntimeDependencies.officeCliPath()
  expect(executable).toBe(path.join(root, "bin", location.target.os === "win32" ? "officecli.exe" : "officecli"))
  const runtime = officeCliRuntime(lock)
  const identity = await defaultOfficeRuntimeDependencies.runtimeIdentity()
  expect({ id: identity.id, version: identity.version }).toEqual({ id: "officecli", version: runtime.version })
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Source Office runtime smoke" })
    const executionAuthority = await resolveSessionExecutionAuthority({
      sessionID: session.id, projectID: Instance.project.id, expected: { kind: "conversation" },
    })
    const result = await defaultOfficeRuntimeDependencies.runOfficeCli({
      executionAuthority,
      args: runtime.smoke_argv,
      cwd: project.path,
      abort: AbortSignal.timeout(30_000),
      timeoutMs: 30_000,
      maxOutputBytes: 128 * 1024,
    })
    expect(result.code).toBe(0)
    expect(new TextDecoder().decode(result.stdout)).toContain(runtime.version)

    // Unix runtime pipe names must still fit when the operation's project root is deep.
    const cwd = process.platform === "win32" ? project.path : path.join(project.path, "nested-".repeat(28))
    await fs.mkdir(cwd, { recursive: true })
    const env = await prepareWorkArtifactRuntimeEnvironment(cwd)
    expect(path.resolve(cwd, env.TMPDIR!)).toBe(path.join(cwd, ".officecli-temp"))
    if (process.platform !== "win32") expect(env.TMPDIR).toBe(".officecli-temp")
    const file = path.join(cwd, "candidate.xlsx")
    const run = async (args: string[]) => {
      const command = await defaultOfficeRuntimeDependencies.runOfficeCli({
        executionAuthority,
        args: [...args, "--json"],
        cwd,
        abort: AbortSignal.timeout(30_000),
        timeoutMs: 30_000,
        maxOutputBytes: 128 * 1024,
      })
      expect(command.code).toBe(0)
      return JSON.parse(new TextDecoder().decode(command.stdout))
    }
    expect(await run(["create", file, "--type", "xlsx", "--locale", "en-US"])).toMatchObject({ success: true })
    expect(await run(["view", file, "text"])).toMatchObject({
      success: true,
      data: { sheets: [{ name: "Sheet1", rows: [] }] },
    })
  } })
}, 60_000)
