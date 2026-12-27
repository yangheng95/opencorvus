use super::{
    constants::{
        SERVER_HEALTH_MIGRATION_MAX_TIMEOUT, SERVER_HEALTH_MIGRATION_STAGE_TIMEOUT,
        SERVER_HEALTH_RETRY_INTERVAL,
    },
    observation::{observe_server_process, ManagedBackendProcessObservation, ProcessDiagnostic},
    state::Server,
};
use crate::{
    contracts::{
        MigrationStep, NativeLocale, OverlayServerInfo, StartupFailureKind, StartupProgress,
    },
    occurrence::{write_managed_process_occurrence, ManagedProcessOccurrence},
    process_http::{
        probe_server_health, server_shutdown_authorization, ServerHealth,
        SERVER_HEALTH_ATTEMPT_TIMEOUT,
    },
};
use serde::Deserialize;
use std::{
    fs,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

#[derive(Debug)]
pub(crate) struct StartupHealthFailure {
    pub(crate) detail: String,
    pub(crate) failure_kind: StartupFailureKind,
    pub(crate) error_code: Option<String>,
    pub(crate) database_path: Option<String>,
    pub(crate) backup_path: Option<String>,
}

fn classify_failure_kind(error_code: Option<&str>, timed_out: bool) -> StartupFailureKind {
    use StartupFailureKind::*;
    match error_code.unwrap_or_default() {
        code if code.starts_with("SQLITE_BUSY") || code.starts_with("SQLITE_LOCKED") => {
            DatabaseLocked
        }
        "DATABASE_BUSY_LOCKED" => DatabaseLocked,
        "SCHEMA_VERSION_AHEAD" => DatabaseVersionAhead,
        "SCHEMA_MIGRATION_REQUIRED"
        | "SCHEMA_BASELINE_REQUIRED"
        | "SCHEMA_MIGRATION_FAILED"
        | "DATA_INTEGRITY_ERROR"
        | "DATABASE_ARCHIVE_PENDING"
        | "DATA_MIGRATION_REQUIRED" => DatabaseMigrationBlocked,
        code if code.starts_with("SQLITE_CORRUPT")
            || code.starts_with("SQLITE_IOERR")
            || code.starts_with("SQLITE_CANTOPEN")
            || code.starts_with("SQLITE_READONLY") =>
        {
            DatabaseCorrupt
        }
        "SQLITE_NOTADB" | "SQLITE_FULL" => DatabaseCorrupt,
        _ if timed_out => StartupTimeout,
        _ => Other,
    }
}

impl From<String> for StartupHealthFailure {
    fn from(detail: String) -> Self {
        Self {
            detail,
            failure_kind: StartupFailureKind::Other,
            error_code: None,
            database_path: None,
            backup_path: None,
        }
    }
}

impl StartupHealthFailure {
    fn terminal(
        mut detail: String,
        error_code: Option<String>,
        database_path: Option<String>,
        backup_path: Option<String>,
    ) -> Self {
        let nonblank = |value: &String| !value.trim().is_empty();
        let error_code = error_code.filter(nonblank);
        let database_path = database_path.filter(nonblank);
        let backup_path = backup_path.filter(nonblank);
        for (field, value) in [
            ("databasePath", &database_path),
            ("backupPath", &backup_path),
        ] {
            if let Some(value) = value {
                detail.push_str(&format!("\n{field}: {value}"));
            }
        }
        Self {
            detail,
            failure_kind: classify_failure_kind(error_code.as_deref(), false),
            error_code,
            database_path,
            backup_path,
        }
    }

    fn timeout(detail: String) -> Self {
        Self {
            failure_kind: classify_failure_kind(None, true),
            ..Self::from(detail)
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "outcome", rename_all = "lowercase")]
enum StartupFact {
    Starting {
        stage: String,
        #[serde(rename = "fromVersion")]
        from_version: Option<u32>,
        #[serde(rename = "toVersion")]
        to_version: Option<u32>,
        #[serde(rename = "currentVersion")]
        current_version: Option<u32>,
        #[serde(rename = "updatedAtMs")]
        updated_at_ms: u64,
    },
    Listening {
        pid: u32,
        url: String,
    },
    Failed {
        error: String,
        #[serde(default, rename = "errorCode")]
        error_code: Option<String>,
        #[serde(default, rename = "databasePath")]
        database_path: Option<String>,
        #[serde(default, rename = "backupPath")]
        backup_path: Option<String>,
    },
}
#[derive(Deserialize)]
struct StartupReceipt {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    #[serde(rename = "occurrenceID")]
    occurrence_id: String,
    #[serde(flatten)]
    fact: StartupFact,
}

#[derive(PartialEq, Eq)]
struct StartupActivity {
    stage: String,
    current_version: Option<u32>,
    updated_at_ms: u64,
}

enum StartupReceiptObservation {
    Starting {
        activity: StartupActivity,
        from_version: Option<u32>,
        to_version: Option<u32>,
    },
    Listening {
        host: &'static str,
        address: SocketAddr,
    },
    Failed(StartupHealthFailure),
}

const STARTUP_RECEIPT_READ_MAX_ATTEMPTS: usize = 15;
const STARTUP_RECEIPT_READ_RETRY_DELAY: Duration = Duration::from_millis(15);

fn is_transient_receipt_read_error(error: &std::io::Error) -> bool {
    if error.kind() == std::io::ErrorKind::PermissionDenied {
        return true;
    }
    #[cfg(windows)]
    {
        // ERROR_ACCESS_DENIED (5), ERROR_SHARING_VIOLATION (32), ERROR_LOCK_VIOLATION (33)
        if matches!(error.raw_os_error(), Some(5 | 32 | 33)) {
            return true;
        }
    }
    false
}

fn read_startup_receipt_bytes(
    path: &std::path::Path,
    deadline: Option<Instant>,
) -> Result<Option<Vec<u8>>, String> {
    for attempt in 0..STARTUP_RECEIPT_READ_MAX_ATTEMPTS {
        if deadline.is_some_and(|end| Instant::now() >= end) {
            return Ok(None);
        }
        match fs::read(path) {
            Ok(bytes) => return Ok(Some(bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error)
                if is_transient_receipt_read_error(&error)
                    && attempt + 1 < STARTUP_RECEIPT_READ_MAX_ATTEMPTS =>
            {
                let delay = deadline.map_or(STARTUP_RECEIPT_READ_RETRY_DELAY, |end| {
                    STARTUP_RECEIPT_READ_RETRY_DELAY
                        .min(end.saturating_duration_since(Instant::now()))
                });
                thread::sleep(delay);
            }
            Err(error) => return Err(format!("Cannot read startup receipt: {error}")),
        }
    }
    unreachable!("startup receipt read loop returns on the final attempt")
}

fn read_startup_receipt(
    launch: &ManagedProcessOccurrence,
    expected: &OverlayServerInfo,
    deadline: Option<Instant>,
) -> Result<Option<StartupReceiptObservation>, String> {
    let Some(bytes) = read_startup_receipt_bytes(&launch.startup_receipt_path(), deadline)? else {
        return Ok(None);
    };
    let receipt: StartupReceipt = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Invalid startup receipt: {error}"))?;
    if receipt.schema_version != 1
        || receipt.occurrence_id != launch.id
        || expected.occurrence_id != launch.id
    {
        return Err(format!(
            "Startup receipt occurrence mismatch for {}",
            launch.id
        ));
    }
    match receipt.fact {
        StartupFact::Starting {
            stage,
            from_version,
            to_version,
            current_version,
            updated_at_ms,
        } => Ok(Some(StartupReceiptObservation::Starting {
            activity: StartupActivity {
                stage,
                current_version,
                updated_at_ms,
            },
            from_version,
            to_version,
        })),
        StartupFact::Listening { pid, url } => {
            let mismatch = || {
                format!(
                    "Startup receipt endpoint mismatch for {}: {pid} {url}",
                    launch.id
                )
            };
            let (host, digits) = url
                .strip_prefix("http://")
                .and_then(|origin| origin.rsplit_once(':'))
                .ok_or_else(mismatch)?;
            let port = digits.parse::<u16>().map_err(|_| mismatch())?;
            let (host, address) = match host {
                "127.0.0.1" => ("127.0.0.1", SocketAddr::from((Ipv4Addr::LOCALHOST, port))),
                "localhost" => ("localhost", SocketAddr::from((Ipv4Addr::LOCALHOST, port))),
                "[::1]" => ("[::1]", SocketAddr::from((Ipv6Addr::LOCALHOST, port))),
                _ => return Err(mismatch()),
            };
            if port == 0
                || digits != port.to_string()
                || pid == 0
                || Some(pid) != launch.pid
                || pid != expected.pid
                || launch
                    .port
                    .is_some_and(|bound| bound != port || launch.host != host)
                || expected.port != launch.port.unwrap_or_default()
                || expected.url != launch.url()
            {
                return Err(mismatch());
            }
            Ok(Some(StartupReceiptObservation::Listening { host, address }))
        }
        StartupFact::Failed {
            error,
            error_code,
            database_path,
            backup_path,
        } => {
            let mut detail = format!("Managed backend startup failed: {error}");
            if let Some(code) = error_code.as_ref().filter(|code| !code.trim().is_empty()) {
                detail.push_str(&format!("\nerrorCode: {code}"));
            }
            Ok(Some(StartupReceiptObservation::Failed(
                StartupHealthFailure::terminal(detail, error_code, database_path, backup_path),
            )))
        }
    }
}

pub(super) fn acknowledged(
    launch: &ManagedProcessOccurrence,
    expected: &OverlayServerInfo,
) -> Result<Option<SocketAddr>, String> {
    match read_startup_receipt(launch, expected, None)? {
        Some(StartupReceiptObservation::Listening { address, .. }) => {
            Ok(launch.port.map(|_| address))
        }
        Some(StartupReceiptObservation::Failed(failure)) => Err(failure.detail),
        _ => Ok(None),
    }
}

impl StartupActivity {
    fn progress(
        &self,
        locale: NativeLocale,
        total_bytes: u64,
        from: Option<u32>,
        to: Option<u32>,
    ) -> Result<StartupProgress, String> {
        let message = match self.stage.as_str() {
            "opening_db" => locale.text("Opening database…", "正在打开数据库…").into(),
            "backing_up" => locale
                .text("Backing up database…", "正在备份数据库…")
                .into(),
            "migrating" => match (from, to) {
                (Some(from), Some(to)) => {
                    let step =
                        self.current_version
                            .map_or_else(String::new, |version| match locale {
                                NativeLocale::EnUs => format!(", applying v{version}"),
                                NativeLocale::ZhCn => format!("，正在应用 v{version}"),
                            });
                    match locale {
                        NativeLocale::EnUs => {
                            format!("Upgrading database (v{from} → v{to}{step})…")
                        }
                        NativeLocale::ZhCn => format!("正在升级数据库（v{from} → v{to}{step}）…"),
                    }
                }
                _ => locale.text("Upgrading database…", "正在升级数据库…").into(),
            },
            "reconciling_schema" => locale
                .text(
                    "Checking database structure and indexes…",
                    "正在检查数据库结构和索引…",
                )
                .into(),
            "verifying" => locale
                .text("Verifying database integrity…", "正在验证数据库完整性…")
                .into(),
            "preparing_runtime" => locale
                .text("Preparing backend services…", "正在准备后端服务…")
                .into(),
            stage => return Err(format!("Unknown backend startup stage: {stage}")),
        };
        let mut progress = StartupProgress::runtime_stage(total_bytes, &self.stage, message);
        if let (Some(from_version), Some(to_version), Some(current_version)) =
            (from, to, self.current_version)
        {
            progress.step = Some(MigrationStep {
                from_version,
                to_version,
                current_version,
            });
        }
        Ok(progress)
    }
}

#[cfg(test)]
pub(crate) fn wait_for_server_health(
    server: &Server,
    expected: OverlayServerInfo,
    timeout: Duration,
) -> Result<OverlayServerInfo, String> {
    server
        .wait_for_startup(expected, timeout, NativeLocale::default(), 0, &mut |_| {})
        .map_err(|failure| failure.detail)
}

impl Server {
    fn bind_listener(
        &self,
        expected: &OverlayServerInfo,
        host: &'static str,
        port: u16,
    ) -> Result<OverlayServerInfo, String> {
        let mut state = self.owner()?;
        let launch = state
            .process_occurrence
            .as_ref()
            .ok_or("Managed launch missing")?;
        if state.sidecar.as_ref().map(|child| child.child.id()) != Some(expected.pid)
            || launch.pid != Some(expected.pid)
            || state.port != launch.port
            || launch.info(expected.pid, state.sidecar_log_path.clone()) != *expected
        {
            return Err("Managed backend changed before listener publication".into());
        }
        if launch.port.is_some() {
            return Ok(expected.clone());
        }
        let mut bound = launch.clone();
        bound.port = Some(port);
        bound.host = host;
        write_managed_process_occurrence(&bound, "running", None, None, None, None, None)?;
        let info = bound.info(expected.pid, state.sidecar_log_path.clone());
        state.port = bound.port;
        state.process_occurrence = Some(bound);
        Ok(info)
    }

    pub(crate) fn wait_for_startup(
        &self,
        expected: OverlayServerInfo,
        timeout: Duration,
        locale: NativeLocale,
        total_bytes: u64,
        report_progress: &mut dyn FnMut(StartupProgress),
    ) -> Result<OverlayServerInfo, StartupHealthFailure> {
        let (stage, max) = if timeout.is_zero() {
            (timeout, timeout)
        } else {
            (
                SERVER_HEALTH_MIGRATION_STAGE_TIMEOUT,
                SERVER_HEALTH_MIGRATION_MAX_TIMEOUT,
            )
        };
        wait_for_health(
            self,
            expected,
            HealthTimeouts {
                timeout,
                migration_stage_timeout: stage,
                migration_max_timeout: max,
            },
            locale,
            total_bytes,
            report_progress,
        )
    }
}

struct HealthTimeouts {
    timeout: Duration,
    migration_stage_timeout: Duration,
    migration_max_timeout: Duration,
}

// Readiness tests drive the three clocks independently of the production defaults.
#[cfg(test)]
type ReadinessProbe = fn(
    &Server,
    OverlayServerInfo,
    Duration,
    Duration,
    Duration,
    NativeLocale,
    u64,
    &mut dyn FnMut(StartupProgress),
) -> Result<OverlayServerInfo, StartupHealthFailure>;

#[cfg(test)]
pub(super) const READINESS_PROBE: ReadinessProbe =
    |server,
     expected,
     timeout,
     migration_stage_timeout,
     migration_max_timeout,
     locale,
     total_bytes,
     report_progress| {
        wait_for_health(
            server,
            expected,
            HealthTimeouts {
                timeout,
                migration_stage_timeout,
                migration_max_timeout,
            },
            locale,
            total_bytes,
            report_progress,
        )
    };

#[cfg(test)]
pub(super) use READINESS_PROBE as wait_for_server_health_with_progress;

fn wait_for_health(
    server: &Server,
    expected: OverlayServerInfo,
    HealthTimeouts {
        timeout,
        migration_stage_timeout,
        migration_max_timeout,
    }: HealthTimeouts,
    locale: NativeLocale,
    total_bytes: u64,
    report_progress: &mut dyn FnMut(StartupProgress),
) -> Result<OverlayServerInfo, StartupHealthFailure> {
    let started = Instant::now();
    let authorization = server_shutdown_authorization();
    let failure = |message: String| {
        ProcessDiagnostic {
            message,
            sidecar_log_path: expected.sidecar_log_path.as_ref().map(PathBuf::from),
        }
        .diagnostic()
    };
    // Keep the launch identity before observation can settle a fast-exiting child.
    let launch = server.owner()?.process_occurrence.clone();
    let receipt_failure = |mut error: StartupHealthFailure| {
        error.detail = failure(error.detail);
        error
    };
    // A concurrent restart may reuse the port. Only the same launch can satisfy this wait.
    let verify_owner = |expected: &OverlayServerInfo,
                        deadline: Instant|
     -> Result<(), StartupHealthFailure> {
        match observe_server_process(server) {
            ManagedBackendProcessObservation::Launching(info)
            | ManagedBackendProcessObservation::Running(info)
                if &info == expected =>
            {
                Ok(())
            }
            ManagedBackendProcessObservation::Launching(_)
            | ManagedBackendProcessObservation::Running(_) => Err(failure(
                "managed backend was replaced during health readiness".to_string(),
            )
            .into()),
            ManagedBackendProcessObservation::Terminal(error) => {
                // The child can publish the failure and exit between two polls.
                if let Some(launch) = &launch {
                    if let Ok(Some(StartupReceiptObservation::Failed(fact))) =
                        read_startup_receipt(launch, expected, Some(deadline))
                    {
                        return Err(receipt_failure(fact));
                    }
                }
                Err(error.diagnostic().into())
            }
            ManagedBackendProcessObservation::Unknown(error) => Err(error.diagnostic().into()),
            ManagedBackendProcessObservation::Inactive => {
                Err(failure("managed backend process is inactive after spawn".to_string()).into())
            }
        }
    };
    let mut deadline = started + timeout;
    verify_owner(&expected, deadline)?;
    let launch = launch
        .as_ref()
        .ok_or_else(|| failure("managed backend launch occurrence missing".into()))?;
    let receipt_budget = |end: Instant| {
        let remaining = end.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(StartupHealthFailure::timeout(failure(format!(
                "startup receipt deadline expired for {}",
                launch.id
            ))));
        }
        Ok(remaining)
    };
    let mut last_observed = None;
    let (expected, address) = loop {
        receipt_budget(deadline)?;
        let observation = read_startup_receipt(launch, &expected, Some(deadline));
        verify_owner(&expected, deadline)?;
        if let Ok(Some(StartupReceiptObservation::Failed(error))) = observation {
            return Err(receipt_failure(error));
        }
        receipt_budget(deadline)?;
        match observation.map_err(&failure)? {
            Some(StartupReceiptObservation::Listening { host, address }) => {
                let info = server
                    .bind_listener(&expected, host, address.port())
                    .map_err(&failure)?;
                receipt_budget(deadline)?;
                break (info, address);
            }
            Some(StartupReceiptObservation::Starting {
                activity,
                from_version,
                to_version,
            }) if last_observed.as_ref() != Some(&activity) => {
                // The receipt clock identifies new work. Only a local monotonic
                // clock determines how long that work may keep the child alive.
                let stage_timeout = match activity.stage.as_str() {
                    "backing_up" | "migrating" | "reconciling_schema" | "verifying" => {
                        migration_stage_timeout
                    }
                    _ => timeout,
                };
                deadline = (Instant::now() + stage_timeout).min(started + migration_max_timeout);
                receipt_budget(deadline)?;
                report_progress(
                    activity
                        .progress(locale, total_bytes, from_version, to_version)
                        .map_err(&failure)?,
                );
                last_observed = Some(activity);
            }
            _ => {}
        }
        thread::sleep(SERVER_HEALTH_RETRY_INTERVAL.min(receipt_budget(deadline)?));
    };
    // A long migration must leave a readiness window for the actual listener.
    if last_observed.is_some() {
        deadline = Instant::now() + timeout;
    }
    let deadline_detail = |observation: &str| {
        format!(
            "managed backend did not become healthy within {} seconds: {observation}",
            timeout.as_secs()
        )
    };
    let health_budget = |observation: &str| {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(StartupHealthFailure::timeout(failure(deadline_detail(
                observation,
            ))));
        }
        Ok(remaining)
    };
    let mut last_observation = String::from("health probe deadline expired");
    loop {
        health_budget(&last_observation)?;
        verify_owner(&expected, deadline)?;
        let remaining = health_budget(&last_observation)?;
        let observation = probe_server_health(
            address,
            SERVER_HEALTH_ATTEMPT_TIMEOUT.min(remaining),
            authorization.as_deref(),
        );
        match observation {
            Ok(ServerHealth::Healthy) => {
                health_budget(&last_observation)?;
                verify_owner(&expected, deadline)?;
                health_budget(&last_observation)?;
                return Ok(expected);
            }
            Ok(ServerHealth::DatabaseUnavailable(database)) => {
                verify_owner(&expected, deadline)?;
                let mut detail = format!(
                    "database unavailable: {}: {}",
                    database.code, database.message
                );
                if let Some(operation) = database.operation {
                    detail.push_str(&format!("\noperation: {operation}"));
                }
                // A probe can finish after the deadline. Keep that timing in the
                // diagnostic, but the database code always determines the cause.
                if Instant::now() >= deadline {
                    detail = deadline_detail(&detail);
                }
                return Err(receipt_failure(StartupHealthFailure::terminal(
                    detail,
                    Some(database.code),
                    database.path,
                    database.backup_path,
                )));
            }
            Ok(ServerHealth::Unhealthy(detail)) | Err(detail) => last_observation = detail,
        }
        thread::sleep(SERVER_HEALTH_RETRY_INTERVAL.min(health_budget(&last_observation)?));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        contracts::LOCAL_SERVER_HOST,
        process_http::tests::{http_response, respond_once},
        supervisor::tests::with_live_child,
    };
    use std::net::TcpListener;

    #[test]
    fn listening_backend_database_failure_is_a_terminal_startup_fact() {
        let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        with_live_child(port, |server, info, launch| {
            let body = r#"{"healthy":false,"databaseUnavailable":{"code":"SQLITE_BUSY","message":"locked","operation":"open","path":"data/history.db","backupPath":"backup/history.db"}}"#;
            let worker = respond_once(listener, http_response("200 OK", body));
            let failure = server
                .wait_for_startup(
                    info,
                    Duration::from_secs(3),
                    NativeLocale::default(),
                    0,
                    &mut |_| {},
                )
                .unwrap_err();
            worker.join().unwrap();
            assert_eq!(failure.failure_kind, StartupFailureKind::DatabaseLocked);
            assert_eq!(failure.error_code.as_deref(), Some("SQLITE_BUSY"));
            assert_eq!(failure.database_path.as_deref(), Some("data/history.db"));
            assert_eq!(failure.backup_path.as_deref(), Some("backup/history.db"));
            assert_eq!(
                failure.detail,
                format!(
                    "database unavailable: SQLITE_BUSY: locked\noperation: open\ndatabasePath: data/history.db\nbackupPath: backup/history.db\nsidecar log: {}",
                    launch.sidecar_log_path.display()
                )
            );
        });
    }
}
