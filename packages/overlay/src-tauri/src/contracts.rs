use serde::{Deserialize, Serialize};
use std::path::Path;

pub(crate) fn deserialize_present_value<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

pub(crate) const STARTUP_PROGRESS_EVENT: &str = "overlay:startup-progress";

include!(concat!(env!("OUT_DIR"), "/server_defaults.rs"));

pub(crate) const LOCAL_SERVER_HOST: &str = DEFAULT_SERVER_HOST;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupProgress {
    pub(crate) phase: String,
    pub(crate) completed_bytes: u64,
    pub(crate) total_bytes: u64,
    pub(crate) message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) log_path: Option<String>,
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
        }
    }

    pub(crate) fn starting(total_bytes: u64, locale: NativeLocale) -> Self {
        Self {
            phase: "starting".to_string(),
            completed_bytes: total_bytes,
            total_bytes,
            message: locale
                .text("Starting embedded backend", "正在启动内置后端")
                .into(),
            log_path: None,
        }
    }

    pub(crate) fn ready(total_bytes: u64, message: impl Into<String>) -> Self {
        Self {
            phase: "ready".to_string(),
            completed_bytes: total_bytes,
            total_bytes,
            message: message.into(),
            log_path: None,
        }
    }

    pub(crate) fn failed(
        completed_bytes: u64,
        total_bytes: u64,
        message: impl Into<String>,
        log_path: Option<&Path>,
    ) -> Self {
        Self {
            phase: "failed".to_string(),
            completed_bytes,
            total_bytes,
            message: message.into(),
            log_path: log_path.map(|path| path.to_string_lossy().into_owned()),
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum StartupStage {
    Settings,
    Prepare,
    Stop,
    Spawn,
    Health,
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
    pub(crate) stage: StartupStage,
    pub(crate) detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) log_path: Option<String>,
    pub(crate) recovery: StartupRecovery,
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
    use std::path::PathBuf;

    #[test]
    fn startup_progress_extraction_event_serializes_the_actual_total_bytes() {
        let progress = StartupProgress::extracting(4_096, NativeLocale::ZhCn);
        let payload = serde_json::to_value(&progress).expect("startup progress must serialize");

        assert_eq!(STARTUP_PROGRESS_EVENT, "overlay:startup-progress");
        assert_eq!(progress.phase, "extracting");
        assert_eq!(payload["message"], "正在准备内置后端");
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
        let log_path = PathBuf::from("C:/opencorvus/log/overlay-startup.log");
        let failed =
            StartupProgress::failed(2_048, 4_096, "Backend failed", Some(log_path.as_path()));

        assert_eq!(starting.phase, "starting");
        assert_eq!(starting.completed_bytes, 4_096);
        assert_eq!(starting.total_bytes, 4_096);
        assert_eq!(failed.phase, "failed");
        assert_eq!(failed.completed_bytes, 2_048);
        assert_eq!(failed.total_bytes, 4_096);
        assert_eq!(
            failed.log_path,
            Some(log_path.to_string_lossy().into_owned())
        );
    }

    #[test]
    fn compiled_devtools_capability_matches_command_registration() {
        #[cfg(feature = "devtools")]
        assert_eq!(DEVTOOLS_ENABLED, true);
        #[cfg(not(feature = "devtools"))]
        assert_eq!(DEVTOOLS_ENABLED, false);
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
