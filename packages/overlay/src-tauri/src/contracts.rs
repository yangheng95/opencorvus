use serde::{Deserialize, Serialize};

pub(crate) fn deserialize_present_value<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

pub(crate) enum HttpDestinationError {
    Protocol,
    Credentials,
    ZeroPort,
}

pub(crate) fn validate_http_destination(url: &tauri::Url) -> Result<(), HttpDestinationError> {
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(HttpDestinationError::Protocol);
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(HttpDestinationError::Credentials);
    }
    if url.port() == Some(0) {
        return Err(HttpDestinationError::ZeroPort);
    }
    Ok(())
}

pub(crate) const STARTUP_PROGRESS_EVENT: &str = "overlay:startup-progress";

include!(concat!(env!("OUT_DIR"), "/server_defaults.rs"));

pub(crate) const LOCAL_SERVER_HOST: &str = DEFAULT_SERVER_HOST;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum StartupFailureKind {
    DatabaseLocked,
    DatabaseVersionAhead,
    DatabaseMigrationBlocked,
    DatabaseCorrupt,
    StartupTimeout,
    Other,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupFailureDetails {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) failure_kind: Option<StartupFailureKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) database_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) backup_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MigrationStep {
    pub(crate) from_version: u32,
    pub(crate) to_version: u32,
    pub(crate) current_version: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupProgress {
    pub(crate) phase: String,
    pub(crate) completed_bytes: u64,
    pub(crate) total_bytes: u64,
    pub(crate) message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) log_path: Option<String>,
    #[serde(flatten)]
    pub(crate) failure: StartupFailureDetails,
    #[serde(flatten)]
    pub(crate) step: Option<MigrationStep>,
}

impl StartupProgress {
    pub(crate) fn extracting(total_bytes: u64, locale: NativeLocale) -> Self {
        Self::extraction_progress(0, total_bytes, locale)
    }

    pub(crate) fn extraction_progress(
        completed_bytes: u64,
        total_bytes: u64,
        locale: NativeLocale,
    ) -> Self {
        Self {
            phase: "extracting".to_string(),
            completed_bytes,
            total_bytes,
            message: locale
                .text("Preparing embedded backend", "正在准备内置后端")
                .into(),
            log_path: None,
            failure: StartupFailureDetails::default(),
            step: None,
        }
    }

    pub(crate) fn starting(total_bytes: u64, locale: NativeLocale) -> Self {
        Self::runtime_stage(
            total_bytes,
            "starting",
            locale.text("Starting embedded backend", "正在启动内置后端"),
        )
    }

    pub(crate) fn ready(total_bytes: u64, message: impl Into<String>) -> Self {
        Self::runtime_stage(total_bytes, "ready", message)
    }

    pub(crate) fn runtime_stage(total_bytes: u64, phase: &str, message: impl Into<String>) -> Self {
        Self {
            phase: phase.to_string(),
            completed_bytes: total_bytes,
            total_bytes,
            message: message.into(),
            log_path: None,
            failure: StartupFailureDetails::default(),
            step: None,
        }
    }

