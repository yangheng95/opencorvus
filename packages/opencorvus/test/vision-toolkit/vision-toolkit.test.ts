import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Worker } from "node:worker_threads"
import type { Metadata } from "sharp"
import pixelmatch from "pixelmatch"
import { ssim } from "ssim.js"
import { PlatformCapabilitySetRegistry } from "../../src/agent/platform-capability-sets"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import { AgentToolPool } from "../../src/agent/tool-pool-contract"
import { encodeVisualDiff, VISUAL_COMPARISON_CONCURRENCY, withVisualComparison, withVisualInspection } from "../../src/browser-preview/visual/evaluate"
import { Config } from "../../src/config/config"
import { ConversationCapability } from "../../src/conversation/capability"
import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { Identifier } from "../../src/id/id"
import { PermissionAuthority } from "../../src/permission/authority"
import { permissionDescriptor } from "../../src/permission/invocation"
import { Plugin } from "../../src/plugin"
import { Instance } from "../../src/project/instance"
import { ExtensionHost } from "../../src/runtime/extension-host"
import { requireRuntimePackage } from "../../src/runtime/package-require"
import { Session } from "../../src/session"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { visibleExecutionToolIDs } from "../../src/tool/execution-surface"
import { ReadTool } from "../../src/tool/read"
import { ToolRegistry } from "../../src/tool/registry"
import { SkillTool } from "../../src/tool/skill"
import { Tool } from "../../src/tool/tool"
import { acquireProcessLock } from "../../src/util/process-lock"
import { withTimeout } from "../../src/util/await-with-timeout"
import { FifoPermitPool } from "../../src/util/queue"
import { VISION_TOOLKIT_EXTENSION_ID, VisionToolkitExtension } from "../../src/vision-toolkit/extension"
import { type DiffRegionEntry, VISION_TOOLKIT_TOOL_IDS, VisionInspectParamsSchema, VisionToolkitError } from "../../src/vision-toolkit/protocol"
import { VisionToolkitService } from "../../src/vision-toolkit/service"
import { VisionInspectTool } from "../../src/vision-toolkit/tools"
import { summarizeDiffRegions } from "../../src/vision-toolkit/diff-regions"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

type SharpFactory = typeof import("sharp", { with: { "resolution-mode": "require" } })

function getSharp(): SharpFactory {
  return requireRuntimePackage<SharpFactory>("sharp")
}

interface SyntheticRect {
  x: number
  y: number
  width: number
  height: number
  rgba: readonly [number, number, number, number]
}

async function createSyntheticPng(input: {
  width: number
  height: number
  background: readonly [number, number, number, number]
  rects: readonly SyntheticRect[]
}): Promise<Buffer> {
  const raw = Buffer.alloc(input.width * input.height * 4)
  for (let i = 0; i < raw.length; i += 4) {
    raw[i] = input.background[0]
    raw[i + 1] = input.background[1]
    raw[i + 2] = input.background[2]
    raw[i + 3] = input.background[3]
  }
  for (const rect of input.rects) {
    for (let dy = 0; dy < rect.height; dy++) {
      const py = rect.y + dy
      if (py < 0 || py >= input.height) continue
      for (let dx = 0; dx < rect.width; dx++) {
        const px = rect.x + dx
        if (px < 0 || px >= input.width) continue
        const offset = (py * input.width + px) * 4
        raw[offset] = rect.rgba[0]
        raw[offset + 1] = rect.rgba[1]
        raw[offset + 2] = rect.rgba[2]
        raw[offset + 3] = rect.rgba[3]
      }
    }
  }
  return getSharp()(raw, {
    raw: {
      width: input.width,
      height: input.height,
      channels: 4,
    },
  })
    .png()
    .toBuffer()
}

