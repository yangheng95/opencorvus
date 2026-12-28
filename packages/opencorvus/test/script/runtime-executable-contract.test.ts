import { expect, test } from "bun:test"
import nodefs from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  artifactEmbeddedExecutablePaths,
  discoverArtifactBinaryPaths,
  inspectArtifactExecutableClosure,
  normalizeArtifactExecutablePermissions,
} from "../../script/runtime-executable-contract"
import { artifactCompileDefines, artifactEmbeddedExecutableRelativePaths, artifactEntrypoints } from "../../script/build-artifact"
import { workerURL } from "../../src/runtime/compiled-binary"

test("source runtime resolves the script worker to its TypeScript module", () => {
  expect(workerURL("script").href).toBe(new URL("../../src/tool/run-script-worker.ts", import.meta.url).href)
})

test("artifact builds project one shared compiled execution identity", async () => {
  expect(
    artifactCompileDefines({
      version: "1.2.3",
      channel: "test",
      libc: "'glibc'",
      embeddedEnv: "undefined",
    }),
  ).toEqual({
    OPENCORVUS_COMPILED_BINARY: "true",
    OPENCORVUS_VERSION: "'1.2.3'",
    OPENCORVUS_CHANNEL: "'test'",
    OPENCORVUS_LIBC: "'glibc'",
    OPENCORVUS_EMBEDDED_ENV: "undefined",
  })
  for (const buildScript of ["build.ts"]) {
    const source = await fs.readFile(path.resolve(import.meta.dir, "../../script", buildScript), "utf8")
    expect(source).toContain("define: artifactCompileDefines({")
  }
})

test("both standalone launchers embed the script, lookup, comparison and digest workers", () => {
  const workers = ["./src/tool/run-script-worker.ts", "./src/util/which-worker.ts",
    "./src/browser-preview/visual/compare-worker.ts", "./src/task-artifact/digest-worker.ts"]
  expect({
    cli: artifactEntrypoints("cli"),
    overlay: artifactEntrypoints("overlay-server"),
  }).toEqual({
    cli: ["./src/launcher.ts", ...workers],
    overlay: ["./src/overlay-launcher.ts", ...workers],
  })
})

