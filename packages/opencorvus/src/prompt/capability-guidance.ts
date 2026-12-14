import { CHAT_INTERACTIVE_ARTIFACT_GUIDANCE } from "./fragments/interactive-artifact-guidance"
import { TASK_REQUEST_SCOPE_GUIDANCE } from "./fragments/task-request-scope"
import { WORK_ARTIFACT_INSPECT_TOOL_ID } from "@/work-artifact/profile-registry"

export type CapabilityGuidanceSectionID =
  | "file-tools"
  | "shell-tools"
  | "parallel-reads"
  | "web-evidence"
  | "todo-management"
  | "delegation"
  | "work-artifacts"
  | "interactive-artifacts"
  | "mission-handoff"
  | "task-request-scope"

export interface CapabilityBoundGuidanceInput {
  readonly agentID: string
  readonly permanentToolIDs: readonly string[]
  readonly deferredToolIDs?: readonly string[]
}

const FILE_TOOL_IDS = ["read", "glob", "search_code", "edit", "apply_patch", "write"] as const
const PARALLEL_READ_TOOL_IDS = ["read", "glob", "search_code", "code_intel", "webfetch", "websearch"] as const

interface RenderedGuidanceSection {
  readonly id: CapabilityGuidanceSectionID
  readonly text: string
}

