import path from "path"
import * as fs from "node:fs/promises"
import { pathToFileURL } from "url"
import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import { Tool } from "./tool"
import { Skill } from "../skill"
import { Ripgrep } from "../file/ripgrep"
import type { SkillSurfaceFamily, SkillSurfaceToolID } from "@/skill/surface"
import { MissionSkillCatalog } from "@/mission-skill/catalog"
import { Filesystem } from "@/util/filesystem"
import { redactInlinePayloads } from "@/util/inline-base64"
import { AttachmentStore } from "@/storage/attachment-store"
import { DEFAULT_TEXT_FILE_LIMIT, readTextFilePage, renderTextFilePage } from "./text-file"
import { scoreDiscoveryFields, type DiscoverySearchField } from "@/capability/fuzzy"

const DEFAULT_SKILL_SEARCH_RESULT_LIMIT = 5
const SAMPLED_SKILL_FILE_LIMIT = 10
export const MAX_SAMPLED_SKILL_SCAN_LIMIT = 200
const SKILL_SAMPLE_IGNORE_GLOBS = ["!.git/**", "!node_modules/**", "!.opencorvus/**"]

export async function sampledSkillSupportingFilePaths(dir: string, signal?: AbortSignal) {
  // Only the root instruction file is excluded unconditionally. Prove that
  // case with two directory reads, keeping discovery live across loads.
  signal?.throwIfAborted()
  const directory = await fs.opendir(dir, { bufferSize: 2 })
  try {
    const first = await directory.read()
    if (first?.isFile() && first.name.toLowerCase() === "skill.md" && (await directory.read()) === null) {
      signal?.throwIfAborted()
      return []
    }
  } finally {
    await directory.close()
  }

  const entries: string[] = []
  for await (const raw of Ripgrep.filesForHost({
    cwd: dir,
    glob: SKILL_SAMPLE_IGNORE_GLOBS,
    follow: false,
    hidden: true,
    signal,
  })) {
    const file = raw.replaceAll("\\", "/")
    if (file.toLowerCase() === "skill.md") continue
    entries.push(file)
    if (entries.length >= MAX_SAMPLED_SKILL_SCAN_LIMIT) break
  }
  return entries.sort((a, b) => a.localeCompare(b)).slice(0, SAMPLED_SKILL_FILE_LIMIT)
}

function filesystemSkillDirectory(location: string) {
  if (!path.isAbsolute(location)) return undefined
  if (path.basename(location).toLowerCase() !== "skill.md") {
    throw new Error(`Filesystem skill location must point to SKILL.md: ${location}`)
  }
  return path.dirname(location)
}

function renderSkillLocation(location: string) {
  return path.isAbsolute(location) ? pathToFileURL(location).href : location
}

function escapeXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

async function resolveSupportingFile(dir: string, relativePath: string) {
  const segments = Skill.supportingFilePathSegments(relativePath)
  const target = path.join(dir, ...segments)
  let resolved: [string, string]
  try {
    resolved = await Promise.all([Filesystem.realpath(dir), Filesystem.realpath(target)])
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error(`Skill supporting file not found: ${relativePath}`, { cause: error })
    }
    throw error
  }
  const [root, candidate] = resolved
  if (!Filesystem.contains(root, candidate)) {
    throw new Error(`Skill supporting file escapes its mounted Skill directory: ${relativePath}`)
  }
  const stat = await fs.stat(candidate)
  if (!stat.isFile()) {
    throw new Error(`Skill supporting resource is not a file: ${relativePath}`)
  }
  return { candidate }
}

const skillName = z.string().min(1)
const SkillParameters = z.union([
  z.strictObject({ name: skillName }),
  z.strictObject({
    file: z.string().trim().min(1).describe("Relative resource path"),
    name: skillName,
    offset: numericInput(z.number().int().min(1)).optional().describe("1-based start line"),
    column: numericInput(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).optional().describe("1-based UTF-16 column"),
    limit: numericInput(z.number().int().min(1).max(DEFAULT_TEXT_FILE_LIMIT)).optional().describe("Max text lines"),
  }),
  z.strictObject({
    query: z.string().optional().describe(`Fuzzy top ${DEFAULT_SKILL_SEARCH_RESULT_LIMIT}. Omit to list.`),
  }),
], {
  error: "Load the full SKILL.md with name alone. To page a supporting file, supply name and file with offset, column or limit. Search with query alone.",
})

