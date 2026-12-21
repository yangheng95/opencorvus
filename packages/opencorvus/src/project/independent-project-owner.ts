// Public execution entry for isolated callers. Internal workers already run
// under application composition and share the same lease implementation.
import "@/application/composition"

export {
  runWithIndependentProjectIdentity,
  projectControlReentry,
  runWithProjectDeletionIdentity,
} from "./independent-project-identity"
export {
  provideInitializedProjectExecution,
  runWithInitializedIndependentProject,
} from "./independent-project-execution"
