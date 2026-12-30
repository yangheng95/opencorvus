import { archiveBudget, assertSafeZipEntryMode, normalizeArchiveEntry, validateArchiveInventory } from "@/util/bounded-zip"
import { EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS } from "@opencorvus-ai/sdk/expert-squad-package-contract"
import { NamedError } from "@opencorvus-ai/util/error"
import path from "path"
import z from "zod"
import { InvalidSkillEncodingError, parseSkillDocument } from "./external"
import { CapabilityRules } from "@/capability/rules"
import { SkillNameSchema } from "./name"
import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { decodeRawBase64Payload } from "@/util/base64"
import { isWellFormedUnicode, LONE_SURROGATE_MESSAGE } from "@/util/unicode-schema"
import { SkillMarket } from "./market"

import { InvalidError, parseDefinition } from "./skill-materialization"
import { ConfigMarkdown } from "@/config/markdown"

export const Policy = CapabilityRules.Action
export const Trust = z.enum(["builtin", "official", "curated", "community", "local", "external", "unknown"])
export const Risk = z.object({
  level: z.enum(["low", "medium", "high"]),
  has_scripts: z.boolean(),
  has_agents: z.boolean(),
  has_references: z.boolean(),
  has_templates: z.boolean(),
})

export const MarketProvider = SkillMarket.Provider
export const MarketSearchInput = SkillMarket.SearchInput

export const MarketEntry = z.discriminatedUnion("source_type", [
  SkillMarket.Candidate.options[0].extend({ installed: z.boolean() }),
  SkillMarket.Candidate.options[1].extend({ installed: z.boolean() }),
])

