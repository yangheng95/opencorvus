export namespace ExpertSquadCleanup {
  export const packageInstallationFailureMessage = "Expert squad package installation failed and cleanup also failed"
  export const archiveImportFailureMessage = "Expert squad ZIP import failed and temporary source cleanup also failed"

  export async function rethrowWithFailures(
    primaryError: unknown,
    message: string,
    cleanupActions: ReadonlyArray<() => Promise<void>>,
  ): Promise<never> {
    const cleanupFailures: unknown[] = []
    for (const cleanup of cleanupActions) {
      try {
        await cleanup()
      } catch (error) {
        cleanupFailures.push(error)
      }
    }
    if (cleanupFailures.length > 0) {
      throw new AggregateError([primaryError, ...cleanupFailures], message, { cause: primaryError })
    }
    throw primaryError
  }

  export async function run<T>(
    operation: () => Promise<T>,
    cleanup: () => Promise<void>,
    failureMessage: string,
    onCommittedCleanupFailure?: (receipt: T, error: unknown) => void,
  ): Promise<T> {
    let result: T
    try {
      result = await operation()
    } catch (error) {
      return rethrowWithFailures(error, failureMessage, [cleanup])
    }
    try {
      await cleanup()
    } catch (error) {
      if (!onCommittedCleanupFailure) throw error
      onCommittedCleanupFailure(result, error)
    }
    return result
  }
}