test.each(["cli", "overlay-server"] as const)("standalone %s runs lookup, comparison and isolated script workers", async flavor => {
  const root = path.resolve(import.meta.dir, "../..")
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-worker-"))
  const windows = process.platform === "win32"
  const system = windows ? path.join(process.env.SystemRoot!, "System32") : "/bin"
  const program = windows ? "cmd.exe" : "sh"
  const outfile = path.join(directory, windows ? "probe.exe" : "probe")
  try {
    await Bun.build({
      entrypoints: artifactEntrypoints(flavor).map(entry => path.resolve(root, entry)),
      compile: { outfile, autoloadBunfig: false, autoloadDotenv: false },
      tsconfig: path.join(root, "tsconfig.json"),
      define: artifactCompileDefines({ version: "1.0.0", channel: "test", libc: "", embeddedEnv: "undefined" }),
      plugins: [{
        name: "standalone-worker-probe",
        setup(build) {
          build.onLoad({ filter: /[\\/]src[\\/](overlay-)?launcher\.ts$/ }, () => ({
            loader: "ts",
            contents: `
              import { Worker } from "node:worker_threads"
              import { workerURL } from "./runtime/compiled-binary"
              import { compiledScriptModule } from "./tool/run-script-module"
              import { whichAsync } from "./util/which"
              import { withVisualComparison, withVisualInspection } from "./browser-preview/visual/evaluate"
              const found = await whichAsync(${JSON.stringify(program)})
              const sample = { width: 2, height: 3, data: Buffer.alloc(24, 255) }
              const report = await withVisualComparison(undefined, compare => compare({ originalImage: sample, renderedImage: sample }))
              sample.data.set([251, 252, 253, 255], 0)
              const { palette } = await withVisualInspection(undefined, inspect => inspect(sample, 3))
              const wasmModule = await compiledScriptModule()
              const scripts = await Promise.all(["read", "vision_inspect"].map(name => new Promise((resolve, reject) => {
                const thread = new Worker(workerURL("script"), {
                  workerData: {
                    wasmModule, deadlineAt: Date.now() + 30_000, availableTools: [{ name, source: "builtin" }],
                    unavailableTools: [],
                    code: "globalThis.round = (globalThis.round ?? 0) + 1; return [round, tools.available()[0].name]",
                  },
                })
                let outcome
                thread.on("message", m => { if (m.kind === "outcome") outcome = m.outcome })
                thread.once("error", reject)
                thread.once("exit", code => {
                  if (code === 0 && outcome?.kind === "json") resolve(JSON.parse(outcome.raw))
                  else reject(new Error(JSON.stringify({ code, outcome })))
                })
              })))
              console.log(JSON.stringify([found.toLowerCase(), report.ssimScore, report.diffImage.data.length, palette.map(entry => entry.hex), scripts]))
            `,
          }))
        },
      }],
    })
    const probe = Bun.spawn([outfile], {
      cwd: directory,
      env: { ...process.env, PATH: system },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [code, stdout, stderr] = await Promise.all([
      probe.exited, new Response(probe.stdout).text(), new Response(probe.stderr).text(),
    ])
    expect(code, stderr).toBe(0)
    expect(JSON.parse(stdout)).toEqual([
      path.join(system, program).toLowerCase(), 1, 24, ["#FFFFFF", "#FBFCFD"], [[1, "read"], [1, "vision_inspect"]],
    ])
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
}, 120_000)

test("runtime executable discovery reads native binaries below a namespaced long path", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-runtime-contract-"))
  const deepDirectory = path.join(root, ...Array.from({ length: 12 }, (_, index) => `payload-segment-${index}-abcdef`))
  const magicBinary = path.join(deepDirectory, "runtime-binary")
  const extensionBinary = path.join(deepDirectory, "native-addon.node")

  try {
    await fs.mkdir(path.toNamespacedPath(deepDirectory), { recursive: true })
    await fs.writeFile(path.toNamespacedPath(magicBinary), Buffer.from([0x4d, 0x5a, 0, 0]))
    await fs.writeFile(path.toNamespacedPath(extensionBinary), Buffer.from("native addon"))

    expect(await discoverArtifactBinaryPaths(root)).toEqual([extensionBinary, magicBinary].sort((a, b) => a.localeCompare(b)))
  } finally {
    await fs.rm(path.toNamespacedPath(root), { recursive: true, force: true })
  }
})

test("embedded executable paths project host and package OS aliases", () => {
  const windows = ["opencorvus.exe", "bin/rg.exe", "bin/opencorvus-project-index.exe", "bin/officecli.exe", "browser-runtime-node/node.exe", "opencorvus-process-supervisor.exe"]
  const posix = ["opencorvus", "bin/rg", "bin/opencorvus-project-index", "bin/officecli", "browser-runtime-node/node"]
  const root = path.resolve(os.tmpdir(), "artifact-path-contract")
  for (const platform of ["win32", "windows", "windows-x64", "linux", "darwin"]) {
    const expected = platform === "linux" || platform === "darwin" ? posix : windows
    expect(artifactEmbeddedExecutableRelativePaths(platform).map((entry) => entry.replaceAll("\\", "/"))).toEqual(expected)
    expect(artifactEmbeddedExecutablePaths(root, platform)).toEqual(expected.map((entry) => path.join(root, entry)))
  }
})

test("runtime executable discovery retries one transient artifact visibility gap", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-runtime-contract-"))
  const candidate = path.join(root, "runtime-binary")
  await fs.writeFile(candidate, Buffer.from([0x4d, 0x5a, 0, 0]))
  const originalOpen = nodefs.promises.open
  let attempts = 0
  nodefs.promises.open = (async (...args: Parameters<typeof nodefs.promises.open>) => {
    if (String(args[0]) === path.toNamespacedPath(candidate) && attempts++ === 0) {
      const error = new Error("transient artifact visibility gap") as NodeJS.ErrnoException
      error.code = "ENOENT"
      throw error
    }
    return originalOpen(...args)
  }) as typeof nodefs.promises.open
  try {
    await expect(discoverArtifactBinaryPaths(root)).resolves.toEqual([candidate])
    expect(attempts).toBe(2)
  } finally {
    nodefs.promises.open = originalOpen
    await fs.rm(path.toNamespacedPath(root), { recursive: true, force: true })
  }
})

test.each(["win32", "windows", "windows-x64"])("Windows permission normalization validates the complete embedded executable set for %s", async (platform) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-runtime-contract-"))
  const executables = artifactEmbeddedExecutablePaths(root, platform)
  for (const executable of executables) {
    await fs.mkdir(path.dirname(executable), { recursive: true })
    await fs.writeFile(executable, Buffer.from([0x4d, 0x5a, 0, 0]))
  }
  try {
    const normalized = await normalizeArtifactExecutablePermissions({ root, os: platform })
    expect(normalized).toEqual(executables.toSorted((left, right) => left.localeCompare(right)))
    await expect(Promise.all(normalized.map((executable) => fs.stat(executable).then((entry) => entry.isFile())))).resolves.toEqual(
      normalized.map(() => true),
    )
    const closure = await inspectArtifactExecutableClosure({ root, os: platform })
    expect(closure.map((entry) => ({ path: path.relative(root, entry.path).replaceAll("\\", "/"), kind: entry.kind }))).toEqual([
      { path: "bin/officecli.exe", kind: "executable" },
      { path: "bin/opencorvus-project-index.exe", kind: "executable" },
      { path: "bin/rg.exe", kind: "executable" },
      { path: "browser-runtime-node/node.exe", kind: "executable" },
      { path: "opencorvus-process-supervisor.exe", kind: "executable" },
      { path: "opencorvus.exe", kind: "executable" },
    ])
  } finally {
    await fs.rm(path.toNamespacedPath(root), { recursive: true, force: true })
  }
})

