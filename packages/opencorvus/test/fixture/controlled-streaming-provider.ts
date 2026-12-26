import MEMORY_PROMPT from "../../src/agent/prompt/memory.txt"
import { GLOBAL_CONSOLIDATION_PROMPT } from "../../src/memory/global-user-memory"
import { STAGE_ONE_SYSTEM_PROMPT } from "../../src/memory/rollout-summary"
import { WELCOME_SUGGESTIONS_SYSTEM_PROMPT, starterWelcomeSuggestions } from "../../src/memory/welcome-suggestions"
import { SystemPrompt } from "../../src/session/system"
import { HABIT_GUARD_SYSTEM_PROMPT } from "../../src/session/habit-guard"
import fs from "node:fs/promises"
import path from "node:path"

// These fixtures use the default helpers. Their entire physical system prompts are
// authoritative; ordinary agent guidance also mentions the Memory Organizer.
const memorySystemPrompt = [MEMORY_PROMPT, SystemPrompt.requestLanguage()].join("\n\n")
const rolloutStageOneSystemPrompt = [STAGE_ONE_SYSTEM_PROMPT, SystemPrompt.requestLanguage()].join("\n\n")
const globalMemorySystemPrompt = [GLOBAL_CONSOLIDATION_PROMPT, SystemPrompt.requestLanguage()].join("\n\n")
const welcomeSuggestionsSystemPrompt = [WELCOME_SUGGESTIONS_SYSTEM_PROMPT, SystemPrompt.requestLanguage()].join("\n\n")
const memoryHelperSystemPrompts = new Set([
  // The delivery reviewer uses the memory helper with an already composed system block.
  HABIT_GUARD_SYSTEM_PROMPT,
  memorySystemPrompt,
  rolloutStageOneSystemPrompt,
  globalMemorySystemPrompt,
  welcomeSuggestionsSystemPrompt,
])

export function controlledProviderRequestKind(messages: Array<{ role?: string; content?: unknown }>) {
  return messages.some(
    (message) =>
      message.role === "system" &&
      typeof message.content === "string" &&
      memoryHelperSystemPrompts.has(message.content),
  )
    ? ("memory" as const)
    : ("prompt" as const)
}

/** Reply to the current organizer protocol using its actual ordered input.
 * This is controlled qualification data, not a model-authored memory claim. */
export function controlledMemoryReply(messages: Array<{ role?: string; content?: unknown }>) {
  const systemMessage = messages.find((message) => message.role === "system" && typeof message.content === "string")
  if (systemMessage?.content === HABIT_GUARD_SYSTEM_PROMPT) {
    return JSON.stringify({ decision: "pass" })
  }
  if (systemMessage?.content === rolloutStageOneSystemPrompt) {
    return JSON.stringify({ noop: true })
  }
  if (systemMessage?.content === globalMemorySystemPrompt) {
    const firstUser = messages.find((message) => message.role === "user" && typeof message.content === "string")
    const match = typeof firstUser?.content === "string" ? /^baseRevision must be (\d+)\.$/mu.exec(firstUser.content) : null
    const baseRevision = match ? Number(match[1]) : 0
    return JSON.stringify({ baseRevision, disposition: "unchanged" })
  }
  if (systemMessage?.content === welcomeSuggestionsSystemPrompt) {
    const firstUser = messages.find((message) => message.role === "user" && typeof message.content === "string")
    const locale = typeof firstUser?.content === "string" && firstUser.content.includes("UI_LOCALE: zh-CN") ? "zh-CN" : "en-US"
    const suggestions = starterWelcomeSuggestions(locale)
      .slice(0, 4)
      .map((item) => ({
        id: item.id,
        category: "personalized" as const,
        icon: item.icon,
        label: item.label,
        prompt: item.prompt,
        launchMode: item.launchMode,
      }))
    return JSON.stringify({ suggestions })
  }
  const users = messages.filter((message) => message.role === "user")
  const [document, batch, rolloutSection] = users
  if (
    (users.length !== 2 && users.length !== 3) ||
    typeof document?.content !== "string" ||
    typeof batch?.content !== "string"
  )
    throw new Error("Controlled Memory requires the project document and its ordered input batch")
  const label = "\n\nCURRENT PROJECT MEMORY.MD\n\n"
  const start = document.content.indexOf(label)
  if (start < 0) throw new Error("Controlled Memory requires the current document section")
  const markdown = document.content.slice(start + label.length)
  const sections = batch.content.split("\n\nORDERED USER INPUTS AT CAPTURE\n\n")
  if (sections.length !== 2 || !sections[0]!.startsWith("INPUT COVERAGE\n\n"))
    throw new Error("Controlled Memory requires coverage and ordered input evidence")
  const lines = sections[0]!.split("\n")
  const revisions = lines.filter((line) => line.startsWith("baseRevision must be "))
  const coverages = lines.filter((line) => line.startsWith("coveredOccurrenceIDs must be exactly "))
  const revision = revisions.length === 1 ? /^baseRevision must be (\d+)\.$/u.exec(revisions[0]!) : null
  const coverage = coverages.length === 1
    ? /^coveredOccurrenceIDs must be exactly (.+)\.$/u.exec(coverages[0]!) : null
  if (!revision || !coverage) throw new Error("Controlled Memory requires exact revision and coverage directives")
  const baseRevision = Number(revision[1])
  const coveredOccurrenceIDs: unknown = JSON.parse(coverage[1]!)
  const evidence: unknown = JSON.parse(sections[1]!)
  const hasRolloutEvidence = typeof rolloutSection?.content === "string" && rolloutSection.content.length > 0
  if (
    !Number.isSafeInteger(baseRevision) ||
    baseRevision < 0 ||
    !Array.isArray(coveredOccurrenceIDs) ||
    (coveredOccurrenceIDs.length === 0 && !hasRolloutEvidence) ||
    !coveredOccurrenceIDs.every((id) => typeof id === "string" && id.length > 0) ||
    !Array.isArray(evidence) ||
    evidence.length !== coveredOccurrenceIDs.length ||
    !evidence.every((item, index) => item?.occurrenceID === coveredOccurrenceIDs[index])
  )
    throw new Error("Controlled Memory revision or ordered evidence is invalid")
  if (coveredOccurrenceIDs.length === 0) {
    return JSON.stringify({ baseRevision, coveredOccurrenceIDs: [], disposition: "unchanged" })
  }
  const current = markdown === "(empty)" ? "" : markdown
  const qualification = `Controlled Provider fixture: organized input occurrences ${JSON.stringify(coveredOccurrenceIDs)} at base revision ${baseRevision}.`
  return JSON.stringify({ baseRevision, coveredOccurrenceIDs, disposition: "organized",
    markdown: current ? `${current}\n\n${qualification}` : `# Controlled Provider memory\n\n${qualification}` })
}

