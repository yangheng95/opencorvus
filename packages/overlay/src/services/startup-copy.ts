/** Critical startup presentation compiled from the regular locale catalogs. */
const startupKeys = {
  preparingTitle: "startup.preparing_title",
  preparingDescription: "startup.preparing_description",
  preparingMessage: "startup.preparing_message",
  failedTitle: "startup.failed_title",
  failedDescription: "startup.failed_description",
  moduleFailed: "startup.module_failed",
  retry: "common.retry",
  viewLog: "startup.view_log",
  resetUiPreferences: "startup.reset_ui_preferences",
  resetUiPreferencesTitle: "startup.reset_ui_preferences_title",
  resetUiPreferencesDescription: "startup.reset_ui_preferences_description",
  resetUiPreferencesFailed: "startup.reset_ui_preferences_failed",
  failureLockedTitle: "startup.failure_locked_title",
  failureLockedDescription: "startup.failure_locked_description",
  failureVersionAheadTitle: "startup.failure_version_ahead_title",
  failureVersionAheadDescription: "startup.failure_version_ahead_description",
  failureMigrationTitle: "startup.failure_migration_title",
  failureMigrationDescription: "startup.failure_migration_description",
  failureCorruptTitle: "startup.failure_corrupt_title",
  failureCorruptDescription: "startup.failure_corrupt_description",
  failureTimeoutTitle: "startup.failure_timeout_title",
  failureTimeoutDescription: "startup.failure_timeout_description",
  backupLocationLabel: "startup.backup_location_label",
  technicalDetails: "startup.technical_details",
  openBackups: "startup.open_backups",
  archivePendingTitle: "startup.archive_pending_title",
  archivePendingDescription: "startup.archive_pending_description",
  journalPath: "startup.journal_path",
  resumeArchive: "startup.resume_archive",
  openJournal: "startup.open_journal",
  archiveAndReset: "startup.archive_and_reset",
  archiveConfirmTitle: "startup.archive_confirm_title",
  archiveConfirmDescription: "startup.archive_confirm_description",
  archiveConfirmAction: "startup.archive_confirm_action",
  archiveCancel: "startup.archive_cancel",
  archiving: "startup.archiving",
  archiveFailed: "startup.archive_failed",
  openFailed: "startup.open_failed",
  extracting: "startup.extracting",
  starting: "startup.starting",
  openingDb: "startup.opening_db",
  backingUp: "startup.backing_up",
  migrating: "startup.migrating",
  migratingStep: "startup.migrating_step",
  reconcilingSchema: "startup.reconciling_schema",
  verifying: "startup.verifying",
  preparingRuntime: "startup.preparing_runtime",
  ready: "startup.ready",
}

type StartupCopy = Record<keyof typeof startupKeys, string>

export interface StartupLifecycle {
  readonly ready: Promise<number>
  localize(locale: string): void
  mounted(generation: number): void
}

export const INITIAL_STARTUP_LOCALE = "en-US"

export function startupCopyFromCatalog(catalog: Record<string, unknown>): StartupCopy {
  return Object.fromEntries(Object.entries(startupKeys).map(([field, key]) => {
    const value = catalog[key]
    if (typeof value !== "string" || !value.trim()) throw new Error(`Startup catalog string is missing: ${key}`)
    return [field, value]
  })) as StartupCopy
}