test.skipIf(process.platform === "win32")(
  "POSIX permission normalization keeps executables 0755 and shared libraries 0644",
  async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-runtime-contract-"))
  const explicit = artifactEmbeddedExecutablePaths(root, "linux")
  const sharedLibrary = path.join(root, "native", "renderer.node")
  const dataFile = path.join(root, "data", "runtime.json")
  try {
    for (const executable of explicit) {
      await fs.mkdir(path.dirname(executable), { recursive: true })
      await fs.writeFile(executable, Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
      await fs.chmod(executable, 0o600)
    }
    await fs.mkdir(path.dirname(sharedLibrary), { recursive: true })
    await fs.writeFile(sharedLibrary, Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
    await fs.chmod(sharedLibrary, 0o755)
    await fs.mkdir(path.dirname(dataFile), { recursive: true })
    await fs.writeFile(dataFile, "{}")
    await fs.chmod(dataFile, 0o777)

    await normalizeArtifactExecutablePermissions({ root, os: "linux" })
    const closure = await inspectArtifactExecutableClosure({ root, os: "linux" })
    expect(
      closure.map((file) => ({
        path: path.relative(root, file.path).replaceAll("\\", "/"),
        kind: file.kind,
        mode: file.mode,
      })),
    ).toEqual([
      ...explicit.map((file) => ({
        path: path.relative(root, file).replaceAll("\\", "/"),
        kind: "executable" as const,
        mode: 0o755,
      })),
      { path: "native/renderer.node", kind: "shared_library" as const, mode: 0o644 },
    ].sort((left, right) => left.path.localeCompare(right.path)))
    expect({
      root: (await fs.stat(root)).mode & 0o777,
      dataDirectory: (await fs.stat(path.dirname(dataFile))).mode & 0o777,
      dataFile: (await fs.stat(dataFile)).mode & 0o777,
    }).toEqual({ root: 0o755, dataDirectory: 0o755, dataFile: 0o644 })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
  },
)
