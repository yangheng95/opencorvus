import { isChatGptTokenSharingCredential } from "@/plugin/openai/codex"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { resolveAgentModel } from "@/agent/model"
import { Auth } from "@/auth"
import { EffectiveConfig } from "@/config/effective"
import { streamText } from "@/llm/api"
import { collectLLMText, NonReplayableLLMActivityPolicy } from "@/llm/activity"
import { Provider } from "@/provider/provider"
import { ProviderLLM } from "@/provider/llm"
import { ProviderTransform } from "@/provider/transform"
import { Vcs } from "@/project/vcs"
import { mergeDeep } from "remeda"

const VCS_COMMIT_MESSAGE_CONFIG = {
  contextCharacters: 60_000,
  diffContextLines: 3,
  recentSubjectCount: 8,
  subjectCharacters: 160,
} as const

interface CommitMessageInput {
  taskID?: string
  sessionID?: string
  signal?: AbortSignal
  onDelta?: (delta: string) => void | Promise<void>
}

interface CommitMessageContext {
  files: Vcs.FileDiff[]
  recentSubjects: string[]
}

function appendWithinLimit(parts: string[], value: string, used: number): number {
  const remaining = VCS_COMMIT_MESSAGE_CONFIG.contextCharacters - used
  if (remaining <= 0) return used
  const next = value.slice(0, remaining)
  parts.push(next)
  return used + next.length
}

function buildCommitMessageContext(input: CommitMessageContext): string {
  const parts: string[] = []
  let used = 0
  used = appendWithinLimit(
    parts,
    [
      "Recent commit subjects from this repository:",
      ...(input.recentSubjects.length > 0 ? input.recentSubjects.map((subject) => `- ${subject}`) : ["- none"]),
      "",
      "Current working-tree changes:",
    ].join("\n"),
    used,
  )
  for (const file of input.files) {
    used = appendWithinLimit(
      parts,
      `\n\n### ${file.file} (${file.status ?? "modified"}, +${file.additions} -${file.deletions})`,
      used,
    )
    if (file.patch) used = appendWithinLimit(parts, `\n${file.patch}`, used)
    else if (file.patchTruncated)
      used = appendWithinLimit(parts, "\n[patch omitted because it exceeded the VCS limit]", used)
    if (used >= VCS_COMMIT_MESSAGE_CONFIG.contextCharacters) break
  }
  return parts.join("")
}

function sliceCodeUnitsSafely(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value
  let end = maxUnits
  if (end > 0) {
    const code = value.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end -= 1
  }
  return value.slice(0, end)
}

export function normalizeCommitMessage(value: string): string {
  const subject =
    value
      .replace(/<think>[\s\S]*?(?:<\/think>|$)\s*/gi, "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  return sliceCodeUnitsSafely(
    subject.replace(/^["'`]+|["'`]+$/g, "").trim(),
    VCS_COMMIT_MESSAGE_CONFIG.subjectCharacters,
  )
}

export async function streamCommitMessage(input: CommitMessageInput): Promise<string> {
  input.signal?.throwIfAborted()
  const options = { context: VCS_COMMIT_MESSAGE_CONFIG.diffContextLines }
  const [files, recentSubjects] = await Promise.all([
    Vcs.diff("staged", options).then((index) => index.length ? index : Vcs.diff("unstaged", options)),
    Vcs.recentSubjects(VCS_COMMIT_MESSAGE_CONFIG.recentSubjectCount),
  ])
  input.signal?.throwIfAborted()
  if (files.length === 0) {
    throw new Vcs.PrerequisiteError({
      reason: "nothing_to_commit",
      message: "vcs commit message requires working-tree changes",
    })
  }

  const resolutionScope =
    input.taskID || input.sessionID ? { taskID: input.taskID, sessionID: input.sessionID } : undefined
  const config = await EffectiveConfig.effective(resolutionScope)
  const helper = await HelperAgentRegistry.get("summary", { config })
  const model = await resolveAgentModel(helper.name, resolutionScope)
  const [baseLanguage, provider, auth] = await Promise.all([
    Provider.getLanguage(model, { config, requestContext: { origin: "agent" } }),
    Provider.getProvider(model.providerID, { config }),
    Auth.get(model.providerID),
  ])
  const sessionID = input.sessionID ?? input.taskID ?? "vcs-commit-message"
  const context = buildCommitMessageContext({ files, recentSubjects })
  const instructions =
    "Generate exactly one concise Git commit subject for the supplied repository changes. Match the repository's recent subject style when it is consistent. Describe the actual change, use imperative wording, output no quotes, Markdown, body, explanation, or blank line."
  const prompt = ProviderTransform.instructionOptions(model, {
    text: instructions,
    oauth: auth?.type === "oauth" && !isChatGptTokenSharingCredential(auth),
    options: mergeDeep(
      ProviderTransform.modelOptions({ model, sessionID, providerOptions: provider.options }),
      helper.options,
    ),
  })
  const language = ProviderLLM.wrapModel(baseLanguage, model)
  const messages = [{ role: "user" as const, content: context }]
  try {
    const external = input.signal ?? new AbortController().signal
    const raw = await collectLLMText({
      context: {
        transport: provider.options,
        protocol: model.api.protocol,
        sessionID,
        provider: model.providerID,
        model: model.id,
      },
      external,
      policy: NonReplayableLLMActivityPolicy,
      onTextDelta: input.onDelta,
      start: (run) =>
        streamText({
          model: language,
          usagePurpose: "vcs-commit-message",
          temperature: model.providerID.startsWith("moonshotai") ? 1 : 0,
          instructions: prompt.instructions,
          ...ProviderTransform.finalizeStreamingRequestOptions({ model, config, options: prompt.options }),
          messages,
          abortSignal: run.signal,
        }),
    })
    const message = normalizeCommitMessage(raw)
    if (!message) throw new Error("AI returned an empty Git commit message")
    const { AgentTrace } = await import("@/trace")
    if (AgentTrace.isEnabled() && input.taskID) {
      AgentTrace.recordHelperLLMCall({
        taskID: input.taskID,
        agentName: "vcs-commit-message",
        model: { providerID: model.providerID, modelID: model.id },
        requestRef: `task:${input.taskID}:vcs-commit-message`,
        outcome: "success",
      })
    }
    return message
  } catch (error) {
    const { AgentTrace } = await import("@/trace")
    if (AgentTrace.isEnabled() && input.taskID) {
      AgentTrace.recordHelperLLMCall({
        taskID: input.taskID,
        agentName: "vcs-commit-message",
        model: { providerID: model.providerID, modelID: model.id },
        requestRef: `task:${input.taskID}:vcs-commit-message`,
        outcome: "error",
        error: error instanceof Error ? error.message : String(error),
      })
    }
    throw error
  }
}