export const MarketDetail = z
  .object({
    id: z.string(),
    skill_id: z.string(),
    name: SkillNameSchema,
    description: z.string(),
    source: z.string(),
    homepage: z.string().url(),
    repository: z.string().url(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    upstream_hash: z.string().optional(),
    files: z.object({ path: z.string(), size: z.number().int().nonnegative() }).array(),
    trust: Trust,
    risk: Risk,
    recommended_policy: Policy,
    installed: z.boolean(),
  })
  .strict()

export const MarketInstallInput = z
  .object({
    id: SkillMarket.CatalogIdentity,
    expected_hash: z.string().regex(/^[a-f0-9]{64}$/),
    policy: Policy.optional(),
  })
  .strict()

export const MarketInspectInput = z.object({ id: SkillMarket.CatalogIdentity }).strict()

export const MarketInstallResult = z
  .object({
    id: z.string(),
    name: SkillNameSchema,
    source: z.string(),
    path: z.string(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    policy: Policy,
    available: z.literal("next_turn"),
  })
  .strict()

const wellFormedUnicodeText = z.string().refine(isWellFormedUnicode, LONE_SURROGATE_MESSAGE)
const wellFormedUnicodeNonEmpty = z.string().min(1).refine(isWellFormedUnicode, LONE_SURROGATE_MESSAGE)

export const ImportBundleFile = z.union([
  z
    .object({
      path: wellFormedUnicodeNonEmpty,
      content: wellFormedUnicodeText,
    })
    .strict(),
  z
    .object({
      path: wellFormedUnicodeNonEmpty,
      contentBase64: z.string(),
    })
    .strict(),
])

export const ImportFileInput = z.union([
  z
    .object({
      filename: wellFormedUnicodeNonEmpty.optional(),
      content: wellFormedUnicodeText,
      sourceName: wellFormedUnicodeNonEmpty.optional(),
      policy: Policy.optional(),
    })
    .strict(),
  z
    .object({
      filename: wellFormedUnicodeNonEmpty.optional(),
      sourceName: wellFormedUnicodeNonEmpty.optional(),
      files: ImportBundleFile.array().min(1),
      policy: Policy.optional(),
    })
    .strict(),
  z
    .object({
      filename: wellFormedUnicodeNonEmpty.optional(),
      sourceName: wellFormedUnicodeNonEmpty.optional(),
      archiveBase64: z.string().min(1),
      policy: Policy.optional(),
    })
    .strict(),
])

export const ImportError = NamedError.create(
  "SkillImportError",
  z.object({
    reason: z.enum([
      "invalid_zip",
      "invalid_archive",
      "invalid_utf8",
      "missing_skill_md",
      "duplicate_identity",
      "invalid_name",
    ]),
    name: z.string().optional(),
    existingSource: z.string().optional(),
    message: z.string(),
  }),
)

export async function inspectMarketBundle(
  rawID: string,
  trustForSource: (source: string) => z.infer<typeof Trust>,
  recommendedPolicy: (trust: z.infer<typeof Trust>, risk: z.infer<typeof Risk>) => z.infer<typeof Policy>,
) {
  const identity = SkillMarket.repositoryIdentity(rawID)
  const bundle = await SkillMarket.download(identity.id)
  try {
    const roots = await readImportSkillRoots({
      sourceName: identity.id,
      files: bundle.files.map((file) => ({ path: file.path, content: file.content })),
    })
    if (roots.length !== 1) throw new Error(`Skill Market bundle must define exactly one Skill: ${identity.id}`)
    const root = roots[0]!
    const repository = `https://github.com/${identity.source}`
    const trust = trustForSource(repository)
    const risk = riskForMarketFiles(root.files, trust)
    return {
      root,
      detail: {
        id: identity.id,
        skill_id: identity.skillID,
        name: root.info.name,
        description: root.info.description,
        source: identity.source,
        homepage: `${SkillMarket.ORIGIN}/${identity.id}`,
        repository,
        hash: bundle.hash,
        upstream_hash: bundle.upstream_hash,
        files: bundle.files.map((file) => ({ path: file.path, size: Buffer.byteLength(file.content, "utf8") })),
        trust,
        risk,
        recommended_policy: recommendedPolicy(trust, risk),
      },
    }
  } catch (error) {
    throw SkillMarket.invalidBundleError(identity.id, error)
  }
}

function riskForMarketFiles(files: readonly { relativePath: string }[], trust: z.infer<typeof Trust>) {
  const paths = files.map((file) => file.relativePath.toLowerCase())
  const inDirectory = (names: readonly string[]) =>
    paths.some((file) => names.some((name) => file === name || file.startsWith(`${name}/`)))
  const hasScripts = inDirectory(["script", "scripts"])
  const hasAgents = inDirectory(["agent", "agents"])
  const hasReferences = inDirectory(["reference", "references"])
  const hasTemplates = inDirectory(["template", "templates", "asset", "assets"])
  const level = hasScripts
    ? "high"
    : trust === "community" || trust === "unknown" || trust === "external"
      ? "medium"
      : hasAgents || hasReferences
        ? "medium"
        : "low"
  return {
    level,
    has_scripts: hasScripts,
    has_agents: hasAgents,
    has_references: hasReferences,
    has_templates: hasTemplates,
  } as const
}

type SkillImportFileInput = z.infer<typeof ImportBundleFile>
type NormalizedSkillFile = {
  path: string
  bytes: Uint8Array
}
export async function readImportSkillRoots(input: z.infer<typeof ImportFileInput>) {
  const files =
    "archiveBase64" in input
      ? await readZipSkillFiles(input.filename ?? input.sourceName ?? "skill.zip", input.archiveBase64)
      : "files" in input
        ? input.files
        : [
            {
              path: input.filename ?? "SKILL.md",
              content: input.content,
            },
          ]
  return parseSkillRoots(normalizeBundleFiles(files))
}

async function readZipSkillFiles(filename: string, archiveBase64: string): Promise<SkillImportFileInput[]> {
  const limits = EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS
  if (archiveBase64.length > limits.base64Characters) {
    throw new ImportError({
      reason: "invalid_archive",
      message: "Skill archive base64 payload exceeds limit",
    })
  }
  let archive: Uint8Array
  try {
    archive =
      archiveBase64.length === 0
        ? new Uint8Array(0)
        : Uint8Array.from(decodeRawBase64Payload(archiveBase64, "Skill archive"))
  } catch (error) {
    throw new ImportError(
      {
        reason: "invalid_archive",
        message:
          error instanceof Error ? error.message : "Skill archive base64 payload contains invalid base64 characters",
      },
      { cause: error },
    )
  }
  if (archive.byteLength > limits.archiveBytes) {
    throw new ImportError({
      reason: "invalid_archive",
      message: "Skill archive exceeds compressed byte limit",
    })
  }
  const readEntry = archiveBudget("Skill archive", limits)
  const reader = new ZipReader(new Uint8ArrayReader(archive))
  try {
    let entries: Awaited<ReturnType<typeof reader.getEntries>>
    try {
      entries = await reader.getEntries()
    } catch (error) {
      throw new ImportError(
        {
          reason: "invalid_zip",
          message: `The selected file ${JSON.stringify(filename)} is not a valid ZIP archive.`,
        },
        { cause: error },
      )
    }
    if (entries.length > limits.entries) {
      throw new ImportError({
        reason: "invalid_archive",
        message: "Skill archive entry count exceeds limit",
      })
    }
    const files: SkillImportFileInput[] = []
    for (const entry of entries) {
      try {
        assertSafeZipEntryMode(entry, "Skill archive")
      } catch (error) {
        throw new ImportError(
          {
            reason: "invalid_archive",
            message: error instanceof Error ? error.message : `Invalid archive entry ${entry.filename}`,
          },
          { cause: error },
        )
      }
      if (entry.directory) continue
      let data: Buffer
      try {
        data = await readEntry(entry, entry.filename)
      } catch (error) {
        throw new ImportError(
          {
            reason: "invalid_archive",
            message: error instanceof Error ? error.message : `Failed to extract ${entry.filename} from ${filename}`,
          },
          { cause: error },
        )
      }
      files.push({
        path: entry.filename,
        contentBase64: data.toString("base64"),
      })
    }
    if (files.length === 0) {
      throw new ImportError({
        reason: "invalid_archive",
        message: `No files found in ${filename}`,
      })
    }
    return files
  } finally {
    await reader.close()
  }
}

function normalizeBundleFiles(files: SkillImportFileInput[]): NormalizedSkillFile[] {
  try {
    return validateArchiveInventory(
      files.map((file) => {
        const relativePath = normalizeArchiveEntry(file.path, "skill import")
        return {
          path: relativePath,
          bytes:
            "contentBase64" in file
              ? file.contentBase64.length === 0
                ? new Uint8Array(0)
                : Uint8Array.from(decodeRawBase64Payload(file.contentBase64, `Skill file ${relativePath}`))
              : new TextEncoder().encode(file.content),
        }
      }),
      "skill import",
    )
  } catch (error) {
    throw new ImportError(
      {
        reason: "invalid_archive",
        message: error instanceof Error ? error.message : "Invalid skill archive entries",
      },
      { cause: error },
    )
  }
}

function parseSkillRoots(files: NormalizedSkillFile[]) {
  const skillFiles = files.filter((file) => path.posix.basename(file.path).toLowerCase() === "skill.md")
  if (skillFiles.length === 0) {
    throw new ImportError({
      reason: "missing_skill_md",
      message: "No SKILL.md files found in dropped skill source",
    })
  }

  const rootByKey = new Map<string, string>()
  for (const file of skillFiles) {
    const dir = path.posix.dirname(file.path)
    const key = dir.toLowerCase()
    if (!rootByKey.has(key)) rootByKey.set(key, dir)
  }
  const partitions = new Map<string, NormalizedSkillFile[]>()
  for (const file of files) {
    let owner = path.posix.dirname(file.path)
    let matchedRoot = rootByKey.get(owner.toLowerCase())
    while (!matchedRoot && owner !== ".") {
      owner = path.posix.dirname(owner)
      matchedRoot = rootByKey.get(owner.toLowerCase())
    }
    if (!matchedRoot) continue
    const partition = partitions.get(matchedRoot) ?? []
    partition.push(file)
    partitions.set(matchedRoot, partition)
  }
  return skillFiles.map((skillFile) => {
    const rootPath = path.posix.dirname(skillFile.path)
    const root = rootPath === "." ? "" : rootPath
    let parsed: ReturnType<typeof parseSkillDocument>
    try {
      parsed = parseSkillDocument(skillFile.bytes, skillFile.path)
    } catch (error) {
      if (error instanceof InvalidSkillEncodingError) {
        throw new ImportError({ reason: "invalid_utf8", message: error.message }, { cause: error })
      }
      if (ConfigMarkdown.FrontmatterError.isInstance(error)) {
        throw new InvalidError(
          { path: skillFile.path, message: error.data.message },
          { cause: error },
        )
      }
      throw error
    }
    const definition = parseDefinition(parsed.data, skillFile.path)
    const info = {
      name: definition.name,
      description: definition.description,
      platforms: definition.platforms,
      required_tools: definition.required_tools,
    }
    const rootFiles = partitions
      .get(rootPath)!
      .map((file) => ({
        sourcePath: file.path,
        relativePath: file === skillFile ? "SKILL.md" : root ? file.path.slice(root.length + 1) : file.path,
        bytes: file.bytes,
      }))
      .filter((file) => file.relativePath)
    return { info, files: rootFiles }
  })
}
