import { isCanonicalProjectRelativePath } from "../project-path.js"
import {
  EXPERT_SQUAD_ASSETS_DIRECTORY,
  type ExpertSquadPackageFile,
  type ExpertSquadPackageDefinition,
  EXPERT_SQUAD_MANIFEST_PATH,
} from "./definitions.js"
import {
  type ExpertSquadValidationDiagnostic,
  ExpertSquadValidationError,
  throwValidationDiagnostics,
} from "./diagnostics.js"
import { manifestShapeDiagnostics, validateExpertSquadManifestDispatchTopology } from "./topology.js"

export function assertCanonicalRelativePath(value: string): string {
  if (!isCanonicalProjectRelativePath(value)) {
    throw new Error(`Expert squad package path must be canonical and cross-platform: ${JSON.stringify(value)}`)
  }
  return value
}

export function expertSquadAssetPath(relativePath: string): string {
  const canonical = assertCanonicalRelativePath(relativePath)
  return `${EXPERT_SQUAD_ASSETS_DIRECTORY}/${canonical}`
}

function validatePackageFiles(files: Readonly<Record<string, ExpertSquadPackageFile>>) {
  const fileKeys = new Set<string>()
  const directoryKeys = new Set<string>()
  const entries = Object.entries(files).sort(([left], [right]) => left.localeCompare(right))

  for (const [relativePath, content] of entries) {
    assertCanonicalRelativePath(relativePath)
    if (typeof content !== "string" && !(content instanceof Uint8Array)) {
      throw new Error(`Expert squad package file must be text or bytes: ${JSON.stringify(relativePath)}`)
    }
    const segments = relativePath.split("/")
    const fileKey = relativePath.toLowerCase()
    if (fileKeys.has(fileKey)) {
      throw new Error(`Duplicate expert squad package path after case normalization: ${relativePath}`)
    }
    if (directoryKeys.has(fileKey)) {
      throw new Error(`Expert squad package file/directory collision: ${relativePath}`)
    }
    for (let index = 1; index < segments.length; index++) {
      const directoryKey = segments.slice(0, index).join("/").toLowerCase()
      if (fileKeys.has(directoryKey)) {
        throw new Error(`Expert squad package file/directory collision: ${relativePath}`)
      }
      directoryKeys.add(directoryKey)
    }
    fileKeys.add(fileKey)
  }

  return entries
}

function collectPackageFileDiagnostics(
  files: Readonly<Record<string, ExpertSquadPackageFile>>,
): ExpertSquadValidationDiagnostic[] {
  const diagnostics: ExpertSquadValidationDiagnostic[] = []
  const fileKeys = new Map<string, string>()
  const directoryKeys = new Map<string, string>()
  for (const [relativePath, content] of Object.entries(files).sort(([left], [right]) => left.localeCompare(right))) {
    const diagnosticPath = `files.${relativePath}`
    try {
      assertCanonicalRelativePath(relativePath)
    } catch (error) {
      diagnostics.push({ path: diagnosticPath, message: error instanceof Error ? error.message : String(error) })
      continue
    }
    if (typeof content !== "string" && !(content instanceof Uint8Array)) {
      diagnostics.push({ path: diagnosticPath, message: "must be text or bytes" })
    }
    const segments = relativePath.split("/")
    const fileKey = relativePath.toLowerCase()
    const priorFile = fileKeys.get(fileKey)
    if (priorFile) {
      diagnostics.push({ path: diagnosticPath, message: `case-collides with package file ${priorFile}` })
    }
    const priorDirectory = directoryKeys.get(fileKey)
    if (priorDirectory) {
      diagnostics.push({ path: diagnosticPath, message: `collides with package directory ${priorDirectory}` })
    }
    for (let index = 1; index < segments.length; index++) {
      const directory = segments.slice(0, index).join("/")
      const directoryKey = directory.toLowerCase()
      const parentFile = fileKeys.get(directoryKey)
      if (parentFile) {
        diagnostics.push({ path: diagnosticPath, message: `parent directory collides with package file ${parentFile}` })
      }
      directoryKeys.set(directoryKey, directory)
    }
    fileKeys.set(fileKey, relativePath)
  }
  return diagnostics
}