    pub(crate) fn failed(
        completed_bytes: u64,
        total_bytes: u64,
        message: impl Into<String>,
        failure: Option<&ManagedStartupFailure>,
    ) -> Self {
        Self {
            phase: "failed".to_string(),
            completed_bytes,
            total_bytes,
            message: message.into(),
            log_path: failure.and_then(|f| f.log_path.clone()),
            step: None,
            failure: failure
                .and_then(|f| f.details())
                .cloned()
                .unwrap_or_default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OverlayServerInfo {
    pub(crate) port: u16,
    pub(crate) url: String,
    /// Process ID of the backend whose health was confirmed.
    pub(crate) pid: u32,
    pub(crate) occurrence_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) sidecar_log_path: Option<String>,
}

pub(crate) const DEVTOOLS_ENABLED: bool = cfg!(feature = "devtools");

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub(crate) enum ManagedServerOutcome {
    External,
    Ready(OverlayServerInfo),
    Failed(ManagedStartupFailure),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "stage", rename_all = "camelCase")]
pub(crate) enum StartupStage {
    Settings,
    Prepare,
    Stop,
    Spawn,
    Health,
    // A failed readiness check carries the startup receipt. An independent
    // process exit after admission has the same wire stage but no receipt.
    #[serde(rename = "health")]
    HealthFailure(StartupFailureDetails),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum StartupRecovery {
    NotRequired,
    Stopped,
    Failed { detail: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ManagedStartupFailure {
    pub(crate) execution_id: String,
    #[serde(flatten)]
    pub(crate) stage: StartupStage,
    pub(crate) detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) log_path: Option<String>,
    pub(crate) recovery: StartupRecovery,
}

impl ManagedStartupFailure {
    pub(crate) fn details(&self) -> Option<&StartupFailureDetails> {
        match &self.stage {
            StartupStage::HealthFailure(details) => Some(details),
            _ => None,
        }
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum NativeLocale {
    #[default]
    #[serde(rename = "en-US")]
    EnUs,
    #[serde(rename = "zh-CN")]
    ZhCn,
}

impl NativeLocale {
    pub(crate) fn text(self, en: &'static str, zh: &'static str) -> &'static str {
        match self {
            Self::EnUs => en,
            Self::ZhCn => zh,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_progress_extraction_event_serializes_the_actual_total_bytes() {
        let progress = StartupProgress::extracting(4_096, NativeLocale::ZhCn);
        let payload = serde_json::to_value(&progress).expect("startup progress must serialize");

        assert_eq!(STARTUP_PROGRESS_EVENT, "overlay:startup-progress");
        assert_eq!(progress.phase, "extracting");
        assert_eq!(payload["phase"], "extracting");
        assert_eq!(payload["completedBytes"], 0);
        assert_eq!(progress.completed_bytes, 0);
        assert_eq!(progress.total_bytes, 4_096);
        assert_eq!(payload["totalBytes"], 4_096);
    }

    #[test]
    fn startup_progress_ready_event_completes_all_bytes() {
        let progress = StartupProgress::ready(4_096, "Backend ready");

        assert_eq!(progress.completed_bytes, progress.total_bytes);
        assert_eq!(progress.total_bytes, 4_096);
        assert_eq!(progress.phase, "ready");
    }

    #[test]
    fn startup_progress_runtime_phases_preserve_actual_bytes_and_log() {
        let starting = StartupProgress::starting(4_096, NativeLocale::EnUs);
        let failure = ManagedStartupFailure {
            execution_id: "launch".into(),
            stage: StartupStage::Spawn,
            detail: "Backend failed".into(),
            log_path: Some("C:/opencorvus/log/overlay-startup.log".into()),
            recovery: StartupRecovery::NotRequired,
        };
        let failed = StartupProgress::failed(2_048, 4_096, &failure.detail, Some(&failure));

        assert_eq!(starting.phase, "starting");
        assert_eq!(starting.completed_bytes, 4_096);
        assert_eq!(starting.total_bytes, 4_096);
        assert_eq!(failed.phase, "failed");
        assert_eq!(failed.completed_bytes, 2_048);
        assert_eq!(failed.total_bytes, 4_096);
        assert_eq!(failed.log_path, failure.log_path);
    }

    #[test]
    fn compiled_devtools_capability_matches_command_registration() {
        let expected = if cfg!(feature = "devtools") {
            "true"
        } else {
            "false"
        };
        assert_eq!(DEVTOOLS_ENABLED.to_string(), expected);
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ShutdownAdmission {
    Admitted,
    Refused { status: u16, detail: String },
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RootExit {
    AlreadyExited,
    Graceful,
    Forced,
    ShutdownFailed,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum StopReceipt {
    Inactive,
    Refused {
        status: u16,
        detail: String,
    },
    DeadlineExpired,
    Settled {
        root: RootExit,
        status: std::process::ExitStatus,
        descendants_forced: bool,
    },
}

impl StopReceipt {
    pub(crate) fn require_clean(self) -> Result<(), String> {
        match self {
            Self::Inactive => Ok(()),
            Self::Refused { detail, .. } => Err(detail),
            Self::DeadlineExpired => Err("Managed backend shutdown deadline expired".into()),
            Self::Settled { root, status, .. } => match root {
                RootExit::AlreadyExited | RootExit::Graceful => Ok(()),
                RootExit::Forced => Err("Managed backend required forced termination".into()),
                RootExit::ShutdownFailed => {
                    Err(format!("Managed backend shutdown failed: {status}"))
                }
            },
        }
    }
}
