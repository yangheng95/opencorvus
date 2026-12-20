import { officeOperationSignal } from "./office-runtime-base"
import type { SessionExecutionAuthority } from "@/engine/task-session-lineage"
import {
  type OfficeRuntimeDependencies,
  defaultOfficeRuntimeDependencies,
  projectID,
  withOfficeWorkspace,
  requireOperationBudget,
  createOfficeRunner,
  assertCompleteWorkArtifactBatch,
  readBoundedFile,
} from "./office-runtime-base"
import { AttachmentStore } from "@/storage/attachment-store"
import { AuthorWorkArtifactInput, MAX_PRESENTATION_BYTES, PPTX_MIME } from "./presentation.schema"
import { WorkArtifactProfileRegistry } from "@/work-artifact/profile-registry"
import path from "node:path"
import {
  parseJsonResult,
  readPresentationText,
  presentationNotesText,
  inspectPptxPackage,
} from "./presentation.inspect"
import { authorCommands } from "./presentation.commands"
import fs from "node:fs/promises"

export async function authorWorkArtifactPresentation(input: {
  raw: unknown
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: OfficeRuntimeDependencies
}): Promise<{ reference: AttachmentStore.Reference; slideTitles: string[] }> {
  const operationStartedAt = performance.now()
  const parsed = AuthorWorkArtifactInput.parse(input.raw)
  const dependencies = input.dependencies ?? defaultOfficeRuntimeDependencies
  const limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const currentProjectID = projectID(input.extra)
  const deadline = operationStartedAt + limits.wallClockMs
  input = { ...input, abort: officeOperationSignal(input.abort, deadline, limits.wallClockMs) }
  return withOfficeWorkspace(
    { signal: input.abort, executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      const runner = createOfficeRunner(input, directory, deadline, limits)
      const run = runner.run
      await dependencies.officeCliPath()
      const outputPath = path.join(directory, parsed.filename)
      const created = await run(["create", outputPath, "--type", "pptx", "--locale", parsed.locale, "--json"])
      parseJsonResult(created, "OfficeCLI create")
      const batchPath = path.join(directory, "authoring.json")
      const commands = await authorCommands(parsed, directory, currentProjectID, input.abort)
      await fs.writeFile(batchPath, JSON.stringify(commands), {
        signal: input.abort,
        flag: "wx",
        mode: 0o600,
      })
      const batched = await run(["batch", outputPath, "--input", batchPath, "--stop-on-error", "--json"])
      assertCompleteWorkArtifactBatch(parseJsonResult(batched, "OfficeCLI batch"), commands.length)
      if (parsed.slides.some((slide) => slide.notes !== undefined)) {
        const notes = await readPresentationText(run, outputPath, parsed.slides.length)
        if (notes.some((note, index) => note !== presentationNotesText(parsed.slides[index]!.notes)))
          throw new Error("OfficeCLI presentation notes do not match the authored slide notes")
      }
      const bytes = await readBoundedFile(outputPath, MAX_PRESENTATION_BYTES, "authored presentation", input.abort)
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      if (bytes.byteLength > MAX_PRESENTATION_BYTES) {
        throw new Error(`authored presentation exceeds ${MAX_PRESENTATION_BYTES} bytes`)
      }
      const remainingMs = requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      await inspectPptxPackage(bytes, { abort: input.abort, timeoutMs: remainingMs })
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      const reference = await AttachmentStore.write(currentProjectID, bytes, PPTX_MIME, parsed.filename, input.abort)
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      return {
        reference,
        slideTitles: parsed.slides.map((slide) => slide.title),
      }
    },
  )
}
