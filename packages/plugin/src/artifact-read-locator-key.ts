import { serializeLocator } from "./serialize-locator.js"
import type { EvidenceLocator, EvidenceLocatorInput } from "./artifact-catalog.js"

export type { ArtifactReadLocator } from "./artifact-catalog.js"

/** Exact declared locator identity shared by Host and browser consumers. */
export const artifactReadLocatorKey: (locator: EvidenceLocator | EvidenceLocatorInput) => string = serializeLocator