/** Build the one explicit catalog from public bundled metadata after bootstrap. */
export async function writeControlledProviderCatalog(destination: string) {
  const processRoot = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!processRoot || !path.isAbsolute(processRoot) || !path.isAbsolute(destination))
    throw new Error("Controlled catalog requires an owned test process root and absolute path")
  const descendant = (root: string, candidate: string) => {
    const relative = path.relative(root, candidate)
    return relative.length > 0 && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
  }
  if (!descendant(path.resolve(processRoot), path.resolve(destination)))
    throw new Error("Controlled catalog must belong to the original test process root")
  await fs.mkdir(path.dirname(destination), { recursive: true })
  const originalRoot = await fs.realpath(processRoot)
  const actualParent = await fs.realpath(path.dirname(destination))
  if (actualParent !== originalRoot && !descendant(originalRoot, actualParent))
    throw new Error("Controlled catalog parent escaped the original test process root")
  const { ModelsDev } = await import("../../src/provider/models")
  const source = path.resolve(import.meta.dir, "../../src/provider/models-bootstrap.json")
  const bundled = JSON.parse(await fs.readFile(source, "utf8"))
  const catalog = ModelsDev.validateExplicitCatalog(ModelsDev.withLocalProviders(bundled))
  await fs.writeFile(destination, `${JSON.stringify(catalog)}\n`, { flag: "wx", mode: 0o600 })
  return { source, destination, providerCount: Object.keys(catalog).length,
    modelCount: Object.values(catalog).reduce((count, provider) => count + Object.keys(provider.models).length, 0) }
}

export function controlledProviderDefinition(modelID: string, apiURL: string): import("../../src/config/config").Config.Provider {
  return {
    npm: "@ai-sdk/openai-compatible",
    api: apiURL,
    options: { apiKey: "local-controlled-provider" },
    models: {
      [modelID]: {
        name: "Local controlled model",
        tool_call: true,
        modalities: { input: ["text"], output: ["text"] },
        limit: { context: 1_000_000, output: 4096 },
      },
    },
  }
}

type ControlledModel = { providerID: string; modelID: string }

function controlledProjectConfig(model: ControlledModel, apiURL: string) {
  const name = `${model.providerID}/${model.modelID}`
  return {
    model: name,
    small_model: name,
    permission_mode: "ask",
    prompt_profile: { active: "base" },
    enabled_providers: [model.providerID],
    browser: { enabled: false },
    computer: { enabled: false },
    provider: { [model.providerID]: controlledProviderDefinition(model.modelID, apiURL) },
  }
}

/** Seed a new test directory before the first project load. */
export async function writeControlledProject(
  directory: string,
  model: ControlledModel,
  apiURL: string,
  settings: Partial<Pick<import("../../src/config/config").Config.Info, "permission_mode" | "assistant">> = {},
) {
  const root = path.join(directory, ".opencorvus")
  await fs.mkdir(root, { recursive: true })
  await fs.writeFile(path.join(root, "opencorvus.jsonc"), JSON.stringify({ ...controlledProjectConfig(model, apiURL), ...settings }), { flag: "wx" })
}

