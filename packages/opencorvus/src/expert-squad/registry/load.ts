import { Filesystem } from "@/util/filesystem"
import { Global } from "@/global"
import { ExpertSquadPackageLocations } from "@/expert-squad/locations"
import {
  EXPERT_SQUAD_INSTALLATION_METADATA_FILE,
  readExpertSquadInstallationMetadata,
} from "@/expert-squad/installation-metadata"
import {
  materializeExpertSquadCapabilities,
  type MaterializedExpertSquadCapabilities,
} from "@/expert-squad/capability-grants"
import * as fs from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "path"
import z from "zod"
import {
  type Manifest,
  type Projection,
  type LoadedPackage,
  PACKAGE_SNAPSHOT_ABI,
  MANIFEST,
  isImmutableSnapshotRoot,
  type CatalogPackage,
  displayName,
  type CatalogDeclaration,
  Namespace,
  ID,
} from "./contract"
import {
  type ParsedPackageMetadata,
  readOptionalDirectoryEntries,
  readRequiredDirectoryEntries,
  assertNonBlankFile,
  lstatIfExists,
  packageDigest,
  capturePackageSource,
  materializeCapturedPackageSnapshot,
  writeCapturedPackage,
  capturePackageTree,
  parseManifestText,
  assertSafeManifestRelativePath,
  assertSelectorInstructionsPath,
} from "./tree"
import { assertAgentID, agentProjectionEntries, projectionBaseRole, parseReadmeText } from "./manifest"
import {
  readPackageMetadata,
  validatePromptProfileManifest,
  readCatalogSelectorInstructions,
  selectorMetadata,
  readPackageDeclaration,
} from "./embedded"
import { collectPackageResources, immutableMap, deepFreeze } from "./resources"
import {
  validateProjection,
  assertAgentLocalResourcesProjected,
  assertSharedResourcesProjected,
  preparePackageToolBundles,
  assertLibraryFilesReachable,
  assertAssetFilesReachable,
} from "./validate"

function projectionForAgentDirectory(manifest: Manifest, agentID: string): Projection | undefined {
  if (agentID === "orchestrator") return manifest.capability_projection.scheduler
  return manifest.capability_projection.agents[agentID]
}

async function validateAgentFiles(metadata: ParsedPackageMetadata) {
  const agentRoot = path.join(metadata.root, "agents")
  for (const entry of await readOptionalDirectoryEntries(agentRoot, "agents")) {
    if (!entry.isDirectory()) throw new Error(`agents.${entry.name}: expected directory`)
    const agentID = entry.name
    if (agentID !== "orchestrator") assertAgentID(agentID, `agents.${agentID}`)
    const projection = projectionForAgentDirectory(metadata.manifest, agentID)
    if (!projection) throw new Error(`agents.${agentID}: directory requires capability_projection.agents.${agentID}`)
    const allowed = new Set(["system.md", "skills", "tools", "mcp", "lib"])
    const entries = await readRequiredDirectoryEntries(path.join(agentRoot, agentID), `agents.${agentID}`)
    for (const child of entries) {
      if (!allowed.has(child.name)) throw new Error(`agents.${agentID}.${child.name}: unexpected package entry`)
      if (child.name === "system.md" && !child.isFile()) {
        throw new Error(`agents.${agentID}.system.md: expected file`)
      }
      if (child.name !== "system.md" && !child.isDirectory()) {
        throw new Error(`agents.${agentID}.${child.name}: expected directory`)
      }
    }
    const hasPromptFile = entries.some((child) => child.name === "system.md")
    if (hasPromptFile && !projection.prompt) {
      throw new Error(`agents.${agentID}.system.md: file requires a prompt declaration on its capability projection`)
    }
  }

  const projections: Array<readonly [string, Projection, string]> = [
    ["orchestrator", metadata.manifest.capability_projection.scheduler, "capability_projection.scheduler"],
    ...Object.entries(metadata.manifest.capability_projection.agents).map(
      ([agentID, projection]) => [agentID, projection, `capability_projection.agents.${agentID}`] as const,
    ),
  ]
  for (const [, projection, context] of projections) {
    if (projection.prompt) await assertNonBlankFile(metadata.root, projection.prompt, `${context}.prompt`)
  }
}

