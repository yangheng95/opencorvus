import {
  type SourceProjectData,
  type SourceTable,
  type SourceList,
  type SourceCard,
  type SourceRepeatedGroup,
  type SourceComponentPattern,
  type SourceComponent,
  type SourceAssetRef,
} from "./project-model"
import {
  rankTextSignals,
  collectVisibleStrings,
  collectSkeletonText,
  readArray,
  asRecord,
  readStringArray,
  readTableRows,
  readString,
  toComponentName,
  sanitizeAssetPreview,
} from "./project-values"

export function buildSourceProjectData(input: {
  sourceSkeleton: string
  contentModel: unknown
  componentTree: unknown
  assetManifest: unknown
}): SourceProjectData {
  const tables = readTables(input.contentModel)
  const lists = readLists(input.contentModel)
  const cards = readCards(input.contentModel)
  const repeatedGroups = readRepeatedGroups(input.contentModel)
  const sourceComponentPatterns = readSourceComponentPatterns(input.contentModel)
  const components = readComponents(input.componentTree)
  const assets = readAssetRefs(input.assetManifest)
  const textSignals = rankTextSignals([
    ...collectVisibleStrings(input.contentModel),
    ...components.flatMap((component) => [component.name, ...component.textPreview]),
    ...tables.flatMap((table) => [...table.headers, ...table.rows.flat()]),
    ...lists.flatMap((list) => list.items),
    ...cards.flatMap((card) => [...card.text, ...card.fields.map((field) => field.value)]),
    ...repeatedGroups.flatMap((group) => group.sampleTexts),
    ...collectSkeletonText(input.sourceSkeleton),
  ])

  return {
    textSignals,
    components,
    tables,
    lists,
    cards,
    repeatedGroups,
    sourceComponentPatterns,
    assets,
  }
}

function readTables(contentModel: unknown): SourceTable[] {
  return readArray(contentModel, "tables")
    .map((item, index) => {
      const row = asRecord(item)
      const headers = readStringArray(row.headers).filter((value) => value.length > 0)
      const rows = readTableRows(row.rows)
      return {
        title: readString(row.title) ?? `Table ${index + 1}`,
        headers,
        rows,
      }
    })
    .filter((table) => table.headers.length > 0 || table.rows.length > 0)
}

function readLists(contentModel: unknown): SourceList[] {
  return readArray(contentModel, "lists")
    .map((item, index) => {
      const row = asRecord(item)
      return {
        title: readString(row.title) ?? `List ${index + 1}`,
        items: readStringArray(row.items),
      }
    })
    .filter((list) => list.items.length > 0)
}

function readCards(contentModel: unknown): SourceCard[] {
  return readArray(contentModel, "cards")
    .map((item, index) => {
      const row = asRecord(item)
      const fields: Array<{ label?: string; value: string }> = []
      for (const field of readArray(row, "fields")) {
        const fieldRow = asRecord(field)
        const value = readString(fieldRow.value) ?? readString(fieldRow.text)
        if (!value) continue
        const label = readString(fieldRow.label)
        fields.push(label ? { label, value } : { value })
      }
      return {
        title: readString(row.title) ?? `Card ${index + 1}`,
        fields,
        text: readStringArray(row.text),
      }
    })
    .filter((card) => card.fields.length > 0 || card.text.length > 0)
}

function readRepeatedGroups(contentModel: unknown): SourceRepeatedGroup[] {
  return readArray(contentModel, "repeatedGroups")
    .map((item, index) => {
      const row = asRecord(item)
      return {
        title: readString(row.title) ?? `Repeated group ${index + 1}`,
        sampleTexts: readStringArray(row.sampleTexts),
      }
    })
    .filter((group) => group.sampleTexts.length > 0)
}

function readSourceComponentPatterns(contentModel: unknown): SourceComponentPattern[] {
  return readArray(contentModel, "sourceComponentPatterns")
    .map((item): SourceComponentPattern | undefined => {
      const row = asRecord(item)
      const nodeId = readString(row.nodeId)
      if (!nodeId) return undefined
      return {
        nodeId,
        kind: readString(row.kind),
        signals: asRecord(row.signals),
      }
    })
    .filter((item): item is SourceComponentPattern => Boolean(item))
}

function readComponents(componentTree: unknown): SourceComponent[] {
  return readArray(componentTree, "components").map((item, index) => {
    const row = asRecord(item)
    const name = readString(row.name) ?? `SourceComponent${index + 1}`
    return {
      name: toComponentName(name, index),
      kind: readString(row.kind),
      tag: readString(row.tag),
      classNames: readStringArray(row.classNames),
      textPreview: readStringArray(row.textPreview),
    }
  })
}

function readAssetRefs(assetManifest: unknown): SourceAssetRef[] {
  const root = asRecord(assetManifest)
  const assets = Array.isArray(root.assets) ? root.assets : Array.isArray(assetManifest) ? assetManifest : []
  const refs: SourceAssetRef[] = []
  for (const item of assets) {
    const row = asRecord(item)
    const id = readString(row.id)
    const kind = readString(row.kind)
    const assetPath = readString(row.path)
    if (!id || !kind || !assetPath) continue
    const ref: SourceAssetRef = { id, kind, path: assetPath }
    const mime = readString(row.mime)
    const semanticRole = readString(row.semanticRole)
    const preview = sanitizeAssetPreview(readString(row.preview))
    if (mime) ref.mime = mime
    if (semanticRole) ref.semanticRole = semanticRole
    if (preview) ref.preview = preview
    if (typeof row.bytes === "number") ref.bytes = row.bytes
    refs.push(ref)
  }
  return refs
}
