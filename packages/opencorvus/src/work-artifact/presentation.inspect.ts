import { officeOperationSignal } from "./office-runtime-base"
import { Process } from "@/util/process"
import {
  parseWorkArtifactRuntimeJson,
  inspectOfficePackage,
  type OfficeRuntimeDependencies,
  projectID,
  requireOperationBudget,
  withOfficeWorkspace,
  createOfficeRunner,
} from "./office-runtime-base"
import z from "zod"
import { officeXmlText } from "./office-xml-text"
import { PRESENTATION_NOTES_MAX_CHARACTERS } from "@/interactive-artifact/schema"
import type { SessionExecutionAuthority } from "@/engine/task-session-lineage"
import { AttachmentStore } from "@/storage/attachment-store"
import { PresentationSourceInput, PPTX_MIME } from "./presentation.schema"
import { WorkArtifactProfileRegistry, OFFICE_PROFILE_LIMITS } from "@/work-artifact/profile-registry"
import path from "node:path"
import fs from "node:fs/promises"
import { officeDisplaySource } from "./office-source"

function parseJsonResult(result: Process.Result, label: string): Record<string, unknown> {
  return parseWorkArtifactRuntimeJson(result.stdout, label)
}

function presentationNotesText(text: string | undefined): string {
  return text?.replace(/\r\n?/g, "\n") ?? ""
}

const presentationNotesPath = /^\/slide\[([1-9][0-9]*)\]\/notes$/

const PresentationCell = z.object({
  type: z.literal("tc"),
  path: z.string(),
  text: officeXmlText({ allowSoftBreak: true }),
})
const PresentationNote = z.object({
  path: z.string().regex(presentationNotesPath),
  type: z.literal("notes"),
  text: officeXmlText().max(PRESENTATION_NOTES_MAX_CHARACTERS),
})

// The depth-two root ends at table rows. Join the native cell texts by
// address without loading raw formatting XML for every run on every slide.
function populatePresentationRows(
  content: Record<string, unknown>,
  cells: Map<string, z.infer<typeof PresentationCell>>,
) {
  const roots = z.object({ results: z.array(z.unknown()) }).parse(content.data).results
  function visit(node: unknown) {
    if (!node || typeof node !== "object" || !("children" in node) || !Array.isArray(node.children)) return
    if ("type" in node && node.type === "tr") {
      const { path, childCount } = z
        .object({ path: z.string(), childCount: z.number().int().nonnegative() })
        .parse(node)
      if (childCount > cells.size) throw new Error(`OfficeCLI returned incomplete table row ${path}`)
      node.children = Array.from({ length: childCount }, (_, index) => {
        const address = `${path}/tc[${index + 1}]`
        const cell = cells.get(address)
        if (!cell) throw new Error(`OfficeCLI omitted table cell ${address}`)
        cells.delete(address)
        return cell
      })
      return
    }
    node.children.forEach(visit)
  }
  roots.forEach(visit)
  if (cells.size) throw new Error("OfficeCLI returned cells outside the presentation table inventory")
}

async function readPresentationText(
  run: (args: string[]) => Promise<Process.Result>,
  sourcePath: string,
  slideCount: number,
  content?: Record<string, unknown>,
) {
  const selector = content ? "notes,tc" : "notes"
  const native = parseJsonResult(await run(["query", sourcePath, selector, "--json"]), "OfficeCLI presentation text")
  const { data } = z
    .object({
      data: z.object({
        matches: z.number().int().nonnegative(),
        results: z.array(z.discriminatedUnion("type", [PresentationNote, PresentationCell])),
      }),
    })
    .parse(native)
  if (data.matches !== data.results.length)
    throw new Error("OfficeCLI presentation text returned an incomplete inventory")
  const cells = new Map<string, z.infer<typeof PresentationCell>>()
  const notes = Array<string>(slideCount).fill("")
  const seen = new Set<number>()
  for (const result of data.results) {
    if (result.type === "tc") {
      if (!content || cells.has(result.path)) throw new Error(`OfficeCLI returned unexpected table cell ${result.path}`)
      cells.set(result.path, result)
      continue
    }
    const index = Number(result.path.match(presentationNotesPath)![1]) - 1
    if (index >= slideCount || seen.has(index))
      throw new Error("OfficeCLI presentation notes returned an invalid slide inventory")
    seen.add(index)
    notes[index] = result.text
  }
  if (content) populatePresentationRows(content, cells)
  return notes
}

type PptxInspection = {
  slideCount: number
  entryCount: number
  uncompressedBytes: number
}

export async function inspectPptxPackage(
  bytes: Buffer,
  options: { abort?: AbortSignal; timeoutMs?: number; readback?: "inspect" } = {},
): Promise<PptxInspection> {
  const { unitCount, ...inspection } = await inspectOfficePackage(bytes, "pptx", options)
  return { ...inspection, slideCount: unitCount }
}

export async function inspectWorkArtifactPresentation(input: {
  raw: unknown
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: OfficeRuntimeDependencies
}): Promise<{
  source: AttachmentStore.Reference
  inspection: PptxInspection
  content: Record<string, unknown>
  notes: string[]
}> {
  const startedAt = performance.now()
  const parsed = PresentationSourceInput.parse(input.raw)
  const limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = startedAt + limits.wallClockMs
  input = { ...input, abort: officeOperationSignal(input.abort, deadline, limits.wallClockMs) }
  const currentProjectID = projectID(input.extra)
  const snapshot = await AttachmentStore.readVerifiedReference({
    signal: input.abort,
    projectID: currentProjectID,
    url: parsed.source_url,
    mime: PPTX_MIME,
    maxBytes: OFFICE_PROFILE_LIMITS.inputBytes,
  })
  const inspection = await inspectPptxPackage(snapshot.bytes, {
    readback: "inspect",
    abort: input.abort,
    timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
  })
  const inspected = await withOfficeWorkspace(
    { signal: input.abort, executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      const sourcePath = path.join(directory, "candidate.pptx")
      await fs.writeFile(sourcePath, snapshot.bytes, { signal: input.abort, flag: "wx", mode: 0o600 })
      const runner = createOfficeRunner(input, directory, deadline, limits)
      const content = parseJsonResult(
        await runner.run(["get", sourcePath, "/", "--depth", "2", "--json"]),
        "OfficeCLI presentation content inspection",
      )
      const notes = await readPresentationText(runner.run, sourcePath, inspection.slideCount, content)
      return { content, notes }
    },
  )
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  return {
    source: officeDisplaySource(snapshot.reference, parsed.source_filename),
    inspection,
    ...inspected,
  }
}

export { presentationNotesText, parseJsonResult, readPresentationText, type PptxInspection }
