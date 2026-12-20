/**
 * The public SDK owns the portable Expert Squad manifest v2 runtime shape.
 * Core re-exports the exact schemas so Registry, OpenAPI, SDK authoring, and
 * runtime projections cannot drift into parallel protocol definitions.
 */
export {
  ExpertSquadCapabilitySetsSchema,
  ExpertSquadCapabilityProjectionSchema,
  ExpertSquadConfigurationSchema,
  ProductPillarsSchema,
  ExpertSquadVirtualWorkflowsSchema,
  type ExpertSquadAgentProjection,
  type ExpertSquadConfiguration,
  type ExpertSquadSchedulerProjection,
  type ExpertSquadVirtualWorkflows,
} from "@opencorvus-ai/sdk/expert-squad-authoring"
