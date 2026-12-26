/**
 * The Host appends platform Artifact transport only to projected workers.
 * A scheduler opts into discovery, exact read, selection and snapshots by listing
 * `capability:capability_set:platform:tool-registry:scheduler-transport`
 * in its `capability_refs`. Only workers receive `artifact_publish`.
 * For model-facing `artifact_publish`, pass strict JSON text with unique
 * object keys in `payload_json`. The required `resource_set` is the exact
 * current-Task locator from `artifact_snapshot`, or null for no files.
 * Choose sources for this publication in `source_read_refs` using complete
 * `artifact_read_ref` receipts from this physical Turn ([] for no sources).
 * The Host expands the set and resolves the references to publish a namespaced
 * `expert_output`. Both snapshot and Engine Artifact exact retries are
 * atomically deduplicated inside the Task and exact Delivery Slice revision
 * subjects; changed bytes, payload, resource, or exact source remain distinct.
 *
 * TypeScript package tools use the separate trusted Host ABI:
 * `context.host.engineArtifacts.publish({ artifact_type, schema_version,
 * label, payload, resources })`. An ordinary
 * package-tool `return string` publishes nothing. A package Engine Artifact
 * publisher declares stable type/schema/label values, canonical JSON payload,
 * and optional resources. It returns only the compact `locator`
 * and `sha256` receipt. A package Task Artifact publisher returns its typed
 * immutable snapshot locator instead of inventing an Engine Artifact envelope.
 * The package ToolHost always publishes Engine and Task Artifacts
 * idempotently, so package code cannot weaken stable retry identity.
 * Package ToolHost consumers use `engineArtifacts.search`, `read`, and
 * `select`; `engineArtifacts.publish` reaches the same canonical publisher.
 * A domain Artifact consumed by a deterministic package-tool algorithm is a
 * package ABI: one package-owned codec and typed publisher validate it, and
 * the manifest's optional `artifact_publishers` maps each exact formal type
 * to its projected package Tool CapabilityRef. A null entry reserves a
 * Host-owned type. The canonical Host publisher checks the immutable bound
 * manifest against the real calling Tool; generic or other package Tools
 * receive an explicit authority error. Types absent from that manifest keep
 * the generic contract. Old revisions are not backfilled from newer installs.
 * Every downstream typed publisher completely reads and selects the exact
 * predecessor locator. Those consumed payloads carry canonical structured values,
 * never mutable project paths that a later consumer rereads. Independent
 * resources and source locators are validated before publication side effects.
 * The package ToolHost atomically
 * reuses an existing publication only when owner, type, schema, label, payload,
 * resource content identities, and exact source identities are all equal.
 * A deterministic package-tool consumer requires this typed ABI. Generative
 * Agent-to-Agent evidence may use model-facing `artifact_publish` when the next
 * Agent performs semantic judgment rather than a package algorithm; it still
 * receives Host-atomic Task execution identity, exact Delivery Slice revision
 * subjects, and exact provenance. This is
 * an authoring contract verified by each package's real tool-chain tests; the
 * generic SDK validator does not guess domain semantics from prompts or type names.
 * Package-defined `context.metadata(...)` values are exposed only under the
 * result's `package_metadata` namespace; top-level provenance, truncation, and
 * lifecycle-control metadata remains Host-owned.
 * Package tools read each source completely and call `engineArtifacts.select`.
 * The Host consumes that invocation's selected set once per publication and
 * supplies `source_artifact_locators` to the canonical publisher. Generic
 * `artifact_publish` selects its own sources through `source_read_refs`.
 * The Host derives Task,
 * Session, Agent, active Squad, projection, complete-read observation, and
 * publication-specific semantic-source provenance and enforces
 * `<active-squad-id>/...`. Consumers call `artifact_select` only after a
 * complete exact read; unselected reads remain observations and zero
 * selections are valid. The platform owns these tools. Ordinary dispatch outcomes and Agent messages never transport domain
 * Artifact inventories, locators, or bodies. Mission selects exact predecessor
 * locators from the source Task catalog; the receiving Task discovers
 * target-owned imported Engine Artifacts whose immutable `import_lineage`
 * preserves the source Artifact's original consumption provenance.
 */
export * from "./expert-squad-manifest-v2.js"
export {
  EXPERT_SQUAD_MANIFEST_PATH,
  EXPERT_SQUAD_ASSETS_DIRECTORY,
  EXPERT_SQUAD_PLATFORM_ARTIFACT_DISCOVERY_TOOL_IDS,
  EXPERT_SQUAD_PLATFORM_ARTIFACT_PUBLISH_TOOL_IDS,
  EXPERT_SQUAD_PLATFORM_ARTIFACT_TOOL_IDS,
  type ExpertSquadPackageFile,
  type ExpertSquadPackageDefinition,
  ExpertSquadTextPackageDefinitionSchema,
  type ExpertSquadTextPackageDefinition,
  type WriteExpertSquadPackageInput,
  type WriteExpertSquadPackageResult,
  type ExpertSquadCollaborationStage,
  type ExpertSquadCollaborationDefinition,
  type ValidateExpertSquadCollaborationInput,
  type ExpertSquadSourceImportedClosure,
  type ExpertSquadSourceAgentOwner,
  type ExpertSquadSourceNativeReplacement,
  type ExpertSquadSourceRoleCapability,
  type ExpertSquadSourcePipelineOwner,
  type ExpertSquadSourcePipelineAsset,
  type ExpertSquadSourcePipelineGroup,
  type ExpertSquadSourceCapabilityContract,
  type ValidateExpertSquadSourceCapabilitiesInput,
} from "./expert-squad/definitions.js"
export { type ExpertSquadValidationDiagnostic, ExpertSquadValidationError } from "./expert-squad/diagnostics.js"
export {
  validateExpertSquadManifestDispatchTopology,
  type ExpertSquadWorkflowTopologyWave,
  type ExpertSquadWorkflowTopologyAnalysis,
  analyzeExpertSquadWorkflowTopology,
} from "./expert-squad/topology.js"
export {
  validateExpertSquadSourceCapabilities,
  validateExpertSquadCollaboration,
} from "./expert-squad/source-validation.js"
export {
  expertSquadAssetPath,
  validateExpertSquadPackageDefinition,
  renderExpertSquadPackageFiles,
} from "./expert-squad/files.js"
export { writeExpertSquadPackage } from "./expert-squad/publication.js"
