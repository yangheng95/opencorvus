import { type ExpertSquadCatalog } from "../catalog"
import { ProjectionHashDomain, canonicalProjectionHash, canonicalStringSet } from "../projection-hash"
import { capabilityRef, CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import {
  type ResolvedComposeInput,
  type ProfileIDInput,
  type ResolvedPackageCapabilitySet,
  type ResolvedWorkerCapability,
} from "./contract"
import { requireProfile } from "./package"
import { harnessRefs } from "./harness"

export async function composeResolvedAgentPrompt(input: ResolvedComposeInput): Promise<string> {
  const projectedIdentity =
    "scheduler" in input.capability
      ? undefined
      : [
          "<projected_agent_identity>",
          input.capability.capabilityOwner === "platform"
            ? `active_expert_squad_scope: ${JSON.stringify(input.capability.expertSquadID)}`
            : `expert_squad_id: ${JSON.stringify(input.capability.expertSquadID)}`,
          `capability_owner: ${JSON.stringify(input.capability.capabilityOwner)}`,
          `agent_id: ${JSON.stringify(input.capability.identity.agentID)}`,
          `runtime_template_seed: ${JSON.stringify(input.capability.identity.baseRole)}`,
          `dispatch_adapter: ${JSON.stringify(input.capability.identity.dispatchAdapterID)}`,
          "The agent_id above is your exact runtime and message identity. The runtime_template_seed selects the default core, tool, and runtime template plus typed adapter ABI only. A platform capability uses the active expert squad only as a projection epoch and task scope; it is not owned or configured by that package. The resolved projection determines the final capability, tool, and skill surfaces; the seed is not an agent identity or dispatch target.",
          "</projected_agent_identity>",
        ].join("\n")
  const readme = "scheduler" in input.capability ? input.capability.readmeContent : undefined
  const virtualWorkflows =
    "scheduler" in input.capability && Object.keys(input.capability.virtualWorkflows).length > 0
      ? [
          "<expert_squad_virtual_workflows>",
          "These optional package workflow references describe possible collaboration, not obligations or a fixed execution plan. Identity and capability grants remain authoritative. Choose, combine, change, or ignore the references according to the original Task and real evidence. DAG dependencies, local evidence-driven loops, conditional alternatives and parallel joins may be useful; the Host never executes their conditions, requires all nodes, or locks later dispatches to a graph. Repeated capability use creates independent dispatches, while exact lineage continuations preserve ongoing responsibility.",
          "Exact Delivery Slice revision identifiers may be passed through the selected adapter as contract and evidence subjects, but they never multiply node instances, own Sessions, or create another lifecycle.",
          "For every scheduler decision epoch, identify all dependency-ready Task nodes before the first dispatch. Dispatch independent frontier nodes in the same assistant response up to the remaining Task capacity. Terminal evidence belongs to the exact declared node occurrence and its cited Delivery Slice revision subjects.",
          JSON.stringify(input.capability.virtualWorkflows, null, 2),
          "</expert_squad_virtual_workflows>",
        ].join("\n")
      : undefined
  const artifactCatalogProtocol =
    input.capability.builtInToolIDs.includes("artifact_search") &&
    input.capability.builtInToolIDs.includes("artifact_read") &&
    input.capability.builtInToolIDs.includes("artifact_select")
      ? [
          "<task_artifact_catalog>",
          "Published inter-Agent Artifact evidence is discovered through the current Task's artifact catalog by each consumer itself; dispatches never transport Artifact locators or bodies. Choose the evidence source required by the assignment: explicitly authorized fresh repository paths and web sources can be inspected directly with the available read-only tools, without first enumerating unrelated Artifacts. A user-pinned immutable Artifact or a package-required published Artifact must instead be read through its exact Artifact authority, never replaced with a live path. For Artifact discovery, start with the exact known kind, type, label, producer, or source constraints and follow every cursor for that query while checking catalog_complete and provider_errors. Broaden to complete catalog enumeration only when an identified evidence need remains unresolved. Select current, historical, or all revisions explicitly with version_scope; select exact stable names with labels; use query mode substring for deterministic partial-name discovery or fuzzy for ranked typo-tolerant discovery; and choose relevance, newest, oldest, or name ordering explicitly. A fuzzy result is only a candidate list. Pass the returned artifact_locator_ref to artifact_read and continue with its next_offset until complete; use the complete artifact_read_ref directly in source_read_refs for generic publication, or artifact_select when the consuming typed Tool requires a standalone selection receipt. Batch independent Artifact searches in artifact_search.queries and exact reads in artifact_read.reads, up to eight items per call. Combine exact filter values and merge next_queries patches by request_index, resubmit pending_queries indexes unchanged, and pass next_reads unchanged. Use bounded inline byte windows for ordinary text. For a large task_artifact_resource, use an artifact_read.reads item with delivery=materialized_file once and inspect the returned immutable local cache path with mature command-line or library tooling instead of streaming the whole resource repeatedly through model context. Completely read but unselected Artifacts remain observed audit facts and do not become semantic sources; zero selections are valid. An immediate artifact_publish call declares its publication-specific source_read_refs explicitly from prior complete artifact_read results in the same physical Turn, so multiple publications cannot contaminate one another. Generic artifact_publish selects its own semantic sources directly through source_read_refs from complete artifact_read results; a standalone artifact_select call is only needed for a consumer that requires a selection receipt. The Host resolves these short references to the persisted complete canonical locators; never reconstruct snapshot IDs, paths, byte counts, or digests. Core-owned typed projections such as Intent, RequirementSet, ContractGraph, and Goal projection are selected by kind, artifact type, label, Goal, and time; projected-Agent producer filters do not match those Core publication facts. Missing selected references, foreign-Task locators, corrupt manifests or bytes, wrong paths, digest mismatches, and invalid text are explicit evidence errors and must remain visible. Artifact tools expose facts only: they do not dispatch, retry, accept, or complete Goals.",
          "</task_artifact_catalog>",
          "<user_delivery_resources>When your assignment owns a user deliverable, create and verify the actual reusable file in the requested format, then publish that file through the existing Artifact resource contract. Use PDF/DOCX for requested documents, CSV/XLSX for datasets, and the appropriate source/media format for other work. Publish the exact resources in your typed or generic Artifact envelope; an internal JSON summary, review verdict or manifest with an empty resources list is evidence and does not replace a requested file. Keep those structured evidence contracts intact. Do not fabricate a downloadable document from a status summary, and do not create unnecessary documents for an assignment whose outcome is a code change or external action.</user_delivery_resources>",
        ].join("\n")
      : undefined
  const installedPackageBoundary = [
    "<installed_expert_squad_package_boundary>",
    "Project-installed Expert Squad directories under .opencorvus/expert-squads are immutable runtime dependencies, not Task deliverable directories. Read their prompts, Skills, references, examples, assets, and tools as package inputs. Write generated domain deliverables to ordinary project output paths outside the installed package tree. A request to populate or complete a package-provided template authorizes a copied deliverable, not an in-place package edit. Only a Task that explicitly authorizes Expert Squad package authoring or evolution may modify a package, and it must use the exact authoring workspace and publication contract supplied by that Task.",
    "</installed_expert_squad_package_boundary>",
  ].join("\n")
  const schedulerSnapshotProtocol =
    "scheduler" in input.capability && input.capability.builtInToolIDs.includes("artifact_snapshot")
      ? [
          "<task_input_snapshot_authority>",
          "You own the read-only Task input evidence boundary. Before dispatching workflow workers that require current-project files, call artifact_snapshot with the complete exact input file set, then batch the returned resource artifact_locator_ref values in artifact_read.reads to read the exact resources completely and pass its artifact_read_ref to artifact_select. Never reconstruct snapshot IDs, paths, byte counts, or digests. artifact_snapshot does not edit project files or publish a domain conclusion. Workers remain the only owners of generic artifact_publish and typed domain outputs.",
          "</task_input_snapshot_authority>",
        ].join("\n")
      : undefined
  return [
    projectedIdentity,
    input.base,
    installedPackageBoundary,
    artifactCatalogProtocol,
    schedulerSnapshotProtocol,
    readme,
    virtualWorkflows,
    input.capability.promptOverlay,
    input.userAppend,
  ]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join("\n\n")
}

export async function assertKnownProfileID(input: ProfileIDInput): Promise<void> {
  await requireProfile(input, input.profileID)
}

export async function assertProfileSupportsProductPillar(
  input: ProfileIDInput & { productPillar: "code" | "work" },
): Promise<void> {
  const { pkg } = await requireProfile(input, input.profileID)
  if (!pkg.manifest.product_pillars.includes(input.productPillar)) {
    throw new Error(
      `Expert squad ${JSON.stringify(input.profileID)} does not support product pillar ${JSON.stringify(input.productPillar)}.`,
    )
  }
}

export async function activeAgentProjection(input: {
  capabilitySet: ResolvedPackageCapabilitySet
  promptProfileActive: string
}): Promise<ExpertSquadCatalog["active_agent_projection"]> {
  const activeCapabilityRefs = (capability: ResolvedWorkerCapability) =>
    canonicalStringSet(
      [
        ...harnessRefs("tool", "platform", "tool-registry", capability.builtInToolIDs),
        ...harnessRefs(
          "tool",
          "platform",
          "default-tool-registry",
          capability.defaultTools.map((entry) => entry.ref),
        ),
        ...harnessRefs(
          "tool",
          "package",
          capability.expertSquadID,
          capability.packageTools.map((entry) => entry.ref),
        ),
        ...capability.productionSkills.map((grant) =>
          capabilityRef({
            kind: "skill",
            source: grant.source === "package" ? "package" : "platform",
            owner_ref: grant.source === "package" ? capability.expertSquadID : "skill-manager",
            local_ref: grant.ref,
          }),
        ),
        ...harnessRefs("mcp_server", "project", "default-mcp-registry", capability.grants.defaultMcpServerRefs),
        ...harnessRefs("mcp_server", "package", capability.expertSquadID, capability.grants.packageMcpServerRefs),
        ...harnessRefs(
          "mcp_tool",
          "project",
          "default-mcp-registry",
          capability.defaultMcpTools.map((entry) => entry.ref),
        ),
        ...harnessRefs(
          "mcp_tool",
          "package",
          capability.expertSquadID,
          capability.packageMcpTools.map((entry) => entry.ref),
        ),
        ...harnessRefs(
          "mcp_prompt",
          "project",
          "default-mcp-registry",
          capability.defaultMcpPrompts.map((entry) => entry.ref),
        ),
        ...harnessRefs(
          "mcp_prompt",
          "package",
          capability.expertSquadID,
          capability.packageMcpPrompts.map((entry) => entry.ref),
        ),
        ...harnessRefs(
          "mcp_resource",
          "project",
          "default-mcp-registry",
          capability.defaultMcpResources.map((entry) => entry.ref),
        ),
        ...harnessRefs(
          "mcp_resource",
          "package",
          capability.expertSquadID,
          capability.packageMcpResources.map((entry) => entry.ref),
        ),
      ].map(CapabilityRefCodec.encode),
      `${capability.identity.agentID}.capabilityRefs`,
    )
  const agents = input.capabilitySet.workers.map((capability) => {
    return {
      agent_id: capability.identity.agentID,
      base_role: capability.identity.baseRole,
      session_kind: capability.identity.sessionKind,
      dispatch_adapter_id: capability.identity.dispatchAdapterID,
      label: capability.projection.label,
      ...(capability.projection.description ? { description: capability.projection.description } : {}),
      projection_hash: capability.identity.projectionHash,
      capability_refs: activeCapabilityRefs(capability),
    }
  })
  return {
    source_expert_squad_id: input.capabilitySet.context.active.pkg.id,
    prompt_profile_active: input.promptProfileActive,
    scheduler_projection_hash: input.capabilitySet.scheduler.projectionHash,
    projection_hash: canonicalProjectionHash(ProjectionHashDomain.activeAgents, {
      expert_squad_id: input.capabilitySet.context.active.pkg.id,
      scheduler_projection_hash: input.capabilitySet.scheduler.projectionHash,
      agents: agents.map((agent) => ({ agent_id: agent.agent_id, projection_hash: agent.projection_hash })),
    }),
    virtual_workflows: input.capabilitySet.scheduler.virtualWorkflows,
    agents,
  }
}