function createSkillLoaderTool(input: { id: SkillSurfaceToolID; family: SkillSurfaceFamily; label: string }) {
  return Tool.define<typeof SkillParameters, Record<string, unknown>>(input.id, async (ctx) => {
    const surface = ctx?.skillSurface
    if (!surface || surface.family !== input.family || surface.tool_id !== input.id) {
      throw new Error(`${input.label} tool initialization requires its exact turn-resolved skill surface.`)
    }
    const mounted = surface.skills
    const compatible = mounted.filter((row) => surface.tool_available && row.enabled).map((row) => row.skill)
    const emptyReason = !surface.tool_available
      ? `${input.id} is unavailable for ${surface.agent} this turn (skill_tool_unavailable).`
      : compatible.length === 0
        ? `No enabled skills are mounted for ${surface.agent} this turn (${mounted.length} disabled, ${surface.unmounted_pool_count} unmounted).`
        : undefined

    const description = `Load an exact ${input.label} for missing or changed instructions or an explicit directive. Reuse project memory. Skip search when the exact Skill name is already visible in the request. Set only name for the full SKILL.md. Only supporting text files accept offset, column or limit. Current agent: ${surface.agent}.`

    return {
      description,
      parameters: SkillParameters,
      async execute(params: z.infer<typeof SkillParameters>, ctx) {
        if (!("name" in params)) {
          const matches = searchSkills(compatible, params.query).slice(0, DEFAULT_SKILL_SEARCH_RESULT_LIMIT)
          const query = params.query?.trim()
          return {
            title: query ? `Skill search: ${query}` : "Skill list",
            output: renderSkillSearch(matches, compatible.length, query, emptyReason),
            metadata: {
              query: query ?? "",
              count: matches.length,
              total: compatible.length,
              names: matches.map((skill) => skill.name),
              name: "",
              dir: "",
              agent: surface.agent,
              scope: surface.scope,
            },
          }
        }

        const mount = mounted.find((row) => row.name === params.name)
        if (mount && !mount.enabled) {
          const reason = mount.reason ? ` (${mount.reason})` : ""
          throw new Error(`Skill "${params.name}" is disabled for ${surface.agent} this turn${reason}.`)
        }
        if (emptyReason) throw new Error(emptyReason)
        if (!mount) throw new Error(`Skill "${params.name}" is not mounted for ${surface.agent} this turn.`)
        const skill = mount.skill

        const location =
          surface.family === "mission" ? await MissionSkillCatalog.materialize(skill) : await Skill.materialize(skill)
        const dir = filesystemSkillDirectory(location)
        if ("file" in params) {
          if (!dir) {
            throw new Error(`${input.label} "${skill.name}" does not expose a supporting-file directory.`)
          }
          const supporting = await resolveSupportingFile(dir, params.file)
          const mime = Filesystem.mimeType(supporting.candidate)
          const isImage = mime.startsWith("image/") && mime !== "image/svg+xml" && mime !== "image/vnd.fastbidsheet"
          const isPdf = mime === "application/pdf"
          const metadata = {
            query: "",
            count: 1,
            total: compatible.length,
            names: [skill.name],
            name: skill.name,
            dir,
            file: params.file,
            agent: surface.agent,
            scope: surface.scope,
          }
          if (isImage || isPdf) {
            if (params.column !== undefined) throw new Error("Column is only available for text files")
            const message = `${isImage ? "Image" : "Portable Document Format"} Skill supporting file loaded successfully`
            const bytes = await AttachmentStore.readBoundedLocalFile(supporting.candidate)
            return {
              title: `Loaded ${input.label} file: ${params.file}`,
              output: message,
              metadata: { ...metadata, preview: message, truncated: false, lines: 0, totalLines: 0 },
              attachments: [
                {
                  type: "file" as const,
                  mime,
                  url: `data:${mime};base64,${bytes.toString("base64")}`,
                },
              ],
            }
          }
          const page = await readTextFilePage(supporting.candidate, {
            offset: params.offset,
            column: params.column,
            limit: params.limit,
            signal: ctx.abort,
          })
          const preview = redactInlinePayloads(page.raw.slice(0, 20).join("\n"))
          return {
            title: `Loaded ${input.label} file: ${params.file}`,
            output: [
              `<skill_file name="${escapeXml(skill.name)}" path="${escapeXml(params.file)}">`,
              redactInlinePayloads(renderTextFilePage(page)),
              "</skill_file>",
            ].join("\n"),
            metadata: {
              ...metadata,
              preview,
              truncated: page.truncated,
              offset: page.offset,
              ...((page.lineContinues || page.column > 1) ? { startColumn: page.column, endColumn: page.lastReadColumn } : {}),
              lines: page.lines,
              totalLines: page.totalLines,
            },
          }
        }

        const files =
          dir !== undefined
            ? await sampledSkillSupportingFilePaths(dir, ctx.abort).then((entries) =>
                entries.map((file) => `<file>${escapeXml(file)}</file>`).join("\n"),
              )
            : ""
        const bundledFileLines =
          dir !== undefined
            ? [
                `Base directory for this skill: ${pathToFileURL(dir).href}`,
                `Load a relative supporting file by calling \`${input.id}\` again with \`name: "${skill.name}"\` and the exact \`file\` path below. Do not pass the materialized base directory to the project \`read\` tool.`,
                "Note: file list is sampled.",
                "",
                "<skill_files>",
                files,
                "</skill_files>",
              ]
            : ["<skill_files>", "</skill_files>"]

        return {
          title: `Loaded ${input.label}: ${skill.name}`,
          output: [
            `<skill_content name="${escapeXml(skill.name)}">`,
            `# Skill: ${skill.name}`,
            "",
            redactInlinePayloads(skill.content),
            "",
            ...bundledFileLines,
            "</skill_content>",
          ].join("\n"),
          metadata: {
            query: "",
            count: 1,
            total: compatible.length,
            names: [skill.name],
            name: skill.name,
            ...(skill.location.startsWith("genome:") && skill.bundle ? {
              genomeSource: skill.location.split(":")[1],
              genomeBundle: skill.bundle.key,
              genomeRequirements: skill.required_tools,
            } : {}),
            dir: dir === undefined ? "" : dir,
            agent: surface.agent,
            scope: surface.scope,
          },
        }
      },
    }
  })
}

