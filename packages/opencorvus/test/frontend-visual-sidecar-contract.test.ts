import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import which from "which"
import { FrontendReferenceComparisonCaptureToolInputSchema, FrontendRenderReviewCaptureToolInputSchema } from "../src/frontend-design/schema"
import { runHostBrowserNodeSidecar } from "../src/browser/runtime/node-executor"
import {
  FrontendVisualEvidencePageValidationError,
  frontendVisualEvidencePageValidationFailureResult,
  frontendVisualEvidenceToolchainFailureResult,
  materializeFrontendCaptureVisualEvidenceTool,
} from "../src/frontend-design/output-tools"

type Capture = ReturnType<typeof materializeFrontendCaptureVisualEvidenceTool>
type ReferenceInput = ReturnType<typeof FrontendReferenceComparisonCaptureToolInputSchema.parse>
type ReviewInput = ReturnType<typeof FrontendRenderReviewCaptureToolInputSchema.parse>
type CaptureExecutor<T> = Extract<Capture["execute"], (value: T, options: never) => unknown>

function executeCapture(capture: Capture, input: ReferenceInput | ReviewInput, toolCallId: string) {
  const options = { toolCallId, messages: [], context: {} }
  if (input.kind === "reference_comparison") {
    const execute = capture.execute as CaptureExecutor<ReferenceInput>
    return execute(input, options)
  }
  const execute = capture.execute as CaptureExecutor<ReviewInput>
  return execute(input, options)
}

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })))
})

