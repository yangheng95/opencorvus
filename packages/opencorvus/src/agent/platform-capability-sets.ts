import {
  ORCHESTRATOR_SCHEDULER_ROLE_BASE_TOOL_IDS,
  runtimeTemplateAssignments,
  uniqueToolIDs,
  visibleToolIDsFromAssignment,
} from "./tool-pool-data"
import { RuntimeTemplateID, type RuntimeTemplateID as RuntimeTemplateIDValue } from "./runtime-template-id"
import type { CapabilitySetDescriptor } from "@/capability/descriptor"
import {
  BROWSER_USE_TOOL_IDS,
  COMPUTER_USE_TOOL_IDS,
  VISION_TOOLKIT_TOOL_IDS,
  TASK_ARTIFACT_SCHEDULER_TOOL_IDS,
  TASK_ARTIFACT_TOOL_IDS,
  TASK_PARTICIPANT_EVIDENCE_TOOL_IDS,
} from "@/tool/tool-id-catalog"
import { capabilityRef, CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { canonicalDigestSource, compareCanonicalStrings } from "@/util/canonical-digest"

const OWNER_REF = "tool-registry"
const ORCHESTRATOR_BASE = "orchestrator-base"
const SCHEDULER_TRANSPORT = "scheduler-transport"
const WORKER_TRANSPORT = "worker-transport"
const BROWSER_USE_SET = "browser"
const COMPUTER_USE_SET = "computer"
const VISION_TOOLKIT_SET = "vision"

function toolRef(toolID: string): CapabilityRef {
  return capabilityRef({ kind: "tool", source: "platform", owner_ref: OWNER_REF, local_ref: toolID })
}

function setRef(localRef: string): CapabilityRef {
  return capabilityRef({ kind: "capability_set", source: "platform", owner_ref: OWNER_REF, local_ref: localRef })
}

function definition(
  localRef: string,
  name: string,
  description: string,
  toolIDs: Iterable<string>,
): CapabilitySetDescriptor {
  const memberRefs = [...new Set(toolIDs)].sort(compareCanonicalStrings).map(toolRef)
  Object.freeze(memberRefs)
  return Object.freeze({
    ref: setRef(localRef),
    name,
    description,
    member_refs: memberRefs,
  })
}

function runtimeBaseID(templateID: RuntimeTemplateIDValue): string {
  return `${RuntimeTemplateID.get(templateID)}-base`
}

const schedulerTransportIDs = new Set<string>([...TASK_ARTIFACT_SCHEDULER_TOOL_IDS, "publish_interactive_artifact"])
const workerTransportIDs = new Set<string>([
  ...TASK_ARTIFACT_TOOL_IDS,
  ...TASK_PARTICIPANT_EVIDENCE_TOOL_IDS,
  "publish_interactive_artifact",
])

const definitions = Object.freeze([
  definition(
    ORCHESTRATOR_BASE,
    "Orchestrator base",
    "Platform scheduler capabilities explicitly granted by an Expert Squad.",
    uniqueToolIDs(ORCHESTRATOR_SCHEDULER_ROLE_BASE_TOOL_IDS).filter((toolID) => !schedulerTransportIDs.has(toolID)),
  ),
  ...RuntimeTemplateID.ids.map((templateID) =>
    definition(
      runtimeBaseID(templateID),
      `${templateID} base`,
      `Platform ${templateID} runtime-template capabilities explicitly granted by an Expert Squad.`,
      [...visibleToolIDsFromAssignment(runtimeTemplateAssignments[RuntimeTemplateID.get(templateID)])].filter(
        (toolID) => !workerTransportIDs.has(toolID),
      ),
    ),
  ),
  definition(
    SCHEDULER_TRANSPORT,
    "Scheduler transport",
    "Platform-owned Task artifact transport explicitly granted to a projected scheduler.",
    schedulerTransportIDs,
  ),
  definition(
    WORKER_TRANSPORT,
    "Worker transport",
    "Platform-owned Task artifact and participant evidence transport appended to every projected worker.",
    workerTransportIDs,
  ),
  definition(
    BROWSER_USE_SET,
    "Browser Use",
    "Native OpenCorvus browser automation tools (session, ARIA snapshot observe, batched ref actions, page eval).",
    BROWSER_USE_TOOL_IDS,
  ),
  definition(
    COMPUTER_USE_SET,
    "Computer Use",
    "Native OpenCorvus host desktop automation tools (window-first UIA/AX discovery, observation, zoom, and background-first batched actions).",
    COMPUTER_USE_TOOL_IDS,
  ),
  definition(
    VISION_TOOLKIT_SET,
    "Vision Toolkit",
    "Native OpenCorvus raster image diagnostics (dimensions, content bounds, dominant palette & WCAG contrast, 0..1000 + pixel grid grounding, SSIM + pixelmatch diff heatmap).",
    VISION_TOOLKIT_TOOL_IDS,
  ),
])

const byRef = new Map(definitions.map((set) => [CapabilityRefCodec.encode(set.ref), set]))

export namespace PlatformCapabilitySetRegistry {
  export function baseRef(input: { kind: "scheduler" } | { kind: "worker"; baseRole: RuntimeTemplateIDValue }) {
    return setRef(input.kind === "scheduler" ? ORCHESTRATOR_BASE : runtimeBaseID(input.baseRole))
  }

  export function transportRef(kind: "scheduler" | "worker") {
    return setRef(kind === "scheduler" ? SCHEDULER_TRANSPORT : WORKER_TRANSPORT)
  }

  export function browserRef() {
    return setRef(BROWSER_USE_SET)
  }

  export function computerRef() {
    return setRef(COMPUTER_USE_SET)
  }

  export function visionRef() {
    return setRef(VISION_TOOLKIT_SET)
  }

  export function all(): readonly CapabilitySetDescriptor[] {
    return definitions
  }

  export function get(ref: CapabilityRef): CapabilitySetDescriptor {
    const exact = byRef.get(CapabilityRefCodec.encode(ref))
    if (!exact) throw new Error(`Unknown platform capability set ${CapabilityRefCodec.encode(ref)}`)
    return exact
  }

  export function sourceRevision(toolIDs: readonly string[]): string {
    return canonicalDigestSource("platform-tool-capability-inventory-v2", {
      tool_ids: [...toolIDs].sort(compareCanonicalStrings),
      sets: definitions,
    }).sha256
  }
}
