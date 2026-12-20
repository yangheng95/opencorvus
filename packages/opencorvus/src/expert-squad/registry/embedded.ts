import { Filesystem } from "@/util/filesystem"
import { readExpertSquadInstallationMetadata } from "@/expert-squad/installation-metadata"
import path from "path"
import {
  type CatalogDeclaration,
  MANIFEST,
  displayName,
  type Manifest,
  type SelectorMetadata,
  type EmbeddedPackageSource,
  type EmbeddedPackageDeclaration,
  type EmbeddedCatalogDeclaration,
  type EmbeddedPackage,
  type Projection,
} from "./contract"
import {
  validatePackageRoot,
  readJsoncFile,
  parseManifest,
  assertFile,
  assertSelectorInstructionsPath,
  type ParsedPackageMetadata,
  validatePackageTree,
  assertNonBlankFile,
  embeddedPackageTextFile,
  embeddedPackageDigest,
  parseManifestText,
  assertSafeManifestRelativePath,
  agentPromptPath,
} from "./tree"
import { parseReadmeText, validateProjectionTopology } from "./manifest"

export async function readPackageDeclaration(
  root: string,
  options: { canonicalFolder: boolean; rawManifest?: unknown },
): Promise<CatalogDeclaration> {
  const normalizedRoot = Filesystem.normalizePath(root)
  await validatePackageRoot(normalizedRoot)
  const manifestPath = path.join(normalizedRoot, MANIFEST)
  const rawManifest = "rawManifest" in options ? options.rawManifest : await readJsoncFile(manifestPath)
  const manifest = parseManifest(rawManifest)
  validatePromptProfileManifest(manifest)

  const folderID = path.basename(normalizedRoot)
  const folderNamespace = path.basename(path.dirname(normalizedRoot))
  if (options.canonicalFolder && manifest.id !== folderID) {
    throw new Error(`expert squad id "${manifest.id}" must match folder "${folderID}"`)
  }
  if (options.canonicalFolder && manifest.namespace !== folderNamespace) {
    throw new Error(`expert squad namespace "${manifest.namespace}" must match folder "${folderNamespace}"`)
  }

  const readmePath = await assertFile(normalizedRoot, manifest.readme, "readme")
  assertSelectorInstructionsPath(manifest.selector.instructions, "selector.instructions")
  await assertFile(normalizedRoot, manifest.selector.instructions, "selector.instructions")
  const installationMetadata = await readExpertSquadInstallationMetadata(normalizedRoot)
  return {
    id: manifest.id,
    namespace: manifest.namespace,
    root: normalizedRoot,
    manifestPath,
    readmePath,
    name: displayName(manifest),
    label: manifest.label,
    description: manifest.description,
    version: manifest.version,
    manifest,
    selector: selectorMetadata(manifest),
    ...(installationMetadata ? { generation: installationMetadata.generation } : {}),
  }
}

export async function readPackageMetadata(
  root: string,
  options: { canonicalFolder: boolean },
): Promise<ParsedPackageMetadata> {
  const declaration = await readPackageDeclaration(root, options)
  await validatePackageTree(declaration.root)
  const readmeContent = parseReadmeText(await Filesystem.readText(declaration.readmePath), "readme")
  return { ...declaration, readmeContent }
}

export async function readCatalogSelectorInstructions(metadata: ParsedPackageMetadata): Promise<string> {
  const instructions = metadata.manifest.selector.instructions
  assertSelectorInstructionsPath(instructions, "selector.instructions")
  const selectorPath = await assertNonBlankFile(metadata.root, instructions, "selector.instructions")
  return (await Filesystem.readText(selectorPath)).trim()
}

export function selectorMetadata(manifest: Manifest): SelectorMetadata {
  return {
    ref: `selector/${manifest.id}`,
    id: manifest.id,
    label: manifest.label,
    description: manifest.description,
    summary: manifest.selector.summary,
    selection_guidance: manifest.selector.selection_guidance,
  }
}

