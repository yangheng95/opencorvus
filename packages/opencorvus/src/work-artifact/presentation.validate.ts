import { officeOperationSignal, officeRendererIdentity } from "./office-runtime-base"
import {
  type OfficeRuntimeIdentity,
  WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
  type OfficeRuntimeDependencies,
  defaultOfficeRuntimeDependencies,
  projectID,
  withOfficeWorkspace,
  createOfficeRunner,
  assertZeroWorkArtifactRuntimeIssueCount,
  assertWorkArtifactRuntimeIssues,
  requireOperationBudget,
  readBoundedFile,
  assertWorkArtifactRenderPng,
} from "./office-runtime-base"
import z from "zod"
import {
  RenderReference,
  WorkArtifactValidationReceiptPayload,
  type WorkArtifactValidationReceipt,
  ValidationReceiptPayload,
  PresentationSourceInput,
  PPTX_MIME,
} from "./presentation.schema"
import { AttachmentStore } from "@/storage/attachment-store"
import type { SessionExecutionAuthority } from "@/engine/task-session-lineage"
import { type PptxInspection, inspectPptxPackage, parseJsonResult, readPresentationText } from "./presentation.inspect"
import { WorkArtifactProfileRegistry } from "@/work-artifact/profile-registry"
import path from "node:path"
import fs from "node:fs/promises"
import { officePreviewCharts } from "./office-chart"
import { renderOfficeHtml } from "./office-html-render"
import { officeDisplaySource } from "./office-source"

async function createValidationReceipt(input: {
  abort: AbortSignal
  renderer: WorkArtifactValidationReceiptPayload["renderer"]
  projectID: string
  sourceUrl: string
  sourceSha: string
  runtime: OfficeRuntimeIdentity
  renders: z.output<typeof RenderReference>[]
  resourceUsage: WorkArtifactValidationReceiptPayload["resource_usage"]
}): Promise<WorkArtifactValidationReceipt> {
  const payload = ValidationReceiptPayload.parse({
    schema_version: 2,
    renderer: input.renderer,
    profile: "office.presentation@1",
    source_url: input.sourceUrl,
    source_sha: input.sourceSha,
    runtime: {
      id: input.runtime.id,
      version: input.runtime.version,
      lock_revision: input.runtime.lockRevision,
      package_sha: input.runtime.packageSha,
    },
    resource_usage: input.resourceUsage,
    renders: input.renders.map((render) => ({ slide: render.slide, sha: render.sha, url: render.url })),
  })
  const bytes = Buffer.from(JSON.stringify(payload), "utf8")
  const reference = await AttachmentStore.write(
    input.projectID,
    bytes,
    WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
    "work-artifact-validation-receipt.json",
    input.abort,
  )
  return { reference, payload }
}

