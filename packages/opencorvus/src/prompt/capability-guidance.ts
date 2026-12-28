import { CHAT_INTERACTIVE_ARTIFACT_GUIDANCE, WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE } from "./fragments/interactive-artifact-guidance"
import { renderTaskRequestScopeGuidance } from "./fragments/task-request-scope"
import {
  WORK_ARTIFACT_DELIVER_TOOL_ID,
  WORK_ARTIFACT_INSPECT_TOOL_ID,
  WORK_ARTIFACT_TOOL_IDS,
  WORK_ARTIFACT_VALIDATE_TOOL_ID,
} from "@/work-artifact/profile-registry"

type CapabilityGuidanceSectionID =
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
  readonly hasConversationContinuousGoal?: boolean
}

const FILE_READS = {
  read: "verbatim contents, paginate via `offset`/`limit`",
  glob: "filenames",
  search_code: "content",
  list: "directory tree",
}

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
  const fileReads = Object.entries(FILE_READS).filter(([id]) => permanent.has(id))
  const editors = ["apply_patch", "edit"].filter((id) => permanent.has(id))
  const hasWrite = permanent.has("write")
  if (fileReads.length || editors.length || hasWrite) {
    const lines: string[] = ["# File tools"]
    if (fileReads.length) {
      const reads = fileReads.map(([id, description]) => `\`${id}\` (${description})`)
      lines.push(`- Use ${reads.join(", ")}.`)
    }
    if (editors.length > 0 || hasWrite) {
      const editorPhrase =
        editors.length > 0 ? `Use ${editors.map((id) => `\`${id}\``).join(" or ")} for file modifications` : ""
      const writePhrase = hasWrite ? "`write` for full-file creation/binary materialization" : ""
      const combined = [editorPhrase, writePhrase ? (editorPhrase ? `and ${writePhrase}` : `Use ${writePhrase}`) : ""]
        .filter(Boolean)
        .join(", ")
      if (permanent.has("bash")) {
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
  const parallelCandidates = [
    ...fileReads.map(([id]) => id),
    ...["code_intel", "webfetch", "websearch"].filter((id) => permanent.has(id)),
  ].map((id) => `\`${id}\``)
  if (parallelCandidates.length >= 2) {
    sections.push({
      id: "parallel-reads",
      text: [
        "# Parallel read-only calls",
        `- Issue independent read-only calls (${parallelCandidates.join(", ")}) in parallel. Wait for results before dependent changes.`,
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
      "- Delegate a self-contained brief with `delegate_agent`. Use `read_only: true` for research, `isolation: \"worktree\"` for independent edits. Shared workspaces allow edits by default. `background: true` only changes when the call returns.",
      "- Fork context only when needed. Wait or resume by session ID. Use `action: \"apply\"` to merge isolated worktree edits cleanly back into the workspace; cancel preserves work, `action: \"discard\"` deletes the worktree. Verify results yourself.",
    ]
    sections.push({ id: "delegation", text: lines.join("\n") })
  }

  // 7. Office operations can be projected independently, including read-only review.
  const office = WORK_ARTIFACT_TOOL_IDS.filter((id) => reachable.has(id))
  if (office.length) {
    const parts = ["# Work Office artifacts"]
    const deferredOffice = office.filter((id) => !permanent.has(id))
    if (deferredOffice.length) {
      parts.push(`Reveal ${deferredOffice.map((id) => `\`${id}\``).join(", ")} via \`capability_search\` before use.`)
    }
    if (reachable.has(WORK_ARTIFACT_INSPECT_TOOL_ID)) {
      parts.push(
        `Use \`${WORK_ARTIFACT_INSPECT_TOOL_ID}\` for read-only Office checks (DOCX, XLSX, PPTX). Report findings with evidence from the inspected file.`,
      )
    }
    const author = reachable.has("work_artifact_author")
    const validate = reachable.has(WORK_ARTIFACT_VALIDATE_TOOL_ID)
    const deliver = reachable.has(WORK_ARTIFACT_DELIVER_TOOL_ID)
    if (author || validate || deliver) {
      const steps = [
        "Use only the available typed Work Artifact tools for Office operations. Never invoke an underlying binary, install a runtime, or invent a path.",
      ]
      if (author) {
        if (reachable.has("skill")) {
          steps.push("Load the applicable mounted Office skill and its supporting references when available.")
        }
        steps.push("Author Office files with `work_artifact_author`. To repair a file, correct the plan and author a new revision.")
      }
      if (validate) {
        steps.push(`Validate each revision with \`${WORK_ARTIFACT_VALIDATE_TOOL_ID}\` and inspect every fresh render.`)
      }
      if (deliver) {
        if (reachable.has("delegate_agent")) {
          steps.push("Ask a delegated Work child for independent review when quality materially benefits.")
        }
        steps.push(
          `Publish only reviewed, validated work from this parent Work conversation with \`${WORK_ARTIFACT_DELIVER_TOOL_ID}\`.`,
          WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE,
        )
      }
      parts.push(steps.join(" "))
    }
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
    if (input.hasConversationContinuousGoal) {
      // The goal block owns execution intent, including pauses and budget limits.
      sections.push({
        id: "mission-handoff",
        text: `# Mission handoff\n\nCall ${availability} only when the user explicitly requests Mission. Keep the visible confirmation.`,
      })
    } else if (input.agentID === "chat") {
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
    blocks.push(renderTaskRequestScopeGuidance(reachable))
    if (!Object.keys(FILE_READS).some((id) => reachable.has(id))) {
      blocks.push("Base the assignment on the operator’s request and available evidence. Leave repository investigation to the Task and mark unverified details as open questions.")
    }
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
