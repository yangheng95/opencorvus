// The profile qualification script imports its public validation primitives here.
export {
  assertZeroWorkArtifactRuntimeIssueCount,
  assertWorkArtifactRuntimeIssues,
  assertWorkArtifactRenderPng,
  parseWorkArtifactRuntimeJson,
  prepareWorkArtifactRuntimeEnvironment,
} from "./office-runtime-base"

export {
  PresentationElement,
  AuthorWorkArtifactInput,
  WorkArtifactValidationReceiptPayload,
  DeliverWorkArtifactInput,
} from "./presentation.schema"
export { authorWorkArtifactPresentation } from "./presentation.author"
export { inspectPptxPackage, inspectWorkArtifactPresentation } from "./presentation.inspect"
export { validateWorkArtifactPresentation } from "./presentation.validate"
export { prepareWorkArtifactPresentationDeliverable } from "./presentation.delivery"