describe("Frontend visual sidecar contract", () => {
  test("capture schema preserves neutral raster paths as explicit output authority", () => {
    for (const name of ["desktop-1440x900.png", "original.png", "reference.png"]) {
      const screenshot = `visual-html-skeleton/${name}`
      const input = FrontendRenderReviewCaptureToolInputSchema.parse({
        kind: "render_review", id: "desktop", rendered_entrypoint: "visual-html-skeleton/index.html",
        screenshot_artifact: screenshot, viewport: { width: 1440, height: 900 },
        capture_mode: "viewport",
      })
      expect(input.screenshot_artifact).toBe(screenshot)
    }
  })

  test("capture reports an exact source and output alias as a path contract error", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-capture-alias-"))
    temporaryDirectories.push(directory)
    await fs.mkdir(path.join(directory, "visual-html-skeleton"))
    await fs.writeFile(path.join(directory, "visual-html-skeleton/index.html"), "<!doctype html><title>source</title>")
    await fs.writeFile(path.join(directory, "visual-html-skeleton/desktop.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF9sAAAAASUVORK5CYII=", "base64"))
    const capture = materializeFrontendCaptureVisualEvidenceTool({ mode: "reference_parity", artifactRoot: directory, workspaceRoot: directory, taskID: "capture-alias" })
    const input = FrontendReferenceComparisonCaptureToolInputSchema.parse({
      kind: "reference_comparison", id: "alias", rendered_entrypoint: "visual-html-skeleton/index.html",
      screenshot_artifact: "visual-html-skeleton/desktop.png", source_reference_artifact: "visual-html-skeleton/desktop.png",
      viewport: { width: 1440, height: 900, label: "desktop" }, location_hash: "",
      capture_mode: "viewport",
    })
    const result = await executeCapture(capture, input, "alias")
    expect(result).toBe("Error: screenshot_artifact must have a distinct path from the declared source_reference_artifact.")
  })

  test("capture returns the Task containment error for an external output junction", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-capture-path-"))
    temporaryDirectories.push(directory)
    const artifactRoot = path.join(directory, "task")
    const skeleton = path.join(artifactRoot, "visual-html-skeleton")
    const outside = path.join(directory, "outside")
    await fs.mkdir(skeleton, { recursive: true })
    await fs.mkdir(outside)
    await fs.writeFile(path.join(skeleton, "index.html"), "<!doctype html><title>source</title>")
    await fs.symlink(outside, path.join(skeleton, "output"), "junction")
    const capture = materializeFrontendCaptureVisualEvidenceTool({ mode: "greenfield_original", artifactRoot, workspaceRoot: directory, taskID: "capture-path" })
    const input = FrontendRenderReviewCaptureToolInputSchema.parse({
      kind: "render_review", id: "path", rendered_entrypoint: "visual-html-skeleton/index.html",
      screenshot_artifact: "visual-html-skeleton/output/new/desktop.png", viewport: { width: 1440, height: 900, label: "desktop" }, location_hash: "",
      capture_mode: "viewport",
    })
    const result = await executeCapture(capture, input, "path")
    expect(result).toBe("Error: screenshot_artifact output parent must resolve inside the Task visual-html-skeleton root.")
  })

  test("delivers the sole payload and Playwright module authorities through argv", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-frontend-sidecar-"))
    temporaryDirectories.push(directory)
    const playwrightModule = path.join(directory, "playwright.cjs")
    await fs.writeFile(playwrightModule, 'module.exports = { chromium: { authority: "exact-playwright" } }\n')
    const nodeExecutable = which.sync("node")
    if (!nodeExecutable) throw new Error("Node executable required for the sidecar")

    const run = await runHostBrowserNodeSidecar<{
      payload: { authority: string }
      playwrightAuthority: string
    }>(directory, {
      runtime: { nodeExecutable, playwrightRequirePath: playwrightModule, packaged: false },
      script: String.raw`
const { chromium } = require(process.argv[3]);
const payload = JSON.parse(Buffer.from(process.argv[2], "base64").toString("utf8"));
process.stdout.write(JSON.stringify({ payload, playwrightAuthority: chromium.authority }));
`,
      payload: { authority: "exact-payload" },
      inactivityTimeoutMs: 10_000,
      label: "frontend visual sidecar argv contract",
    })

    expect(run.result).toEqual({
      payload: { authority: "exact-payload" },
      playwrightAuthority: "exact-playwright",
    })
  })

  test("returns one stable bounded-retry infrastructure failure contract", () => {
    const first = JSON.parse(frontendVisualEvidenceToolchainFailureResult(new Error("renderer transport failed")))
    const repeated = JSON.parse(frontendVisualEvidenceToolchainFailureResult(new Error("renderer transport failed")))

    expect(first).toEqual(repeated)
    expect(first).toMatchObject({
      ok: false,
      error: {
        code: "frontend_visual_evidence_toolchain_unavailable",
        message: "renderer transport failed",
        retry: "retry_once_after_concrete_correction",
      },
    })
    expect(first.error.signature).toMatch(/^[0-9a-f]{16}$/)
  })

  test("the production capture Tool exposes renderer failure as the bounded contract", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-frontend-capture-"))
    temporaryDirectories.push(directory)
    const skeletonDirectory = path.join(directory, "visual-html-skeleton")
    await fs.mkdir(skeletonDirectory, { recursive: true })
    await fs.writeFile(path.join(skeletonDirectory, "index.html"), "<!doctype html><title>fixture</title>\n")
    const capture = materializeFrontendCaptureVisualEvidenceTool(
      {
        mode: "greenfield_original",
        artifactRoot: directory,
        workspaceRoot: directory,
        taskID: "task-frontend-capture",
      },
      undefined,
      {
        renderScreenshot: async () => {
          throw new Error("renderer transport failed")
        },
      },
    )

    const input = FrontendRenderReviewCaptureToolInputSchema.parse({
      kind: "render_review",
      id: "render-review-fixture",
      rendered_entrypoint: "visual-html-skeleton/index.html",
      screenshot_artifact: "visual-html-skeleton/desktop-1440x900.png",
      viewport: { width: 1440, height: 900, label: "desktop-1440x900" },
      location_hash: "",
      capture_mode: "full_page",
    })
    const result = await executeCapture(capture, input, "capture-fixture")
    const failure = JSON.parse(String(result))

    expect(failure).toMatchObject({
      ok: false,
      error: {
        code: "frontend_visual_evidence_toolchain_unavailable",
        message: "renderer transport failed",
        retry: "retry_once_after_concrete_correction",
      },
    })
  })

  test("the production capture Tool keeps page validation failures actionable", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-frontend-page-validation-"))
    temporaryDirectories.push(directory)
    const skeletonDirectory = path.join(directory, "visual-html-skeleton")
    await fs.mkdir(skeletonDirectory, { recursive: true })
    await fs.writeFile(path.join(skeletonDirectory, "index.html"), "<!doctype html><title>fixture</title>\n")
    const expected = frontendVisualEvidencePageValidationFailureResult(
      new FrontendVisualEvidencePageValidationError("pageerror broken component"),
    )
    const capture = materializeFrontendCaptureVisualEvidenceTool(
      {
        mode: "greenfield_original",
        artifactRoot: directory,
        workspaceRoot: directory,
        taskID: "task-frontend-page-validation",
      },
      undefined,
      {
        renderScreenshot: async () => {
          throw new FrontendVisualEvidencePageValidationError("pageerror broken component")
        },
      },
    )

    const input = FrontendRenderReviewCaptureToolInputSchema.parse({
      kind: "render_review",
      id: "render-review-page-validation",
      rendered_entrypoint: "visual-html-skeleton/index.html",
      screenshot_artifact: "visual-html-skeleton/preview/page-validation.png",
      viewport: { width: 1440, height: 900, label: "desktop-1440x900" },
      location_hash: "",
      capture_mode: "full_page",
    })
    const result = await executeCapture(capture, input, "capture-page-validation")

    expect(result).toBe(expected)
    expect(JSON.parse(String(result))).toMatchObject({
      ok: false,
      error: {
        code: "frontend_visual_evidence_page_validation_failed",
        retry: "correct_page_then_retry",
      },
    })
  })
})
