import { resolveFrontendResearchPrimarySource } from "@/agent/dispatch-adapter-input"
import { randomUUID } from "node:crypto"
import { Filesystem } from "@/util/filesystem"
import path from "node:path"
import { createAiSdkToolFromInfo } from "@/tool/ai-sdk-adapter"
import { agentCoordinationHandoffResult, runAgentSession, type AgentCoordinationHandoffResult } from "@/agent/runner"
import { renderPromptSections } from "@/agent/prompt-projection"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import type { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Instance } from "@/project/instance"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import { Log } from "@/util/log"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { renderUserRequestSection } from "@/intent/request-prompt"
import { clarificationTranscriptSection } from "@/engine/helpers"
import { WebpageCompileTool, WebpageExtractTool, WebpageRuntimeStateTool } from "@/frontend-design/tools"
import {
  buildResearchBriefFromDraft,
  createResearchOutputTools,
  type ResearchCollector,
} from "./output-tools"
import {
  RESEARCH_VOLATILE_STALE_AFTER_MS,
  researchRequestHash,
  type ResearchBrief,
  type ResearchBundle,
} from "./schema"
import { researchRequestHashInput } from "./staleness"
const log = Log.create({ service: "deep-research-agent" })
export type ResearchLikeAgentKind = "deep-research" | "frontend-research"

interface ResearchSessionConfig {
  kind: ResearchLikeAgentKind
  delegation: string
}

export namespace DeepResearchAgent {
  export interface RunInput {
    title: string
    request: string
    targetDeliverable?: "prd" | "spec" | "research_report" | "implementation_input" | "mixed"
    sourceUrls?: string[]
    primarySourceUrl?: string
    focus?: string
    reason?: string
    contextSections?: string[]
    agentID: string
    packageRevision: PromptProfileResolver.ResolvedPackageRevision
    taskID: string
    workScope: import("@/agent/projected-agent-work-scope").ProjectedAgentWorkScope
    parentSessionID?: string
    newSessionID?: string
    existingSessionID?: string
    continuationPrompt?: string
    dispatchTurn?: import("@/orchestrator/dispatch-turn-projection").DispatchTurn
    teamCharter?: import("@/engine/dispatch-collection-contract").DynamicTeamMemberCharter
    model?: { providerID: string; modelID: string }
    signal?: AbortSignal
    onStatus?: (summary: string) => void | Promise<void>
    onSessionCreated?: (sessionID: string) => void | Promise<void>
    onDispatchAuthorityCommit?: import("@/agent/runner").AgentDispatchAuthorityCommit
    onRuntimeReady?: (sessionID: string) => void | Promise<void>
  }

  export interface RunResult {
    outcome: "complete"
    brief: ResearchBrief
    bundle: ResearchBundle
    sessionID: string
  }

  export interface IncompleteRunResult {
    outcome: "incomplete"
    sessionID: string
    finalMessageID: string
    missing: string[]
    error?: string
    partialDraft: import("./output-tools").ResearchPartialDraft
  }

  export async function run(
    input: RunInput,
  ): Promise<RunResult | IncompleteRunResult | AgentCoordinationHandoffResult> {
    return runResearchSession(input, {
      kind: "deep-research",
      delegation:
        "Gather durable multi-source evidence and prepare PRD/SPEC/report input material. " +
        "Return source-backed evidence, problem statements, user needs, constraints, document outline, and open questions only. " +
        "Do not produce final REQ-N, acceptance specs, goal graph, implementation plan, or next-tool routing instructions.",
    })
  }
}