function buildCapabilityGuidanceSections(input: CapabilityBoundGuidanceInput): RenderedGuidanceSection[] {
  const permanent = new Set(input.permanentToolIDs)
  const hasCapabilitySearch = permanent.has("capability_search")
  const deferred = new Set(hasCapabilitySearch ? (input.deferredToolIDs ?? []) : [])
  const reachable = new Set<string>([...permanent, ...deferred])

  const sections: RenderedGuidanceSection[] = []

  // 1. File tools guidance — names strictly the tools present in the active permanent surface.
  const presentFileTools = FILE_TOOL_IDS.filter((id) => permanent.has(id))
  if (presentFileTools.length > 0) {
    const lines: string[] = ["# File tools"]
    const discoveryParts: string[] = []
    if (permanent.has("glob")) discoveryParts.push("`glob` (filenames)")
    if (permanent.has("search_code")) discoveryParts.push("`search_code` (content)")
    if (permanent.has("read")) discoveryParts.push("`read` (verbatim contents, paginate via `offset`/`limit`)")
    if (discoveryParts.length > 0) {
      lines.push(`- Use ${discoveryParts.join(", ")}.`)
    }
    const editors = (["apply_patch", "edit"] as const).filter((id) => permanent.has(id))
    const hasWrite = permanent.has("write")
    const hasBash = permanent.has("bash")
    if (editors.length > 0 || hasWrite) {
      const editorPhrase =
        editors.length > 0 ? `Use ${editors.map((id) => `\`${id}\``).join(" or ")} for file modifications` : ""
      const writePhrase = hasWrite ? "`write` for full-file creation/binary materialization" : ""
      const combined = [editorPhrase, writePhrase ? (editorPhrase ? `and ${writePhrase}` : `Use ${writePhrase}`) : ""]
        .filter(Boolean)
        .join(", ")
      if (hasBash) {
        lines.push(`- Prefer dedicated file tools over shell commands for file operations. ${combined}.`)
      } else {
        lines.push(`- ${combined}.`)
      }
    }
    sections.push({ id: "file-tools", text: lines.join("\n") })
  }

  // 2. Shell & process tools guidance
  if (permanent.has("bash") || permanent.has("process")) {
    const lines: string[] = ["# Shell and process execution"]
    if (permanent.has("bash")) lines.push("- Reserve `bash` for builds, tests, and system commands.")
    if (permanent.has("process")) lines.push("- Use `process` to inspect, interact with, or stop background processes.")
    sections.push({ id: "shell-tools", text: lines.join("\n") })
  }

  // 3. Parallel read-only batching — intersects strictly with active permanent tools
  const parallelCandidates: string[] = PARALLEL_READ_TOOL_IDS.filter((id) => permanent.has(id)).map((id) => `\`${id}\``)
  if (permanent.has("delegate_agent")) {
    parallelCandidates.push("background `delegate_agent`")
  }
  if (parallelCandidates.length >= 2) {
    sections.push({
      id: "parallel-reads",
      text: [
        "# Parallel read-only calls",
        `- Issue independent read-only calls (${parallelCandidates.join(", ")}) in parallel; wait before dependent mutations.`,
      ].join("\n"),
    })
  }

  // 4. Web evidence tools
  const webTools = (["websearch", "webfetch"] as const).filter((id) => reachable.has(id))
  if (webTools.length > 0) {
    const lines: string[] = [
      "# External evidence",
      `- Use ${webTools.map((id) => `\`${id}\``).join(" and ")} for current/external evidence.${
        reachable.has("webfetch") ? " Follow cross-host `webfetch` redirects with a fresh `webfetch` call." : ""
      }`,
    ]
    sections.push({ id: "web-evidence", text: lines.join("\n") })
  }

  // 5. Turn-local todo tracking
  if (reachable.has("todo")) {
    sections.push({
      id: "todo-management",
      text: [
        "# Turn task tracking",
        "- Use `todo` only for complex multi-step turns and mark items complete promptly.",
      ].join("\n"),
    })
  }

  // 6. Session-local delegation (accurate worktree + cancel/resume/discard contract)
  if (reachable.has("delegate_agent")) {
    const lines: string[] = [
      "# Session-local delegation",
      "- Use `delegate_agent` for bounded parallel/isolated work (self-contained brief in request language; `fork_context: true` only when parent history is needed; `read_only: true` for research/review; `isolation: \"worktree\"` for concurrent edits). Manage async children via `background: true` and `wait`/`resume`/`cancel` (keeps worktree) or `action: \"discard\"` (deletes worktree). Children cannot delegate; verify and integrate results yourself.",
    ]
    if (input.agentID === "work") {
      lines.push(
        "- Delegated Work children may inspect/validate Work Artifacts but cannot publish deliverables; keep assembly and publishing in this parent Work session.",
      )
    }
    sections.push({ id: "delegation", text: lines.join("\n") })
  }

  // 7. Work Office artifacts (Work agent only, when work_artifact_* tools are reachable)
  const hasWorkArtifactTool = [...reachable].some((id) => id.startsWith("work_artifact_"))
  if (input.agentID === "work" && hasWorkArtifactTool) {
    const parts: string[] = ["# Work Office artifacts"]
    if (reachable.has(WORK_ARTIFACT_INSPECT_TOOL_ID)) {
      parts.push(
        `For read-only Office checks (DOCX, XLSX, PPTX), use \`${WORK_ARTIFACT_INSPECT_TOOL_ID}\` directly when available.`,
      )
    }
    const lifecycleDiscovery = hasCapabilitySearch
      ? "Use `capability_search` for missing lifecycle tools."
      : "Use the available Work Artifact lifecycle tools directly."
    const delegationReview = reachable.has("delegate_agent")
      ? ", ask one delegated Work child for independent review when quality materially benefits,"
      : ""
    parts.push(
      `For production, load the applicable mounted Office skill and its supporting references when available. ${lifecycleDiscovery} Use only typed Work Artifact tools for Office operations. Never invoke an underlying binary through Bash, install a runtime, or invent a path. Author, validate, inspect every fresh render, repair if necessary${delegationReview} and publish only from this parent Work conversation.`,
    )
    sections.push({ id: "work-artifacts", text: parts.join("\n\n") })
  }

  // 8. Interactive artifacts
  // Chat and Work advertise deferred artifact publication proactively; coding and
  // other specialist roles only pay this prompt cost when the tool is permanent.
  const includeInteractiveArtifacts =
    permanent.has("publish_interactive_artifact") ||
    ((input.agentID === "chat" || input.agentID === "work") && reachable.has("publish_interactive_artifact"))
  if (includeInteractiveArtifacts) {
    const blocks: string[] = []
    if (input.agentID === "work") {
      blocks.push(
        "Treat artifact production as a default planning question, not an afterthought: before drafting a substantial answer, decide which review surface would make the result easiest to inspect, compare, edit, present, or reuse. Prefer interactive artifacts by calling `publish_interactive_artifact` when the requested or discovered deliverable is a document, table, chart, diagram, presentation, spreadsheet, dashboard, timeline, network, tree, terminal transcript, map, notebook, media, file preview, diff, code view, candlestick chart, or 3D model whose structured rendering materially improves review or interaction. For multi-part knowledge work, produce the richest primary artifact that represents the finished deliverable and add complementary artifacts when they expose a materially different dimension such as evidence, comparison, sequence, structure, or presentation. Favor complete, well-labeled, source-grounded artifacts with useful controls and enough content to stand on their own. Keep short explanations and incidental lists as ordinary assistant text. Never publish decorative, empty, fragmented, duplicate, or unsupported artifacts, and never trade factual quality for artifact count.",
      )
    }
    const guidance = permanent.has("publish_interactive_artifact")
      ? CHAT_INTERACTIVE_ARTIFACT_GUIDANCE.replace(
          "reveal `publish_interactive_artifact` via `capability_search` (if not already in your active tool definitions) and publish it",
          "call `publish_interactive_artifact` directly to publish it",
        )
      : CHAT_INTERACTIVE_ARTIFACT_GUIDANCE
    blocks.push(guidance)
    sections.push({ id: "interactive-artifacts", text: blocks.join("\n\n") })
  }

  // 9. Mission handoff (Chat & Work when panel_wake_mission is reachable)
  if ((input.agentID === "chat" || input.agentID === "work") && reachable.has("panel_wake_mission")) {
    const availability = permanent.has("panel_wake_mission")
      ? "the directly available `panel_wake_mission`"
      : "`panel_wake_mission`"
    if (input.agentID === "chat") {
      sections.push({
        id: "mission-handoff",
        text: [
          "# Mission handoff",
          "",
          `When the user's request clearly needs durable workflow orchestration, long-running multi-step decomposition, autonomous benchmark/debug loops, cross-role planning, or Mission-owned task tracking, call ${availability}. Pass the full user request in \`request\`, a short semantic \`title\` when one is obvious, and a concise evidence-based \`reason\` in the user's language that both explains why Mission is better suited to this specific request and asks whether to route there. The tool asks for a decision before the handoff. Keep the request in the current conversation until the user accepts.`,
          "",
          `When the user explicitly asks to use, start, or route the current request to Mission, that visible instruction is sufficient authority to call ${availability}; do not override it by deciding that Chat could also perform the work. Still use the same visible confirmation owned by \`panel_wake_mission\`.`,
          "",
          "After `panel_wake_mission` returns, report its actual outcome, including any unanswered request. Do not also create a normal task for a confirmed Mission request.",
        ].join("\n"),
      })
    } else {
      sections.push({
        id: "mission-handoff",
        text: [
          "# Mission handoff",
          "",
          `When the request requires durable Mission-owned task and goal orchestration rather than one Work conversation, recommend Mission by calling ${availability}. Pass the full request, a short semantic title when obvious, and a concise evidence-based reason. Do not route first and explain afterward.`,
          "",
          `When the user explicitly asks to use, start, or route the current request to Mission, that visible instruction is sufficient authority to call ${availability}; do not override it by deciding that Work could also perform the request. Keep the existing visible confirmation.`,
        ].join("\n"),
      })
    }
  }

  // 10. Task creation & browser preview scope (Chat & Work when panel_create_task is reachable)
  if ((input.agentID === "chat" || input.agentID === "work") && reachable.has("panel_create_task")) {
    const blocks: string[] = []
    if (input.agentID === "chat") {
      const invokeCreateTask = permanent.has("panel_create_task")
        ? "Call `panel_create_task`"
        : "Reveal `panel_create_task` via `capability_search` (if not already in your active tool definitions) and call it"
      blocks.push(
        [
          "# Task-scoped browser preview",
          "",
          `Browser Preview publication always belongs to a real project task. ${invokeCreateTask} with the user's full preview/start request so the task owns the long-lived service and publishes the preview target. Do not replace Task-owned publication with a background shell process or present a URL parsed from shell output as a Browser Preview result.`,
        ].join("\n"),
      )
    }
    blocks.push(TASK_REQUEST_SCOPE_GUIDANCE)
    sections.push({ id: "task-request-scope", text: blocks.join("\n\n") })
  }

  return sections
}

export function activeCapabilityGuidanceSectionIDs(input: CapabilityBoundGuidanceInput): CapabilityGuidanceSectionID[] {
  return buildCapabilityGuidanceSections(input).map((section) => section.id)
}

export function renderCapabilityBoundGuidance(input: CapabilityBoundGuidanceInput): string {
  return buildCapabilityGuidanceSections(input)
    .map((section) => section.text)
    .join("\n\n")
}
