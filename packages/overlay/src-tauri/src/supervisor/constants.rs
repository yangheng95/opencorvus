use std::time::Duration;
pub(crate) const SERVER_HEALTH_READINESS_TIMEOUT: Duration = Duration::from_secs(30);
pub(super) const SERVER_HEALTH_MIGRATION_STAGE_TIMEOUT: Duration = Duration::from_secs(180);
pub(super) const SERVER_HEALTH_MIGRATION_MAX_TIMEOUT: Duration = Duration::from_secs(600);
pub(super) const SERVER_HEALTH_RETRY_INTERVAL: Duration = Duration::from_millis(100);
pub(super) const MANAGED_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(65);
pub(super) const SIDECAR_STARTUP_FAILURE_TAIL_BYTES: u64 = 16 * 1024;
