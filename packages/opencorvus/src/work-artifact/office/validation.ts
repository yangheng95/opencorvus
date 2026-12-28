import { officeOperationSignal, officeRendererIdentity, assertWorkArtifactRenderPng } from "../office-runtime-base"
import path from "node:path"
import { decodeUtf8Prefix } from "@/util/utf8"
import fs from "node:fs/promises"
import z from "zod"
import {
  type Operation,
  mime,
  format,
  readOfficeWorkbook,
  parseOfficeDocumentTable,
  readOfficeDocumentBody,
} from "./native-readback"
import { InspectOfficeInput, OfficeValidationReceiptPayload, DeliverOfficeInput } from "./contracts"
import { WorkArtifactProfileRegistry } from "../profile-registry"
import {
  projectID,
  inspectOfficePackage,
  requireOperationBudget,
  withOfficeWorkspace,
  createOfficeRunner,
  WorkArtifactRuntimeError,
  assertZeroWorkArtifactRuntimeIssueCount,
  assertWorkArtifactRuntimeIssues,
  readBoundedFile,
  defaultOfficeRuntimeDependencies,
  WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
} from "../office-runtime-base"
import { AttachmentStore } from "@/storage/attachment-store"
import { officeDisplaySource } from "../office-source"
import { officePreviewCharts } from "../office-chart"
import { renderOfficeHtml } from "../office-html-render"
import { reviewedWorkArtifactRenders } from "../reviewed-renders"

export function officePreviewFilename(filename: string): string {
  const suffix = "-preview.pdf"
  const stem = Buffer.from(path.parse(filename).name)
  return decodeUtf8Prefix(stem, 255 - Buffer.byteLength(suffix)) + suffix
}