async function runResearchSession(
  input: DeepResearchAgent.RunInput,
  config: ResearchSessionConfig,
): Promise<DeepResearchAgent.RunResult | DeepResearchAgent.IncompleteRunResult | AgentCoordinationHandoffResult> {
  const expectedWebpageSourceUrl = config.kind === "frontend-research"
    ? resolveFrontendResearchPrimarySource({ source_urls: input.sourceUrls ?? [], primary_source_url: input.primarySourceUrl })
    : undefined
  if (config.kind === "frontend-research" && !expectedWebpageSourceUrl) {
    throw new Error("Frontend research requires one authorized primary webpage")
  }
  const outputToolKit = createResearchOutputTools({ expectedWebpageSourceUrl })
  const materializeExact = async (toolID: string) =>
    outputToolKit.materializeExact(toolID) ??
    (config.kind === "frontend-research"
      ? createResearchWebpageEvidenceToolExact(toolID, input.agentID, {
          taskID: input.taskID,
          signal: input.signal,
        })
      : undefined)
  log.info(`${config.kind} starting`, {
    title: input.title,
    targetDeliverable: input.targetDeliverable,
    hasFocus: Boolean(input.focus?.trim()),
  })

  const out = await runAgentSession<ResearchCollector>({
    agentID: input.agentID,
    packageRevision: input.packageRevision,
    sessionSubject: input.title,
    newSessionID: input.newSessionID,
    existingSessionID: input.existingSessionID,
    continuationPrompt: input.continuationPrompt,
    dispatchTurn: input.dispatchTurn,
    teamCharter: input.teamCharter,
    parentSessionID: input.parentSessionID,
    taskID: input.taskID,
    workScope: input.workScope,
    model: input.model,
    signal: input.signal,
    onStatus: input.onStatus,
    onSessionCreated: async (session) => {
      await input.onSessionCreated?.(session.id)
    },
    onDispatchAuthorityCommit: input.onDispatchAuthorityCommit
      ? (session, descriptor) => input.onDispatchAuthorityCommit!(session.id, descriptor)
      : undefined,
    onRuntimeReady: input.onRuntimeReady ? (session) => input.onRuntimeReady!(session.id) : undefined,
    toolKit: {
      stageOwnedToolIDs: DispatchAdapterContractRegistry.privateStageToolIDs(
        config.kind === "frontend-research" ? "frontend_research" : "deep_research",
      ),
      materializeExact,
      getCollector: () => outputToolKit.getCollector(),
    },
    buildUserPrompt: () => buildUserPrompt(input, config, expectedWebpageSourceUrl),
  })

  const coordinationHandoff = agentCoordinationHandoffResult(out)
  if (coordinationHandoff) return coordinationHandoff

  const snapshot = outputToolKit.snapshotDraft()
  if (!snapshot.ok) {
    return {
      outcome: "incomplete",
      sessionID: out.session.id,
      finalMessageID: out.finalMessage.info.id,
      missing: snapshot.missing,
      partialDraft: snapshot.draft,
      ...(snapshot.error ? { error: snapshot.error } : {}),
    }
  }

  const { bundle } = snapshot
  const bundlePaths = await writeResearchBundle({
    taskID: input.taskID,
    sessionID: out.session.id,
    bundle,
    kind: config.kind,
  })
  const createdAt = new Date()
  const requestHashInput = researchRequestHashInput({
    request: input.request,
    clarificationTranscript: input.taskID ? clarificationTranscriptSection(input.taskID) : undefined,
  })
  const brief = buildResearchBriefFromDraft({
    draft: snapshot.draft,
    metadata: {
      research_session_id: out.session.id,
      created_for_message_id: out.finalMessage.info.id,
      request_hash: researchRequestHash(requestHashInput),
      created_at: createdAt.toISOString(),
      stale_after: snapshot.draft.evidence_index.some((item) => item.volatile)
        ? new Date(createdAt.getTime() + RESEARCH_VOLATILE_STALE_AFTER_MS).toISOString()
        : undefined,
    },
    bundlePaths,
  })
  log.info(`${config.kind} finished`, {
    sessionID: out.session.id,
    sources: brief.evidence_index.length,
    facts: brief.facts.length,
    blockingOpenQuestions: brief.open_questions.filter((item) => item.blocking).length,
  })

  return {
    outcome: "complete",
    brief,
    bundle,
    sessionID: out.session.id,
  }
}

export async function createResearchWebpageEvidenceToolExact(
  toolID: string,
  agentID: string,
  input: { taskID?: string; signal?: AbortSignal },
) {
  const info = [WebpageExtractTool, WebpageCompileTool, WebpageRuntimeStateTool].find(
    (candidate) => candidate.id === toolID,
  )
  return info
    ? createAiSdkToolFromInfo({ info, agent: agentID, taskID: input.taskID, signal: input.signal })
    : undefined
}