async function createSessionToolContext(agentID = "coding"): Promise<Tool.Context> {
  const session = await Session.create({ kind: "assistant", title: `vision-toolkit-${agentID}` })
  const authority = await resolveSessionExecutionAuthority({
    sessionID: session.id,
    projectID: Instance.project.id,
    expected: { kind: "conversation" },
  })
  return {
    sessionID: session.id,
    messageID: Identifier.ascending("message"),
    callID: Identifier.ascending("part"),
    agent: agentID,
    abort: new AbortController().signal,
    messages: [],
    executionAuthority: authority,
    executionSurface: Tool.executionSurface(["vision_inspect", "read"], []),
    metadata() {},
  }
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("builtin:vision-toolkit and flagship built-in skills", () => {
  test("a project with a locked image leaves comparison capacity for another project", async () => {
    await using owner = await memoryProject("locked-comparison-source")
    await using peer = await memoryProject("independent-comparison")
    const bytes = await createSyntheticPng({ width: 24, height: 19, background: [25, 76, 41, 255], rects: [] })
    const tool = await VisionInspectTool.init()
    const prepare = (directory: string) => Instance.provide({ directory, fn: async () => {
      const projectID = Instance.project.id
      const source = await AttachmentStore.write(projectID, bytes, "image/png", "sample.png")
      const ctx = await createSessionToolContext()
      const compare = (signal: AbortSignal) => Instance.provide({ directory, fn: () => tool.execute({
        action: "diff", filePath: source.url, comparePath: source.url,
      }, { ...ctx, callID: Identifier.ascending("call"), abort: signal }) })
      return { projectID, source, compare }
    } })
    const a = await prepare(owner.path), b = await prepare(peer.path)
    const name = AttachmentStore.nameFromUrl(a.source.url)!.name
    const release = await acquireProcessLock(AttachmentStore.resolveAbsolute(a.projectID, name)!, { realpath: false })
    const waiting = Promise.withResolvers<void>()
    const entered = new Set<AbortSignal>()
    const read = AttachmentStore.readReference
    const observer = spyOn(AttachmentStore, "readReference").mockImplementation((...args) => {
      const result = read(...args)
      if (args[0] === a.projectID && args[2]) entered.add(args[2])
      if (entered.size === VISUAL_COMPARISON_CONCURRENCY) waiting.resolve()
      return result
    })
    const controller = new AbortController()
    const blocked = Promise.allSettled(Array.from({ length: VISUAL_COMPARISON_CONCURRENCY }, () => a.compare(controller.signal)))
    const reason = new Error("Stop the locked comparisons")
    try {
      await Promise.race([waiting.promise, blocked.then(() => { throw new Error("Expected a locked source") })])
      const result = await b.compare(AbortSignal.timeout(15_000))
      expect(result.metadata).toMatchObject({ diffRegionCount: 0, snapshots: [
        { index: 0, source: b.source }, { index: 1, source: b.source },
      ] })
    } finally {
      controller.abort(reason)
      await blocked
      observer.mockRestore()
      await release()
    }
    for (const result of await blocked) expect(result).toMatchObject({ status: "rejected", reason })
    expect((await a.compare(AbortSignal.timeout(15_000))).metadata).toMatchObject({ ssimScore: 1 })
  }, 90_000)

  test("a locked reference yields the candidate error and retry preserves both comparison directions", async () => {
    await using project = await memoryProject("comparison-source-wait")
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init(), ctx = await createSessionToolContext()
      const projectID = Instance.project.id
      const bytes = await createSyntheticPng({ width: 28, height: 19, background: [255, 255, 255, 255], rects: [] })
      const source = await AttachmentStore.write(projectID, bytes, "image/png", "plan.png")
      const name = AttachmentStore.nameFromUrl(source.url)!.name
      const release = await acquireProcessLock(AttachmentStore.resolveAbsolute(projectID, name)!, { realpath: false })
      const compare = (filePath: string, comparePath: string, abort = ctx.abort) =>
        tool.execute({ action: "diff", filePath, comparePath }, { ...ctx, callID: Identifier.ascending("call"), abort })
      const candidate = path.join(project.path, "candidate.png")
      try {
        await expect(compare(source.url, candidate, AbortSignal.timeout(4_000))).rejects.toMatchObject({
          name: "FileNotFoundError", data: { path: candidate, message: `File not found: ${candidate}` },
        })
      } finally {
        await release()
      }
      const missing = path.join(project.path, "design", "v2", "assets", "reference.png")
      await expect(compare(missing, candidate)).rejects.toMatchObject({
        name: "FileNotFoundError", data: { path: missing, message: `File not found: ${missing}` },
      })
      await fs.writeFile(candidate, await createSyntheticPng({
        width: 28, height: 19, background: [255, 255, 255, 255],
        rects: [{ x: 8, y: 6, width: 1, height: 1, rgba: [20, 123, 193, 255] }],
      }))
      for (const [a, b, referenceRGBA, candidateRGBA] of [
        [source.url, candidate, "#FFFFFFFF", "#147BC1FF"],
        [candidate, source.url, "#147BC1FF", "#FFFFFFFF"],
      ] as const) {
        expect((await compare(a, b)).metadata).toMatchObject({
          snapshots: [{ index: 0, filePath: a }, { index: 1, filePath: b }],
          diffRegions: [{ changedPixels: 1, sample: { x: 8, y: 6, referenceRGBA, candidateRGBA } }],
        })
      }
    } })
  }, 30_000)

  test("queued comparisons and inspections share admission on cancellation and failure", async () => {
    const ready = Promise.withResolvers<void>()
    const stop = Promise.withResolvers<void>()
    const order: number[] = []
    const owners = Array.from({ length: VISUAL_COMPARISON_CONCURRENCY }, (_, i) =>
      withVisualComparison(undefined, async () => {
        order.push(i)
        if (order.length === VISUAL_COMPARISON_CONCURRENCY) ready.resolve()
        await stop.promise
        return i
      }))
    await ready.promise
    const controller = new AbortController()
    const cancelled = new Error("Cancel just the queued request")
    const failed = new Error("Failed to prepare one pair")
    const waiting = withVisualInspection(controller.signal, async () => "unexpected")
    const next = withVisualComparison(undefined, async () => {
      order.push(100)
      throw failed
    })
    const last = withVisualInspection(undefined, async () => order.push(101))
    controller.abort(cancelled)
    try {
      await expect(waiting).rejects.toBe(cancelled)
    } finally {
      stop.resolve()
    }
    await expect(next).rejects.toBe(failed)
    await expect(last).resolves.toBe(owners.length + 2)
    expect(order).toEqual([...await Promise.all(owners), 100, 101])
  })

  test("cancelling an active inspection preserves the peer comparison and a retry on the same view", async () => {
    const backing = Buffer.alloc(4 * 1024 * 512 + 7, 255)
    const data = backing.subarray(3, backing.length - 4)
    data.set([250, 250, 251, 255])
    const image = { width: 1024, height: 512, data }
    const owner = new AbortController()
    const reason = new Error("Cancel the palette request")
    const started = Promise.withResolvers<void>()
    const first = withVisualInspection(owner.signal, inspect => {
      const pending = inspect(image, 3)
      started.resolve()
      return pending
    })
    await started.promise
    const peer = withVisualComparison(undefined, compare => compare({ originalImage: image, renderedImage: image }))
    owner.abort(reason)
    await expect(first).rejects.toBe(reason)
    expect(await peer).toMatchObject({ ssimScore: 1, totalPixels: image.width * image.height })
    const retry = await withVisualInspection(undefined, inspect => inspect(image, 3))
    expect(retry.palette.map(item => item.hex)).toEqual(["#FFFFFF", "#FAFAFB"])
    expect(data.subarray(0, 4)).toEqual(Buffer.from([250, 250, 251, 255]))
  }, 30_000)

  test("cancelling one active comparison preserves the peer result and permits retry on the same samples", async () => {
    const width = 129, height = 73
    const bytes = width * height * 4
    const backing = Buffer.alloc(bytes * 2, 255)
    backing.fill(Buffer.from([0, 0, 0, 255]), bytes)
    const originalImage = { width, height, data: backing.subarray(0, bytes) }
    const renderedImage = { width, height, data: backing.subarray(bytes) }
    const controller = new AbortController()
    const reason = new Error("Cancel just this comparison")
    const started = Promise.withResolvers<void>()
    const pending = withVisualComparison(controller.signal, compare => {
      const result = compare({ originalImage, renderedImage })
      started.resolve()
      return result
    })
    await started.promise
    const peer = withVisualComparison(undefined, compare => compare({ originalImage, renderedImage: originalImage }))
    controller.abort(reason)
    await expect(pending).rejects.toBe(reason)
    expect(await peer).toMatchObject({ ssimScore: 1, totalPixels: width * height })
    const retry = await withVisualComparison(undefined, compare => compare({ originalImage, renderedImage }))
    expect(retry.ssimScore).toBeCloseTo(0.00009999, 8)
    expect(retry.diffImage.data.byteLength).toBe(bytes)
  }, 30_000)

  test("the comparison API accepts complete four-channel samples and encodes a reusable heatmap", async () => {
    const originalImage = { width: 4, height: 3, data: Buffer.alloc(48, 255) }
    const renderedImage = { width: 2, height: 2, data: Buffer.alloc(16, 255) }
    const report = await withVisualComparison(undefined, compare => compare({ originalImage, renderedImage }))
    expect(report).toMatchObject({
      dimensionsMatch: false, comparisonDimensions: { width: 4, height: 3 }, totalPixels: 12, ssimScore: 1,
    })
    const encoded = await encodeVisualDiff(report.diffImage)
    expect(await getSharp()(encoded).metadata()).toMatchObject({ width: 4, height: 3, format: "png", channels: 4 })
    await expect(withVisualComparison(undefined, compare =>
      compare({ originalImage, renderedImage: { ...renderedImage, data: Buffer.alloc(12) } })))
      .rejects.toMatchObject({ name: "VisualEvaluateError", data: { reason: expect.stringContaining("four channels") } })
    await expect(withVisualComparison(undefined, compare => compare({ originalImage, renderedImage, threshold: Number.NaN })))
      .rejects.toMatchObject({ name: "VisualEvaluateError", data: { reason: expect.stringContaining("threshold") } })
    const reason = new Error("Stop comparison")
    await expect(withVisualComparison(AbortSignal.abort(reason), compare => compare({ originalImage, renderedImage })))
      .rejects.toBe(reason)
    await expect(encodeVisualDiff(report.diffImage, AbortSignal.abort(reason))).rejects.toBe(reason)
  })

  test("repeated ink rows retain the second neighbor used to identify antialiasing", async () => {
    const width = 2, height = 26
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    const renderedImage = { ...originalImage, data: Buffer.from(originalImage.data) }
    for (let y = 0; y < height; y++) {
      const at = 4 * (y * width + 1)
      originalImage.data.fill(y % 2 ? 119 : 0, at, at + 3)
    }
    const result = await withVisualComparison(undefined, compare => compare({ originalImage, renderedImage }))
    expect(result.mismatchedPixels).toBe(14)
    const at = 4 * (3 * width + 1)
    expect([...result.diffImage.data.subarray(at, at + 4)]).toEqual([255, 255, 0, 255])
  })

  test("repeated color bands match a full perceptual pass across independent input revisions", async () => {
    const width = 53, height = 128
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4) }
    const renderedImage = { ...originalImage, data: Buffer.from(originalImage.data) }
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const at = 4 * (y * width + x)
        const band = (x + y) % 7
        originalImage.data.set([16 + 30 * band, x, 211, 255], at)
        renderedImage.data.set([x, 174, 32 * band, 41 * band], at)
      }
    }
    originalImage.data.fill(255, 4 * (width * 30 + 31), 4 * (width * 31))
    renderedImage.data.fill(0, 4 * (width * 67), 4 * (width * 67 + 22))
    for (const threshold of [0, 0.1, 1]) {
      const expected = Buffer.alloc(width * height * 4)
      const count = pixelmatch(originalImage.data, renderedImage.data, expected, width, height, { threshold })
      const result = await withVisualComparison(undefined, compare =>
        compare({ originalImage, renderedImage, threshold, includeRegions: true }))
      expect(result.diffImage.data).toEqual(expected)
      expect(result.mismatchedPixels).toBe(count)
      expect(result.regions!.exactChanges!.changedPixels).toBe(count + result.regions!.exactChanges!.unmarkedPixels)
    }
  })

  test("identical verified inputs share one decode and transfer while retaining both output labels", async () => {
    await using project = await memoryProject("comparison-inputs")
    await Instance.provide({ directory: project.path, fn: async () => {
      const image = await createSyntheticPng({
        width: 73, height: 49, background: [255, 255, 255, 255],
        rects: [{ x: 7, y: 18, width: 11, height: 9, rgba: [83, 11, 128, 245] }],
      })
      const paths = ["layout.png", "revised.png"]
      await Promise.all(paths.map(file => fs.writeFile(path.join(project.path, file), image)))
      const ctx = await createSessionToolContext(), tool = await VisionInspectTool.init()
      using decoded = spyOn(getSharp().prototype, "metadata")
      using published = spyOn(AttachmentStore, "write")
      using posts = spyOn(Worker.prototype, "postMessage")
      const result = await tool.execute({ action: "diff", filePath: paths[0]!, comparePath: paths[1]! }, ctx)
      expect(result.metadata).toMatchObject({
        snapshots: paths.map(filename => ({ filePath: filename, source: { filename } })),
        mismatchedPixels: 0, ssimScore: 1, exactChanges: { changedPixels: 0 },
      })
      expect(result.attachments![0]!.filename).toBe("layout-vs-revised.diff.png")
      const inputs = published.mock.calls.filter(([, data]) => !Buffer.isBuffer(data) && data.bytes.equals(image))
      expect(inputs.map(call => call[3])).toEqual(paths)
      expect(inputs[0]![1]).toBe(inputs[1]![1])
      expect(decoded).toHaveBeenCalledTimes(1)
      const transfers = posts.mock.calls.filter(([message]) => message?.regionTarget)
      expect(transfers).toHaveLength(1)
      expect(transfers[0]![1]).toHaveLength(1)
    } })
  }, 30_000)

  test("grid rendering shares oriented content while keeping divisions, revisions and session names distinct", async () => {
    await using project = await memoryProject("grid-reuse")
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init()
      const first = await createSessionToolContext(), second = await createSessionToolContext()
      const grid = (filePath: string, gridDivisions = 7, context = first) =>
        tool.execute({ action: "grid", filePath, gridDivisions }, { ...context, callID: Identifier.ascending("call") })
      const sharp = getSharp()
      const bytes = await sharp({ create: { width: 135, height: 91, channels: 4, background: "#334766" } })
        .withMetadata({ orientation: 6 }).png().toBuffer()
      for (const name of ["design.png", "copy.png"]) await fs.writeFile(path.join(project.path, name), bytes)
      using overlays = spyOn(sharp.prototype, "composite")
      const [a, b] = await Promise.all([grid("design.png"), grid("copy.png", 7, second)])
      expect([a, b].map(r => r.attachments![0]!.filename)).toEqual(["design.grid-7x7.png", "copy.grid-7x7.png"])
      const source = JSON.parse(a.output).snapshots[0].source
      Object.assign(a.metadata.gridTicks as object, { xPixels: [0] })
      const ticks = [0, 13, 26, 39, 52, 65, 78, 91]
      expect(b.metadata).toMatchObject({
        width: 91, height: 135, gridTicks: { xPixels: ticks }, gridImageUrl: a.metadata.gridImageUrl,
        snapshots: [{ filePath: "copy.png", source: { filename: "copy.png", url: source.url } }],
      })
      expect((await grid("design.png", 4)).metadata.gridTicks).toMatchObject({ xPixels: [0, 23, 46, 68, 91] })
      const revision = await createSyntheticPng({ width: 119, height: 51, background: [23, 57, 64, 129], rects: [] })
      await fs.writeFile(path.join(project.path, "design.png"), revision)
      expect((await grid("design.png")).metadata).toMatchObject({
        width: 119, height: 51, gridTicks: { xPixels: [0, 17, 34, 51, 68, 85, 102, 119] },
      })
      expect((await grid(source.url)).metadata).toMatchObject({
        width: 91, height: 135, gridTicks: { xPixels: ticks }, gridImageUrl: b.metadata.gridImageUrl,
      })
      expect(overlays).toHaveBeenCalledTimes(3)
      const stored = await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: b.attachments![0]!.url })
      expect(await sharp(stored.bytes).metadata()).toMatchObject({ width: 91, height: 135, format: "png" })
    } })
  }, 60_000)

  test("the last grid reader releases its visual slot after physical work and can retry", async () => {
    await using project = await memoryProject("grid-release")
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init(), ctx = await createSessionToolContext()
      const bytes = await createSyntheticPng({ width: 63, height: 39, background: [21, 77, 120, 255], rects: [] })
      const input = { action: "grid" as const, filePath: "page.png", gridDivisions: 7 }
      await fs.writeFile(path.join(project.path, input.filePath), bytes)
      const release = Promise.withResolvers<void>()
      const holders = Array.from({ length: VISUAL_COMPARISON_CONCURRENCY - 1 },
        () => withVisualComparison(undefined, () => release.promise))
      const controller = new AbortController(), reason = new Error("Cancel the last grid reader")
      const order: string[] = []
      const codec: { metadata(): Promise<Metadata> } = getSharp().prototype
      const metadata = codec.metadata
      let peer: Promise<void> | undefined
      using decode = spyOn(codec, "metadata").mockImplementationOnce(async function (this: typeof codec) {
        const physical = metadata.call(this)
        peer = withVisualComparison(undefined, async () => { order.push("comparison admitted") })
        controller.abort(reason)
        const result = await physical
        order.push("metadata ready")
        return result
      })
      try {
        await expect(tool.execute(input, { ...ctx, abort: controller.signal })).rejects.toBe(reason)
        await withTimeout(peer!, 10_000, "next visual operation")
        expect(order).toEqual(["metadata ready", "comparison admitted"])
        expect((await tool.execute(input, ctx)).metadata.gridTicks).toMatchObject({
          xPixels: [0, 9, 18, 27, 36, 45, 54, 63],
        })
      } finally {
        release.resolve()
        await Promise.allSettled([...holders, peer])
      }
    } })
  }, 60_000)

  test("comparison reuse follows verified bytes, direction and tolerance while callers own their receipts", async () => {
    await using project = await memoryProject("comparison-reuse")
    await Instance.provide({ directory: project.path, fn: async () => {
      const ctx = await createSessionToolContext(), tool = await VisionInspectTool.init()
      const compare = (filePath: string, comparePath: string, threshold?: number) =>
        tool.execute({ action: "diff", filePath, comparePath, threshold }, { ...ctx, callID: Identifier.ascending("call") })
      const png = (width: number, rects: SyntheticRect[]) =>
        createSyntheticPng({ width, height: 51, background: [255, 255, 255, 255], rects })
      const original = await png(81, [])
      const revised = await png(81, [{ x: 14, y: 7, width: 8, height: 5, rgba: [15, 81, 128, 255] }])
      for (const [file, bytes] of [["page.png", original], ["design.png", original], ["work.png", revised]] as const) {
        await fs.writeFile(path.join(project.path, file), bytes)
      }
      using posts = spyOn(Worker.prototype, "postMessage")
      const [a, b] = await Promise.all([compare("page.png", "work.png"), compare("design.png", "work.png", 0.1)])
      expect([a, b].map(r => r.attachments![0]!.filename)).toEqual(["page-vs-work.diff.png", "design-vs-work.diff.png"])
      expect(b.metadata.snapshots).toMatchObject([
        { filePath: "design.png", source: { filename: "design.png" } }, { filePath: "work.png" },
      ])
      const [left, right] = JSON.parse(a.output).snapshots
      Object.assign(a.metadata.comparisonDimensions as object, { width: 0 })
      Object.assign(a.metadata.exactChanges as object, { changedPixels: 0 })
      const canonical = await compare(left.source.url, right.source.url)
      for (const r of [b, canonical]) {
        expect(r.metadata).toMatchObject({
          comparisonDimensions: { width: 81, height: 51 }, exactChanges: { changedPixels: 40 },
          diffHeatmapUrl: a.metadata.diffHeatmapUrl,
        })
      }
      expect((await compare("page.png", "work.png", 1)).metadata).toMatchObject({
        mismatchedPixels: 0, exactChanges: { unmarkedPixels: 40 },
      })
      expect((await compare("work.png", "page.png")).metadata.diffRegions).toMatchObject([
        { sample: { referenceRGBA: "#0F5180FF", candidateRGBA: "#FFFFFFFF" } },
      ])
      await fs.writeFile(path.join(project.path, "work.png"), await png(162, []))
      expect((await compare("page.png", "work.png")).metadata).toMatchObject({
        candidate: { width: 162 }, nativeSamples: { affectedReferencePixels: 0 },
      })
      expect(posts.mock.calls.filter(([input]) => input?.regionTarget).map(([input]) => input.threshold))
        .toEqual([0.1, 1, 0.1, 0.1])

      const name = AttachmentStore.nameFromUrl(right.source.url)!.name
      const file = AttachmentStore.resolveAbsolute(Instance.project.id, name)!
      const damaged = Buffer.from(revised)
      damaged[0] = 0
      await fs.writeFile(file, damaged)
      await expect(compare(left.source.url, right.source.url)).rejects.toThrow(
        `attachment blob digest does not match canonical metadata: ${right.source.url}`,
      )
      await AttachmentStore.write(Instance.project.id, revised, "image/png", "work.png")
      expect((await compare(left.source.url, right.source.url)).metadata).toEqual(canonical.metadata)
    } })
  }, 60_000)

  test.each(["diff", "grid", "inspect"] as const)("withdrawing the first %s leaves its peer able to finish and reuse the result", async action => {
    await using project = await memoryProject("comparison-owners")
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init()
      const first = await createSessionToolContext(), peer = await createSessionToolContext()
      const blank = await createSyntheticPng({ width: 38, height: 19, background: [255, 255, 255, 255], rects: [] })
      const ink = await createSyntheticPng({ width: 38, height: 19, background: [21, 77, 120, 255], rects: [] })
      await fs.writeFile(path.join(project.path, "blank.png"), blank)
      await fs.writeFile(path.join(project.path, "ink.png"), ink)
      const input = action === "diff"
        ? { action, filePath: "blank.png", comparePath: "ink.png" }
        : action === "grid" ? { action, filePath: "ink.png", gridDivisions: 7 } : { action, filePath: "ink.png" }
      const stop = new AbortController(), reason = new Error("First reader withdrawn")
      const reading = Promise.withResolvers<void>(), joined = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
      const codec: { metadata(): Promise<Metadata> } = getSharp().prototype
      const metadata = codec.metadata, prepare = AttachmentStore.prepareContent
      using decode = spyOn(codec, "metadata").mockImplementation(async function (this: typeof codec) {
        const result = await metadata.call(this)
        reading.resolve()
        await release.promise
        return result
      })
      let candidates = 0
      using observed = spyOn(AttachmentStore, "prepareContent").mockImplementation(async (...args) => {
        const result = await prepare(...args)
        if (result.bytes.equals(ink) && ++candidates === 2) joined.resolve()
        return result
      })
      using posts = spyOn(Worker.prototype, "postMessage")
      using overlays = spyOn(getSharp().prototype, "composite")
      // Leave just the physical render and one further read slot available.
      const holders = Array.from({ length: Math.max(0, VISUAL_COMPARISON_CONCURRENCY - 2) },
        () => withVisualComparison(undefined, () => release.promise))
      const pending = [tool.execute(input, { ...first, abort: stop.signal })]
      try {
        await withTimeout(reading.promise, 10_000, "first render decode")
        const surviving = tool.execute(input, peer)
        pending.push(surviving)
        // A single-slot host admits the peer only after cancellation settles.
        if (VISUAL_COMPARISON_CONCURRENCY > 1) {
          await withTimeout(joined.promise, 10_000, "second verified input")
          const image = { width: 8, height: 7, data: Buffer.alloc(8 * 7 * 4, 255) }
          const unrelated = withVisualComparison(undefined, compare => compare({ originalImage: image, renderedImage: image }))
          expect(await withTimeout(unrelated, 10_000, "free slot while a reader waits"))
            .toMatchObject({ totalPixels: 56, ssimScore: 1 })
        }
        stop.abort(reason)
        if (VISUAL_COMPARISON_CONCURRENCY === 1) release.resolve()
        await expect(withTimeout(pending[0]!, 5_000, "first reader settlement")).rejects.toBe(reason)
        release.resolve()
        const result = await surviving
        expect((await tool.execute(input, first)).metadata).toEqual(result.metadata)
        if (action === "diff") {
          expect(result.metadata.exactChanges).toMatchObject({ changedPixels: 722 })
          expect(posts.mock.calls.filter(([input]) => input?.regionTarget)).toHaveLength(1)
        } else if (action === "inspect") {
          expect(result.metadata.palette).toMatchObject([{ hex: "#154D78", share: 1 }])
          expect(posts.mock.calls.filter(([input]) => input?.pixels)).toHaveLength(1)
        } else {
          expect(result.metadata.gridTicks).toMatchObject({ xPixels: [0, 5, 11, 16, 22, 27, 33, 38] })
          expect(overlays).toHaveBeenCalledTimes(1)
        }
      } finally {
        release.resolve()
        await Promise.allSettled([...holders, ...pending])
      }
    } })
  }, 60_000)

  test("comparison decoder errors identify each caller's candidate and the corrected pair can retry", async () => {
    await using project = await memoryProject("comparison-issues")
    await Instance.provide({ directory: project.path, fn: async () => {
      const ctx = await createSessionToolContext(), tool = await VisionInspectTool.init()
      const image = await createSyntheticPng({ width: 32, height: 19, background: [25, 76, 41, 255], rects: [] })
      await fs.writeFile(path.join(project.path, "original.png"), image)
      const compare = (comparePath: string) =>
        tool.execute({ action: "diff", filePath: "original.png", comparePath }, { ...ctx, callID: Identifier.ascending("call") })
      await Promise.all(["one.png", "two.png"].map(async file => {
        await fs.writeFile(path.join(project.path, file), image.subarray(0, 9))
        await expect(compare(file)).rejects.toMatchObject({
          name: "VisionToolkitError", code: "VISION_DECODE_FAILED", message: expect.stringContaining(file),
        })
      }))
      await fs.writeFile(path.join(project.path, "one.png"), image)
      expect((await compare("one.png")).metadata).toMatchObject({ ssimScore: 1, exactChanges: { changedPixels: 0 } })
    } })
  }, 60_000)

  test("coding comparisons locate tone and alpha corrections independently of heatmap tolerance", async () => {
    await using project = await memoryProject("tone-correction")
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init(), ctx = await createSessionToolContext()
      const source = async (rects: SyntheticRect[]) => {
        const bytes = await createSyntheticPng({ width: 256, height: 80, background: [255, 255, 255, 255], rects })
        return (await AttachmentStore.write(Instance.project.id, bytes, "image/png", "sample.png")).url
      }
      const shade: SyntheticRect = { x: 7, y: 13, width: 21, height: 11, rgba: [250, 250, 251, 255] }
      const clear: SyntheticRect = { x: 104, y: 22, width: 9, height: 8, rgba: [255, 255, 255, 0] }
      const spot: SyntheticRect = { x: 212, y: 48, width: 1, height: 1, rgba: [20, 123, 193, 255] }
      const filePath = await source([shade, clear, spot])
      const compare = async (rects: SyntheticRect[], threshold = 0.1) => {
        const result = await tool.execute({ action: "diff", filePath, comparePath: await source(rects), threshold }, ctx)
        return JSON.parse(result.output)
      }
      const draft = await compare([])
      expect(draft.diffRegions).toMatchObject([{
        changedPixels: 1, sample: { x: 212, y: 48, referenceRGBA: "#147BC1FF", candidateRGBA: "#FFFFFFFF" },
      }])
      expect(draft.exactChanges).toMatchObject({
        changedPixels: 304, alphaChangedPixels: 72, unmarkedPixels: 303,
        unmarkedRegions: [
          {
            pixels: { x: 7, y: 13, width: 21, height: 11 }, changedPixels: 231,
            sample: { x: 7, y: 13, referenceRGBA: "#FAFAFBFF", candidateRGBA: "#FFFFFFFF" },
          },
          {
            pixels: { x: 104, y: 22, width: 9, height: 8 }, changedPixels: 72,
            sample: { x: 104, y: 22, referenceRGBA: "#FFFFFF00", candidateRGBA: "#FFFFFFFF" },
          },
        ],
      })
      expect((await compare([spot], 0)).exactChanges).toMatchObject({
        changedPixels: 303, alphaChangedPixels: 72, unmarkedPixels: 72,
      })
      const diagonal = await compare([shade, clear, { ...spot, x: 244, y: 16 }])
      expect(diagonal.diffRegions).toMatchObject([{
        changedPixels: 2,
        pixels: { x: 212, y: 16, width: 33, height: 33 },
        sample: { x: 244, y: 16, referenceRGBA: "#FFFFFFFF", candidateRGBA: "#147BC1FF" },
      }])
      const separated = await compare([shade, clear, { ...spot, x: 255, y: 45 }])
      expect(separated.diffRegions.map((r: DiffRegionEntry) => r.pixels)).toEqual([
        { x: 255, y: 45, width: 1, height: 1 }, { x: 212, y: 48, width: 1, height: 1 },
      ])
      expect((await compare([shade, spot, { ...clear, rgba: [19, 20, 21, 0] }])).exactChanges).toEqual({
        changedPixels: 0, alphaChangedPixels: 0, unmarkedPixels: 0, unmarkedRegions: [], remainingUnmarkedRegions: null,
      })
    } })
  }, 60_000)

  test("a color correction keeps nested rules, touching fills and faint strokes individually addressable", async () => {
    const width = 179, height = 151
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    const renderedImage = { width, height, data: Buffer.from(originalImage.data) }
    const stroke = (x: number, y: number, w: number, h: number, color: string, reference = "#FFFFFFFF") => {
      const from = Buffer.from(reference.slice(1), "hex"), to = Buffer.from(color.slice(1), "hex")
      for (let top = y; top < y + h; top++) for (let left = x; left < x + w; left++) {
        const i = 4 * (top * width + left)
        originalImage.data.set(from, i)
        renderedImage.data.set(to, i)
      }
      return { x, y, width: w, height: h, referenceRGBA: reference, candidateRGBA: color }
    }
    const frame = [
      stroke(3, 7, 157, 1, "#183861FF"),
      stroke(3, 8, 1, 135, "#183861FF"), stroke(159, 8, 1, 135, "#183861FF"),
      stroke(3, 143, 157, 1, "#183861FF"),
    ]
    const fills = [
      stroke(54, 62, 1, 33, "#283082FF"),
      stroke(61, 62, 6, 33, "#413780FF"), stroke(67, 62, 4, 33, "#103050FF"),
      stroke(71, 62, 4, 33, "#103050FF", "#FFF299FF"),
    ]
    const faint = [stroke(82, 61, 21, 1, "#FFFFFFFE"), stroke(82, 63, 21, 1, "#FFFFFFFD")]
    const { regions } = await withVisualComparison(undefined, compare =>
      compare({ originalImage, renderedImage, includeRegions: true }))
    expect(regions?.diffRegions.map(row => row.rectangles)).toEqual([frame, fills])
    expect(regions?.exactChanges).toMatchObject({
      changedPixels: 1121, alphaChangedPixels: 42, unmarkedPixels: 42,
      unmarkedRegions: [{ changedPixels: 42, rectangles: faint }],
    })
    const corrected = Buffer.from(renderedImage.data)
    for (const row of [...regions!.diffRegions, ...regions!.exactChanges!.unmarkedRegions]) {
      for (const rect of row.rectangles!) {
        const color = Buffer.from(rect.referenceRGBA.slice(1), "hex")
        for (let y = rect.y; y < rect.y + rect.height; y++) {
          const begin = 4 * (y * width + rect.x)
          corrected.fill(color, begin, begin + 4 * rect.width)
        }
      }
    }
    expect(corrected.equals(originalImage.data)).toBe(true)
  })

  test("axes and their ticks keep a complete two-color correction in either direction", async () => {
    const size = 208
    for (const transpose of [false, true]) {
      const originalImage = { width: size, height: size, data: Buffer.alloc(size * size * 4, 255) }
      const renderedImage = { ...originalImage, data: Buffer.from(originalImage.data) }
      function paint(left: number, top: number, w: number, h: number, referenceRGBA: string, candidateRGBA = "#FFFFFFFF") {
        const [x, y, width, height] = transpose ? [top, left, h, w] as const : [left, top, w, h] as const
        const from = Buffer.from(referenceRGBA.slice(1), "hex"), to = Buffer.from(candidateRGBA.slice(1), "hex")
        for (let j = y; j < y + height; j++) {
          const start = 4 * (j * size + x)
          originalImage.data.fill(from, start, start + width * 4)
          renderedImage.data.fill(to, start, start + width * 4)
        }
        return { x, y, width, height, referenceRGBA, candidateRGBA }
      }
      function axis(x: number, color: string, tip: string) {
        const strokes = [paint(x, 5, 2, 182, color)]
        for (let i = 0; i < 7; i++) strokes.push(paint(x + 2, 16 + 24 * i, 7 + i, 2, color))
        // The last tick continues in the reference but needs a different candidate color.
        strokes.push(paint(x + 15, 160, 3, 2, color, tip))
        return strokes
      }
      const ink = axis(31, "#143256FF", "#FFF299FF")
      const faint = axis(127, "#FFFFFFFD", "#FFFFFFFE")
      const mark = paint(90, 90, 3, 2, "#663344FF")
      const highlight = paint(191, 90, 3, 2, "#FAFAFAFF")
      const { regions } = await withVisualComparison(undefined, compare =>
        compare({ originalImage, renderedImage, includeRegions: true }))
      expect(regions?.diffRegions).toMatchObject([{ sample: ink[0], rectangles: ink }, { sample: mark }])
      expect(regions?.exactChanges?.unmarkedRegions).toMatchObject([{ sample: faint[0], rectangles: faint }, { sample: highlight }])
    }
  })

  test("a color sample finds the shared interior of sloping rows past a blended edge", async () => {
    const width = 120, height = 63
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    const renderedImage = { ...originalImage, data: Buffer.from(originalImage.data) }
    const spans = [[31, 68], [29, 66], [30, 69], [28, 70], [32, 67]] as const
    for (const [i, [left, right]] of spans.entries()) {
      const row = (i + 30) * width
      const start = 4 * (row + left)
      originalImage.data.set([216, 235, 228, 255], start - 4)
      renderedImage.data.set([217, 235, 229, 255], start - 4)
      originalImage.data.fill(Buffer.from([30, 139, 98, 255]), start, 4 * (row + right))
      renderedImage.data.fill(Buffer.from([36, 142, 106, 255]), start, 4 * (row + right))
    }
    const { regions } = await withVisualComparison(undefined, compare =>
      compare({ originalImage, renderedImage, threshold: 1, includeRegions: true }))
    expect(regions?.exactChanges?.unmarkedRegions[0]).toMatchObject({
      pixels: { x: 27, y: 30, width: 43, height: 5 },
      sample: { x: 32, y: 30, width: 34, height: 5, referenceRGBA: "#1E8B62FF", candidateRGBA: "#248E6AFF" },
    })
  })

  test("adjacent inks retain distinct color pairs and the strongest patch of each pair", async () => {
    const width = 155, height = 28
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    const renderedImage = { ...originalImage, data: Buffer.from(originalImage.data) }
    function ink(x: number, y: number, w: number, h: number, referenceRGBA: string, candidateRGBA: string) {
      for (let row = y; row < y + h; row++) {
        const start = 4 * (row * width + x)
        originalImage.data.fill(Buffer.from(referenceRGBA.slice(1), "hex"), start, start + 4 * w)
        renderedImage.data.fill(Buffer.from(candidateRGBA.slice(1), "hex"), start, start + 4 * w)
      }
      return { x, y, width: w, height: h, referenceRGBA, candidateRGBA }
    }
    const dark = "#17204AFF", pale = "#FFF0B2FF"
    // Thin strokes exhaust the full cover. Two colors differ only in alpha.
    for (let i = 0; i < 12; i++) ink(3 * i, 0, 1, 12, "#0A1C3DFF", pale)
    ink(39, 1, 4, 4, dark, pale)
    const largest = ink(9, 15, 22, 9, dark, pale)
    const second = ink(45, 9, 11, 7, dark, "#FFF0B2F8")
    const third = ink(58, 11, 8, 5, "#174A1CFF", pale)
    ink(68, 11, 8, 5, "#174A1CFF", pale)
    const complete = [ink(125, 6, 7, 7, dark, pale), ink(141, 10, 6, 4, dark, "#FFF0B2F8")]
    for (const threshold of [0, 1]) {
      const { regions } = await withVisualComparison(undefined, compare =>
        compare({ originalImage, renderedImage, threshold, includeRegions: true }))
      const list = threshold ? regions!.exactChanges!.unmarkedRegions : regions!.diffRegions
      expect(list[0]!.sample).toEqual(largest)
      expect(list[0]!.additionalSamples).toEqual([second, third])
      expect(list[1]!.rectangles).toEqual(complete)
    }
  })

  test("the widest run keeps its strongest interior beside a taller single-column stroke", async () => {
    const width = 80, height = 64
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    const renderedImage = { ...originalImage, data: Buffer.from(originalImage.data) }
    function fill(x: number, w: number, h: number, red: number) {
      for (let row = height - h; row < height; row++) {
        const start = 4 * (row * width + x)
        renderedImage.data.fill(Buffer.from([red, 33, 44, 255]), start, start + w * 4)
      }
    }
    // The last two rows join across a mask boundary. The 1x64 stroke
    // beats every interior of this color, including the 4x9 overlap.
    fill(30, 1, 64, 64)
    fill(31, 1, 12, 64)
    fill(32, 2, 9, 64)
    fill(34, 6, 2, 64)
    fill(40, 8, 10, 80)
    for (let x = 0; x < 24; x += 2) fill(x, 1, 4, 120)
    const { regions } = await withVisualComparison(undefined, compare =>
      compare({ originalImage, renderedImage, threshold: 1, includeRegions: true }))
    expect(regions!.exactChanges!.unmarkedRegions[0]).toMatchObject({
      sample: { x: 40, y: 54, width: 8, height: 10, candidateRGBA: "#50212CFF" },
      additionalSamples: [{ x: 30, y: 55, width: 4, height: 9, candidateRGBA: "#40212CFF" }],
    })
  })

  test("additional samples use the slots left by complete covers and favor larger late fills", async () => {
    const width = 160, height = 20
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    const renderedImage = { ...originalImage, data: Buffer.from(originalImage.data) }
    for (let i = 0; i < 16; i++) {
      const x = i < 14 ? 5 * i : 120 + 5 * (i - 14)
      const color = Buffer.from([40 + i, 60, 70, 255])
      for (let y = 0; y < (i < 14 ? i + 2 : 2); y++) {
        const start = 4 * (y * width + x)
        renderedImage.data.fill(color, start, start + 12)
      }
    }
    const { regions } = await withVisualComparison(undefined, compare =>
      compare({ originalImage, renderedImage, threshold: 1, includeRegions: true }))
    const [many, pair] = regions!.exactChanges!.unmarkedRegions
    expect(pair!.rectangles?.map(r => r.x)).toEqual([120, 125])
    expect(many!.sample).toMatchObject({ x: 65, width: 3, height: 15 })
    expect(many!.additionalSamples?.map(r => [r.x, r.width, r.height])).toEqual(
      Array.from({ length: 8 }, (_, i) => [60 - 5 * i, 3, 14 - i]),
    )
  })

  test.each([true, false])("spare detail slots retain adjacent colors when the crowded list is marked=%s", async marked => {
    const width = 3072, height = 24
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    const renderedImage = { ...originalImage, data: Buffer.from(originalImage.data) }
    function paint(x: number, h: number, strong: boolean, shade: number) {
      const color = Buffer.from(strong ? [30 + shade, 60, 70, 255] : [250 - shade, 251, 245, 255])
      for (let y = 0; y < h; y++) {
        const start = 4 * (y * width + x)
        renderedImage.data.fill(color, start, start + 12)
      }
    }
    // Fourteen fills in one cluster and eleven independent marks.
    for (let i = 0; i < 14; i++) paint(5 * i, i + 2, marked, i)
    for (let i = 1; i < 12; i++) paint(128 * i, 2, marked, i)
    paint(1536, 4, !marked, 0)
    paint(1544, 4, !marked, 1)
    const compare = async () => {
      const { regions } = await withVisualComparison(undefined, run =>
        run({ originalImage, renderedImage, threshold: 0.1, includeRegions: true }))
      const visible = regions!.diffRegions, subtle = regions!.exactChanges!.unmarkedRegions
      const used = [...visible, ...subtle].reduce((sum, item) =>
        sum + 1 + (item.rectangles?.length ?? 0) + (item.additionalSamples?.length ?? 0), 0)
      expect(used).toBe(24)
      return marked ? [visible, subtle] as const : [subtle, visible] as const
    }
    const [crowded, pair] = await compare()
    expect(pair[0]!.rectangles?.map(box => box.x)).toEqual([1536, 1544])
    expect(crowded).toHaveLength(12)
    expect(crowded[0]!.sample).toMatchObject({ x: 65, width: 3, height: 15 })
    expect(crowded[0]!.additionalSamples?.map(box => [box.x, box.height])).toEqual(
      Array.from({ length: 9 }, (_, i) => [60 - 5 * i, 14 - i]),
    )
    for (let i = 1; i < 12; i++) paint(1536 + 128 * i, 2, !marked, i)
    expect((await compare()).map(list => list.length)).toEqual([12, 12])
  })

  test("samples stop at gaps and changes in either image, and keep the largest uniform area", async () => {
    const width = 208, height = 16
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    const renderedImage = { ...originalImage, data: Buffer.from(originalImage.data) }
    for (const [left, w, h] of [[30, 12, 9], [107, 12, 4], [176, 10, 5]] as const) {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const p = 4 * (width * (y + 2) + left + x)
        if (left === 176 && x === 3 && y === 1) continue
        originalImage.data.set([38, 116, 89, 255], p)
        if (left === 30 && y > 0 && x === 5) originalImage.data[p + 3] = 253
        if (left === 107 && y >= 2 && x === 6) renderedImage.data[p] = 246
      }
    }
    const { regions } = await withVisualComparison(undefined, compare =>
      compare({ originalImage, renderedImage, threshold: 1, includeRegions: true }))
    const samples = regions!.exactChanges!.unmarkedRegions.map(row => row.sample)
    expect(samples).toEqual([[36, 6, 9], [180, 6, 5], [107, 12, 2]].map(([x, width, height]) => ({
      x, y: 2, width, height, referenceRGBA: "#267459FF", candidateRGBA: "#FFFFFFFF",
    })))
  })

  test("samples stop at an unmarked pixel with the same color pair across three mask cells", () => {
    const width = 96, height = 3
    const original = Buffer.alloc(width * height * 4, 255)
    const rendered = Buffer.alloc(original.length, Buffer.from([15, 52, 86, 255]))
    const heatmap = Buffer.alloc(original.length)
    for (let y = 0; y < height; y++) {
      heatmap.fill(Buffer.from([255, 0, 0, 255]), 4 * (y * width + 30), 4 * (y * width + 90))
    }
    heatmap.fill(0, 4 * (width + 66), 4 * (width + 67))
    const report = summarizeDiffRegions({ width, height, original, rendered }, { width, height, pixels: rendered }, heatmap)
    expect(report.diffRegions[0]?.sample).toEqual({
      x: 30, y: 0, width: 36, height: 3, referenceRGBA: "#FFFFFFFF", candidateRGBA: "#0F3456FF",
    })
    expect(report.exactChanges?.unmarkedRegions.map(r => r.sample)).toMatchObject([
      { x: 0, y: 0, width: 30, height: 3 }, { x: 90, y: 0, width: 6, height: 3 },
    ])
  })

  test("a tight report covers the most changed pixels and breaks ties in reading order", async () => {
    const width = 768, height = 18
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    const renderedImage = { width, height, data: Buffer.from(originalImage.data) }
    const fill = (x: number, w: number) => {
      for (let y = 3; y < 13; y++) {
        const start = (y * width + x) * 4
        renderedImage.data.fill(Buffer.from([22, 37, 89, 255]), start, start + w * 4)
      }
    }
    // Four slots can add 90 pixels to the first sample, or 80 + 70 to
    // two smaller clusters. The later 70-pixel extension ties the third.
    fill(0, 28)
    for (const x of [30, 35, 40]) fill(x, 3)
    for (const [index, w] of [8, 7, 7, 5, 5, 4, 3].entries()) {
      const x = 96 * (index + 1)
      fill(x, 9)
      fill(x + 11, w)
    }
    for (const threshold of [0, 1]) {
      const { regions } = await withVisualComparison(undefined, compare =>
        compare({ originalImage, renderedImage, threshold, includeRegions: true }))
      const list = threshold ? regions!.exactChanges!.unmarkedRegions : regions!.diffRegions
      expect(list.map(r => r.changedPixels)).toEqual([370, 170, 160, 160, 140, 140, 130, 120])
      expect(list.map(r => r.sample!.x)).toEqual([0, 96, 192, 288, 384, 480, 576, 672])
      expect(list[0]!.sample).toMatchObject({ width: 28, height: 10 })
      expect(list.flatMap(r => r.rectangles ?? [])).toEqual([[96, 9], [107, 8], [192, 9], [203, 7]].map(([x, width]) => ({
        x, y: 3, width, height: 10, referenceRGBA: "#FFFFFFFF", candidateRGBA: "#162559FF",
      })))
    }
  })

  test("a detailed cluster leaves the remaining report slots for the next complete set of strokes", async () => {
    const width = 128, height = 9
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    const renderedImage = { width, height, data: Buffer.from(originalImage.data) }
    // Both sets straddle a cell boundary. The first needs 11 slots, the second exactly 10.
    for (const [left, count] of [[23, 11], [87, 10]] as const) {
      for (let x = left; x < left + count * 2; x += 2) {
        for (let y = 0; y < height; y++) renderedImage.data.set([8, 31, 53, 255], 4 * (y * width + x))
      }
    }
    const { regions } = await withVisualComparison(undefined, compare =>
      compare({ originalImage, renderedImage, includeRegions: true }))
    expect(regions?.diffRegions.map(row => row.changedPixels)).toEqual([99, 90])
    expect(regions?.diffRegions[0]?.sample).toEqual({
      x: 23, y: 0, width: 1, height, referenceRGBA: "#FFFFFFFF", candidateRGBA: "#081F35FF",
    })
    expect(regions?.diffRegions[1]?.rectangles).toEqual(Array.from({ length: 10 }, (_, i) => ({
      x: 87 + i * 2, y: 0, width: 1, height, referenceRGBA: "#FFFFFFFF", candidateRGBA: "#081F35FF",
    })))
  })

  test("translated samples keep the same regions, real diagonal links and reading order", async () => {
    const width = 291, height = 151
    const originalImage = { width, height, data: Buffer.alloc(width * height * 4, 255) }
    for (const shift of [0, 1, 15, 31]) {
      const renderedImage = { width, height, data: Buffer.from(originalImage.data) }
      const add = (x: number, y: number, gray = 0) => {
        renderedImage.data.set([gray, gray, gray, 255], 4 * ((y + shift) * width + x + shift))
      }
      // The first pair's bounding box approaches (60,60) but neither point does.
      add(31, 0)
      add(0, 31)
      add(60, 60)
      add(111, 50)
      // Only successive links of this chain fit the two-axis distance.
      add(159, 12)
      add(191, 44)
      add(223, 76)
      for (const start of [10, 74, 138, 202]) {
        for (let x = start; x < start + 22; x++) add(x, 119, 250)
      }
      const { regions } = await withVisualComparison(undefined, compare =>
        compare({ originalImage, renderedImage, includeRegions: true }))
      const box = (x: number, y: number, width: number, height: number) => ({ x: x + shift, y: y + shift, width, height })
      expect(regions?.diffRegions.map(r => [r.changedPixels, r.pixels])).toEqual([
        [3, box(159, 12, 65, 65)], [2, box(0, 0, 32, 32)],
        [1, box(111, 50, 1, 1)], [1, box(60, 60, 1, 1)],
      ])
      expect(regions?.exactChanges?.unmarkedRegions.map(r => r.pixels)).toEqual([
        box(10, 119, 22, 1), box(74, 119, 22, 1), box(138, 119, 22, 1), box(202, 119, 22, 1),
      ])
    }
  })

  test("regional summaries count all components and retain stable top entries at the reporting limit", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init(), ctx = await createSessionToolContext()
      const signal = async (count: number, shade = 255) => {
        const bytes = await createSyntheticPng({
          width: 1000, height: 128, background: [0, 0, 0, 255],
          rects: Array.from({ length: count }, (_, i) => ({
            x: 64 * i, y: 60, width: 8, height: 4, rgba: [shade, shade, shade, 255],
          })),
        })
        return (await AttachmentStore.write(Instance.project.id, bytes, "image/png", "samples.png")).url
      }
      const filePath = await signal(0)
      const compare = async (count: number) => {
        const result = await tool.execute({ action: "diff", filePath, comparePath: await signal(count) }, ctx)
        return JSON.parse(result.output)
      }
      expect(await compare(0)).toMatchObject({ diffRegionCount: 0, diffRegions: [], remainingDiffRegions: null })
      const full = await compare(12)
      expect(full).toMatchObject({ diffRegionCount: 12, remainingDiffRegions: null })
      expect(full.diffRegions).toHaveLength(12)
      expect(full.diffRegions.map((r: DiffRegionEntry) => r.sample)).toEqual(Array.from({ length: 12 }, (_, i) => ({
        x: 64 * i, y: 60, width: 8, height: 4, referenceRGBA: "#000000FF", candidateRGBA: "#FFFFFFFF",
      })))
      const more = await compare(14)
      expect(more.diffRegions).toEqual(full.diffRegions)
      expect(more).toMatchObject({
        diffRegionCount: 14,
        remainingDiffRegions: {
          count: 2, changedPixels: 64, bounds: { pixels: { x: 768, y: 60, width: 72, height: 4 } },
        },
      })
      const subtle = await tool.execute({ action: "diff", filePath, comparePath: await signal(14, 5) }, ctx)
      expect(subtle.metadata.exactChanges).toMatchObject({
        changedPixels: 448, unmarkedPixels: 448, remainingUnmarkedRegions: more.remainingDiffRegions,
      })
      const blank = await createSyntheticPng({ width: 1501, height: 193, background: [0, 0, 0, 255], rects: [] })
      const candidate = await AttachmentStore.write(Instance.project.id, blank, "image/png", "empty.png")
      const scaled = JSON.parse((await tool.execute({
        action: "diff", filePath: await signal(14), comparePath: candidate.url,
      }, ctx)).output)
      expect(scaled).toMatchObject({ dimensionsMatch: false, comparisonDimensions: { width: 1000, height: 128 }, exactChanges: null })
      expect(scaled.diffRegions[0]).toMatchObject({
        changedPixels: 32,
        pixels: { x: 0, y: 60, width: 8, height: 4 },
        candidatePixels: { x: 0, y: 90, width: 13, height: 7 },
      })
      expect(scaled.remainingDiffRegions).toMatchObject({
        count: 2, changedPixels: 64, bounds: {
          pixels: { x: 768, y: 60, width: 72, height: 4 },
          candidatePixels: { x: 1152, y: 90, width: 109, height: 7 },
        },
      })
      expect(scaled.nativeSamples).toMatchObject({
        affectedReferencePixels: 448,
        remainingRegions: scaled.remainingDiffRegions,
      })
      expect(scaled.nativeSamples.regions).toEqual(scaled.diffRegions)
    } })
  }, 60_000)

  test("native samples cover both directions of a crossed resize and preserve the caller's originals", async () => {
    const make = (width: number, height: number, rgba: string) => ({
      width, height, data: Buffer.alloc(width * height * 4, Buffer.from(rgba, "hex")),
    })
    const samples = async (originalImage: ReturnType<typeof make>, renderedImage: ReturnType<typeof make>) => {
      const report = await withVisualComparison(undefined, compare => compare({
        originalImage, renderedImage, includeRegions: true,
      }))
      return report.regions?.nativeSamples
    }
    expect(await samples(make(32, 8, "23479680"), make(8, 32, "23479680"))).toEqual({
      affectedReferencePixels: 0, regions: [], remainingRegions: null,
    })
    const reference = make(32, 8, "eeffaa00"), candidate = make(8, 32, "11665500")
    reference.data.writeUInt32BE(0x12345601, 0)
    candidate.data.writeUInt32BE(0x77777701, candidate.data.length - 4)
    expect(await samples(reference, candidate)).toMatchObject({
      affectedReferencePixels: 2,
      regions: [{
        changedPixels: 2,
        pixels: { x: 0, y: 0, width: 31, height: 8 },
        candidatePixels: { x: 0, y: 0, width: 8, height: 32 },
      }],
    })
    expect(reference.data.readUInt32BE(0)).toBe(0x12345601)
    expect(candidate.data.readUInt32BE(candidate.data.length - 4)).toBe(0x77777701)
  }, 30_000)

  test("native regions recover a faint candidate detail from both original read coordinates", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init(), reader = await ReadTool.init(), ctx = await createSessionToolContext()
      const input = async (scale: number, rects: SyntheticRect[]) => {
        const bytes = await createSyntheticPng({
          width: 64 * scale, height: 32 * scale, background: [255, 255, 255, 255], rects,
        })
        return (await AttachmentStore.write(Instance.project.id, bytes, "image/png", "reference.png")).url
      }
      const filePath = await input(1, [])
      const comparePath = await input(4, [
        { x: 40, y: 8, width: 1, height: 1, rgba: [238, 238, 238, 255] },
        { x: 43, y: 11, width: 1, height: 1, rgba: [255, 255, 255, 128] },
      ])
      const inspect = async (threshold: number) =>
        JSON.parse((await tool.execute({ action: "diff", filePath, comparePath, threshold }, ctx)).output)
      const report = await inspect(1)
      expect(report).toMatchObject({ mismatchedPixels: 0, exactChanges: null, nativeSamples: {
        affectedReferencePixels: 1, remainingRegions: null,
        regions: [{
          changedPixels: 1, pixels: { x: 10, y: 2, width: 1, height: 1 },
          candidatePixels: { x: 40, y: 8, width: 4, height: 4 },
        }],
      } })
      expect((await inspect(0)).nativeSamples).toEqual(report.nativeSamples)
      const [region] = report.nativeSamples.regions
      const files = [region.candidatePixels, region.normalized1000].map(imageRegion => ({
        ...report.snapshots[1].read, imageRegion,
      }))
      const read = await reader.execute(reader.parameters.parse({ files }), ctx)
      expect(read.attachments).toHaveLength(2)
      for (const attachment of read.attachments!) {
        const address = AttachmentStore.nameFromUrl(attachment.url)!
        const bytes = await AttachmentStore.read(Instance.project.id, address.name)
        const data = await getSharp()(bytes).ensureAlpha().raw().toBuffer()
        const values = Array.from({ length: data.length / 4 }, (_, i) => data.readUInt32BE(i * 4))
        expect(values).toEqual(expect.arrayContaining([0xeeeeeeff, 0xffffff80]))
      }
    } })
  }, 60_000)

  test("difference coordinates cover the changed column in a higher resolution candidate", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init(), reader = await ReadTool.init(), ctx = await createSessionToolContext()
      const input = async (scale: number, rects: SyntheticRect[]) => {
        const bytes = await createSyntheticPng({ width: 800 * scale, height: 140 * scale, background: [24, 24, 24, 255], rects })
        return (await AttachmentStore.write(Instance.project.id, bytes, "image/png", "line.png")).url
      }
      const filePath = await input(1, [])
      const comparePath = await input(2, [{ x: 1205, y: 0, width: 1, height: 280, rgba: [136, 136, 136, 255] }])
      const report = JSON.parse((await tool.execute({ action: "diff", filePath, comparePath }, ctx)).output)
      const [region] = report.diffRegions
      expect(region).toEqual({
        pixels: { x: 602, y: 0, width: 1, height: 140 },
        candidatePixels: { x: 1204, y: 0, width: 2, height: 280 },
        normalized1000: { x1: 753, y1: 0, x2: 754, y2: 1000 }, changedPixels: 140,
      })
      const [baseline, candidate] = report.snapshots
      const read = await reader.execute(reader.parameters.parse({ files: [
        { ...baseline.read, imageRegion: region.pixels },
        { ...candidate.read, imageRegion: region.candidatePixels },
        { ...candidate.read, imageRegion: region.normalized1000 },
      ] }), ctx)
      expect(read.metadata).toMatchObject({ snapshots: [
        { index: 0, imageRegion: { left: 602, width: 1, height: 140 } },
        { index: 1, imageRegion: { left: 1204, width: 2, height: 280 } },
        { index: 2, imageRegion: { left: 1204, width: 3, height: 280 } },
      ] })
      for (const attachment of read.attachments!.slice(1)) {
        const inspection = await tool.execute({ action: "inspect", filePath: attachment.url }, ctx)
        expect(JSON.parse(inspection.output).palette.map((item: { hex: string }) => item.hex)).toEqual(["#181818", "#888888"])
      }
    } })
  }, 60_000)

  test("even and odd analysis strides agree with the reference SSIM filter at partial boundaries", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init(), ctx = await createSessionToolContext()
      for (const [width, height] of [[389, 447], [681, 673]] as const) {
        const signal = async (phase: number) => {
          const data = new Uint8ClampedArray(width * height * 4)
          for (let i = 0; i < width * height; i++) {
            const value = (i * 13 + Math.floor(i / width) * 7 + phase) % 256
            data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = value
            data[4 * i + 3] = 255
          }
          const encoded = await getSharp()(Buffer.from(data), { raw: { width, height, channels: 4 } }).png().toBuffer()
          const source = await AttachmentStore.write(Instance.project.id, encoded, "image/png", "wave.png")
          return { image: { width, height, data }, url: source.url }
        }
        const a = await signal(0), b = await signal(19)
        const reference = ssim(a.image, b.image).mssim
        const result = await tool.execute({ action: "diff", filePath: a.url, comparePath: b.url }, ctx)
        expect(result.metadata.ssimScore).toBe(Number(reference.toFixed(4)))
      }
    } })
  }, 60_000)

  test("structural similarity measures visible luminance across narrow and interleaved signals", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init(), ctx = await createSessionToolContext()
      const signal = async (width: number, height: number, background: SyntheticRect["rgba"], rects: SyntheticRect[] = []) => {
        const bytes = await createSyntheticPng({ width, height, background, rects })
        return (await AttachmentStore.write(Instance.project.id, bytes, "image/png", "signal.png")).url
      }
      const compare = async (filePath: string, comparePath: string) => {
        const result = await tool.execute({ action: "diff", filePath, comparePath }, ctx)
        return JSON.parse(result.output).ssimScore
      }
      const black = [0, 0, 0, 255] as const, white = [255, 255, 255, 255] as const
      // For constant signals only the luminance term remains, C1 = (0.01 * 255)^2.
      for (const [w, h] of [[1, 1], [4, 70], [70, 4], [65, 47]] as const) {
        expect(await compare(await signal(w, h, black), await signal(w, h, white))).toBe(0.0001)
      }
      const gray = await signal(64, 64, [127, 127, 127, 255])
      expect(await compare(gray, await signal(64, 64, [0, 0, 0, 128]))).toBe(1)
      expect(await compare(await signal(64, 64, [255, 0, 0, 255]), await signal(64, 64, [54, 54, 54, 255]))).toBe(1)
      expect(await compare(await signal(64, 64, [0, 0, 0, 0]), await signal(64, 64, white))).toBe(1)
      const dark = await signal(64, 64, black)
      for (const phase of [0, 1, 2, 3]) {
        const stripes = Array.from({ length: 16 }, (_, i) => ({ x: 4 * i + phase, y: 0, width: 1, height: 64, rgba: white }))
        expect(await compare(dark, await signal(64, 64, black, stripes))).toBe(0)
      }
      const alternating = Array.from({ length: 64 }, (_, i) => ({ x: 2 * i, y: 0, width: 1, height: 64, rgba: white }))
      const normal = await signal(128, 64, black, alternating)
      const mirror = await signal(128, 64, white, alternating.map(rect => ({ ...rect, rgba: black })))
      const resampled = await compare(gray, normal)
      expect(resampled).toBeGreaterThan(0.95)
      expect(await compare(gray, mirror)).toBe(resampled)
    } })
  }, 60_000)

  test("inspection reads keep the selected upload names when two inputs share their bytes", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const ctx = await createSessionToolContext()
      const vision = await VisionInspectTool.init()
      const reader = await ReadTool.init()
      const bytes = await createSyntheticPng({ width: 80, height: 60, background: [146, 84, 72, 255], rects: [] })
      const original = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "source.png")
      const message = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID: ctx.sessionID, role: "user", author: "user", agent: "coding",
        model: { providerID: "local", modelID: "vision" }, time: { created: Date.now() },
      })
      const upload = async (filename: string, source = original) => {
        const file = await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: ctx.sessionID, messageID: message.id, type: "file",
          url: source.url, mime: source.mime, filename, presentation: "attachment-index",
        })
        return `attachment:${file.id}/file/0`
      }
      const filePath = await upload("draft.png")
      const comparePath = await upload("final.png")
      const inspect = await vision.execute({ action: "inspect", filePath }, ctx)
      const grid = await vision.execute({ action: "grid", filePath: comparePath }, ctx)
      const diff = await vision.execute({ action: "diff", filePath, comparePath }, ctx)
      const reads = JSON.parse(diff.output).snapshots.map((row: { read: { filePath: string } }) => row.read)
      expect(reads).toEqual([{ filePath }, { filePath: comparePath }])
      expect(JSON.parse(inspect.output).snapshots[0].read).toEqual(reads[0])
      expect(JSON.parse(grid.output).snapshots[0].read).toEqual(reads[1])
      const imageRegion = { x1: 250, y1: 200, x2: 750, y2: 800 }
      const result = await reader.execute(reader.parameters.parse({
        files: [{ ...reads[0], imageRegion }, { ...reads[1], imageRegion }],
      }), ctx)
      expect(result.attachments?.map(item => item.filename)).toEqual([
        "draft.region-20-12-40x36.png", "final.region-20-12-40x36.png",
      ])
      const broken = await AttachmentStore.write(Instance.project.id, bytes.subarray(0, 9), "image/png", "broken.png")
      const names = ["draft-error.png", "final-error.png"]
      const locators = await Promise.all(names.map(name => upload(name, broken)))
      await Promise.all(locators.map(async (filePath, i) => {
        await expect(vision.execute({ action: "inspect", filePath }, ctx)).rejects.toMatchObject({
          name: "VisionToolkitError", code: "VISION_DECODE_FAILED", message: expect.stringContaining(names[i]!),
        })
      }))
    } })
  }, 60_000)

  test("inspection, grid and comparison supply executable original reads across a workspace replacement", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const ctx = await createSessionToolContext()
      const vision = await VisionInspectTool.init()
      const reader = await ReadTool.init()
      const filePath = "signal.dat"
      const comparePath = "candidate.png"
      const original = await createSyntheticPng({ width: 32, height: 24, background: [21, 120, 66, 255], rects: [] })
      const candidate = await createSyntheticPng({ width: 32, height: 24, background: [95, 70, 45, 255], rects: [] })
      await fs.writeFile(path.join(project.path, filePath), original)
      await fs.writeFile(path.join(project.path, comparePath), candidate)
      await fs.writeFile(path.join(project.path, "region.ts"), "export const n = 1")
      const inspect = await vision.execute({ action: "inspect", filePath }, ctx)
      const grid = await vision.execute({ action: "grid", filePath, gridDivisions: 7 }, ctx)
      const diff = await vision.execute({ action: "diff", filePath, comparePath }, ctx)
      const [left, right] = JSON.parse(diff.output).snapshots
      expect(left.read).toEqual({ filePath: left.source.url, imageRegion: { x1: 0, y1: 0, x2: 1000, y2: 1000 } })
      expect(right.read).toEqual({ filePath: right.source.url })
      expect(inspect.metadata.snapshots).toMatchObject([{ read: left.read }])
      const { gridTicks, snapshots } = JSON.parse(grid.output)
      expect(gridTicks).toEqual({
        normalized1000: [0, 143, 286, 429, 571, 714, 857, 1000],
        xPixels: [0, 5, 9, 14, 18, 23, 27, 32],
        yPixels: [0, 3, 7, 10, 14, 17, 21, 24],
      })
      const gridRead = snapshots[0].read
      expect(gridRead).toEqual(left.read)

      await fs.writeFile(path.join(project.path, filePath), candidate)
      await fs.writeFile(path.join(project.path, comparePath), original)
      const { xPixels: x, yPixels: y } = gridTicks
      const crop = await reader.execute(reader.parameters.parse({
        ...gridRead, imageRegion: { x: x[2], y: y[1], width: x[6] - x[2], height: y[5] - y[1] },
      }), ctx)
      expect(crop.metadata).toMatchObject({
        source: { url: left.source.url }, imageRegion: { left: 9, top: 3, width: 18, height: 14 },
      })
      const single = await reader.execute(reader.parameters.parse(gridRead), ctx)
      const batch = await reader.execute(reader.parameters.parse({ files: [left.read, "region.ts", right.read] }), ctx)
      expect(batch.metadata).toMatchObject({ snapshots: [
        { index: 0, attachmentIndex: 0, source: { url: left.source.url }, imageRegion: { width: 32, height: 24 } },
        { index: 2, attachmentIndex: 1, source: { url: right.source.url } },
      ] })
      expect(batch.attachments?.map(file => file.url)).toEqual([single.attachments![0]!.url, right.source.url])
      const detail = AttachmentStore.nameFromUrl(single.attachments![0]!.url)!
      const decoded = await getSharp()(AttachmentStore.resolveAbsolute(Instance.project.id, detail.name)!).ensureAlpha().raw().toBuffer()
      expect(decoded.equals(await getSharp()(original).ensureAlpha().raw().toBuffer())).toBe(true)
    } })
  }, 60_000)

  test.each(["replace", "move", "directory"] as const)("a queued inspection reports the file at admission (%s)", async change => {
    await using project = await memoryProject("queued-revision")
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init()
      const ctx = await createSessionToolContext()
      const filePath = "swatch.png"
      const draw = async (red: number) => {
        const bytes = await createSyntheticPng({ width: 11, height: 9, background: [red, 81, 150, 255], rects: [] })
        await fs.writeFile(path.join(project.path, filePath), bytes)
        return bytes
      }
      await draw(51)
      const release = Promise.withResolvers<void>()
      const queued = Promise.withResolvers<void>()
      const holding = new AbortController()
      const acquire = FifoPermitPool.prototype.acquire
      let visual: FifoPermitPool | undefined
      using observed = spyOn(FifoPermitPool.prototype, "acquire").mockImplementation(function (this: FifoPermitPool, signal) {
        if (signal === holding.signal) visual = this
        const pending = acquire.call(this, signal)
        if (this === visual && this.snapshot.pending) queued.resolve()
        return pending
      })
      const holders = Array.from({ length: VISUAL_COMPARISON_CONCURRENCY },
        () => withVisualComparison(holding.signal, () => release.promise))
      const inspect = () => tool.execute({ action: "inspect", filePath }, ctx)
      const inspection = inspect()
      try {
        await withTimeout(queued.promise, 10_000, "queued inspection")
        if (change !== "replace") {
          const location = path.join(project.path, filePath)
          await fs.rename(location, location + ".old")
          if (change === "directory") await fs.mkdir(location)
          const error = change === "directory"
            ? { name: "VisionToolkitError", code: "VISION_UNSUPPORTED_MEDIA" }
            : { name: "FileNotFoundError", data: { path: location, message: `File not found: ${location}` } }
          release.resolve()
          await expect(inspection).rejects.toMatchObject(error)
          await expect(inspect()).rejects.toMatchObject(error)
          if (change === "directory") await fs.rename(location, location + ".folder")
        }
        const current = await draw(101)
        release.resolve()
        const result = await (change === "replace" ? inspection : inspect())
        expect(result.title).toBe("Inspect image swatch.png (11x9)")
        expect(result.metadata.palette).toMatchObject([{ hex: "#655196", share: 1 }])
        const source = (result.metadata.snapshots as { source: { url: string } }[])[0]!.source
        const saved = await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: source.url })
        expect(saved.bytes).toEqual(current)
      } finally {
        release.resolve()
        await Promise.allSettled([...holders, inspection])
      }
    } })
  }, 60_000)

  test("independent inspections share one measurement with separate names and palettes", async () => {
    await using project = await memoryProject("shared-vision")
    await Instance.provide({ directory: project.path, fn: async () => {
      const tool = await VisionInspectTool.init()
      const names = ["light.png", "brand.png"]
      const image = await createSyntheticPng({
        width: 42, height: 17, background: [255, 255, 255, 255],
        rects: [1, 2, 3].map(n => ({ x: n * 3, y: 1, width: n, height: 4, rgba: [250, 251, 250 + n, 255] })),
      })
      const contexts = await Promise.all(names.map(async name => {
        await fs.writeFile(path.join(project.path, name), image)
        return createSessionToolContext()
      }))
      const release = Promise.withResolvers<void>()
      const allRead = Promise.withResolvers<void>()
      const codec: { metadata(): Promise<Metadata> } = getSharp().prototype
      const metadata = codec.metadata
      using decode = spyOn(codec, "metadata").mockImplementation(async function (this: typeof codec) {
        const result = await metadata.call(this)
        await release.promise
        return result
      })
      const prepare = AttachmentStore.prepareContent
      let reads = 0
      using observed = spyOn(AttachmentStore, "prepareContent").mockImplementation(async (...args) => {
        const result = await prepare(...args)
        if (result.bytes.equals(image) && ++reads === names.length) allRead.resolve()
        return result
      })
      using posts = spyOn(Worker.prototype, "postMessage")
      using published = spyOn(AttachmentStore, "write")
      const inspect = (i: number, maxColors: number) => tool.execute({
        action: "inspect", filePath: names[i]!, maxColors,
      }, contexts[i]!)
      const pending = [inspect(0, 3), inspect(1, 4)] as const
      try {
        if (VISUAL_COMPARISON_CONCURRENCY > 1) await withTimeout(allRead.promise, 10_000, "both verified readers")
        release.resolve()
        const [left, right] = await Promise.all(pending)
        expect(left.metadata).toMatchObject({ file: names[0], snapshots: [{ source: { filename: names[0] } }] })
        expect(right.metadata).toMatchObject({ file: names[1], snapshots: [{ source: { filename: names[1] } }] })
        expect(left.metadata.palette).toHaveLength(3)
        expect(right.metadata.palette).toHaveLength(4)
        const inputs = published.mock.calls.filter(([, data]) => !Buffer.isBuffer(data) && data.bytes.equals(image))
        expect(inputs).toHaveLength(2)
        if (VISUAL_COMPARISON_CONCURRENCY > 1) expect(inputs[0]![1]).toBe(inputs[1]![1])
        Object.assign(left.metadata.background as object, { hex: "#123456" })
        expect(right.metadata.background).toMatchObject({ hex: "#FFFFFF" })
        // The worker takes ownership of the pixel buffer at dispatch.
        expect(posts.mock.calls.filter(([input]) => input?.width === 42 && input.height === 17 && "pixels" in input)).toHaveLength(1)
      } finally {
        release.resolve()
        await Promise.allSettled(pending)
      }
    } })
  }, 60_000)

  test("repeated inspections bind the requested palette, current bytes and each caller's own labels", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const ctx = await createSessionToolContext()
      const tool = await VisionInspectTool.init()
      const inspect = (filePath: string, maxColors: number) => tool.execute({ action: "inspect", filePath, maxColors }, ctx)
      const original = await createSyntheticPng({
        width: 30, height: 24, background: [255, 255, 255, 255],
        rects: [1, 2, 3, 4].map(n => ({ x: 2 * n, y: 3, width: 1, height: n, rgba: [32 * n, 0, 0, 255] })),
      })
      const replacement = await createSyntheticPng({ width: 16, height: 20, background: [0, 0, 0, 255], rects: [] })
      const target = path.join(project.path, "original.png")
      await fs.writeFile(target, original)
      await fs.writeFile(path.join(project.path, "copy.png"), original)
      const first = await inspect("original.png", 3)
      const receipt = JSON.parse(first.output)
      expect(receipt.palette).toHaveLength(3)
      const url = receipt.snapshots[0].source.url
      // A tool consumer can edit its own metadata after delivery.
      Object.assign(first.metadata.background as object, { hex: "#112233" })
      const copy = await inspect("copy.png", 16)
      expect(copy.metadata).toMatchObject({
        file: "copy.png", background: { hex: "#FFFFFF" },
        snapshots: [{ index: 0, filePath: "copy.png", source: { filename: "copy.png", url } }],
      })
      expect(copy.metadata.palette).toHaveLength(5)
      await fs.writeFile(target, replacement)
      expect((await inspect("original.png", 3)).metadata).toMatchObject({ width: 16, height: 20, background: { hex: "#000000" } })
      await fs.writeFile(target, original)
      expect((await inspect("original.png", 3)).output).toEqual(first.output)
      const location = AttachmentStore.nameFromUrl(url)!
      const changed = Buffer.from(original)
      changed[0] = 0
      await fs.writeFile(AttachmentStore.resolveAbsolute(Instance.project.id, location.name)!, changed)
      await expect(inspect(url, 3)).rejects.toThrow("attachment blob digest does not match canonical metadata")
      expect((await inspect("original.png", 3)).output).toEqual(first.output)
      expect((await inspect(url, 3)).metadata).toMatchObject({ width: 30, height: 24, background: { hex: "#FFFFFF" } })
    } })
  }, 60_000)

  test("inspection identifies broken headers and pixel streams and still reads the next oriented grayscale image", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const ctx = await createSessionToolContext()
      const tool = await VisionInspectTool.init()
      const image = await getSharp()({ create: { width: 440, height: 330, channels: 3, background: "#787878" } })
        .toColourspace("b-w").withMetadata({ orientation: 6 }).png().toBuffer()
      const inspect = async (data: Buffer, name: string) => {
        const file = await AttachmentStore.write(Instance.project.id, data, "image/png", name)
        return tool.execute({ action: "inspect", filePath: file.url }, ctx)
      }
      const truncated = image.subarray(0, image.length - 64)
      expect(await getSharp()(truncated).metadata()).toMatchObject({ width: 440, height: 330 })
      for (const [bytes, filename] of [[image.subarray(0, 9), "header.png"], [truncated, "payload.png"]] as const) {
        await expect(inspect(bytes, filename)).rejects.toMatchObject({
          name: "VisionToolkitError", code: "VISION_DECODE_FAILED", message: expect.stringContaining(filename),
        })
      }
      expect((await inspect(image, "original.png")).metadata).toMatchObject({
        width: 330, height: 440, hasAlpha: false, opaqueRatio: 1,
        background: { rgb: [120, 120, 120] }, uniqueColorBuckets: 1,
      })
    } })
  }, 60_000)

  test("ExtensionHost mounts builtin:vision-toolkit reversibly and registers the vision platform capability set", async () => {
    const standalone = ExtensionHost.create({ profile: "cli-minimal" })
    const summary = await standalone.register(VisionToolkitExtension)
    expect(summary).toEqual({
      id: "builtin:vision-toolkit",
      kind: "tool-group",
      status: "registered",
    })
    const dynamicTools = await standalone.resolveDynamicTools<{ id: string }>()
    expect(dynamicTools.map((tool) => tool.id)).toEqual(["vision_inspect"])
    expect(await standalone.unregister(VISION_TOOLKIT_EXTENSION_ID)).toBe(true)

    const capabilitySet = PlatformCapabilitySetRegistry.get(PlatformCapabilitySetRegistry.visionRef())
    expect(capabilitySet).toMatchObject({
      name: "Vision Toolkit",
      ref: {
        kind: "capability_set",
        local_ref: "vision",
        owner_ref: "tool-registry",
        source: "platform",
      },
      member_refs: VISION_TOOLKIT_TOOL_IDS.map((toolID) => ({
        kind: "tool",
        local_ref: toolID,
        owner_ref: "tool-registry",
        source: "platform",
      })),
    })

    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const host = await Plugin.extensionHost()
        expect(host.listExtensions()).toEqual(
          expect.arrayContaining([
            {
              id: "builtin:vision-toolkit",
              kind: "tool-group",
              status: "registered",
            },
          ]),
        )
        const ids = await ToolRegistry.ids()
        expect(ids).toEqual(expect.arrayContaining(["vision_inspect", "read"]))
      },
    })
  }, 60_000)

  test("vision_inspect inspect, grid, and diff produce exact bounds, WCAG contrast, grid attachments, and clustered diff regions", async () => {
    await using project = await memoryProject()
    const uiDir = path.join(project.path, "ui")
    await fs.mkdir(uiDir, { recursive: true })

    // 200x100 white canvas with a 60x40 royal-blue (#1D4ED8) card at (40, 30)
    const baselineBuffer = await createSyntheticPng({
      width: 200,
      height: 100,
      background: [255, 255, 255, 255],
      rects: [{ x: 40, y: 30, width: 60, height: 40, rgba: [29, 78, 216, 255] }],
    })
    // Candidate adds a 20x20 crimson (#DC2626) badge at (140, 60) -> 400 changed pixels
    const candidateBuffer = await createSyntheticPng({
      width: 200,
      height: 100,
      background: [255, 255, 255, 255],
      rects: [
        { x: 40, y: 30, width: 60, height: 40, rgba: [29, 78, 216, 255] },
        { x: 140, y: 60, width: 20, height: 20, rgba: [220, 38, 38, 255] },
      ],
    })

    await fs.writeFile(path.join(uiDir, "baseline.png"), baselineBuffer)
    await fs.writeFile(path.join(uiDir, "candidate.png"), candidateBuffer)
    await fs.writeFile(
      path.join(uiDir, "diagram.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#1D4ED8"/></svg>',
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const ctx = await createSessionToolContext("coding")
        const tool = await VisionInspectTool.init()

        // 1. inspect action
        const inspected = await tool.execute(
          { action: "inspect", filePath: "ui/baseline.png", maxColors: 5 },
          ctx,
        )
        expect(inspected.metadata).toMatchObject({
          action: "inspect",
          width: 200,
          height: 100,
          aspectRatio: 2,
          format: "png",
          opaqueRatio: 1,
          background: {
            hex: "#FFFFFF",
            rgb: [255, 255, 255],
          },
          contentBounds: {
            pixels: { x: 40, y: 30, width: 60, height: 40 },
            normalized1000: { x1: 200, y1: 300, x2: 500, y2: 700 },
          },
        })
        const palette = inspected.metadata.palette as Array<{
          hex: string
          share: number
          contrastVsWhite: number
          wcagAA: { onWhite: boolean; onBackground: boolean }
        }>
        expect(palette.map((entry) => ({ hex: entry.hex, share: entry.share }))).toEqual([
          { hex: "#FFFFFF", share: 0.88 },
          { hex: "#1D4ED8", share: 0.12 },
        ])
        const blueEntry = palette[1]!
        expect(blueEntry.contrastVsWhite).toBeGreaterThan(6)
        expect(blueEntry.wcagAA).toMatchObject({
          onWhite: true,
          onBackground: true,
        })

        // 2. grid action + AttachmentStore round-trip inspection
        const gridded = await tool.execute(
          { action: "grid", filePath: "ui/baseline.png", gridDivisions: 10 },
          ctx,
        )
        expect(gridded.metadata).toMatchObject({
          action: "grid",
          width: 200,
          height: 100,
          gridDivisions: 10,
          normalizedStep: 100,
          pixelStepX: 20,
          pixelStepY: 10,
        })
        expect(gridded.attachments).toHaveLength(1)
        const gridAttachment = gridded.attachments![0]!
        expect(gridAttachment).toMatchObject({
          type: "file",
          mime: "image/png",
          filename: "baseline.grid-10x10.png",
        })
        expect(gridAttachment.url.startsWith(`/attachment/${Instance.project.id}/`)).toBe(true)

        const roundTrip = await tool.execute(
          { action: "inspect", filePath: gridAttachment.url, maxColors: 6 },
          ctx,
        )
        expect(roundTrip.metadata).toMatchObject({
          action: "inspect",
          file: "baseline.grid-10x10.png",
          width: 200,
          height: 100,
        })
        expect(roundTrip.sources?.[0]).toMatchObject({
          origin: "attachment",
          provider: "opencorvus-vision-toolkit",
        })

        // 3. diff action
        const diffed = await tool.execute(
          {
            action: "diff",
            filePath: "ui/baseline.png",
            comparePath: "ui/candidate.png",
            threshold: 0.05,
          },
          ctx,
        )
        expect(diffed.metadata).toMatchObject({
          action: "diff",
          dimensionsMatch: true,
          comparisonDimensions: { width: 200, height: 100 },
          mismatchedPixels: 400,
          totalPixels: 20_000,
          pixelDiffPercent: 2,
          diffRegionCount: 1,
          diffRegions: [
            {
              pixels: { x: 140, y: 60, width: 20, height: 20 },
              normalized1000: { x1: 700, y1: 600, x2: 800, y2: 800 },
              changedPixels: 400,
            },
          ],
        })
        expect(Number(diffed.metadata.ssimScore)).toBeLessThan(1)
        expect(Number(diffed.metadata.ssimScore)).toBeGreaterThan(0.8)
        expect(diffed.attachments).toHaveLength(1)
        expect(diffed.attachments![0]).toMatchObject({
          type: "file",
          mime: "image/png",
          filename: "baseline-vs-candidate.diff.png",
        })

        // 4. Positive typed error contract mappings
        expect(VisionInspectParamsSchema.safeParse({ action: "diff", filePath: "ui/baseline.png" }).success).toBe(false)
        let missingCompareError: unknown
        try {
          await new VisionToolkitService().execute({ action: "diff", filePath: "ui/baseline.png" } as never, ctx)
        } catch (error) {
          missingCompareError = error
        }
        expect(missingCompareError).toBeInstanceOf(VisionToolkitError)
        expect((missingCompareError as VisionToolkitError).code).toBe("VISION_COMPARE_PATH_REQUIRED")

        let svgMediaError: unknown
        try {
          await tool.execute({ action: "inspect", filePath: "ui/diagram.svg" }, ctx)
        } catch (error) {
          svgMediaError = error
        }
        expect(svgMediaError).toBeInstanceOf(VisionToolkitError)
        expect((svgMediaError as VisionToolkitError).code).toBe("VISION_UNSUPPORTED_MEDIA")
      },
    })
  }, 60_000)

  test("permission boundaries classify external comparePath as read_local and enforce deny rules across comparePath and attachment locators", async () => {
    await using project = await memoryProject()
    await using externalDir = await memoryDirectory()

    const pngBytes = await createSyntheticPng({
      width: 40,
      height: 40,
      background: [255, 255, 255, 255],
      rects: [{ x: 10, y: 10, width: 20, height: 20, rgba: [16, 185, 129, 255] }],
    })
    const workspaceImage = path.join(project.path, "public.png")
    const workspaceSecret = path.join(project.path, "secret-design.png")
    const externalCandidate = path.join(externalDir.path, "outside-candidate.png")
    await fs.writeFile(workspaceImage, pngBytes)
    await fs.writeFile(workspaceSecret, pngBytes)
    await fs.writeFile(externalCandidate, pngBytes)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const internalDescriptor = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          toolName: "vision_inspect",
          args: {
            action: "diff",
            filePath: "public.png",
            comparePath: "secret-design.png",
          },
        })
        expect(internalDescriptor).toBeUndefined()

        const externalCompareDescriptor = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          toolName: "vision_inspect",
          args: {
            action: "diff",
            filePath: "public.png",
            comparePath: externalCandidate,
          },
        })
        expect(externalCompareDescriptor).toMatchObject({
          providerKind: "builtin",
          toolName: "vision_inspect",
          effectClass: "read_local",
          scope: {
            tool_name: "vision_inspect",
            effect_class: "read_local",
            resource: {
              scope_type: "filesystem",
              operation: "vision_inspect",
              paths: [await fs.realpath(externalCandidate)],
            },
          },
        })

        await Config.updateProjectPatch({
          permission_rules: {
            deny: ["vision_inspect(*secret*)", "vision_inspect(**/.opencorvus/**)"],
          },
        })
        const session = await Session.create({ kind: "assistant", title: "vision-permission-rules" })

        // Deny rule enforced on comparePath even when both files live inside workspace
        await expect(
          PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_vision_compare_deny",
              toolCallID: "call_vision_compare_deny",
              providerKind: "builtin",
              providerID: "builtin",
              toolName: "vision_inspect",
              args: {
                action: "diff",
                filePath: "public.png",
                comparePath: "secret-design.png",
              },
            },
            async () => "executed",
          ),
        ).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)

        // Deny rule enforced on AttachmentStore locators (both filePath and comparePath) via readAttachmentRuleScope
        const confidentialStored = await AttachmentStore.write(
          Instance.project.id,
          pngBytes,
          "image/png",
          "confidential-board.png",
        )
        await expect(
          PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_vision_attachment_deny",
              toolCallID: "call_vision_attachment_deny",
              providerKind: "builtin",
              providerID: "builtin",
              toolName: "vision_inspect",
              args: {
                action: "inspect",
                filePath: confidentialStored.url,
              },
            },
            async () => "executed",
          ),
        ).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
        await expect(
          PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_vision_attachment_compare_deny",
              toolCallID: "call_vision_attachment_compare_deny",
              providerKind: "builtin",
              providerID: "builtin",
              toolName: "vision_inspect",
              args: {
                action: "diff",
                filePath: "public.png",
                comparePath: confidentialStored.url,
              },
            },
            async () => "executed",
          ),
        ).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
      },
    })
  }, 60_000)

  async function visionRuntime(agentID: "coding" | "chat" | "work") {
    const config = await Config.get()
    const native = await PrimaryAssistantRegistry.get(agentID, { config })
    const runtime = sessionRuntimeFromNativeAgent(native)
    const permission = runtime.permission ?? []
    const toolIDs = visibleExecutionToolIDs({ toolIDs: [...AgentToolPool.visibleToolIDs(runtime.tools)], permission })
    return { config, runtime, permission, toolIDs }
  }

  test("native coding exposes both image inspection and source reading", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { toolIDs } = await visionRuntime("coding")
      expect(toolIDs).toEqual(expect.arrayContaining(["vision_inspect", "read"]))
    } })
  }, 60_000)

  test.each(["chat", "work"] as const)(
    "%s session discovers and progressively loads archify, open-design, nuwa, and vision-toolkit skills and references",
    async (agentID) => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const { config, runtime, permission, toolIDs } = await visionRuntime(agentID)
          const surface = await ConversationCapability.resolveSkillSurface({
            agentID,
            config,
            runtime,
            availableToolNames: toolIDs,
            scope: "session",
          })
          expect(
            surface.skills.map(({ name, enabled, skill }) => ({
              name,
              enabled,
              required: skill.required_tools,
            })),
          ).toEqual(
            expect.arrayContaining([
              { name: "archify", enabled: true, required: [] },
              { name: "open-design", enabled: true, required: [] },
              { name: "nuwa", enabled: true, required: [] },
              { name: "vision-toolkit", enabled: true, required: ["vision_inspect", "read"] },
            ]),
          )

          const session = await Session.create({ kind: "assistant", title: `${agentID} flagship skills` })
          const context: Tool.Context = {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            agent: agentID,
            abort: new AbortController().signal,
            messages: [],
            executionSurface: Tool.executionSurface(toolIDs, permission),
            metadata() {},
          }
          const loader = await SkillTool.init({ agentID, config, skillSurface: surface })

          const archifyMain = await loader.execute({ name: "archify" }, context)
          expect(archifyMain.metadata).toMatchObject({ name: "archify", agent: agentID, scope: "session" })
          const archifyViewer = await loader.execute(
            { name: "archify", file: "references/interactive-viewer-blueprint.md" },
            context,
          )
          expect(archifyViewer.metadata).toMatchObject({
            name: "archify",
            file: "references/interactive-viewer-blueprint.md",
          })
          expect(archifyViewer.output).toContain("# Archify Interactive Standalone HTML + SVG Viewer Blueprint")

          const openDesignMain = await loader.execute({ name: "open-design" }, context)
          expect(openDesignMain.metadata).toMatchObject({ name: "open-design", agent: agentID, scope: "session" })
          const openDesignCanvas = await loader.execute(
            { name: "open-design", file: "references/artboard-canvas-architecture.md" },
            context,
          )
          expect(openDesignCanvas.metadata).toMatchObject({
            name: "open-design",
            file: "references/artboard-canvas-architecture.md",
          })
          expect(openDesignCanvas.output).toContain("# Interactive Multi-Direction Artboard Canvas Blueprint")

          const nuwaMain = await loader.execute({ name: "nuwa" }, context)
          expect(nuwaMain.metadata).toMatchObject({ name: "nuwa", agent: agentID, scope: "session" })
          const nuwaCouncil = await loader.execute(
            { name: "nuwa", file: "references/decision-council-matrix.md" },
            context,
          )
          expect(nuwaCouncil.metadata).toMatchObject({
            name: "nuwa",
            file: "references/decision-council-matrix.md",
          })
          expect(nuwaCouncil.output).toContain("# Multi-Lens Decision Council Matrix")

          const visionSkill = await loader.execute({ name: "vision-toolkit" }, context)
          expect(visionSkill.metadata).toMatchObject({ name: "vision-toolkit", agent: agentID, scope: "session" })
          expect(visionSkill.output).toContain("vision_inspect")
        },
      })
    },
    60_000,
  )
})
