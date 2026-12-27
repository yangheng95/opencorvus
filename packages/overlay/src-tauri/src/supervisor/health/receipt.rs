use super::StartupHealthFailure;
use crate::{
    contracts::{MigrationStep, NativeLocale, OverlayServerInfo, StartupProgress},
    occurrence::ManagedProcessOccurrence,
};
use serde::Deserialize;
use std::{
    fs,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    thread,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(tag = "outcome", rename_all = "lowercase", deny_unknown_fields)]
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
pub(super) struct StartupActivity {
    pub(super) stage: String,
    current_version: Option<u32>,
    updated_at_ms: u64,
}

pub(super) enum StartupReceiptObservation {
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

pub(super) fn read_startup_receipt(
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
            if error.trim().is_empty() {
                return Err("Invalid startup receipt: failure message must be nonblank".into());
            }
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

pub(in crate::supervisor) fn acknowledged(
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
    pub(super) fn progress(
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