export const SkillTool = createSkillLoaderTool({
  id: "skill",
  family: "production",
  label: "skill",
})

export const MissionSkillTool = createSkillLoaderTool({
  id: "mission_skill",
  family: "mission",
  label: "Mission Skill",
})

const SKILL_FAMILY_TOOL_IDS: readonly SkillSurfaceToolID[] = ["skill", "mission_skill"]

export function isSkillFamilyToolID(toolID: string): toolID is SkillSurfaceToolID {
  return (SKILL_FAMILY_TOOL_IDS as readonly string[]).includes(toolID)
}

function searchSkills(skills: Skill.Info[], query: string | undefined): Skill.Info[] {
  const needle = query?.trim()
  if (!needle) return skills
  return skills
    .map((skill) => ({ skill, score: scoreDiscoveryFields(needle, skillSearchFields(skill)) }))
    .filter((entry): entry is { skill: Skill.Info; score: number } => entry.score !== undefined)
    .sort((left, right) => right.score - left.score || left.skill.name.localeCompare(right.skill.name))
    .map((entry) => entry.skill)
}

function skillSearchTitle(skill: Skill.Info): string {
  const heading = skill.content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /^#{1,6}\s+\S/.test(line))
  return heading?.replace(/^#{1,6}\s+/, "").trim() || skill.name
}

function skillSearchFields(skill: Skill.Info): DiscoverySearchField[] {
  return [
    { text: skill.name, weight: 1 },
    ...skill.aliases.map((alias) => ({ text: alias, weight: 0.94 })),
    ...(skill.aliases.length > 1 ? [{ text: skill.aliases.join(" "), weight: 0.92 }] : []),
    { text: skillSearchTitle(skill), weight: 0.9 },
    ...(skill.metadata?.when_to_use ? [{ text: skill.metadata.when_to_use, weight: 0.82 }] : []),
    { text: skill.description, weight: 0.78 },
    ...(skill.metadata?.argument_hint ? [{ text: skill.metadata.argument_hint, weight: 0.72 }] : []),
    ...(skill.required_tools ?? []).map((tool) => ({ text: tool, weight: 0.7 })),
    { text: skill.content, weight: 0.62 },
  ]
}

function renderSkillSearch(skills: Skill.Info[], total: number, query: string | undefined, emptyReason?: string): string {
  const header = [
    "<skill_search>",
    query ? `<query>${escapeXml(query)}</query>` : "<query></query>",
    `<matched>${skills.length}</matched>`,
    `<total_compatible>${total}</total_compatible>`,
    emptyReason ? `<diagnostic>${escapeXml(emptyReason)}</diagnostic>` : "Use the exact <name> value with this tool to load full instructions.",
    "<skills>",
  ]
  const rows = skills.flatMap((skill) => [
    "  <skill>",
    `    <name>${escapeXml(skill.name)}</name>`,
    `    <title>${escapeXml(skillSearchTitle(skill))}</title>`,
    `    <description>${escapeXml(skill.description)}</description>`,
    `    <aliases>${escapeXml(skill.aliases.join(",") || "none")}</aliases>`,
    `    <required_tools>${escapeXml((skill.required_tools ?? []).join(",") || "none")}</required_tools>`,
    `    <platforms>${escapeXml(skill.platforms.length ? skill.platforms.join(",") : "all")}</platforms>`,
    `    <location>${escapeXml(renderSkillLocation(skill.location))}</location>`,
    "  </skill>",
  ])
  return [...header, ...rows, "</skills>", "</skill_search>"].join("\n")
}
