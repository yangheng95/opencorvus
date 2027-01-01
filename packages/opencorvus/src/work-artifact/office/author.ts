import { officeOperationSignal } from "../office-runtime-base"
import path from "node:path"
import fs from "node:fs/promises"
import { type Operation, format, mime } from "./native-readback"
import { AuthorOfficeInput } from "./contracts"
import { WorkArtifactProfileRegistry } from "../profile-registry"
import {
  projectID,
  withOfficeWorkspace,
  createOfficeRunner,
  assertCompleteWorkArtifactBatch,
  readBoundedFile,
  inspectOfficePackage,
  requireOperationBudget,
} from "../office-runtime-base"
import { appendDocumentCommands } from "./document-commands"
import { appendSpreadsheetCommands } from "./spreadsheet-commands"
import { verifyDocumentReadback } from "./document-verification"
import { verifySpreadsheetReadback } from "./spreadsheet-verification"
import { AttachmentStore } from "@/storage/attachment-store"

export async function authorOfficeArtifact(input: Operation) {
  const plan = AuthorOfficeInput.parse(input.raw),
    profile = WorkArtifactProfileRegistry.require(plan.profile)
  const deadline = performance.now() + profile.limits.wallClockMs,
    currentProjectID = projectID(input.extra)
  input = { ...input, abort: officeOperationSignal(input.abort, deadline, profile.limits.wallClockMs) }
  return withOfficeWorkspace(
    { signal: input.abort, executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      const native = createOfficeRunner(input, directory, deadline, profile.limits)
      const output = path.join(directory, `candidate.${format(plan.profile)}`)
      await native.json(["create", output, "--type", format(plan.profile), "--locale", plan.locale, "--json"])
      const commands: Array<Record<string, unknown>> = []
      if (plan.profile === "office.document@1") {
        await appendDocumentCommands(plan, commands, directory, currentProjectID, profile.limits.inputBytes, input.abort)
      } else {
        appendSpreadsheetCommands(plan, commands)
      }
      const batch = path.join(directory, "authoring.json")
      await fs.writeFile(batch, JSON.stringify(commands), { signal: input.abort, flag: "wx", mode: 0o600 })
      // This new file is private to the operation. Publish the complete result
      // only after every command, package inspection and content readback pass.
      assertCompleteWorkArtifactBatch(
        await native.json(["batch", output, "--input", batch, "--stop-on-error", "--json"]),
        commands.length,
      )
      const bytes = await readBoundedFile(output, profile.limits.inputBytes, "authored Office file", input.abort)
      const inspected = await inspectOfficePackage(bytes, format(plan.profile), {
        workbookReadback: plan.profile === "office.spreadsheet@1" ? "author" : undefined,
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, profile.limits.wallClockMs, input.abort),
      })
      const readback = await native.json(["view", output, "text", "--json"])
      if (plan.profile === "office.document@1") {
        await verifyDocumentReadback(plan, native, output, readback)
      } else {
        await verifySpreadsheetReadback(plan, native, output, readback, inspected.worksheets)
      }
      const reference = await AttachmentStore.write(currentProjectID, bytes, mime(plan.profile), plan.filename, input.abort)
      requireOperationBudget(deadline, profile.limits.wallClockMs, input.abort)
      return { reference }
    },
  )
}
