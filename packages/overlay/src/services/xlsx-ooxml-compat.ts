import type { Entry } from "@zip.js/zip.js"

const OFFICE_DOCUMENT_REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"
const STRICT_OFFICE_DOCUMENT_REL_TYPE = "http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument"
const STYLES_REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles"
const STYLES_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"

const MINIMAL_ECMA376_STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
  `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
  `</styleSheet>`

function normalizeArchivePath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\/+/, "")
}

function readXmlAttribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)
  return match ? (match[1] ?? match[2]) : undefined
}

function resolveWorkbookPartPath(rootRelsXml: string | undefined): string {
  if (rootRelsXml) {
    const tags = rootRelsXml.match(/<Relationship\b[^>]*>/gi) ?? []
    for (const tag of tags) {
      const type = readXmlAttribute(tag, "Type")?.trim()
      if (type !== OFFICE_DOCUMENT_REL_TYPE && type !== STRICT_OFFICE_DOCUMENT_REL_TYPE) continue
      const target = readXmlAttribute(tag, "Target")?.trim()
      if (target) return normalizeArchivePath(target)
    }
  }
  return "xl/workbook.xml"
}

function hasStylesRelationship(relsXml: string): boolean {
  const tags = relsXml.match(/<Relationship\b[^>]*>/gi) ?? []
  return tags.some((tag) => {
    const type = readXmlAttribute(tag, "Type")?.trim().toLowerCase() ?? ""
    return type.endsWith("/relationships/styles")
  })
}

function allocateNextRelationshipId(relsXml: string): string {
  const used = new Set<string>()
  const tags = relsXml.match(/<Relationship\b[^>]*>/gi) ?? []
  for (const tag of tags) {
    const id = readXmlAttribute(tag, "Id")
    if (id) used.add(id)
  }
  let index = 1
  while (used.has(`rId${index}`)) index += 1
  return `rId${index}`
}

function insertStylesRelationship(existingRelsXml: string | undefined, target: string): string | undefined {
  if (!existingRelsXml) {
    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="${STYLES_REL_TYPE}" Target="${target}"/>` +
      `</Relationships>`
    )
  }
  const relId = allocateNextRelationshipId(existingRelsXml)
  const element = `<Relationship Id="${relId}" Type="${STYLES_REL_TYPE}" Target="${target}"/>`
  const closingIndex = existingRelsXml.lastIndexOf("</Relationships>")
  if (closingIndex !== -1) {
    return `${existingRelsXml.slice(0, closingIndex)}${element}${existingRelsXml.slice(closingIndex)}`
  }
  const selfClosing = /<Relationships\b([^>]*)\/\s*>/i.exec(existingRelsXml)
  if (selfClosing) {
    return existingRelsXml.replace(selfClosing[0], `<Relationships${selfClosing[1]}>${element}</Relationships>`)
  }
  return undefined
}

function insertStylesContentTypeOverride(contentTypesXml: string, stylesPath: string): string | undefined {
  const override = `<Override PartName="/${stylesPath}" ContentType="${STYLES_CONTENT_TYPE}"/>`
  const closingIndex = contentTypesXml.lastIndexOf("</Types>")
  if (closingIndex === -1) return undefined
  return `${contentTypesXml.slice(0, closingIndex)}${override}${contentTypesXml.slice(closingIndex)}`
}

/**
 * ECMA-376 SpreadsheetML workbooks without cell formatting may legally omit the
 * optional `xl/styles.xml` part and its workbook relationship. The bundled
 * `@silurus/ooxml` WASM viewer requires a stylesheet part, so synthesize a
 * minimal default stylesheet in memory strictly for valid styleless workbooks
 * without altering the source file or masking genuinely corrupt archives.
 */