export async function validateOfficeArtifact(input: Operation & { reviewedPreview?: Buffer }) {
  const started = performance.now(),
    parsed = InspectOfficeInput.parse(input.raw),
    limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = input.deadline ?? started + limits.wallClockMs,
    currentProjectID = projectID(input.extra)
  input = { ...input, abort: officeOperationSignal(input.abort, deadline, limits.wallClockMs) }
  const snapshot = await AttachmentStore.readVerifiedReference({
    signal: input.abort,
    projectID: currentProjectID,
    url: parsed.source_url,
    mime: mime(parsed.profile),
    maxBytes: limits.inputBytes,
  })
  const source = officeDisplaySource(snapshot.reference, parsed.source_filename)
  const inspection = await inspectOfficePackage(snapshot.bytes, format(parsed.profile), {
    abort: input.abort,
    timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
  })
  return withOfficeWorkspace(
    { signal: input.abort, executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      const native = createOfficeRunner(input, directory, deadline, limits),
        sourcePath = path.join(directory, `candidate.${format(parsed.profile)}`)
      await fs.writeFile(sourcePath, snapshot.bytes, { signal: input.abort, flag: "wx", mode: 0o600 })
      if (parsed.profile === "office.spreadsheet@1") {
        const { dateSystem } = await readOfficeWorkbook(native, sourcePath, "dates")
        if (dateSystem === "1904") {
          throw new WorkArtifactRuntimeError(
            "Office XLSX previews require the 1900 date system; inspection preserves original cells and dateSystem",
            { code: "unsupported_preview_date_system", dateSystem, supportedDateSystem: "1900" },
          )
        }
      }
      const validation = await native.json(["validate", sourcePath, "--json"])
      assertZeroWorkArtifactRuntimeIssueCount(validation, "OfficeCLI validation")
      const issues = await native.json(["view", sourcePath, "issues", "--json"])
      assertWorkArtifactRuntimeIssues(issues, "OfficeCLI issue inspection")
      let documentTables: ReturnType<typeof parseOfficeDocumentTable>[] = []
      let firstPageDifferent = false
      if (parsed.profile === "office.document@1") {
        const rootInfo = await native.json(["get", sourcePath, "/", "--json"])
        const rootFormat = (rootInfo.data as { results?: Array<{ format?: { titlePage?: boolean } }> } | undefined)
          ?.results?.[0]?.format
        firstPageDifferent = rootFormat?.titlePage === true
        const content = await native.json(["view", sourcePath, "text", "--json"])
        const elements = z
          .object({ elements: z.array(z.object({ type: z.string(), path: z.string() })) })
          .parse(content.data).elements
        if (elements.some((element) => element.type === "table"))
          documentTables = (await readOfficeDocumentBody(native, sourcePath, elements)).tables
      }
      const html = (await native.run(["view", sourcePath, "html"])).stdout.toString("utf8")
      const chartLabels = await officePreviewCharts(html, () => native.json(["query", sourcePath, "chart", "--json"]))
      const rendered = await renderOfficeHtml({
        html,
        reviewedPreview: input.reviewedPreview,
        chartLabels,
        ...(parsed.profile === "office.document@1"
          ? { format: "docx" as const, documentTables, firstPageDifferent }
          : { format: "xlsx" as const }),
        directory,
        executionAuthority: input.executionAuthority,
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
        maxBytes: limits.outputBytes - native.bytes,
        maxUnits: limits.pagesOrFrames,
      })
      if (parsed.profile === "office.spreadsheet@1" && rendered.renders.length !== inspection.unitCount)
        throw new Error("Office render does not cover every worksheet")
      let renderBytes = 0
      const renders: Array<AttachmentStore.Reference & { page: number }> = []
      for (const [index, render] of rendered.renders.entries()) {
        const bytes = await readBoundedFile(
          path.join(directory, render.name),
          limits.outputBytes - native.bytes - renderBytes,
          "Office rendered page",
          input.abort,
        )
        await assertWorkArtifactRenderPng(bytes, "Office rendered page", render)
        renderBytes += bytes.byteLength
        const reference = await AttachmentStore.write(
          currentProjectID,
          bytes,
          "image/png",
          `${format(parsed.profile)}-page-${index + 1}.png`,
          input.abort,
        )
        renders.push({ page: index + 1, ...reference })
      }
      const pdf = await readBoundedFile(
        path.join(directory, "office-preview.pdf"),
        limits.outputBytes - native.bytes - renderBytes,
        "Office preview PDF",
        input.abort,
      )
      if (!pdf.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("Office derived preview is not PDF")
      renderBytes += pdf.byteLength
      const preview = await AttachmentStore.write(
        currentProjectID,
        pdf,
        "application/pdf",
        officePreviewFilename(source.filename ?? "office"),
        input.abort,
      )
      const runtime = await (input.dependencies ?? defaultOfficeRuntimeDependencies).runtimeIdentity()
      const resourceUsage = {
        input_bytes: snapshot.bytes.byteLength,
        runtime_output_bytes: native.bytes,
        render_bytes: renderBytes,
        wall_clock_ms: Math.max(1, Math.ceil(performance.now() - started)),
      }
      const payload = OfficeValidationReceiptPayload.parse({
        schema_version: 1,
        profile: parsed.profile,
        source_url: snapshot.reference.url,
        source_sha: snapshot.reference.sha,
        runtime: {
          id: runtime.id,
          version: runtime.version,
          lock_revision: runtime.lockRevision,
          package_sha: runtime.packageSha,
        },
        renderer: officeRendererIdentity(rendered),
        resource_usage: resourceUsage,
        renders: renders.map(({ page, sha, url }) => ({ page, sha, url })),
        preview: { url: preview.url, sha: preview.sha },
      })
      const reference = await AttachmentStore.write(
        currentProjectID,
        Buffer.from(JSON.stringify(payload)),
        WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
        "work-artifact-validation-receipt.json",
        input.abort,
      )
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      return {
        source,
        inspection,
        validation,
        issues,
        renders,
        preview,
        resourceUsage,
        receipt: { reference, payload },
      }
    },
  )
}

export async function prepareOfficeDeliverable(input: Operation & { sourceFilename?: string }) {
  const parsed = DeliverOfficeInput.parse(input.raw),
    limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = input.deadline ?? performance.now() + limits.wallClockMs,
    currentProjectID = projectID(input.extra)
  input = { ...input, abort: officeOperationSignal(input.abort, deadline, limits.wallClockMs) }
  const receipt = await AttachmentStore.readVerifiedReference({
    signal: input.abort,
    projectID: currentProjectID,
    url: parsed.validation_receipt_url,
    mime: WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
    maxBytes: 1024 * 1024,
  })
  if (receipt.reference.sha !== parsed.validation_receipt_sha)
    throw new Error("validation receipt attachment digest mismatch")
  const payload = OfficeValidationReceiptPayload.parse(JSON.parse(receipt.bytes.toString("utf8")))
  if (payload.profile !== parsed.profile || payload.source_url !== parsed.source_url)
    throw new Error("Office receipt does not bind the requested source and profile")
  const reviewed = await AttachmentStore.readVerifiedReference({
    projectID: currentProjectID, signal: input.abort, url: payload.preview.url, mime: "application/pdf", maxBytes: limits.outputBytes,
  })
  if (reviewed.reference.sha !== payload.preview.sha) throw new Error("Office receipt preview digest mismatch")
  const validated = await validateOfficeArtifact({
    reviewedPreview: reviewed.bytes,
    ...input,
    raw: { profile: parsed.profile, source_url: parsed.source_url, source_filename: input.sourceFilename },
    deadline,
  })
  if (
    payload.source_sha !== validated.source.sha ||
    JSON.stringify(payload.runtime) !== JSON.stringify(validated.receipt.payload.runtime) ||
    JSON.stringify(payload.renderer) !== JSON.stringify(validated.receipt.payload.renderer) ||
    payload.renders.length !== validated.renders.length
  )
    throw new Error("Office receipt does not bind the final source, runtime and complete render")
  for (const [index, reference] of payload.renders.entries()) {
    if (reference.page !== index + 1) throw new Error("Office receipt page sequence is invalid")
    const original = await AttachmentStore.readVerifiedReference({
      signal: input.abort,
      projectID: currentProjectID,
      url: reference.url,
      mime: "image/png",
      maxBytes: limits.outputBytes,
    })
    if (original.reference.sha !== reference.sha) throw new Error("Office receipt review attachment digest mismatch")
  }
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  const renders = reviewedWorkArtifactRenders(payload.renders, validated.renders)
  return { ...validated, renders, parsed, priorReceiptPayload: payload }
}