function buildUserPrompt(input: DeepResearchAgent.RunInput, config: ResearchSessionConfig, primary?: string): string {
  const sections: string[] = []
  sections.push(
    `# Delegation\n\nProjected agent "${input.agentID}" is asked through the ${config.kind} adapter. ${config.delegation}`,
  )
  sections.push(
    renderUserRequestSection({
      heading: "# Task",
      title: input.title,
      request: input.request,
    }),
  )
  if (input.reason?.trim()) sections.push(`# Why Research Was Requested\n\n${input.reason.trim()}`)
  if (input.targetDeliverable) sections.push(`# Target Deliverable\n\n${input.targetDeliverable}`)
  if (primary) sections.push(`# Primary webpage contract source\n\n${primary}`)
  const sources = input.sourceUrls?.filter(url => url !== primary)
  if (sources?.length) {
    sections.push(`# ${primary ? "Supporting evidence only" : "Source URLs"}\n\n${sources.map(url => `- ${url}`).join("\n")}`)
  }
  const contextSection = renderPromptSections(input.contextSections)
  if (contextSection) sections.push(contextSection)
  if (input.focus?.trim()) sections.push(`# Focus\n\n${input.focus.trim()}`)
  sections.push(
    "# Output Boundary\n\n" +
      "Build the research brief through small `update_*` fact tools. Use `inspect_research_result_status` to see missing fragments, then keep recording facts or leave the gaps visible. The Host snapshots the collected facts after the turn; no finalizer tool exists. " +
      "Never write `NEXT: call ...`, never recommend `publish_acceptance`, and never tell the orchestrator which tool must run next.",
  )
  return sections.join("\n\n")
}

export async function writeResearchBundle(input: {
  taskID?: string
  sessionID: string
  bundle: ResearchBundle
  kind: ResearchLikeAgentKind
}): Promise<ResearchBrief["bundle"]> {
  if (!input.taskID) {
    throw new Error("research bundle persistence requires taskID")
  }
  const projectDir = researchTaskProjectRoot(input.taskID)
  const paths =
    input.kind === "frontend-research"
      ? ProjectRuntimePaths.frontendResearchPaths(projectDir, input.taskID, input.sessionID)
      : ProjectRuntimePaths.deepResearchPaths(projectDir, input.taskID, input.sessionID)
  const publication = randomUUID()
  const write = async (target: string, content: string) => {
    const file = path.join(paths.absoluteDir, publication, path.basename(target))
    await Filesystem.writeAtomic(file, content)
    return path.relative(projectDir, file).replaceAll("\\", "/")
  }
  const [full_markdown_path, evidence_json_path, citation_map_path] = await Promise.all([
    write(paths.fullMarkdownAbsolute, input.bundle.full_markdown),
    write(paths.evidenceJsonAbsolute, input.bundle.evidence_json),
    write(paths.citationMapAbsolute, input.bundle.citation_map_json),
  ])
  return { full_markdown_path, evidence_json_path, citation_map_path }
}

function researchTaskProjectRoot(taskID: string): string {
  return taskPrimaryProjectRoot(taskID, { activeProjectID: Instance.project.id })
}

export namespace FrontendResearchAgent {
  export type RunInput = DeepResearchAgent.RunInput & { sourceUrls: string[] }
  export type RunResult = DeepResearchAgent.RunResult
  export type IncompleteRunResult = DeepResearchAgent.IncompleteRunResult

  export async function run(
    input: RunInput,
  ): Promise<RunResult | IncompleteRunResult | AgentCoordinationHandoffResult> {
    return runResearchSession(input, frontendResearchSessionConfig())
  }
}

function frontendResearchSessionConfig(): ResearchSessionConfig {
  return {
    kind: "frontend-research",
    delegation:
      "Publish webpage investigation work packets for projected consumers whose active-package contracts require source-backed interface evidence. " +
      "Use only the tools projected by the active expert-squad package; source acquisition is an explicit visible tool action, never an adapter precondition. " +
      "Include a source-backed interface-contract handoff for page interface verification and API adaptation documentation when the evidence shows page data or interface obligations. " +
      "Do not create the frontend implementation template, do not build source, do not produce final REQ-N, acceptance specs, goal graph, implementation plan, or next-tool routing instructions.",
  }
}
