import { PackageToolBundle } from "@/expert-squad/package-tool-bundle"
import { McpDefinition } from "../package-mcp"
export { McpDefinition, RefSegment } from "../package-mcp"
import { Filesystem } from "@/util/filesystem"
import type { PackageToolIntrospection } from "@/expert-squad/package-tool-capsule"
import { Global } from "@/global"
import type { Skill } from "@/skill"
import { ExpertSquadIDSchema, ExpertSquadNamespaceSchema } from "@/expert-squad/id"
import { ExpertSquadPackageLocations } from "@/expert-squad/locations"
import {
  EXPERT_SQUAD_INSTALLATION_METADATA_FILE,
  type ExpertSquadGenerationMetadata,
} from "@/expert-squad/installation-metadata"
import { ExpertSquadVersionSchema } from "@/expert-squad/version"
import { EXPERT_SQUAD_SCHEMA_VERSION } from "@opencorvus-ai/sdk/expert-squad-manifest-v2"
import {
  type ExpertSquadAgentProjection,
  type ExpertSquadSchedulerProjection,
  type ExpertSquadVirtualWorkflows,
} from "@/expert-squad/protocol-schema"
import { ExpertSquadManifestV2Schema, type ExpertSquadManifestV2 } from "@opencorvus-ai/sdk/expert-squad-authoring"
import path from "path"
import z from "zod"

export const DIRECTORY = ExpertSquadPackageLocations.DIRECTORY

export const MANIFEST = "expert-squad.jsonc"

export const TOP_LEVEL_FILES = new Set([MANIFEST, "README.md", "selector.md"])

export const TOP_LEVEL_DIRECTORIES = new Set(["agents", "skills", "tools", "mcp", "lib", "assets"])

export const RUNTIME_INTERNAL_ENTRIES = new Set([
  ".opencorvus",
  ".r",
  "runtime",
  "worktrees",
  EXPERT_SQUAD_INSTALLATION_METADATA_FILE,
])

export const PACKAGE_SKILL_ABI = "opencorvus.expert-squad.package-skill.v1"

export const PACKAGE_MCP_DECLARATION_ABI = "opencorvus.expert-squad.package-mcp-remote-declaration.v1"

export const PACKAGE_TREE_DIGEST_ABI = "opencorvus.expert-squad.package-tree.v1"

export const PACKAGE_SNAPSHOT_ABI = "v1"

export interface GenomeExpertSquadProviderEntry {
  readonly id: string
  readonly namespace: string
  readonly scope: "global" | "project"
  readonly files: Readonly<Record<string, string>>
}

export interface GenomeExpertSquadProvider {
  list(input: { projectDirectory?: string; scope?: "global" | "project" }): readonly GenomeExpertSquadProviderEntry[]
  cacheIdentity(projectDirectory?: string): string
}

export function isImmutableSnapshotRoot(root: string): boolean {
  const snapshotsRoot = path.join(Global.Path.data, "expert-squad-package-revisions", PACKAGE_SNAPSHOT_ABI)
  const normalizedRoot = Filesystem.normalizePath(root)
  return (
    normalizedRoot !== Filesystem.normalizePath(snapshotsRoot) &&
    Filesystem.contains(snapshotsRoot, normalizedRoot) &&
    /^[a-f0-9]{64}$/.test(path.basename(normalizedRoot))
  )
}

export const ID = ExpertSquadIDSchema

export const Namespace = ExpertSquadNamespaceSchema

export const InstalledIdentity = z.object({ namespace: Namespace, id: ID }).passthrough()

export const ManifestSchema = ExpertSquadManifestV2Schema

export const SCHEMA_VERSION = EXPERT_SQUAD_SCHEMA_VERSION

export type Manifest = ExpertSquadManifestV2

export function displayName(manifest: Pick<Manifest, "name" | "label">): string {
  return manifest.name ?? manifest.label
}

export type SchedulerProjection = ExpertSquadSchedulerProjection

export type AgentProjection = ExpertSquadAgentProjection

export type Projection = SchedulerProjection | AgentProjection

export type VirtualWorkflows = ExpertSquadVirtualWorkflows

export function parseID(value: string, context = "expert squad id") {
  const parsed = ID.safeParse(value)
  if (!parsed.success) throw new Error(`${context}: invalid expert squad id "${value}"`)
  return parsed.data
}

export function isRuntimeInternalEntry(name: string, isDirectory: boolean) {
  return name === ".opencorvus-meta.json" || (isDirectory && RUNTIME_INTERNAL_ENTRIES.has(name))
}

export interface SelectorMetadata {
  readonly ref: string
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly summary: string
  readonly selection_guidance: string
}

export interface PackageCatalogEntry {
  readonly namespace: string
  readonly id: string
  readonly name: string
  readonly root: string
  readonly manifestPath: string
  readonly readmePath: string
  readonly label: string
  readonly description?: string
  readonly version: string
  readonly selector: SelectorMetadata
  readonly installationScope?: ExpertSquadPackageLocations.InstallationScope
  readonly generation?: ExpertSquadGenerationMetadata
}

export interface InstalledPackageIdentity {
  readonly namespace: string
  readonly id: string
  readonly version: string | null
  readonly schemaVersion: number | null
  readonly root: string
  readonly manifestPath: string
  readonly location: ExpertSquadPackageLocations.Location["kind"]
}

export interface AvailableInstalledPackageIdentity extends InstalledPackageIdentity {
  readonly rawManifest?: unknown
}