export async function validateWorkArtifactPresentation(input: {
  raw: unknown
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: OfficeRuntimeDependencies
  deadline?: number
}): Promise<{
  source: AttachmentStore.Reference
  inspection: PptxInspection
  validation: Record<string, unknown>
  issues: Record<string, unknown>
  notes: string[]
  renders: z.output<typeof RenderReference>[]
  resourceUsage: WorkArtifactValidationReceiptPayload["resource_usage"]
  receipt: WorkArtifactValidationReceipt
}> {
  const operationStartedAt = performance.now()
  const parsed = PresentationSourceInput.parse(input.raw)
  const dependencies = input.dependencies ?? defaultOfficeRuntimeDependencies
  const operationLimits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const operationDeadline = input.deadline ?? operationStartedAt + operationLimits.wallClockMs
  input = { ...input, abort: officeOperationSignal(input.abort, operationDeadline, operationLimits.wallClockMs) }
  const currentProjectID = projectID(input.extra)
  const snapshot = await AttachmentStore.readVerifiedReference({
    signal: input.abort,
    projectID: currentProjectID,
    url: parsed.source_url,
    mime: PPTX_MIME,
    maxBytes: operationLimits.inputBytes,
  })
  const { reference: source, bytes: sourceBytes } = snapshot
  const inspectionBudgetMs = Math.floor(operationDeadline - performance.now())
  if (inspectionBudgetMs <= 0) throw new Error(`Work Artifact operation exceeded ${operationLimits.wallClockMs}ms`)
  const inspection = await inspectPptxPackage(sourceBytes, {
    abort: input.abort,
    timeoutMs: inspectionBudgetMs,
  })
  return withOfficeWorkspace(
    { signal: input.abort, executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      const startedAt = operationStartedAt
      const limits = operationLimits
      const deadline = operationDeadline
      let renderBytes = 0
      await dependencies.officeCliPath()
      const sourcePath = path.join(directory, source.filename ?? "presentation.pptx")
      await fs.writeFile(sourcePath, sourceBytes, { signal: input.abort, flag: "wx", mode: 0o600 })
      const runner = createOfficeRunner(input, directory, deadline, limits)
      const run = runner.run
      const validation = parseJsonResult(await run(["validate", sourcePath, "--json"]), "OfficeCLI validate")
      assertZeroWorkArtifactRuntimeIssueCount(validation, "OfficeCLI validation")
      const issues = parseJsonResult(await run(["view", sourcePath, "issues", "--json"]), "OfficeCLI issues")
      assertWorkArtifactRuntimeIssues(issues, "OfficeCLI issue inspection")
      const notes = await readPresentationText(run, sourcePath, inspection.slideCount)
      const html = (await run(["view", sourcePath, "html"])).stdout.toString("utf8")
      const chartLabels = await officePreviewCharts(html, async () =>
        parseJsonResult(await run(["query", sourcePath, "chart", "--json"]), "OfficeCLI chart labels"),
      )
      const rendered = await renderOfficeHtml({
        html,
        chartLabels,
        format: "pptx",
        directory,
        executionAuthority: input.executionAuthority,
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
        maxBytes: limits.outputBytes - runner.bytes,
        maxUnits: limits.pagesOrFrames,
      })
      if (rendered.renders.length !== inspection.slideCount)
        throw new Error("Office render does not cover every presentation slide")
      const renders: z.output<typeof RenderReference>[] = []
      for (const [index, render] of rendered.renders.entries()) {
        const slide = index + 1
        const bytes = await readBoundedFile(
          path.join(directory, render.name),
          limits.outputBytes - runner.bytes - renderBytes,
          "Office rendered slide",
          input.abort,
        )
        requireOperationBudget(deadline, limits.wallClockMs, input.abort)
        renderBytes += bytes.byteLength
        if (runner.bytes + renderBytes > limits.outputBytes) {
          throw new Error(`Work Artifact operation output exceeded ${limits.outputBytes} bytes`)
        }
        await assertWorkArtifactRenderPng(bytes, `OfficeCLI rendered slide ${slide}`)
        const reference = await AttachmentStore.write(
          currentProjectID,
          bytes,
          "image/png",
          `slide-${slide}.png`,
          input.abort,
        )
        requireOperationBudget(deadline, limits.wallClockMs, input.abort)
        renders.push(RenderReference.parse({ slide, ...reference }))
      }
      const runtime = await dependencies.runtimeIdentity()
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      const resourceUsage = {
        input_bytes: sourceBytes.byteLength,
        runtime_output_bytes: runner.bytes,
        render_bytes: renderBytes,
        wall_clock_ms: Math.max(1, Math.ceil(performance.now() - startedAt)),
      }
      const receipt = await createValidationReceipt({
        abort: input.abort,
        renderer: officeRendererIdentity(rendered),
        projectID: currentProjectID,
        sourceUrl: source.url,
        sourceSha: source.sha,
        runtime,
        renders,
        resourceUsage,
      })
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      return {
        source: officeDisplaySource(source, parsed.source_filename),
        inspection,
        validation,
        issues,
        notes,
        renders,
        resourceUsage,
        receipt,
      }
    },
  )
}
