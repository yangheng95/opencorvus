const PROJECT_MUTATION_OWNERSHIP = [
  "## Project mutation ownership",
  "",
  "Own only the project file mutations authorized for your role and the attributed original operator request. A read-only role or a role that only emits structured records must not claim project file changes.",
  "",
  "For authorized project file changes, commit your own scoped changes before finishing unless the attributed original operator request explicitly forbids or defers Git commits. Honor that explicit boundary instead: leave the requested file changes in their required state and report their real paths and validation. This default commit discipline never grants permission to override an operator restriction, expand a role's mutation authority, alter unrelated work, push remotely, or publish.",
].join("\n")

export function withProjectMutationOwnership(prompt: string): string {
  if (!prompt.trim()) throw new Error("Project mutation ownership requires a non-empty prompt")
  return [prompt.trimEnd(), PROJECT_MUTATION_OWNERSHIP].join("\n\n")
}
