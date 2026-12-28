import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  artifactExecutableName,
  artifactExternalModules,
  artifactPinnedNodeRuntimeExecutable,
  artifactRuntimeNodeModules,
  buildArtifactBrowserNodeBundle,
} from "../../script/build-artifact"
import {
  copyRuntimeNodeModules,
  validatePackagedRuntimeNodeModules,
  writePackagedRuntimePackageJson,
} from "../../script/build-runtime-node-modules"
import { BrowserRuntime } from "../../src/browser/runtime"
import { packagedBrowserNodeRuntimePaths, resolveBrowserNodeSidecarRuntime } from "../../src/browser/runtime/node-sidecar"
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

test("source browser runtime resolves the development package", async () => {
  const source = path.resolve(import.meta.dir, "../../node_modules/playwright")
  const runtime = await resolveBrowserNodeSidecarRuntime()
  expect(runtime.packaged).toBe(false)
  expect(await fs.realpath(runtime.playwrightRequirePath)).toBe(await fs.realpath(path.join(source, "index.js")))
  expect(await BrowserRuntime.resolvePlaywrightEntry()).toBe(path.join(source, "index.mjs"))
})

test("packaged Node loads both Playwright entries from the same pinned root packages", async () => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc browser runtime ")))
  try {
    const root = path.resolve(import.meta.dir, "../..")
    const target = { os: process.platform, arch: process.arch }
    const outdir = path.join(directory, "installed app")
    const execPath = path.join(outdir, artifactExecutableName())
    const paths = packagedBrowserNodeRuntimePaths({ execPath })
    const browserDir = path.dirname(paths.nodeExecutable)
    const modules = artifactRuntimeNodeModules(target).filter(
      ({ name }) => name === "playwright" || name === "playwright-core",
    )
    await writePackagedRuntimePackageJson({ name: pkg.name, version: pkg.version, target, outdir })
    await writePackagedRuntimePackageJson({ name: "browser-runtime-node", version: pkg.version, target, outdir: browserDir })
    await copyRuntimeNodeModules(target, outdir, root, modules)
    const packages = await validatePackagedRuntimeNodeModules({ runtimeRoot: outdir, target, modules })
    for (const name of ["playwright", "playwright-core"] as const) {
      const source = path.join(outdir, "node_modules", name)
      expect(packages).toContainEqual({ packageName: name, source })
      const manifest = await Bun.file(path.join(source, "package.json")).json()
      expect(manifest).toMatchObject({ name, version: pkg.dependencies[name] })
    }
    const node = artifactPinnedNodeRuntimeExecutable(path.resolve(root, "../channel-runtime"), target)
    await fs.copyFile(node, paths.nodeExecutable)
    if (process.platform !== "win32") await fs.chmod(paths.nodeExecutable, 0o755)
    const runtime = await resolveBrowserNodeSidecarRuntime({ execPath })
    const playwright = path.join(outdir, "node_modules", "playwright")
    expect(runtime).toEqual({
      packaged: true,
      nodeExecutable: paths.nodeExecutable,
      playwrightRequirePath: path.join(playwright, "index.js"),
    })

    // Keep the resolver probe outside the distribution so it cannot rely on sibling node_modules.
    for (const [source, destination] of [
      ["src/browser-use/worker-entry.ts", paths.workerBundle],
      ["src/browser/runtime/index.ts", path.join(directory, "runtime.mjs")],
    ]) {
      const build = await buildArtifactBrowserNodeBundle({ entrypoint: path.join(root, source) })
      expect(build.success, build.logs.map(log => log.message).join("\n")).toBe(true)
      await Bun.write(destination, build.outputs[0])
    }
    const options = {
      cwd: directory,
      env: { ...process.env, OPENCORVUS_BROWSER_NODE_PACKAGED: "1" },
      timeout: 20_000,
    }
    const worker = Bun.spawnSync([runtime.nodeExecutable, paths.workerBundle], {
      ...options,
      stdin: Buffer.from(JSON.stringify({ type: "request", id: "health", ownerKey: "package", method: "ping" }) + "\n"),
    })
    expect(worker.exitCode, worker.stderr.toString()).toBe(0)
    expect(JSON.parse(worker.stdout.toString())).toMatchObject({
      type: "response", id: "health", ok: true, result: { ok: true, pid: worker.pid },
    })

    const probe = `
      import { createRequire } from "node:module"
      import { pathToFileURL } from "node:url"
      import { BrowserRuntime } from "./runtime.mjs"
      const entry = await BrowserRuntime.resolvePlaywrightEntry()
      const require = createRequire(entry)
      const cjs = require(process.argv[1])
      const esm = await import(pathToFileURL(entry).href)
      console.log(JSON.stringify({
        entry, version: require("./package.json").version,
        core: require.resolve("playwright-core/package.json"),
        browser: cjs.chromium.name(), shared: cjs.chromium === esm.chromium,
      }))
    `
    const child = Bun.spawnSync(
      [runtime.nodeExecutable, "--input-type=module", "-e", probe, runtime.playwrightRequirePath],
      options,
    )
    expect(child.exitCode, child.stderr.toString()).toBe(0)
    expect(JSON.parse(child.stdout.toString())).toEqual({
      entry: path.join(playwright, "index.mjs"),
      version: pkg.dependencies.playwright,
      core: path.join(outdir, "node_modules", "playwright-core", "package.json"),
      browser: "chromium",
      shared: true,
    })
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
}, 60_000)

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
