import { type SkillImportPackageFile } from "../../../services/extensions"

interface WebkitFileSystemEntry {
  isFile: boolean
  isDirectory: boolean
  name: string
}

interface WebkitFileSystemFileEntry extends WebkitFileSystemEntry {
  isFile: true
  file(success: (file: File) => void, error?: (error: DOMException) => void): void
}

interface WebkitFileSystemDirectoryReader {
  readEntries(success: (entries: WebkitFileSystemEntry[]) => void, error?: (error: DOMException) => void): void
}

interface WebkitFileSystemDirectoryEntry extends WebkitFileSystemEntry {
  isDirectory: true
  createReader(): WebkitFileSystemDirectoryReader
}

interface SkillImportPayload {
  sourceName: string
  file?: File
  archive?: File
  files?: SkillImportPackageFile[]
}

function dataTransferEntries(dataTransfer: DataTransfer | null): WebkitFileSystemEntry[] {
  if (!dataTransfer?.items?.length) return []
  const entries: WebkitFileSystemEntry[] = []
  for (const item of Array.from(dataTransfer.items)) {
    const entry = (
      item as DataTransferItem & {
        webkitGetAsEntry?: () => unknown
      }
    ).webkitGetAsEntry?.() as WebkitFileSystemEntry | null | undefined
    if (entry) entries.push(entry)
  }
  return entries
}

function readFileEntry(entry: WebkitFileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject)
  })
}

async function readDirectoryEntries(
  entry: WebkitFileSystemDirectoryEntry,
  owns: () => boolean,
): Promise<WebkitFileSystemEntry[]> {
  const reader = entry.createReader()
  const entries: WebkitFileSystemEntry[] = []
  while (true) {
    const batch = await new Promise<WebkitFileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject)
    })
    if (!owns() || batch.length === 0) return entries
    entries.push(...batch)
  }
}

export async function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = typeof reader.result === "string" ? reader.result : ""
      const comma = value.indexOf(",")
      resolve(comma >= 0 ? value.slice(comma + 1) : value)
    }
    reader.onerror = () => reject(reader.error || new Error("Failed to read dropped skill file"))
    reader.readAsDataURL(file)
  })
}

async function readEntryFiles(
  entry: WebkitFileSystemEntry,
  owns: () => boolean,
  prefix = "",
): Promise<SkillImportPackageFile[]> {
  const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
  if (entry.isFile) {
    const file = await readFileEntry(entry as WebkitFileSystemFileEntry)
    if (!owns()) return []
    return [{ path: relativePath, contentBase64: await fileToBase64(file) }]
  }
  if (!entry.isDirectory) return []
  const children = await readDirectoryEntries(entry as WebkitFileSystemDirectoryEntry, owns)
  if (!owns()) return []
  const nested = await Promise.all(children.map((child) => readEntryFiles(child, owns, relativePath)))
  return nested.flat()
}

async function fileListPayload(files: File[]): Promise<SkillImportPayload | undefined> {
  if (files.length === 0) return undefined
  const first = files[0]!
  if (files.length === 1 && !first.webkitRelativePath) {
    return first.name.toLowerCase().endsWith(".zip")
      ? { sourceName: first.name, archive: first }
      : { sourceName: first.name, file: first }
  }
  return {
    sourceName: first.webkitRelativePath.split("/")[0] || first.name,
    files: await Promise.all(
      files.map(async (file) => ({
        path: file.webkitRelativePath || file.name,
        contentBase64: await fileToBase64(file),
      })),
    ),
  }
}

export async function projectSkillPayload(
  source: DragEvent | File[],
  owns: () => boolean,
): Promise<SkillImportPayload | undefined> {
  if (Array.isArray(source)) return fileListPayload(source)
  const entries = dataTransferEntries(source.dataTransfer)
  if (!entries.length) return fileListPayload(Array.from(source.dataTransfer?.files ?? []))
  if (entries.length === 1 && entries[0]!.isFile) {
    return fileListPayload([await readFileEntry(entries[0] as WebkitFileSystemFileEntry)])
  }
  const files = (await Promise.all(entries.map((entry) => readEntryFiles(entry, owns)))).flat()
  const sourceName = entries.length === 1 ? entries[0]!.name : "dropped-skills"
  return { sourceName, files }
}
