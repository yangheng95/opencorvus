import { describe, expect, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"
import * as nativeFiles from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Global } from "../src/global"
import { ExpertSquadRegistry } from "../src/expert-squad/registry"
import { PACKAGE_TOOL_FILES_FACADE_IMPORT, PackageToolBundle } from "../src/expert-squad/package-tool-bundle"

describe("Package tool filesystem capability", () => {
  test("compiles real source-only plugin dependencies into an executable Node tool", async () => {
    const root = await Global.createTemporaryDirectory("package-tool-source-only-")
    const repository = path.resolve(import.meta.dir, "../../..")
    const originalBuild = Bun.build.bind(Bun)
    const loadedUtilFiles: string[] = []
    const isolatedModules = path.join(root, "runtime", "node_modules", "@opencorvus-ai")
    let buildSpy: ReturnType<typeof spyOn> | undefined
    try {
      for (const [name, sourceRel] of [
        ["plugin", "packages/plugin"],
        ["util", "packages/util"],
        ["sdk", "packages/sdk/js"],
      ] as const) {
        const target = path.join(isolatedModules, name)
        await nativeFiles.mkdir(target, { recursive: true })
        await nativeFiles.copyFile(
          path.join(repository, sourceRel, "package.json"),
          path.join(target, "package.json"),
        )
        await nativeFiles.cp(path.join(repository, sourceRel, "src"), path.join(target, "src"), {
          recursive: true,
        })
      }
      const toolRoot = path.join(root, "source-probe")
      const sourcePath = path.join(toolRoot, "tools", "probe.ts")
      await nativeFiles.mkdir(path.dirname(sourcePath), { recursive: true })
      await nativeFiles.writeFile(
        sourcePath,
        `import { tool, TaskArtifactPortableSegmentSchema } from "@opencorvus-ai/plugin"
export default tool({ description: "Read a source-compiled value", args: { value: tool.schema.string() },
  async execute(args) { return TaskArtifactPortableSegmentSchema.parse(args.value) } })`,
      )
      // Delegate every build to the real compiler. Only relocate its real plugin
      // entry bytes so developer dist artifacts cannot satisfy package exports.
      buildSpy = spyOn(Bun, "build").mockImplementation((config) => {
        const pluginClosure = config.entrypoints?.some((entry) => /[\\/]plugin[\\/]src[\\/]tool\.ts$/.test(entry))
        if (!pluginClosure) return originalBuild(config)
        return originalBuild({
          ...config,
          entrypoints: [path.join(isolatedModules, "plugin", "src", "tool.ts")],
          plugins: [
            {
              name: "observe-source-dependency",
              setup(build) {
                build.onResolve({ filter: /^@opencorvus-ai\/sdk\/project-path$/ }, () => ({
                  path: path.join(isolatedModules, "sdk", "src", "project-path.ts"),
                }))
                build.onLoad({ filter: /entry-basename\.(ts|js)$/ }, (args) => {
                  loadedUtilFiles.push(args.path)
                  return undefined
                })
              },
            },
            ...(config.plugins ?? []),
          ],
        })
      })
      const prepared = await PackageToolBundle.prepare({
        packageID: "source-probe",
        packageRoot: toolRoot,
        ref: "source-probe/shared/probe",
        owner: "shared",
        sourcePath,
      })
      expect(await Promise.all(loadedUtilFiles.map((file) => nativeFiles.realpath(file)))).toEqual([
        await nativeFiles.realpath(path.join(isolatedModules, "util", "src", "entry-basename.ts")),
      ])
      const child = Bun.spawn(
        [
          "node",
          "--input-type=module",
          "-e",
          `import tool from ${JSON.stringify(pathToFileURL(prepared.bundlePath).href)}; console.log(await tool.execute({value:"source-only"}, {host:{files:{}}}))`,
        ],
        { stdout: "pipe", stderr: "pipe" },
      )
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      expect({ exitCode, stdout: stdout.trim(), stderr }).toEqual({ exitCode: 0, stdout: "source-only", stderr: "" })
    } finally {
      buildSpy?.mockRestore()
      await nativeFiles.rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  test("freezes one plugin runtime ABI across separately prepared package tools", async () => {
    const packageRoot = await Global.createTemporaryDirectory("package-tool-files-")
    try {
      const toolsRoot = path.join(packageRoot, "tools")
      const sourcePath = path.join(toolsRoot, "files-probe.ts")
      const secondSourcePath = path.join(toolsRoot, "second-probe.ts")
      await nativeFiles.mkdir(toolsRoot, { recursive: true })
      await nativeFiles.writeFile(
        sourcePath,
        `import fileSystem from "node:fs"
import { writeFile } from "node:fs/promises"
import { tool } from "@opencorvus-ai/plugin"

export default tool({
  description: "Exercise the invocation filesystem capability.",
  args: { value: tool.schema.string() },
  async execute(args) {
    await writeFile("capsule.txt", args.value)
    return await fileSystem.promises.readFile("capsule.txt", "utf8")
  },
})
`,
      )
      await nativeFiles.writeFile(
        secondSourcePath,
        `import { tool } from "@opencorvus-ai/plugin"

export default tool({
  description: "Exercise the same process plugin runtime from another package tool.",
  args: { value: tool.schema.string() },
  async execute(args) {
    return args.value
  },
})
`,
      )

      const compilationCountBefore = PackageToolBundle.processPluginRuntimeCompilationCountForTest()
      const input: PackageToolBundle.PrepareInput = {
        packageID: "files-probe",
        packageRoot,
        ref: "files-probe/shared/files-probe",
        owner: "shared",
        sourcePath,
      }
      const prepared = await PackageToolBundle.prepare(input)
      const compilationCountAfterFirstPreparation = PackageToolBundle.processPluginRuntimeCompilationCountForTest()
      const secondPrepared = await PackageToolBundle.prepare({
        packageID: "files-probe",
        packageRoot,
        ref: "files-probe/shared/second-probe",
        owner: "shared",
        sourcePath: secondSourcePath,
      })
      const repeated = await PackageToolBundle.prepare(input)
      expect(repeated).toEqual(prepared)
      expect(compilationCountAfterFirstPreparation).toBeGreaterThanOrEqual(compilationCountBefore)
      expect(compilationCountAfterFirstPreparation).toBeLessThanOrEqual(compilationCountBefore + 1)
      expect(PackageToolBundle.processPluginRuntimeCompilationCountForTest()).toBe(
        compilationCountAfterFirstPreparation,
      )
      expect(prepared.snapshot.coreImports.map(({ specifier }) => specifier)).toEqual([
        "@opencorvus-ai/plugin",
        PACKAGE_TOOL_FILES_FACADE_IMPORT,
      ])
      const [plugin, facade] = prepared.snapshot.coreImports
      if (!plugin.sha256 || !facade.sha256) throw new Error("Expected both runtime and filesystem import digests")
      expect(new Set([plugin.sha256, facade.sha256]).size).toBe(2)
      expect(secondPrepared.snapshot.coreImports).toEqual([plugin])
      expect(prepared.snapshot.files).toEqual([
        {
          path: "tools/files-probe.ts",
          extension: ".ts",
          sha256: createHash("sha256").update(await nativeFiles.readFile(sourcePath)).digest("hex"),
        },
      ])
      const firstDigest = prepared.snapshot.compiledBundleSHA256
      const secondDigest = secondPrepared.snapshot.compiledBundleSHA256
      const firstBytes = await nativeFiles.readFile(prepared.bundlePath)
      const secondBytes = await nativeFiles.readFile(secondPrepared.bundlePath)
      expect(firstDigest).toBe(createHash("sha256").update(firstBytes).digest("hex"))
      expect(secondDigest).toBe(createHash("sha256").update(secondBytes).digest("hex"))
      expect(new Set([firstDigest, secondDigest]).size).toBe(2)
    } finally {
      await nativeFiles.rm(packageRoot, { recursive: true, force: true })
    }
  })

  test("compiles every repository package-tool closure through the current plugin runtime", async () => {
    const expectedBundles: Array<[string, number]> = [
      ["expert-squads/builtin/frontend-innovate", 1],
      ["expert-squads/builtin/frontend-replica", 2],
    ]
    const loadedBundles: Array<[string, number]> = []
    for (const [relativeRoot] of expectedBundles) {
      const loaded = await ExpertSquadRegistry.loadSourcePackage(
        path.resolve(import.meta.dir, `../../..`, relativeRoot),
      )
      loadedBundles.push([relativeRoot, loaded.packageToolBundles.size])
    }
    expect(loadedBundles).toEqual(expectedBundles)
  })
})