export async function ensureXlsxStylesheetForPreview(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  let reader: InstanceType<(typeof import("@zip.js/zip.js"))["ZipReader"]> | undefined
  try {
    const { TextReader, TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } =
      await import("@zip.js/zip.js")
    reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(buffer)))
    const entries = await reader.getEntries()
    if (entries.length === 0) return buffer

    const fileEntries: Array<{ entry: Entry; normalized: string; lower: string }> = []
    const byLowerPath = new Map<string, { entry: Entry; normalized: string }>()
    for (const entry of entries) {
      if (entry.directory) continue
      const normalized = normalizeArchivePath(entry.filename)
      const lower = normalized.toLowerCase()
      fileEntries.push({ entry, normalized, lower })
      byLowerPath.set(lower, { entry, normalized })
    }

    const contentTypesRecord = byLowerPath.get("[content_types].xml")
    if (!contentTypesRecord?.entry.getData) return buffer
    const contentTypesXml = await contentTypesRecord.entry.getData(new TextWriter())
    if (contentTypesXml.toLowerCase().includes(STYLES_CONTENT_TYPE)) return buffer

    const rootRelsRecord = byLowerPath.get("_rels/.rels")
    const rootRelsXml = rootRelsRecord?.entry.getData
      ? await rootRelsRecord.entry.getData(new TextWriter())
      : undefined
    const workbookPath = resolveWorkbookPartPath(rootRelsXml)
    if (!byLowerPath.has(workbookPath.toLowerCase())) return buffer

    const slashIndex = workbookPath.lastIndexOf("/")
    const workbookDir = slashIndex >= 0 ? workbookPath.slice(0, slashIndex + 1) : ""
    const workbookFile = slashIndex >= 0 ? workbookPath.slice(slashIndex + 1) : workbookPath
    const stylesPath = `${workbookDir}styles.xml`
    const stylesLower = stylesPath.toLowerCase()
    if (
      byLowerPath.has(stylesLower) ||
      fileEntries.some((item) => item.lower === "styles.xml" || item.lower.endsWith("/styles.xml"))
    ) {
      return buffer
    }

    const relsPath = `${workbookDir}_rels/${workbookFile}.rels`
    const relsLower = relsPath.toLowerCase()
    const existingRelsRecord = byLowerPath.get(relsLower)
    const existingRelsXml = existingRelsRecord?.entry.getData
      ? await existingRelsRecord.entry.getData(new TextWriter())
      : undefined
    // If the workbook already references a stylesheet that is missing from the
    // archive, preserve the original buffer so the broken-reference error surfaces.
    if (existingRelsXml && hasStylesRelationship(existingRelsXml)) return buffer

    const updatedContentTypesXml = insertStylesContentTypeOverride(contentTypesXml, stylesPath)
    const updatedRelsXml = insertStylesRelationship(existingRelsXml, "styles.xml")
    if (!updatedContentTypesXml || !updatedRelsXml) return buffer

    const outputWriter = new Uint8ArrayWriter()
    const zipWriter = new ZipWriter(outputWriter)
    let wroteRels = false
    for (const item of fileEntries) {
      if (item.lower === "[content_types].xml") {
        await zipWriter.add(item.normalized, new TextReader(updatedContentTypesXml))
        continue
      }
      if (item.lower === relsLower) {
        await zipWriter.add(item.normalized, new TextReader(updatedRelsXml))
        wroteRels = true
        continue
      }
      if (!item.entry.getData) return buffer
      const rawBytes = await item.entry.getData(new Uint8ArrayWriter())
      await zipWriter.add(item.normalized, new Uint8ArrayReader(rawBytes))
    }
    if (!wroteRels) {
      await zipWriter.add(relsPath, new TextReader(updatedRelsXml))
    }
    await zipWriter.add(stylesPath, new TextReader(MINIMAL_ECMA376_STYLES_XML))
    const bytes = await zipWriter.close()
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return copy.buffer
  } catch {
    return buffer
  } finally {
    await reader?.close().catch(() => undefined)
  }
}
