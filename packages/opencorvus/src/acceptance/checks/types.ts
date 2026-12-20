/**
 * Project command-discovery inputs.
 *
 * Acceptance judgment and report aggregates do not belong here. Discovery
 * only projects executable commands from the task and project files; Host
 * observations are persisted by the tools that actually execute them.
 */
export type ProjectCheckCommand = {
  command: string
  cwd?: string
}
