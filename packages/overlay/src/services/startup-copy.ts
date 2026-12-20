/** Critical startup presentation compiled from the regular locale catalogs. */
export interface StartupCopy {
  preparingTitle: string
  preparingDescription: string
  preparingMessage: string
  failedTitle: string
  failedDescription: string
  retry: string
  viewLog: string
}

export interface StartupLifecycle {
  readonly ready: Promise<number>
  localize(locale: string): void
  mounted(generation: number): void
}

export const INITIAL_STARTUP_LOCALE = "en-US"

export function startupCopyFromCatalog(catalog: Record<string, unknown>): StartupCopy {
  const keys: Record<keyof StartupCopy, string> = {
    preparingTitle: "startup.preparing_title",
    preparingDescription: "startup.preparing_description",
    preparingMessage: "startup.preparing_message",
    failedTitle: "startup.failed_title",
    failedDescription: "startup.failed_description",
    retry: "common.retry",
    viewLog: "startup.view_log",
  }
  return Object.fromEntries(Object.entries(keys).map(([field, key]) => {
    const value = catalog[key]
    if (typeof value !== "string" || !value.trim()) throw new Error(`Startup catalog string is missing: ${key}`)
    return [field, value]
  })) as unknown as StartupCopy
}