async function readPromptProfile(metadata: ParsedPackageMetadata): Promise<LoadedPackage["promptProfile"]> {
  const agents: Record<string, string> = {}
  const projections: Array<readonly [string, Projection, string]> = [
    ["orchestrator", metadata.manifest.capability_projection.scheduler, "capability_projection.scheduler"],
    ...Object.entries(metadata.manifest.capability_projection.agents).map(
      ([agentID, projection]) => [agentID, projection, `capability_projection.agents.${agentID}`] as const,
    ),
  ]
  for (const [agentID, projection, context] of projections) {
    if (!projection.prompt) continue
    const file = await assertNonBlankFile(metadata.root, projection.prompt, `${context}.prompt`)
    agents[agentID] = (await Filesystem.readText(file)).trim()
  }
  return {
    label: metadata.label,
    description: metadata.description,
    agents,
  }
}

async function loadValidatedPackageSnapshot(
  root: string,
  canonicalFolder: boolean,
  packageRevisionDigest: string,
): Promise<LoadedPackage> {
  const metadata = await readPackageMetadata(root, { canonicalFolder })
  const { manifest } = metadata
  validatePromptProfileManifest(manifest)
  await validateAgentFiles(metadata)
  const selectorInstructions = await readCatalogSelectorInstructions(metadata)

  const { Skill } = await import("@/skill")
  const resources = await collectPackageResources(metadata.root, manifest, Skill.PackageDefinition)

  const { AgentToolPool } = await import("@/agent/tool-pool-contract")
  const knownBuiltInToolIDs = AgentToolPool.coreBuiltInToolIDs()
  const knownDefaultHostToolIDs = AgentToolPool.allPackageProjectableDefaultHostToolIDs()
  const materializedCapabilities: MaterializedExpertSquadCapabilities[] = []
  const schedulerCapabilities = materializeExpertSquadCapabilities({
    manifest,
    projection: manifest.capability_projection.scheduler,
    runtime: { kind: "scheduler" },
    context: "capability_projection.scheduler",
  })
  materializedCapabilities.push(schedulerCapabilities)
  validateProjection({
    id: manifest.id,
    context: "capability_projection.scheduler",
    capabilities: schedulerCapabilities,
    ownerID: "orchestrator",
    resources,
    knownBuiltInToolIDs,
    projectableBuiltInToolIDs: AgentToolPool.orchestratorSchedulerProjectableToolIDs(),
    knownDefaultHostToolIDs,
    projectableDefaultHostToolIDs: AgentToolPool.packageProjectableDefaultHostToolIDs("orchestrator"),
  })
  assertAgentLocalResourcesProjected({
    id: manifest.id,
    agentID: "orchestrator",
    context: "capability_projection.scheduler",
    capabilities: schedulerCapabilities,
    resources,
  })
  for (const { agentID, projection } of agentProjectionEntries(manifest)) {
    const context = `capability_projection.agents.${agentID}`
    const baseRole = projectionBaseRole(projection, context)
    const capabilities = materializeExpertSquadCapabilities({
      manifest,
      projection,
      runtime: { kind: "worker", baseRole },
      context,
    })
    materializedCapabilities.push(capabilities)
    validateProjection({
      id: manifest.id,
      context,
      capabilities,
      ownerID: agentID,
      resources,
      knownBuiltInToolIDs,
      projectableBuiltInToolIDs: AgentToolPool.projectableRuntimeTemplateBuiltInToolIDs(baseRole),
      knownDefaultHostToolIDs,
      projectableDefaultHostToolIDs: AgentToolPool.packageProjectableDefaultHostToolIDsForRuntimeTemplate(baseRole),
    })
    assertAgentLocalResourcesProjected({ id: manifest.id, agentID, context, capabilities, resources })
  }
  assertSharedResourcesProjected({ id: manifest.id, capabilities: materializedCapabilities, resources })
  const packageToolBundles = await preparePackageToolBundles({ metadata, resources })
  await assertLibraryFilesReachable(metadata.root, packageToolBundles)
  await assertAssetFilesReachable(metadata.root, packageToolBundles)

  const promptProfile = await readPromptProfile(metadata)
  const loaded: LoadedPackage = {
    ...metadata,
    id: manifest.id,
    packageDigest: packageRevisionDigest,
    manifest,
    selectorInstructions,
    promptProfile,
    packageSkills: immutableMap(resources.skills),
    packageToolBundles: immutableMap(packageToolBundles),
    packageMcpDeclarations: immutableMap(resources.mcpDeclarations),
    packageMcpTools: immutableMap(resources.mcpTools),
    packageMcpPrompts: immutableMap(resources.mcpPrompts),
    packageMcpResources: immutableMap(resources.mcpResources),
  }
  deepFreeze(loaded)
  return loaded
}

