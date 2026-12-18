/** The original failure still owns the result when cleanup succeeds. */
export async function rollbackCreatedWorktree(
  directory: string,
  cause: unknown,
  remove: () => Promise<unknown>,
): Promise<never> {
  try {
    await remove()
  } catch (cleanup) {
    throw new AggregateError([cause, cleanup], `Worktree setup and cleanup both failed for ${directory}`, { cause })
  }
  throw cause
}