function collectRequiredPackageTextDiagnostic(
  files: Readonly<Record<string, ExpertSquadPackageFile>>,
  relativePath: string,
  context: string,
): ExpertSquadValidationDiagnostic[] {
  try {
    requiredPackageText(files, relativePath, context)
    return []
  } catch (error) {
    return [{ path: `files.${relativePath}`, message: error instanceof Error ? error.message : String(error) }]
  }
}

function requiredPackageText(
  files: Readonly<Record<string, ExpertSquadPackageFile>>,
  relativePath: string,
  context: string,
): string {
  const content = files[relativePath]
  if (content === undefined) throw new Error(`${context}: missing required package file ${relativePath}`)
  let text: string
  if (typeof content === "string") {
    text = content
  } else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(content)
    } catch {
      throw new Error(`${context}: required package file must be UTF-8 text: ${relativePath}`)
    }
  }
  if (!text.trim()) throw new Error(`${context}: required package file must not be blank: ${relativePath}`)
  return text
}

export function validateExpertSquadPackageDefinition(input: unknown): ExpertSquadPackageDefinition {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ExpertSquadValidationError([{ path: "definition", message: "must be an object" }])
  }
  const candidate = input as Partial<ExpertSquadPackageDefinition>
  const manifestShape = manifestShapeDiagnostics(candidate.manifest)
  const diagnostics = [...manifestShape.diagnostics]
  if (!candidate.files || typeof candidate.files !== "object" || Array.isArray(candidate.files)) {
    diagnostics.push({ path: "files", message: "must be an object" })
  }
  throwValidationDiagnostics(diagnostics)
  const manifest = validateExpertSquadManifestDispatchTopology(manifestShape.manifest)
  const definition = { manifest, files: candidate.files! }
  const packageDiagnostics = collectPackageFileDiagnostics(definition.files)
  if (Object.keys(definition.files).some((file) => file.toLowerCase() === EXPERT_SQUAD_MANIFEST_PATH)) {
    packageDiagnostics.push({
      path: `files.${EXPERT_SQUAD_MANIFEST_PATH}`,
      message: `${EXPERT_SQUAD_MANIFEST_PATH} is owned by the expert squad package manifest`,
    })
  }
  packageDiagnostics.push(
    ...collectRequiredPackageTextDiagnostic(definition.files, definition.manifest.readme, "Expert squad README"),
    ...collectRequiredPackageTextDiagnostic(
      definition.files,
      definition.manifest.selector.instructions,
      "Expert squad selector instructions",
    ),
  )

  const promptProjections = [
    ["orchestrator", definition.manifest.capability_projection.scheduler],
    ...Object.entries(definition.manifest.capability_projection.agents),
  ] as const
  for (const [agentID, projection] of promptProjections) {
    if (!projection.prompt) continue
    const expectedPath = `agents/${agentID}/system.md`
    if (projection.prompt !== expectedPath) {
      packageDiagnostics.push({
        path: `manifest.capability_projection.${agentID}.prompt`,
        message: `must use its canonical owner path ${expectedPath}`,
      })
      continue
    }
    packageDiagnostics.push(
      ...collectRequiredPackageTextDiagnostic(definition.files, projection.prompt, `Expert squad ${agentID} prompt`),
    )
  }
  throwValidationDiagnostics(packageDiagnostics)
  return input as ExpertSquadPackageDefinition
}

export function renderExpertSquadPackageFiles(
  definition: ExpertSquadPackageDefinition,
): Record<string, ExpertSquadPackageFile> {
  validateExpertSquadPackageDefinition(definition)
  const files = {
    [EXPERT_SQUAD_MANIFEST_PATH]: `${JSON.stringify(definition.manifest, null, 2)}\n`,
    ...definition.files,
  }
  return Object.fromEntries(validatePackageFiles(files))
}
