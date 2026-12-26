import { PortableInventory } from "@opencorvus-ai/util/portable-inventory"
import { DurablePublicationStore } from "@opencorvus-ai/util/durable-publication"
import z from "zod"
import path from "path"
import { createHash } from "node:crypto"
import { lstat, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises"
import { NamedError } from "@opencorvus-ai/util/error"
import { ConfigMarkdown } from "../config/markdown"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import {DefinitionFields,Definition as SkillDefinition,PackageDefinition as SkillPackageDefinition} from "./definition"
import { SkillNameSchema } from "./name"
import type { BuiltinSkillFile } from "./builtin-source"
import { ExternalSkillEcosystem } from "./external"

const materializations = new Map<string, Promise<string>>()
export const BundleFile = z.union([
  z.string(),
  z
    .object({
      encoding: z.enum(["utf8", "base64"]),
      content: z.string(),
    })
    .strict(),
])
export type BundleFile = z.infer<typeof BundleFile>
export const Bundle = z
  .object({
    key: z.string().regex(/^[a-f0-9]{64}$/),
    skill: z.string(),
    files: z.record(z.string(), BundleFile),
  })
  .strict()
export type Bundle = z.infer<typeof Bundle>
export const Info = DefinitionFields.extend({
  builtin: z.boolean().optional().default(false),
  external_ecosystem: ExternalSkillEcosystem.optional(),
  merged_locations: z.array(z.string()).optional(),
  location: z.string(),
  content: z.string(),
  bundle: Bundle.optional(),
})
export type Info = z.infer<typeof Info>
export const Summary = Info.pick({
  name: true,
  description: true,
}).strict()
export type Summary = z.infer<typeof Summary>

export const Definition=SkillDefinition
export type Definition=z.infer<typeof Definition>
export const PackageDefinition=SkillPackageDefinition
export type PackageDefinition=z.infer<typeof PackageDefinition>

export const InvalidError = NamedError.create(
  "SkillInvalidError",
  z.object({
    path: z.string(),
    message: z.string().optional(),
    issues: z.custom<z.core.$ZodIssue[]>().optional(),
  }),
)

export function parseDefinition(data: unknown, source: string): Definition {
  const parsed = Definition.safeParse(data)
  if (parsed.success) return parsed.data
  throw new InvalidError(
    {
      path: source,
      message: parsed.error.message,
      issues: parsed.error.issues,
    },
    { cause: parsed.error },
  )
}

function decodeBundleFile(file: BundleFile | BuiltinSkillFile) {
  return typeof file === "string" ? Buffer.from(file) : Buffer.from(file.content, file.encoding)
}

export function supportingFilePathSegments(value: string) {
  const segments = value.split("/")
  if (
    !value ||
    value !== value.trim() ||
    value.includes("\\") ||
    value.includes(":") ||
    path.isAbsolute(value) ||
    path.win32.isAbsolute(value) ||
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new InvalidError({ path: value, message: `Unsafe Skill supporting-file path ${JSON.stringify(value)}.` })
  }
  if (value.toLowerCase() === "skill.md") {
    throw new InvalidError({ path: value, message: "Bundled supporting files cannot replace SKILL.md." })
  }
  return segments
}

type SupportFiles = Readonly<Record<string, BundleFile | BuiltinSkillFile>>

function validateBundleFiles(files: SupportFiles) {
  const inventory = new PortableInventory(["SKILL.md"])
  for (const relativePath of Object.keys(files).sort()) {
    supportingFilePathSegments(relativePath)
    const issue = inventory.add(relativePath)
    if (issue) throw new InvalidError({
      path: relativePath,
      message: "Bundled Skill path collides with " + issue.prior.kind + " " + issue.prior.identity,
    })
  }
}

/** SHA-256 means Secure Hash Algorithm with a 256-bit digest. The digest is storage-only; Skill identity remains frontmatter-owned. */
export function builtinCacheKey(name: string) {
  return createHash("sha256").update(SkillNameSchema.parse(name), "utf8").digest("hex")
}

export async function materializeBuiltinSource(input: {
  source: {
    name: string
    skill: string
    files: Readonly<Record<string, BuiltinSkillFile>>
  }
  cacheRoot: string
  label: string
}) {
  const { source } = input
  const parsedSource = ConfigMarkdown.parseText(source.skill, `${input.label} ${source.name}`)
  const definition = parseDefinition(parsedSource.data, `${input.label} ${source.name}`)
  if (definition.name !== source.name) {
    throw new InvalidError({
      path: `${input.label} ${source.name}`,
      message: `Built-in Skill descriptor identity ${JSON.stringify(source.name)} does not match frontmatter name ${JSON.stringify(definition.name)}.`,
    })
  }
  const skill = ConfigMarkdown.stringify(parsedSource.content, parsedSource.data)
  return publishMaterialization(input.cacheRoot, builtinCacheKey(source.name), skill, source.files)
}

async function publishMaterialization(root: string, key: string, skill: string, files: SupportFiles) {
  validateBundleFiles(files)
  const entries = new Map([["SKILL.md", Buffer.from(skill)]])
  for (const name of Object.keys(files).sort()) {
    entries.set(name, decodeBundleFile(files[name]!))
  }
  // Readers keep their immutable revision even when a new built-in is installed.
  const hash = createHash("sha256").update(JSON.stringify(key))
  for (const [name, bytes] of entries) hash.update(JSON.stringify([name, bytes.length])).update(bytes)
  const dir = path.join(root, hash.digest("hex"))
  const active = materializations.get(dir)
  if (active) return active

  async function complete(directory: string) {
    try {
      if (!(await lstat(directory)).isDirectory()) return false
      const inventory = await readdir(directory, { recursive: true, withFileTypes: true })
      if (inventory.some(item => !item.isDirectory() && !item.isFile())) return false
      if (inventory.filter(item => item.isFile()).length !== entries.size) return false
      for (const [name, bytes] of entries) {
        const target = path.join(directory, name)
        if (!(await lstat(target)).isFile() || !(await readFile(target)).equals(bytes)) return false
      }
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
      throw error
    }
  }

  const operation = new DurablePublicationStore(root).withSubjectLock("skill-cache", dir, async owner => {
    const location = path.join(dir, "SKILL.md")
    if (await complete(dir)) return location
    const staging = await mkdtemp(path.join(root, ".tmp-"))
    try {
      for (const [name, bytes] of entries) await Filesystem.write(path.join(staging, name), bytes)
      if (!(await complete(staging))) throw new Error("Incomplete staged Skill materialization")
      // Only a damaged cache can occupy this content-addressed destination.
      const damaged = staging + ".damaged"
      if (await Filesystem.exists(dir)) {
        owner.assertCurrent()
        await rename(dir, damaged)
      }
      owner.assertCurrent()
      await rename(staging, dir)
      await rm(damaged, { recursive: true, force: true })
      return location
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  })
  materializations.set(dir, operation)
  try {
    return await operation
  } finally {
    materializations.delete(dir)
  }
}

export async function installBundle(info: Pick<Info, "name" | "bundle">) {
  const bundle = info.bundle
  if (!bundle) throw new InvalidError({ path: info.name, message: "Skill has no bundled directory snapshot." })
  const parsed = ConfigMarkdown.parseText(bundle.skill, `bundled skill ${info.name}`)
  const definition = parseDefinition(parsed.data, `bundled skill ${info.name}`)
  if (definition.name !== info.name) {
    throw new InvalidError({
      path: `bundled skill ${info.name}`,
      message: `Bundled Skill identity ${JSON.stringify(definition.name)} does not match projected name ${JSON.stringify(info.name)}.`,
    })
  }
  return publishMaterialization(path.join(Global.Path.cache, "projected-skills"), bundle.key, bundle.skill, bundle.files)
}
