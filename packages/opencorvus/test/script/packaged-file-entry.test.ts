import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { artifactExternalModules, artifactRuntimeNodeModules } from "../../script/build-artifact"
import {
  copyRuntimeNodeModules,
  validatePackagedRuntimeNodeModules,
  writePackagedRuntimePackageJson,
} from "../../script/build-runtime-node-modules"
import pkg from "../../package.json"

test.each([
  { os: "darwin", arch: "arm64" },
  { os: "darwin", arch: "x64" },
  { os: "linux", arch: "arm64" },
  { os: "linux", arch: "x64" },
  { os: "linux", arch: "arm64", abi: "musl" as const },
  { os: "linux", arch: "x64", abi: "musl" as const },
  { os: "win32", arch: "x64" },
])("file identity ships the native binding for $os-$arch", (target) => {
  expect(artifactRuntimeNodeModules(target)).toContainEqual({
    name: "koffi", runtimeDependencies: [`@koromix/koffi-${target.os}-${target.arch}`],
  })
})

test("a compiled host resolves a physical entry using the packaged native binding", async () => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-file-entry-")))
  try {
    const root = path.resolve(import.meta.dir, "../..")
    const target = { os: process.platform, arch: process.arch }
    const outdir = path.join(directory, "app")
    const outfile = path.join(outdir, process.platform === "win32" ? "file-entry.exe" : "file-entry")
    const modules = artifactRuntimeNodeModules(target).filter(item => item.name === "koffi")
    await writePackagedRuntimePackageJson({ name: "file-entry", version: pkg.version, target, outdir })
    await copyRuntimeNodeModules(target, outdir, root, modules)
    await validatePackagedRuntimeNodeModules({ runtimeRoot: outdir, target, modules })
    const build = await Bun.build({
      entrypoints: [path.join(root, "test/fixture/packaged-file-entry.ts")],
      compile: { outfile, autoloadBunfig: false, autoloadDotenv: false, autoloadPackageJson: true },
      tsconfig: path.join(root, "tsconfig.json"),
      external: artifactExternalModules(),
    })
    expect(build.success, build.logs.map(log => log.message).join("\n")).toBe(true)
    const file = path.join(directory, process.platform === "win32" ? "file name.md" : "file\\name.md")
    const content = "physical file\n"
    await fs.writeFile(file, content)
    const child = Bun.spawn([outfile, file], { cwd: directory, stdout: "pipe", stderr: "pipe" })
    const timeoutMs = 30_000
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      child.kill()
    }, timeoutMs)
    const [code, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]).finally(() => clearTimeout(timer))
    if (expired) throw new Error(`Packaged file-entry timed out after ${timeoutMs}ms (exit ${code}): ${stderr}\n${stdout}`)
    expect(code, stderr).toBe(0)
    expect(JSON.parse(stdout)).toEqual({ address: path.toNamespacedPath(file), physical: file, content })
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
}, 120_000)
