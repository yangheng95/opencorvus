import { type ExpertSquadGenerationTrace, expertSquadGenerationAuthority } from "../installation-metadata"
import path from "node:path"
import os from "node:os"
import {
  type MulticaConfig,
  MulticaConfigSchema,
  MulticaSquadCatalogSchema,
  MulticaSourceSquadCatalogSchema,
  type MulticaOpenCorvusMapping,
  type MulticaImportPreview,
  MulticaOpenCorvusMappingSchema,
  type MulticaImportResult,
  MulticaImportResultSchema,
} from "./contracts"
import { readFile, rm } from "node:fs/promises"
import { SOURCE_CONTRACT, configServerURL, targetSquadID, mappingDigest } from "./identity"
import z from "zod"
import { ExpertSquadCleanup } from "../cleanup"
import { Log } from "@/util/log"
import { RetrievalBudget, requestJSON, loadSquadMembers, loadSnapshot, uniqueByID } from "./source-reader"
import { ExpertSquadRegistry } from "../registry"
import { validateCanonicalPreview, writeSourcePackage, packageFiles } from "./package-projection"
import { previewForSnapshot } from "./preview"
import { Global } from "../../global"
import { ExpertSquadPackageManager } from "../manager"

export function generationMetadata(input: {
  generationTrace: ExpertSquadGenerationTrace
  sourceDigest: string
  mappingDigest: string
}) {
  return {
    ...expertSquadGenerationAuthority(input.generationTrace),
    method: "heterogeneous_import" as const,
    source_digest: input.sourceDigest,
    mapping_digest: input.mappingDigest,
  }
}

function defaultConfigPath(): string {
  const home = process.env.OPENCORVUS_HOME?.trim() || os.homedir()
  return path.join(home, ".multica", "config.json")
}

async function loadConfig(configPath = defaultConfigPath()): Promise<MulticaConfig> {
  let text: string
  try {
    text = await readFile(configPath, "utf8")
  } catch (error) {
    throw new Error(
      `Multica configuration is required at ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `Multica configuration is invalid JSON at ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const parsed = MulticaConfigSchema.safeParse(json)
  if (!parsed.success)
    throw new Error(`Multica configuration does not match ${SOURCE_CONTRACT}: ${parsed.error.message}`)
  configServerURL(parsed.data.server_url)
  return parsed.data
}

export async function catalog(input: {
  projectDirectory: string
  configPath?: string
}): Promise<z.infer<typeof MulticaSquadCatalogSchema>> {
  const config = await loadConfig(input.configPath)
  const budget = new RetrievalBudget()
  const [sourceSquads, installed] = await Promise.all([
    requestJSON(budget, { config, pathname: "/api/squads", schema: MulticaSourceSquadCatalogSchema }),
    ExpertSquadRegistry.discoverAvailable(input.projectDirectory),
  ])
  const installedIDs = new Set(installed.items.map((entry) => entry.id))
  return MulticaSquadCatalogSchema.parse(
    await budget.map(uniqueByID(sourceSquads, "squad"), async ({ member_preview: _memberPreview, ...squad }) => ({
      ...squad,
      installed: installedIDs.has(targetSquadID(squad.id)),
      members: (await loadSquadMembers(budget, config, squad.id)).map(({ member_type, member_id, role }) => ({
        member_type,
        member_id,
        role,
      })),
    })),
  )
}

export async function preview(input: {
  projectDirectory: string
  squadID: string
  mapping: MulticaOpenCorvusMapping
  configPath?: string
}): Promise<MulticaImportPreview> {
  const mapping = MulticaOpenCorvusMappingSchema.parse(input.mapping)
  return (await prepareImport(input, mapping)).preview
}

async function prepareImport(
  input: { projectDirectory: string; squadID: string; configPath?: string },
  mapping: MulticaOpenCorvusMapping,
) {
  const snapshot = await loadSnapshot(await loadConfig(input.configPath), input.squadID)
  const preview = await validateCanonicalPreview(
    snapshot,
    await previewForSnapshot(snapshot, mapping, input.projectDirectory),
    mapping,
  )
  return { snapshot, preview }
}

export async function importSquad(input: {
  projectDirectory: string
  squadID: string
  sourceDigest: string
  mappingDigest: string
  mapping: MulticaOpenCorvusMapping
  generationTrace: ExpertSquadGenerationTrace
  configPath?: string
}): Promise<MulticaImportResult> {
  const expectedDigest = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(input.sourceDigest)
  const expectedMappingDigest = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(input.mappingDigest)
  const mapping = MulticaOpenCorvusMappingSchema.parse(input.mapping)
  const actualMappingDigest = mappingDigest(mapping)
  if (actualMappingDigest !== expectedMappingDigest) {
    throw new Error(
      `OpenCorvus Multica mapping changed after preview: expected ${expectedMappingDigest}, received ${actualMappingDigest}.`,
    )
  }
  const { snapshot, preview } = await prepareImport(input, mapping)
  if (preview.sourceDigest !== expectedDigest) {
    throw new Error(
      `Multica source changed after preview: expected ${expectedDigest}, received ${preview.sourceDigest}. Preview again before importing.`,
    )
  }
  const definition = packageFiles(snapshot, preview, mapping)
  const temporaryRoot = await Global.createTemporaryDirectory("multica-")
  const sourceRoot = path.join(temporaryRoot, "package")
  return ExpertSquadCleanup.run(
    async () => {
      await writeSourcePackage(sourceRoot, definition)
      await ExpertSquadRegistry.loadSourcePackage(sourceRoot)
      const installed = await ExpertSquadPackageManager.importDirectory({
        projectDirectory: input.projectDirectory,
        sourceDirectory: sourceRoot,
        installationScope: "project",
        generation: generationMetadata({
          generationTrace: input.generationTrace,
          sourceDigest: preview.sourceDigest,
          mappingDigest: preview.mappingDigest,
        }),
      })
      return MulticaImportResultSchema.parse({
        namespace: installed.after.namespace,
        id: installed.after.id,
        version: installed.after.version,
        packageDigest: installed.after.packageDigest,
        targetRoot: installed.after.targetRoot,
        mutationOperation: installed.operation,
        sourceDigest: preview.sourceDigest,
        mappingDigest: preview.mappingDigest,
      })
    },
    () => rm(temporaryRoot, { recursive: true, force: true }),
    "Multica import and temporary source cleanup failed",
    (receipt, error) => {
      Log.create({ service: "expert-squad.multica" }).warn("Committed import cleanup pending", {
        id: receipt.id,
        packageDigest: receipt.packageDigest,
        sourceDigest: receipt.sourceDigest,
        mappingDigest: receipt.mappingDigest,
        temporaryRoot,
        error,
      })
    },
  )
}
