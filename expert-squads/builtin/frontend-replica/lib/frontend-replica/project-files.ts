import path from "node:path"
import fs from "node:fs/promises"
import { type SourceInputProvenance } from "./project-model"

export async function assertWebpageEvidenceInputs(webpageEvidenceDir: string): Promise<void> {
  const required = [
    path.join(webpageEvidenceDir, "source-skeleton", "index.html"),
    path.join(webpageEvidenceDir, "source-skeleton", "critical.css"),
    path.join(webpageEvidenceDir, "source-skeleton", "full-source.css"),
    path.join(webpageEvidenceDir, "source-ir", "content-model.json"),
    path.join(webpageEvidenceDir, "source-ir", "component-tree.json"),
    path.join(webpageEvidenceDir, "page.ir.json"),
    path.join(webpageEvidenceDir, "assets", "manifest.json"),
    path.join(webpageEvidenceDir, "web-clone-source-manifest.json"),
  ]
  const missing: string[] = []
  for (const file of required) {
    if (!(await exists(file))) missing.push(file)
  }
  if (missing.length > 0) throw new Error(`Webpage evidence source-project inputs are missing: ${missing.join(", ")}`)
}

export function recordConsumedSourceInput(provenance: SourceInputProvenance, filePath: string): void {
  const relativePath = path.relative(provenance.rootDir, filePath)
  if (
    relativePath === "" ||
    relativePath === ".." ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error(`Source-project input is outside webpage evidence root: ${filePath}`)
  }
  provenance.consumedPaths.add(relativePath.split(path.sep).join(path.posix.sep))
}

export function consumedSourceInputs(provenance: SourceInputProvenance): string[] {
  return [...provenance.consumedPaths].sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))
}

export async function writeFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content, "utf8")
}

export async function writeJson(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`)
}

export async function readText(filePath: string, provenance?: SourceInputProvenance): Promise<string> {
  const text = await fs.readFile(filePath, "utf8")
  if (provenance) recordConsumedSourceInput(provenance, filePath)
  return text
}

export async function readJsonOptional(filePath: string, provenance?: SourceInputProvenance): Promise<unknown> {
  let text: string
  try {
    text = await fs.readFile(filePath, "utf8")
  } catch (error) {
    if (isMissingFileError(error)) return undefined
    throw error
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (provenance) recordConsumedSourceInput(provenance, filePath)
    return parsed
  } catch (error) {
    throw new Error(`Malformed JSON in existing webpage evidence input: ${filePath}`, { cause: error })
  }
}

export async function readJsonRequired(filePath: string, provenance?: SourceInputProvenance): Promise<unknown> {
  const value = await readJsonOptional(filePath, provenance)
  if (value === undefined) throw new Error(`Required JSON input is missing: ${filePath}`)
  return value
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath)
    return true
  } catch (error) {
    if (isMissingFileError(error)) return false
    throw error
  }
}