export class ExternalExpertSquadPackageRevisionUnavailableError extends Error {
  readonly reason: "missing" | "identity_mismatch"
  readonly expectedPackageDigest: string

  constructor(input: {
    reason: "missing" | "identity_mismatch"
    expectedPackageDigest: string
    message: string
  }) {
    super(input.message)
    this.name = "ExternalExpertSquadPackageRevisionUnavailableError"
    this.reason = input.reason
    this.expectedPackageDigest = input.expectedPackageDigest
  }
}

async function verifiedPackageRevisionSnapshot(packageRevisionDigest: string) {
  const digest = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(packageRevisionDigest)
  const root = path.join(Global.Path.data, "expert-squad-package-revisions", PACKAGE_SNAPSHOT_ABI, digest)
  const state = await lstatIfExists(root)
  if (!state?.isDirectory()) {
    throw new ExternalExpertSquadPackageRevisionUnavailableError({
      reason: "missing",
      expectedPackageDigest: digest,
      message: `expert squad immutable package snapshot is missing: ${digest}`,
    })
  }
  if ((await packageDigest(root)) !== digest) {
    throw new Error(`expert squad immutable package snapshot digest mismatch: ${digest}`)
  }
  return { root, digest }
}

/** Read declaration authority without materializing the package's executable resources again. */
export async function readPackageRevisionManifest(packageRevisionDigest: string): Promise<Manifest> {
  const { root } = await verifiedPackageRevisionSnapshot(packageRevisionDigest)
  return (await readPackageMetadata(root, { canonicalFolder: false })).manifest
}

export async function loadPackageRevisionSnapshot(packageRevisionDigest: string): Promise<LoadedPackage> {
  const { root, digest } = await verifiedPackageRevisionSnapshot(packageRevisionDigest)
  return loadValidatedPackageSnapshot(root, false, digest)
}

async function loadValidatedPackage(
  root: string,
  canonicalFolder: boolean,
  options: { persistSnapshot?: boolean } = {},
): Promise<LoadedPackage> {
  const normalizedSourceRoot = Filesystem.normalizePath(root)
  const captured = await capturePackageSource(normalizedSourceRoot)
  await catalogFromCapture(normalizedSourceRoot, captured, canonicalFolder)
  const staging = options.persistSnapshot === false
    ? await fs.mkdtemp(path.join(tmpdir(), "expert-squad-validation-"))
    : undefined
  try {
    if (staging) await writeCapturedPackage(staging, captured)
    const snapshot = staging
      ? { root: staging, digest: captured.digest }
      : await materializeCapturedPackageSnapshot(captured)
    const loaded = await loadValidatedPackageSnapshot(snapshot.root, false, snapshot.digest)
    const sourced: LoadedPackage = {
      ...loaded,
      root: normalizedSourceRoot,
      manifestPath: path.join(normalizedSourceRoot, MANIFEST),
      readmePath: path.join(normalizedSourceRoot, ...loaded.manifest.readme.split("/")),
    }
    deepFreeze(sourced)
    return sourced
  } finally {
    if (staging) await fs.rm(staging, { recursive: true, force: true })
  }
}