/** Register only the selected model. Keep the fixture's permission, tool and profile policy intact. */
export async function registerFixtureModel(directory: string, model: ControlledModel) {
  const root = path.join(directory, ".opencorvus")
  await fs.mkdir(root, { recursive: true })
  await fs.writeFile(path.join(root, "opencorvus.jsonc"), JSON.stringify({
    provider: { [model.providerID]: controlledProviderDefinition(model.modelID, "http://127.0.0.1:9/v1") },
  }), { flag: "wx" })
}

export async function configurePermissionProject(directory: string, model: ControlledModel, apiURL: string) {
  const { Config } = await import("../../src/config/config")
  const { Instance } = await import("../../src/project/instance")
  return Instance.provide({
    directory,
    fn: () => Config.updateProjectPatch(controlledProjectConfig(model, apiURL)),
  })
}

export type ControlledProviderRequest = {
  index: number
  kind: "memory" | "prompt"
  body: unknown
  responded: Promise<void>
  release(): void
}

/** The owning test can hold individual streaming replies or release them automatically.
 * Memory requests settle immediately unless a test explicitly controls their reply. */
export function startControlledStreamingProvider(options?: {
  autoRelease?: boolean
  failPromptFrom?: number
  memoryModelID?: string
  memoryReply?: () => string | Promise<string>
  finishReasons?: readonly ("stop" | "length" | "content_filter" | "interrupted" | null)[]
  promptToolCalls?: readonly ({ id?: string; name: string; arguments: Record<string, unknown>; thoughtSignature?: string; preface?: string } | undefined)[]
  promptDeltas?: readonly ({ content: string } | { reasoning_content: string })[]
}) {
  const requests: ControlledProviderRequest[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 255,
    async fetch(request) {
      const body = await request.json().catch(() => undefined)
      const released = Promise.withResolvers<void>()
      const responded = Promise.withResolvers<void>()
      const index = requests.length
      const messages = body && typeof body === "object" && "messages" in body && Array.isArray(body.messages)
        ? body.messages as { role: string; content: unknown }[]
        : []
      const kind = options?.memoryModelID
        ? (body as { model?: string })?.model === options.memoryModelID
          ? "memory"
          : "prompt"
        : controlledProviderRequestKind(messages)
      const promptOrdinal =
        kind === "prompt" ? requests.filter((candidate) => candidate.kind === "prompt").length + 1 : 0
      requests.push({ index, kind, body, responded: responded.promise, release: released.resolve })
      const injectedFailure =
        kind === "prompt" && options?.failPromptFrom !== undefined && promptOrdinal >= options.failPromptFrom
      if (options?.autoRelease || kind === "memory" || injectedFailure) released.resolve()
      request.signal.addEventListener("abort", () => released.resolve(), { once: true })
      await released.promise
      if (injectedFailure) {
        responded.resolve()
        return new Response(JSON.stringify({ error: { message: "injected compaction provider failure" } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        })
      }
      const id = `chatcmpl-session-owner-${index}`
      const created = Math.floor(Date.now() / 1000)
      const content =
        kind === "memory"
          ? await (options?.memoryReply ?? controlledMemoryReply)(messages)
          : `provider reply ${requests.filter((candidate) => candidate.kind === "prompt").length}`
      const toolCall = kind === "prompt" ? options?.promptToolCalls?.[promptOrdinal - 1] : undefined
      const deltas = toolCall
        ? [...(toolCall.preface ? [{ content: toolCall.preface }] : []), { tool_calls: [{
            index: 0, id: toolCall.id ?? "call_controlled_recovery_next", type: "function",
            function: { name: toolCall.name, arguments: JSON.stringify(toolCall.arguments) },
            ...(toolCall.thoughtSignature && { extra_content: { google: { thought_signature: toolCall.thoughtSignature } } }),
          }] }]
        : kind === "prompt" && options?.promptDeltas ? options.promptDeltas : [{ content }]
      const reason = options?.finishReasons?.[index]
      const finish = toolCall ? "tool_calls" : reason === undefined ? "stop" : reason
      const chunks = [{ role: "assistant" }, ...deltas, {}].map((delta, position, all) => ({
        id, object: "chat.completion.chunk", created, model: "session-prompt-owner-model",
        choices: [{ index: 0, delta, finish_reason: position === all.length - 1 ? finish : null }],
      }))
      const payload = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`
      responded.resolve()
      return new Response(payload, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "close",
        },
      })
    },
  })
  return {
    server,
    requests,
    promptRequests: () => requests.filter((request) => request.kind === "prompt"),
    apiURL: `http://127.0.0.1:${server.port}/v1`,
  }
}