export const InstalledPackageKeySchema = z
  .object({
    scope: ExpertSquadPackageLocations.InstallationScopeSchema,
    namespace: Namespace,
    id: ID,
    root: z.string().min(1).max(4_096),
  })
  .strict()

export const ResolvedPackageRevisionSchema = InstalledPackageKeySchema.extend({
  version: ExpertSquadVersionSchema,
  package_digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()

export type ResolvedPackageRevision = z.output<typeof ResolvedPackageRevisionSchema>

export const DiscoveryWarning = z
  .object({
    code: z.literal("project_overrides_global"),
    severity: z.literal("warning"),
    logical_id: ID,
    effective: ResolvedPackageRevisionSchema,
    shadowed: ResolvedPackageRevisionSchema,
  })
  .strict()

export type DiscoveryWarning = z.output<typeof DiscoveryWarning>

export const DISCOVERY_MESSAGE_MAX_LENGTH = 4_096

export const DiscoveryIssue = z
  .object({
    phase: z.enum(["location.scan", "namespace.scan", "package.identity", "package.catalog", "identity.duplicate"]),
    location: z.string().max(4_096),
    namespace: Namespace.optional(),
    id: ID.optional(),
    message: z.string().max(DISCOVERY_MESSAGE_MAX_LENGTH),
  })
  .strict()

export type DiscoveryIssue = z.infer<typeof DiscoveryIssue>

export interface DiscoveryResult<T> {
  readonly items: T[]
  readonly issues: DiscoveryIssue[]
}

export interface EffectiveDiscoveryResult<T> extends DiscoveryResult<T> {
  readonly installations: T[]
  readonly warnings: DiscoveryWarning[]
}

export interface PackageLocation extends PackageCatalogEntry {
  readonly readmeContent: string
}

export type Immutable<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer Item)[]
    ? readonly Immutable<Item>[]
    : T extends object
      ? { readonly [Key in keyof T]: Immutable<T[Key]> }
      : T

export interface PackageSkillSnapshot {
  readonly domain: typeof PACKAGE_SKILL_ABI
  readonly ref: string
  readonly source: string
  readonly sha256: string
  readonly files: readonly {
    readonly path: string
    readonly bytes: number
    readonly sha256: string
  }[]
}

export interface PreparedPackageSkill {
  readonly snapshot: PackageSkillSnapshot
  readonly definition: Immutable<Skill.PackageDefinition>
  readonly content: string
  readonly bundle: {
    readonly skill: string
    readonly files: Readonly<Record<string, Skill.BundleFile>>
  }
}

export interface PackageMcpDeclarationSnapshot {
  readonly domain: typeof PACKAGE_MCP_DECLARATION_ABI
  readonly ref: string
  readonly source: string
  readonly sha256: string
}

export interface PreparedPackageMcpDeclaration {
  readonly snapshot: PackageMcpDeclarationSnapshot
  readonly definition: Immutable<McpDefinition>
}

export interface PreparedPackageMcpCapability {
  readonly ref: string
  readonly kind: "tool" | "prompt" | "resource"
  readonly name: string
  readonly declaration: PreparedPackageMcpDeclaration
}

export interface ValidatedPackageTool extends PackageToolBundle.Prepared {
  readonly definition: PackageToolIntrospection
}

export interface LoadedPackage extends PackageLocation {
  readonly packageDigest: string
  readonly manifest: Manifest
  readonly selectorInstructions: string
  readonly promptProfile: {
    readonly label: string
    readonly description?: string
    readonly agents: Readonly<Record<string, string>>
  }
  readonly packageSkills: ReadonlyMap<string, Immutable<PreparedPackageSkill>>
  readonly packageToolBundles: ReadonlyMap<string, Immutable<ValidatedPackageTool>>
  readonly packageMcpDeclarations: ReadonlyMap<string, Immutable<PreparedPackageMcpDeclaration>>
  readonly packageMcpTools: ReadonlyMap<string, Immutable<PreparedPackageMcpCapability>>
  readonly packageMcpPrompts: ReadonlyMap<string, Immutable<PreparedPackageMcpCapability>>
  readonly packageMcpResources: ReadonlyMap<string, Immutable<PreparedPackageMcpCapability>>
}

export interface CatalogPackage extends PackageLocation {
  readonly packageDigest: string
  readonly manifest: Manifest
  readonly selectorInstructions: string
}

/**
 * Manifest-derived catalog declaration used by list and search surfaces.
 * It deliberately excludes README/selector bodies and the package-tree digest.
 */
export interface CatalogDeclaration extends PackageCatalogEntry {
  readonly manifest: Manifest
}

export interface EmbeddedPackageSource {
  namespace: string
  id: string
  files: Record<string, Skill.BundleFile>
}

export interface EmbeddedPackageDeclaration {
  namespace: string
  id: string
  name: string
  label: string
  description?: string
  version: string
  packageDigest: string
  selector: SelectorMetadata
  manifest: Manifest
  readmeContent: string
  selectorInstructions: string
}

export interface EmbeddedCatalogDeclaration {
  namespace: string
  id: string
  name: string
  label: string
  description?: string
  version: string
  manifest: Manifest
}

export interface EmbeddedPackage extends EmbeddedPackageDeclaration {
  packageDigest: string
  promptProfile: {
    label: string
    description?: string
    agents: Record<string, string>
  }
}
