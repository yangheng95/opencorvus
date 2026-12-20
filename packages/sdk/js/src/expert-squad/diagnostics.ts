export const CANONICAL_EXPERT_SQUAD_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

export interface ExpertSquadValidationDiagnostic {
  readonly path: string
  readonly message: string
}

export class ExpertSquadValidationError extends AggregateError {
  readonly diagnostics: readonly ExpertSquadValidationDiagnostic[]

  constructor(diagnostics: readonly ExpertSquadValidationDiagnostic[]) {
    const ordered = [...diagnostics].sort(
      (left, right) => left.path.localeCompare(right.path) || left.message.localeCompare(right.message),
    )
    const summary = ordered.map(({ path, message }) => `${path}: ${message}`).join("; ")
    super(
      ordered.map(({ path, message }) => new Error(`${path}: ${message}`)),
      `Expert squad validation failed with ${ordered.length} diagnostic${ordered.length === 1 ? "" : "s"}: ${summary}`,
    )
    this.name = "ExpertSquadValidationError"
    this.diagnostics = ordered
  }
}

export function throwValidationDiagnostics(diagnostics: readonly ExpertSquadValidationDiagnostic[]): void {
  if (diagnostics.length > 0) throw new ExpertSquadValidationError(diagnostics)
}