export function loadEmbeddedPackageDeclaration(source: EmbeddedPackageSource): EmbeddedPackageDeclaration {
  const declaration = loadEmbeddedCatalogDeclaration(source)
  const manifest = declaration.manifest
  const readmeContent = embeddedPackageTextFile(
    source.files[manifest.readme],
    `embedded expert squad ${manifest.id} ${manifest.readme}`,
  )
  const parsedReadmeContent = parseReadmeText(readmeContent, `embedded expert squad ${manifest.id} ${manifest.readme}`)

  assertSelectorInstructionsPath(
    manifest.selector.instructions,
    `embedded expert squad ${manifest.id}.selector.instructions`,
  )
  const instructions = embeddedPackageTextFile(
    source.files[manifest.selector.instructions],
    `embedded expert squad ${manifest.id} selector instructions ${manifest.selector.instructions}`,
  )
  const selectorInstructions = instructions.trim()
  if (!selectorInstructions) {
    throw new Error(
      `embedded expert squad ${manifest.id}: blank selector instructions ${manifest.selector.instructions}`,
    )
  }

  return {
    ...declaration,
    packageDigest: embeddedPackageDigest(source),
    selector: selectorMetadata(manifest),
    readmeContent: parsedReadmeContent,
    selectorInstructions,
  }
}

export function loadEmbeddedCatalogDeclaration(source: EmbeddedPackageSource): EmbeddedCatalogDeclaration {
  const manifestText = embeddedPackageTextFile(source.files[MANIFEST], `embedded expert squad ${source.id}/${MANIFEST}`)
  const manifest = parseManifestText(manifestText, `embedded expert squad ${source.id}/${MANIFEST}`)
  validatePromptProfileManifest(manifest)
  if (manifest.id !== source.id) {
    throw new Error(`embedded expert squad source id "${source.id}" does not match manifest id "${manifest.id}"`)
  }
  if (manifest.namespace !== source.namespace) {
    throw new Error(
      `embedded expert squad source namespace "${source.namespace}" does not match manifest namespace "${manifest.namespace}"`,
    )
  }
  return {
    id: manifest.id,
    namespace: manifest.namespace,
    name: displayName(manifest),
    label: manifest.label,
    description: manifest.description,
    version: manifest.version,
    manifest,
  }
}

export function loadEmbeddedPackage(source: EmbeddedPackageSource): EmbeddedPackage {
  const declaration = loadEmbeddedPackageDeclaration(source)
  const { manifest } = declaration

  const agents: Record<string, string> = {}
  const promptProjections: Array<readonly [string, Projection]> = [
    ["orchestrator", manifest.capability_projection.scheduler],
    ...Object.entries(manifest.capability_projection.agents),
  ]
  for (const [agentID, projection] of promptProjections) {
    if (!projection.prompt) continue
    const context = `embedded expert squad ${manifest.id}.capability_projection.${agentID === "orchestrator" ? "scheduler" : `agents.${agentID}`}.prompt`
    assertSafeManifestRelativePath(projection.prompt, context)
    const prompt = embeddedPackageTextFile(
      source.files[projection.prompt],
      `embedded expert squad ${manifest.id} prompt file ${projection.prompt}`,
    )
    const trimmed = prompt.trim()
    if (!trimmed) throw new Error(`embedded expert squad ${manifest.id}: blank prompt file ${projection.prompt}`)
    agents[agentID] = trimmed
  }

  return {
    ...declaration,
    packageDigest: declaration.packageDigest,
    promptProfile: {
      label: manifest.label,
      description: manifest.description,
      agents,
    },
  }
}

export function validatePromptProfileManifest(manifest: Manifest) {
  validateProjectionTopology(manifest)
  const projections: Array<readonly [string, Projection, string]> = [
    ["orchestrator", manifest.capability_projection.scheduler, "capability_projection.scheduler"],
    ...Object.entries(manifest.capability_projection.agents).map(
      ([agentID, projection]) => [agentID, projection, `capability_projection.agents.${agentID}`] as const,
    ),
  ]
  for (const [agentID, projection, context] of projections) {
    if (!projection.prompt) continue
    const expected = agentPromptPath(agentID)
    if (projection.prompt !== expected) throw new Error(`${context}.prompt must be ${expected}`)
  }
}
