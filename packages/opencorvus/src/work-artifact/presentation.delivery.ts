import { officeOperationSignal } from "./office-runtime-base"
import {
  type WorkArtifactValidationReceipt,
  MAX_RECEIPT_BYTES,
  ValidationReceiptPayload,
  DeliverWorkArtifactInput,
  WorkArtifactValidationReceiptPayload,
  PPTX_MIME,
} from "./presentation.schema"
import { AttachmentStore } from "@/storage/attachment-store"
import {
  WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
  type OfficeRuntimeDependencies,
  projectID,
  requireOperationBudget,
  defaultOfficeRuntimeDependencies,
} from "./office-runtime-base"
import type { SessionExecutionAuthority } from "@/engine/task-session-lineage"
import z from "zod"
import { WorkArtifactProfileRegistry } from "@/work-artifact/profile-registry"
import { inspectPptxPackage } from "./presentation.inspect"
import { validateWorkArtifactPresentation } from "./presentation.validate"
import { reviewedWorkArtifactRenders } from "./reviewed-renders"

async function requireValidationReceipt(input: {
  abort: AbortSignal
  projectID: string
  url: string
  sha: string
}): Promise<WorkArtifactValidationReceipt> {
  const snapshot = await AttachmentStore.readVerifiedReference({
    signal: input.abort,
    projectID: input.projectID,
    url: input.url,
    mime: WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
    maxBytes: MAX_RECEIPT_BYTES,
  })
  const { reference, bytes } = snapshot
  if (reference.sha !== input.sha) throw new Error("validation receipt attachment digest mismatch")
  const payload = ValidationReceiptPayload.parse(JSON.parse(bytes.toString("utf8")))
  return { reference, payload }
}

export async function prepareWorkArtifactPresentationDeliverable(input: {
  raw: unknown
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: OfficeRuntimeDependencies
  deadline?: number
}): Promise<{
  parsed: z.output<typeof DeliverWorkArtifactInput>
  source: AttachmentStore.Reference
  renders: AttachmentStore.Reference[]
  receipt: WorkArtifactValidationReceipt
  priorReceiptPayload: WorkArtifactValidationReceiptPayload
  notes: string[]
}> {
  const startedAt = performance.now()
  const parsed = DeliverWorkArtifactInput.parse(input.raw)
  const limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = input.deadline ?? startedAt + limits.wallClockMs
  input = { ...input, abort: officeOperationSignal(input.abort, deadline, limits.wallClockMs) }
  const currentProjectID = projectID(input.extra)
  const receipt = await requireValidationReceipt({
    abort: input.abort,
    projectID: currentProjectID,
    url: parsed.validation_receipt_url,
    sha: parsed.validation_receipt_sha,
  })
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  const snapshot = await AttachmentStore.readVerifiedReference({
    signal: input.abort,
    projectID: currentProjectID,
    url: parsed.source_url,
    mime: PPTX_MIME,
    maxBytes: limits.inputBytes,
  })
  const { reference: source, bytes } = snapshot
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  if (source.url !== receipt.payload.source_url || source.sha !== receipt.payload.source_sha) {
    throw new Error("PPTX digest does not match the validation receipt candidate")
  }
  const inspection = await inspectPptxPackage(bytes, {
    abort: input.abort,
    timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
  })
  if (inspection.slideCount !== parsed.slides.length) {
    throw new Error(
      `PPTX has ${inspection.slideCount} slides but delivery supplied ${parsed.slides.length} slide records`,
    )
  }
  const runtime = await (input.dependencies ?? defaultOfficeRuntimeDependencies).runtimeIdentity()
  if (
    receipt.payload.profile !== parsed.profile ||
    receipt.payload.runtime.id !== runtime.id ||
    receipt.payload.runtime.version !== runtime.version ||
    receipt.payload.runtime.lock_revision !== runtime.lockRevision ||
    receipt.payload.runtime.package_sha !== runtime.packageSha
  ) {
    throw new Error("validation receipt does not bind the current qualified Work Artifact runtime")
  }
  if (
    receipt.payload.renders.length !== parsed.slides.length ||
    receipt.payload.renders.some((render, index) => render.slide !== index + 1)
  ) {
    throw new Error("validation receipt renders do not bind the complete reviewed presentation")
  }
  const validated = await validateWorkArtifactPresentation({
    raw: { profile: "office.presentation@1", source_url: source.url },
    executionAuthority: input.executionAuthority,
    abort: input.abort,
    extra: input.extra,
    dependencies: input.dependencies,
    deadline,
  })
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  if (validated.source.sha !== source.sha || validated.inspection.slideCount !== inspection.slideCount) {
    throw new Error("final OfficeCLI validation did not bind to the requested PPTX candidate")
  }
  if (JSON.stringify(receipt.payload.renderer) !== JSON.stringify(validated.receipt.payload.renderer))
    throw new Error("Presentation renderer changed since review")
  const renders: AttachmentStore.Reference[] = []
  for (const render of validated.renders) {
    renders.push(
      await AttachmentStore.requireReference({
        signal: input.abort,
        projectID: currentProjectID,
        url: render.url,
        mime: "image/png",
      }),
    )
  }
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  for (const priorRender of receipt.payload.renders) {
    const reference = await AttachmentStore.requireReference({
      signal: input.abort,
      projectID: currentProjectID,
      url: priorRender.url,
      mime: "image/png",
    })
    if (reference.sha !== priorRender.sha)
      throw new Error(`validation receipt render digest mismatch for slide ${priorRender.slide}`)
    requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  }
  return {
    parsed,
    source,
    renders: reviewedWorkArtifactRenders(receipt.payload.renders, renders),
    receipt: validated.receipt,
    priorReceiptPayload: receipt.payload,
    notes: validated.notes,
  }
}