export async function loadPackage(root: string): Promise<LoadedPackage> {
  const normalizedRoot = Filesystem.normalizePath(root)
  if (isImmutableSnapshotRoot(normalizedRoot)) {
    return loadPackageRevisionSnapshot(path.basename(normalizedRoot))
  }
  return loadValidatedPackage(root, true)
}

export async function loadSourcePackage(
  root: string,
  options: { persistSnapshot?: boolean } = {},
): Promise<LoadedPackage> {
  if (await Filesystem.exists(path.join(root, EXPERT_SQUAD_INSTALLATION_METADATA_FILE))) {
    throw new Error(`expert squad source package cannot provide Host-owned ${EXPERT_SQUAD_INSTALLATION_METADATA_FILE}`)
  }
  return loadValidatedPackage(root, false, options)
}

export async function loadCatalogPackage(
  root: string,
  options: { canonicalFolder?: boolean } = {},
): Promise<CatalogPackage> {
  const normalizedRoot = Filesystem.normalizePath(root)
  return catalogFromCapture(
    normalizedRoot,
    await capturePackageTree(normalizedRoot),
    options.canonicalFolder ?? !isImmutableSnapshotRoot(normalizedRoot),
  )
}

async function catalogFromCapture(
  normalizedRoot: string,
  snapshot: Awaited<ReturnType<typeof capturePackageTree>>,
  canonicalFolder: boolean,
): Promise<CatalogPackage> {
  const file = (relativePath: string, context: string) => {
    const captured = snapshot.files.find((entry) => entry.relativePath === relativePath)
    if (!captured) throw new Error(`${context}: missing file ${relativePath}`)
    return captured.bytes.toString("utf8")
  }
  const manifest = parseManifestText(file(MANIFEST, "expert squad manifest"), path.join(normalizedRoot, MANIFEST))
  validatePromptProfileManifest(manifest)
  if (canonicalFolder) {
    const folderID = path.basename(normalizedRoot)
    const folderNamespace = path.basename(path.dirname(normalizedRoot))
    if (manifest.id !== folderID) throw new Error(`expert squad id "${manifest.id}" must match folder "${folderID}"`)
    if (manifest.namespace !== folderNamespace) {
      throw new Error(`expert squad namespace "${manifest.namespace}" must match folder "${folderNamespace}"`)
    }
  }
  assertSafeManifestRelativePath(manifest.readme, "readme")
  assertSelectorInstructionsPath(manifest.selector.instructions, "selector.instructions")
  const readmeContent = parseReadmeText(file(manifest.readme, "readme"), "readme")
  const selectorInstructions = file(manifest.selector.instructions, "selector.instructions").trim()
  if (!selectorInstructions) throw new Error("selector.instructions: file is blank")
  const installationMetadata = await readExpertSquadInstallationMetadata(normalizedRoot)
  const loaded: CatalogPackage = {
    id: manifest.id,
    namespace: manifest.namespace,
    root: normalizedRoot,
    manifestPath: path.join(normalizedRoot, MANIFEST),
    readmePath: path.join(normalizedRoot, manifest.readme),
    name: displayName(manifest),
    label: manifest.label,
    description: manifest.description,
    version: manifest.version,
    selector: selectorMetadata(manifest),
    manifest,
    readmeContent,
    ...(installationMetadata ? { generation: installationMetadata.generation } : {}),
    packageDigest: snapshot.digest,
    selectorInstructions,
  }
  deepFreeze(loaded)
  return loaded
}

export async function loadCatalogDeclaration(
  root: string,
  options: { canonicalFolder?: boolean } = {},
): Promise<CatalogDeclaration> {
  const declaration = await readPackageDeclaration(root, { canonicalFolder: options.canonicalFolder ?? true })
  deepFreeze(declaration)
  return declaration
}

export function installedPackageRoot(input: {
  projectDirectory: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  namespace: string
  id: string
}): string {
  const namespace = Namespace.parse(input.namespace)
  const id = ID.parse(input.id)
  return path.join(
    ExpertSquadPackageLocations.resolve(input.installationScope, input.projectDirectory).packagesRoot,
    namespace,
    id,
  )
}
