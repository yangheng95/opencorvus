import { officeOperationSignal } from "../office-runtime-base"
import path from "node:path"
import fs from "node:fs/promises"
import z from "zod"
import {
  type Operation,
  mime,
  format,
  readOfficeDocumentBody,
  readOfficeDocumentComments,
  readOfficeWorkbook,
  readOfficeSpreadsheetSheet,
} from "./native-readback"
import { InspectOfficeInput } from "./contracts"
import { WorkArtifactProfileRegistry } from "../profile-registry"
import { AttachmentStore } from "@/storage/attachment-store"
import { projectID, inspectOfficePackage, withOfficeWorkspace, createOfficeRunner } from "../office-runtime-base"
import { readOfficeDocumentCharts } from "./chart-verification"
import { officeDisplaySource } from "../office-source"

export async function inspectOfficeArtifact(input: Operation) {
  const parsed = InspectOfficeInput.parse(input.raw),
    limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = performance.now() + limits.wallClockMs
  input = { ...input, abort: officeOperationSignal(input.abort, deadline, limits.wallClockMs) }
  const snapshot = await AttachmentStore.readVerifiedReference({
    signal: input.abort,
    projectID: projectID(input.extra),
    url: parsed.source_url,
    mime: mime(parsed.profile),
    maxBytes: limits.inputBytes,
  })
  const inspected = await inspectOfficePackage(snapshot.bytes, format(parsed.profile), {
    readback: "inspect",
    abort: input.abort,
    timeoutMs: limits.parserWallClockMs,
  })
  const content = await withOfficeWorkspace(
    { signal: input.abort, executionAuthority: input.executionAuthority, projectID: projectID(input.extra) },
    async (directory) => {
      const sourcePath = path.join(directory, `candidate.${format(parsed.profile)}`)
      await fs.writeFile(sourcePath, snapshot.bytes, { signal: input.abort, flag: "wx", mode: 0o600 })
      const native = createOfficeRunner(input, directory, deadline, limits)
      const content = await native.json(["view", sourcePath, "text", "--json"])
      if (parsed.profile === "office.document@1") {
        const elements = z
          .object({ elements: z.array(z.object({ type: z.string(), path: z.string() })) })
          .parse(content.data).elements
        const body = await readOfficeDocumentBody(native, sourcePath, elements)
        const charts = await readOfficeDocumentCharts(native, sourcePath)
        const comments = inspected.hasWordComments ? await readOfficeDocumentComments(native, sourcePath) : []
        return { ...content, data: { ...(content.data as Record<string, unknown>), ...body, charts, comments } }
      }
      const { dateSystem, sheets: nodes } = await readOfficeWorkbook(native, sourcePath, "sheets")
      const data = z.object({ sheets: z.array(z.object({ name: z.string() }).passthrough()) }).parse(content.data)
      if (data.sheets.length !== nodes.length)
        throw new Error("Office workbook and text view differ in worksheet count")
      const sheets: Array<
        {
          name: string
        } & Awaited<ReturnType<typeof readOfficeSpreadsheetSheet>>
      > = []
      for (const [index, sheet] of data.sheets.entries())
        sheets.push({
          ...sheet,
          ...(await readOfficeSpreadsheetSheet(
            native,
            sourcePath,
            sheet.name,
            nodes[index],
            inspected.worksheets,
          )),
        })
      return { ...content, data: { ...(content.data as Record<string, unknown>), dateSystem, sheets } }
    },
  )
  return {
    source: officeDisplaySource(snapshot.reference, parsed.source_filename),
    content,
    inspection: {
      entryCount: inspected.entryCount,
      uncompressedBytes: inspected.uncompressedBytes,
      ...(parsed.profile === "office.spreadsheet@1"
        ? { sheetCount: inspected.unitCount, storedFunctionCounts: inspected.storedFunctionCounts }
        : {}),
    },
  }
}
