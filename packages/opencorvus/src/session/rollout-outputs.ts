import { rolloutResources } from "@/application/execution"
import { createHash } from "node:crypto"
import { lstat, readFile } from "node:fs/promises"
import path from "node:path"
import { isUtf8 } from "node:buffer"
import z from "zod"
import { isScheduleCollectionPreview } from "@opencorvus-ai/transport-protocol"
import { CONTINUOUS_GOAL_TOOL_IDS } from "@/continuous-goal/schema"
import { Identifier } from "@/id/id"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Filesystem } from "@/util/filesystem"
import { Glob } from "@/util/glob"
import type { RolloutHydrationMessage } from "./event-log"
import { invalidRollout } from "./rollout-resources"
import { materializedToolOutputPath, readSubagentReport, toolOutputRecoveryHint } from "./tool-output-authority"
import { rawToolResultOutput, SESSION_TOOL_RAW_OUTPUT_CHARS } from "./tool-result-normalization"

export const RolloutOutputs = z.array(z.object({
  path: z.string().min(1),
  text: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict())
type Outputs = z.infer<typeof RolloutOutputs>

function outputReferences(messages: readonly RolloutHydrationMessage[]) {
  const refs = new Map<string, string>()
  for (const msg of messages) {
    for (const { id, outcome } of msg.tool_requests) {
      if (outcome?.data.outcome !== "completed") continue
      const file = materializedToolOutputPath({ id, state: outcome.data })
      if (file) refs.set(id, file)
    }
  }
  return refs
}

async function outputLocation(projectID: string, sessionID: string) {
  const { Project } = await import("@/project/project")
  const { taskIDForSession } = await import("@/engine/task-session-lineage")
  const sessionToolOutputLocation = await rolloutResources.get().outputLocation()
  const owner = Project.occurrence(projectID)
  if (!owner) invalidRollout("Missing tool output project")
  const worktree = owner.project.worktree
  const location = sessionToolOutputLocation({ projectID, worktree, sessionID, taskID: taskIDForSession(sessionID) })
  return { ...location, projectID, projectGeneration: owner.generation, worktree }
}

// Neither an imported locator nor a link in the runtime tree may select
// arbitrary files. A fork may retain another Session's original in this store.
async function verifyLocation(root: string, file: string) {
  const runtime = ProjectRuntimePaths.projectRuntimeRoot(root)
  const normalized = Filesystem.normalizeForCompare(file)
  const relative = path.relative(Filesystem.normalizeForCompare(runtime), normalized).split(path.sep).join("/")
  if (!path.isAbsolute(file) || !Identifier.isCanonical("tool", path.basename(normalized)) ||
    !ProjectRuntimePaths.toolOutputFilePatterns().some(pattern => Glob.match(pattern, relative))) {
    invalidRollout("Tool output is outside its project store")
  }
  let current = root
  for (const segment of path.relative(root, file).split(path.sep)) {
    current = path.join(current, segment)
    const info = await lstat(current).catch(error => {
      if (error.code !== "ENOENT") throw error
    })
    if (!info) break
    if (info.isSymbolicLink() || (Filesystem.normalizeForCompare(current) === normalized && !info.isFile())) invalidRollout("Invalid tool output file")
  }
}

function digest(text: string) {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

export async function packRolloutOutputs(
  projectID: string,
  sessionID: string,
  messages: readonly RolloutHydrationMessage[],
  localSource?: () => readonly RolloutHydrationMessage[],
): Promise<Outputs> {
  const refs = outputReferences(messages)
  if (!refs.size) return []
  // Old bundles carry no originals. Only upgrade a reference corroborated
  // by the same request in the destination project's existing source Session.
  if (localSource) {
    const known = outputReferences(localSource())
    for (const [id, file] of refs) {
      if (known.get(id) !== file) invalidRollout("Missing local original for legacy tool output")
    }
  }
  const location = await outputLocation(projectID, sessionID)
  const { PromotionJournal } = await import("@/project/promotion-journal")
  const outputs: Outputs = []
  for (const file of new Set(refs.values())) {
    const current = await PromotionJournal.resolveSourcePath({ ...location, file })
    await verifyLocation(location.root, current)
    const bytes = await readFile(current).catch(error => {
      if (error.code === "ENOENT") invalidRollout("Missing original tool output")
      throw error
    })
    if (!isUtf8(bytes)) invalidRollout("Invalid UTF-8 tool output")
    const text = bytes.toString("utf8")
    outputs.push({ path: file, text, sha256: digest(text) })
  }
  return outputs
}

export async function prepareRolloutOutputs(
  projectID: string,
  sessionID: string,
  messages: readonly RolloutHydrationMessage[],
  outputs: Outputs,
) {
  const refs = new Set(outputReferences(messages).values())
  if (refs.size !== outputs.length) invalidRollout("Invalid tool output inventory")
  const paths = new Map<string, string>()
  const location = outputs.length ? await outputLocation(projectID, sessionID) : undefined
  for (const file of outputs) {
    if (!refs.delete(file.path) || !location) invalidRollout("Unreferenced tool output")
    if (digest(file.text) !== file.sha256) invalidRollout("Corrupt tool output bytes")
    const id = Identifier.deterministic("tool", file.sha256)
    paths.set(file.path, path.join(location.directory, id))
  }
  async function publish() {
    if (!location) return
    for (const file of outputs) {
      const target = paths.get(file.path)!
      await verifyLocation(location.root, target)
      if (!await Filesystem.writeAtomicIfAbsent(target, file.text)) {
        if (!(await readFile(target)).equals(Buffer.from(file.text))) invalidRollout("Conflicting local tool output")
      }
    }
  }
  return { paths, publish }
}

function readStructuredPreview(tool: string, output: string) {
  if (tool === "delegate_agent") return readSubagentReport(output)
  if (tool !== "schedule" && !CONTINUOUS_GOAL_TOOL_IDS.some(id => id === tool)) return
  try {
    const receipt = JSON.parse(output)
    if (tool === "schedule") return isScheduleCollectionPreview(receipt) ? receipt : undefined
    if (typeof receipt?.id === "string" && typeof receipt.revision === "string" && typeof receipt.objective_preview === "string") {
      return receipt as { truncated?: unknown; full_output_path?: unknown }
    }
  } catch {
    // A generic text preview can start or end partway through an object.
    return
  }
}

export function rebindRolloutOutput(
  data: { output: string; metadata: Record<string, unknown> },
  paths: ReadonlyMap<string, string>,
  tool: string,
) {
  const previous = data.metadata.outputPath
  if (typeof previous !== "string") return data
  const outputPath = paths.get(previous)
  if (!outputPath) invalidRollout("Missing tool output binding")
  // Rebind only producer locators that match the original metadata. Compare
  // paths using the source platform's spelling even on a different host.
  const windows = path.win32.isAbsolute(previous) && !path.posix.isAbsolute(previous)
  const same = (text: string) => windows ? text.replaceAll("\\", "/").toLowerCase() : text
  const rawOutput = rawToolResultOutput(data.output, data.metadata)
  const noticeSuffix = data.output.slice(rawOutput.length)
  const withOutputPath = (nextRawOutput: string) => ({
    metadata: noticeSuffix
      ? { ...data.metadata, outputPath, [SESSION_TOOL_RAW_OUTPUT_CHARS]: nextRawOutput.length }
      : { ...data.metadata, outputPath },
    output: nextRawOutput + noticeSuffix,
  })
  let output = rawOutput
  const receipt = readStructuredPreview(tool, output)
  if (receipt?.truncated === true) {
    if (typeof receipt.full_output_path !== "string" || same(receipt.full_output_path) !== same(previous)) {
      const source = tool === "delegate_agent" ? "Subagent" : tool === "schedule" ? "Schedule" : "Goal"
      invalidRollout(`${source} result path does not match the tool output binding`)
    }
    return withOutputPath(JSON.stringify({ ...receipt, full_output_path: outputPath }))
  }
  const hint = toolOutputRecoveryHint(previous)
  const first = output.indexOf("\n\n")
  for (const offset of [first + 2, output.length - hint.length]) {
    if (offset < 2 || !output.startsWith("\n\n", offset - 2)) continue
    const end = offset + hint.length
    if (end !== output.length && !output.startsWith("\n\n", end)) continue
    if (same(output.slice(offset, end)) !== same(hint)) continue
    output = output.slice(0, offset) + toolOutputRecoveryHint(outputPath) + output.slice(end)
    break
  }
  return withOutputPath(output)
}
