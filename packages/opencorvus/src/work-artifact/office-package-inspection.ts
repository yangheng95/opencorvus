import { readZipEntryBounded } from "@/util/bounded-zip"
import { OFFICE_PROFILE_LIMITS } from "@/work-artifact/profile-registry"
import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { parser as xmlParser } from "sax"
import { countStoredExcelFunctions } from "./office-formula-safety"
import { WorksheetComment, isWorksheetCommentPart, worksheetCommentIndex } from "./worksheet-comments"
import path from "node:path"
import z from "zod"

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_ZIP_ENTRIES = 2_000
const MAX_UNCOMPRESSED_BYTES = 120 * 1024 * 1024
const MAX_XML_PART_BYTES = 8 * 1024 * 1024

function isSupportedCreatedPptxPart(name: string): boolean {
  return (
    name === "[Content_Types].xml" ||
    name === "_rels/.rels" ||
    /^docProps\/(?:app|core|custom)\.xml$/.test(name) ||
    name === "ppt/presentation.xml" ||
    name === "ppt/_rels/presentation.xml.rels" ||
    name === "ppt/tableStyles.xml" ||
    /^ppt\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slideMasters\/slideMaster[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slideMasters\/_rels\/slideMaster[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/slideLayouts\/slideLayout[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slideLayouts\/_rels\/slideLayout[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/slides\/slide[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slides\/_rels\/slide[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/notesSlides\/notesSlide[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/notesSlides\/_rels\/notesSlide[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/notesMasters\/notesMaster[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/notesMasters\/_rels\/notesMaster[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/notesMasters\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slides\/charts\/(?:chart|style|colors)[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slides\/charts\/_rels\/chart[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/embeddings\/[A-Za-z0-9][A-Za-z0-9._-]*\.xlsx$/i.test(name) ||
    /^ppt\/media\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|gif|webp)$/i.test(name)
  )
}

const worksheetPart = /^xl\/worksheets\/sheet[1-9][0-9]*\.xml$/

function isSupportedCreatedWorkbookPart(name: string): boolean {
  return (
    name === "[Content_Types].xml" ||
    name === "_rels/.rels" ||
    /^docProps\/(?:app|core|custom)\.xml$/.test(name) ||
    name === "xl/workbook.xml" ||
    name === "xl/_rels/workbook.xml.rels" ||
    name === "xl/styles.xml" ||
    name === "xl/sharedStrings.xml" ||
    name === "xl/calcChain.xml" ||
    /^xl\/metadata[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/drawings\/drawing[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/drawings\/_rels\/drawing[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^xl\/(?:drawings\/)?charts\/(?:chart|style|colors)[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/(?:drawings\/)?charts\/_rels\/chart[1-9][0-9]*\.xml\.rels$/.test(name) ||
    worksheetPart.test(name) ||
    /^xl\/worksheets\/_rels\/sheet[1-9][0-9]*\.xml\.rels$/.test(name)
  )
}

function officePackageReader(bytes: Buffer) {
  // The one-shot inspector already runs in a supervised process. A worker
  // pool would keep it alive after the final entry and consume the parser budget.
  // Copy only the Buffer view, excluding unrelated pooled bytes.
  return new ZipReader(new Uint8ArrayReader(Uint8Array.from(bytes)), { useWebWorkers: false })
}

async function inspectEmbeddedWorkbook(bytes: Buffer, addExpandedBytes: (bytes: number) => void): Promise<void> {
  const reader = officePackageReader(bytes)
  try {
    const entries = await reader.getEntries()
    if (entries.length === 0 || entries.length > MAX_ZIP_ENTRIES) {
      throw new Error(`embedded workbook entry count ${entries.length} is outside the supported range`)
    }
    const names = new Set<string>()
    const normalized = new Set<string>()
    for (const entry of entries) {
      const name = entry.filename
      if (
        !name ||
        name.includes("\\") ||
        name.startsWith("/") ||
        name.split("/").some((part) => part === "." || part === "..")
      ) {
        throw new Error(`embedded workbook contains an unsafe ZIP entry: ${JSON.stringify(name)}`)
      }
      if (names.has(name) || normalized.has(name.toLowerCase()))
        throw new Error(`embedded workbook contains a duplicate ZIP entry: ${name}`)
      names.add(name)
      normalized.add(name.toLowerCase())
      if (entry.encrypted) throw new Error(`embedded workbook contains an encrypted ZIP entry: ${name}`)
      if (!isSupportedCreatedWorkbookPart(name))
        throw new Error(`embedded workbook contains an unsupported create-only OOXML part: ${name}`)
      const data = await readZipEntryBounded({
        entry,
        name: `embedded workbook/${name}`,
        entryLimit: MAX_XML_PART_BYTES,
        addExpandedBytes,
      })
      const text = new TextDecoder("utf-8", { fatal: true }).decode(data)
      if (/<!DOCTYPE|<!ENTITY/i.test(text))
        throw new Error(`embedded workbook contains a document type or entity declaration: ${name}`)
      if (/\.rels$/i.test(name) && /TargetMode\s*=\s*["']External["']/i.test(text)) {
        throw new Error(`embedded workbook contains an external package relationship: ${name}`)
      }
      if (/macroEnabled|vbaProject|activeX|oleObject/i.test(text)) {
        throw new Error(`embedded workbook declares unsupported executable, macro, OLE, or ActiveX content: ${name}`)
      }
    }
    for (const required of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml"]) {
      if (!names.has(required)) throw new Error(`embedded workbook is missing required package entry: ${required}`)
    }
  } finally {
    await reader.close()
  }
}

export const OfficeReadback = z.enum(["inspect", "author"])
export type OfficeReadback = z.infer<typeof OfficeReadback>

export const OfficePackageInspection = z.object({
  unitCount: z.number(),
  entryCount: z.number(),
  uncompressedBytes: z.number(),
  hasWordComments: z.literal(true).optional(),
  worksheets: z.array(z.object({
    name: z.string(),
    values: z.record(z.string(), z.number().finite()),
    comments: z.array(WorksheetComment).optional(),
  })).optional(),
  storedFunctionCounts: z.record(z.string(), z.number().int().positive()).optional(),
})
export type OfficePackageInspection = z.infer<typeof OfficePackageInspection>

/** The worksheet part name is a relationship target, not a sheet ordinal.
 * Resolve it from the exact same bounded package as the cell values. */
function workbookIndex() {
  const sheets = new Map<string, string>()
  const targets = new Map<string, string>()
  const parts = new Map<string, Record<string, number>>()
  return {
    recordPart(name: string, values: Record<string, number>) {
      parts.set(name, values)
    },
    readRelationships(text: string) {
      const xml = xmlParser(true, { xmlns: true, position: false })
      xml.onopentag = tag => {
        if (!("uri" in tag) || tag.local !== "Relationship") return
        const { Type, Id, Target } = tag.attributes
        if (!Type?.value.endsWith("/worksheet")) return
        if (!Id || !Target || targets.has(Id.value)) throw new Error("Invalid worksheet relationship")
        const target = path.posix.resolve("/xl", Target.value).slice(1)
        if (!worksheetPart.test(target)) throw new Error("Invalid worksheet part path")
        targets.set(Id.value, target)
      }
      xml.write(text).close()
    },
    readWorkbook(text: string) {
      const xml = xmlParser(true, { xmlns: true, position: false })
      xml.onopentag = tag => {
        if (!("uri" in tag) || tag.local !== "sheet") return
        const name = tag.attributes.name?.value
        const id = Object.values(tag.attributes).find(attr => attr.local === "id" && attr.uri.endsWith("/relationships"))?.value
        if (!id || !name || sheets.has(name)) throw new Error("Invalid workbook sheet identity")
        sheets.set(name, id)
      }
      xml.write(text).close()
    },
    resolve(notes?: ReturnType<typeof worksheetCommentIndex>) {
      const worksheets = [...sheets].map(([name, id]) => {
        const target = targets.get(id)
        const values = target && parts.get(target)
        if (!values) throw new Error(`Missing physical worksheet for ${name}`)
        return { name, values, comments: notes?.resolve(target) }
      })
      notes?.finish()
      return worksheets
    },
  }
}

/** The stored numeric literal is the worksheet cell's v element. Display
 * text can be rounded, including percentage text reported by OfficeCLI. */
function collectWorksheetFacts(text: string, counts: Map<string, number>, includeNumbers: boolean) {
  const xml = xmlParser(true, { xmlns: true, position: false })
  const path: string[] = []
  const numbers: Record<string, number> = Object.create(null)
  let formula: string | undefined
  let address: string | undefined
  let literal: string | undefined
  xml.onopentag = (tag) => {
    const spreadsheet =
      "uri" in tag &&
      (tag.uri === "http://schemas.openxmlformats.org/spreadsheetml/2006/main" ||
        tag.uri === "http://purl.oclc.org/ooxml/spreadsheetml/main")
    path.push(spreadsheet ? tag.local : "")
    if (includeNumbers && spreadsheet && path.length === 4 && path.join("/") === "worksheet/sheetData/row/c") {
      const type = tag.attributes.t?.value
      address = type === undefined || type === "n" ? tag.attributes.r?.value : undefined
    }
    if (path.length === 5 && path.join("/") === "worksheet/sheetData/row/c/f") {
      formula = ""
      address = undefined
    }
    if (address && path.length === 5 && path[4] === "v") literal = ""
  }
  xml.ontext = xml.oncdata = (value) => {
    if (formula !== undefined) formula += value
    if (literal !== undefined) literal += value
  }
  xml.onclosetag = () => {
    if (formula !== undefined && path.length === 5) {
      countStoredExcelFunctions(formula, counts)
      formula = undefined
    }
    if (path.length === 4) {
      if (address && literal?.trim()) {
        const value = Number(literal)
        if (!Number.isFinite(value) || Object.hasOwn(numbers, address)) throw new Error(`Invalid worksheet number at ${address}`)
        numbers[address] = value
      }
      address = undefined
      literal = undefined
    }
    path.pop()
  }
  xml.write(text).close()
  return numbers
}

export async function inspectOfficePackageUnsafe(
  assertSafeImageBytes: (bytes: Buffer, label: string) => Promise<void>,
  bytes: Buffer,
  format: "pptx" | "docx" | "xlsx",
  readback?: OfficeReadback,
): Promise<OfficePackageInspection> {
  if (bytes.byteLength > OFFICE_PROFILE_LIMITS.inputBytes)
    throw new Error(`Office package exceeds ${OFFICE_PROFILE_LIMITS.inputBytes} bytes`)
  const reader = officePackageReader(bytes)
  try {
    const entries = await reader.getEntries()
    if (entries.length === 0 || entries.length > MAX_ZIP_ENTRIES) {
      throw new Error(`Office package entry count ${entries.length} is outside the supported range`)
    }
    const names = new Set<string>()
    const normalizedNames = new Set<string>()
    const workbook = format === "xlsx" && readback ? workbookIndex() : undefined
    const notes = workbook && readback === "inspect" ? worksheetCommentIndex() : undefined
    const wordSource = format === "docx" && readback === "inspect"
    const presentationSource = format === "pptx" && readback === "inspect"
    const storedFunctions = format === "xlsx" ? new Map<string, number>() : undefined
    let uncompressedBytes = 0
    for (const entry of entries) {
      const name = entry.filename
      if (
        !name ||
        name.includes("\\") ||
        name.startsWith("/") ||
        name.split("/").some((segment) => segment === "." || segment === "..")
      ) {
        throw new Error(`Office package contains an unsafe ZIP entry: ${JSON.stringify(name)}`)
      }
      if (names.has(name)) throw new Error(`Office package contains a duplicate ZIP entry: ${name}`)
      names.add(name)
      const normalizedName = name.toLowerCase()
      if (normalizedNames.has(normalizedName)) {
        throw new Error(`Office package contains a case-insensitive duplicate ZIP entry: ${name}`)
      }
      normalizedNames.add(normalizedName)
      if (entry.encrypted) throw new Error(`Office package contains an encrypted ZIP entry: ${name}`)
      const thumbnail = (wordSource || presentationSource) && /^docProps\/thumbnail\.(?:png|jpe?g)$/i.test(name)
      const supportedPart =
        format === "pptx"
          ? isSupportedCreatedPptxPart(name) ||
            thumbnail ||
            (presentationSource && (
              name === "ppt/presProps.xml" ||
              name === "ppt/viewProps.xml" ||
              /^ppt\/printerSettings\/printerSettings[1-9][0-9]*\.bin$/.test(name)
            ))
          : format === "xlsx"
            ? isSupportedCreatedWorkbookPart(name) || (notes && isWorksheetCommentPart(name))
            : name === "[Content_Types].xml" ||
              name === "_rels/.rels" ||
              /^docProps\/(?:app|core|custom)\.xml$/.test(name) ||
              /^word\/(?:document|styles|settings|fontTable|webSettings|numbering|footnotes)\.xml$/.test(name) ||
              (wordSource && (
                name === "word/stylesWithEffects.xml" ||
                name === "word/comments.xml" ||
                name === "word/_rels/comments.xml.rels" ||
                /^customXml\/item(?:Props)?[1-9][0-9]*\.xml$/.test(name) ||
                /^customXml\/_rels\/item[1-9][0-9]*\.xml\.rels$/.test(name)
              )) ||
              thumbnail ||
              /^word\/(?:header|footer)[1-9][0-9]*\.xml$/.test(name) ||
              /^word\/_rels\/(?:(?:header|footer)[1-9][0-9]*|footnotes)\.xml\.rels$/.test(name) ||
              /^word\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
              /^word\/charts\/(?:chart|style|colors)[1-9][0-9]*\.xml$/.test(name) ||
              /^word\/charts\/_rels\/chart[1-9][0-9]*\.xml\.rels$/.test(name) ||
              /^word\/embeddings\/[A-Za-z0-9][A-Za-z0-9._-]*\.xlsx$/i.test(name) ||
              /^(?:word\/)?media\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|gif|webp)$/i.test(name) ||
              name === "word/_rels/document.xml.rels"
      if (!supportedPart) {
        throw new Error(`Office package contains an unsupported create-only OOXML part: ${name}`)
      }
      if (entry.uncompressedSize > MAX_UNCOMPRESSED_BYTES - uncompressedBytes) {
        throw new Error(`Office package uncompressed content exceeds ${MAX_UNCOMPRESSED_BYTES} bytes`)
      }
      const isXml = /\.(xml|rels|vml)$/i.test(name)
      const entryLimit = isXml
        ? MAX_XML_PART_BYTES
        : thumbnail || /^(?:ppt\/|word\/)?media\//.test(name)
          ? MAX_IMAGE_BYTES
          : MAX_UNCOMPRESSED_BYTES
      const addExpandedBytes = (count: number) => {
        uncompressedBytes += count
        if (uncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
          throw new Error(`Office package actual uncompressed content exceeds ${MAX_UNCOMPRESSED_BYTES} bytes`)
        }
      }
      const data = await readZipEntryBounded({ entry, name: `Office package/${name}`, entryLimit, addExpandedBytes })
      if (isXml) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(data)
        if (/<!DOCTYPE|<!ENTITY/i.test(text)) {
          throw new Error(`Office package contains a document type or entity declaration: ${name}`)
        }
        if (/\.rels$/i.test(name) && /TargetMode\s*=\s*["']External["']/i.test(text)) {
          throw new Error(`Office package contains an external package relationship: ${name}`)
        }
        if (
          (name === "[Content_Types].xml" || /\.rels$/i.test(name)) &&
          /macroEnabled|vbaProject|activeX|oleObject/i.test(text)
        ) {
          throw new Error(`Office package declares unsupported executable, macro, OLE, or ActiveX content: ${name}`)
        }
        if (name === "xl/workbook.xml") workbook?.readWorkbook(text)
        if (name === "xl/_rels/workbook.xml.rels") workbook?.readRelationships(text)
        notes?.read(name, text)
        if (storedFunctions && worksheetPart.test(name)) {
          const values = collectWorksheetFacts(text, storedFunctions, Boolean(workbook))
          workbook?.recordPart(name, values)
        }
      }
      if (thumbnail || /^(?:ppt\/|word\/)?media\//.test(name)) {
        await assertSafeImageBytes(data, `Office package media part ${name}`)
      }
      if (/^(?:ppt|word)\/embeddings\/.+\.xlsx$/i.test(name)) {
        await inspectEmbeddedWorkbook(data, addExpandedBytes)
      }
    }
    for (const required of [
      "[Content_Types].xml",
      "_rels/.rels",
      format === "pptx" ? "ppt/presentation.xml" : format === "docx" ? "word/document.xml" : "xl/workbook.xml",
    ]) {
      if (!names.has(required)) throw new Error(`Office package is missing required package entry: ${required}`)
    }
    const unitCount =
      format === "docx"
        ? 1
        : [...names].filter((name) =>
            (format === "pptx" ? /^ppt\/slides\/slide[1-9][0-9]*\.xml$/ : worksheetPart).test(name),
          ).length
    if (unitCount === 0 || unitCount > OFFICE_PROFILE_LIMITS.pagesOrFrames) {
      throw new Error(`Office package unit count ${unitCount} is unsupported`)
    }
    return {
      unitCount,
      entryCount: entries.length,
      uncompressedBytes,
      ...(wordSource && names.has("word/comments.xml") && { hasWordComments: true as const }),
      ...(workbook && { worksheets: workbook.resolve(notes) }),
      ...(storedFunctions ? { storedFunctionCounts: Object.fromEntries(storedFunctions) } : {}),
    }
  } finally {
    await reader.close()
  }
}
