use crate::{
    contracts::ManagedServerOutcome,
    lifecycle::{install_with_recovery, InstallFailure},
};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};

struct PreparedDesktopUpdate {
    update: Update,
    bytes: Vec<u8>,
}

#[derive(PartialEq, Eq, Debug)]
struct ArtifactIdentity<'a> {
    version: &'a str,
    url: &'a str,
    signature: &'a str,
}

fn artifact_identity(update: &Update) -> ArtifactIdentity<'_> {
    ArtifactIdentity {
        version: &update.version,
        url: update.download_url.as_str(),
        signature: &update.signature,
    }
}

pub(crate) struct DesktopUpdateCoordinator {
    busy: Arc<AtomicBool>,
    prepared: Mutex<Option<PreparedDesktopUpdate>>,
}

impl Default for DesktopUpdateCoordinator {
    fn default() -> Self {
        Self {
            busy: Arc::new(AtomicBool::new(false)),
            prepared: Mutex::new(None),
        }
    }
}

impl DesktopUpdateCoordinator {
    fn prepared(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, Option<PreparedDesktopUpdate>>, DesktopUpdateCommandError>
    {
        crate::lock_state(&self.prepared, "desktop update").map_err(|error| {
            DesktopUpdateCommandError::new("DESKTOP_UPDATE_STATE_UNAVAILABLE", error)
        })
    }

    /// Both check and download refresh the target. A retained download is
    /// meaningful only for the exact version, URL and signature just observed.
    fn reconcile_download(
        &self,
        update: &Update,
    ) -> Result<Option<u64>, DesktopUpdateCommandError> {
        let mut prepared = self.prepared()?;
        Ok(match prepared.as_ref() {
            Some(cached) if artifact_identity(&cached.update) == artifact_identity(update) => {
                Some(cached.bytes.len() as u64)
            }
            _ => {
                *prepared = None;
                None
            }
        })
    }

    fn begin(&self) -> Result<DesktopUpdateOperation, DesktopUpdateCommandError> {
        self.busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| {
                DesktopUpdateCommandError::new(
                    "DESKTOP_UPDATE_BUSY",
                    "Another desktop update operation is already running.",
                )
            })?;
        Ok(DesktopUpdateOperation {
            busy: self.busy.clone(),
        })
    }
}

struct DesktopUpdateOperation {
    busy: Arc<AtomicBool>,
}

impl Drop for DesktopUpdateOperation {
    fn drop(&mut self) {
        self.busy.store(false, Ordering::Release);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopUpdateCommandError {
    code: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery: Option<Box<ManagedServerOutcome>>,
}

impl DesktopUpdateCommandError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            recovery: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopUpdateInfo {
    current_version: String,
    available: bool,
    version: Option<String>,
    notes: Option<String>,
    publication_date: Option<String>,
    downloaded_bytes: Option<u64>,
}

impl DesktopUpdateInfo {
    fn current() -> Self {
        Self {
            current_version: env!("CARGO_PKG_VERSION").to_string(),
            available: false,
            version: None,
            notes: None,
            publication_date: None,
            downloaded_bytes: None,
        }
    }

    fn available(update: &Update, downloaded_bytes: Option<u64>) -> Self {
        Self {
            current_version: update.current_version.clone(),
            available: true,
            version: Some(update.version.clone()),
            notes: update.body.clone(),
            publication_date: update.date.map(|date| date.to_string()),
            downloaded_bytes,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopUpdateProgress {
    version: String,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    finished: bool,
}

fn desktop_update_error(
    code: &'static str,
    context: &'static str,
    error: impl std::fmt::Display,
) -> DesktopUpdateCommandError {
    DesktopUpdateCommandError::new(code, format!("{context}: {error}"))
}

fn emit_desktop_update_progress<R: Runtime>(app: &AppHandle<R>, progress: DesktopUpdateProgress) {
    if let Err(error) = app.emit_to("main", "overlay:desktop-update-progress", progress) {
        eprintln!("overlay: failed to emit desktop update progress: {error}");
    }
}

pub(crate) async fn check<R: Runtime>(
    app: AppHandle<R>,
) -> Result<DesktopUpdateInfo, DesktopUpdateCommandError> {
    let coordinator = app.state::<DesktopUpdateCoordinator>();
    let _operation = coordinator.begin()?;
    let updater = app.updater().map_err(|error| {
        desktop_update_error(
            "DESKTOP_UPDATE_CHECK_FAILED",
            "Cannot configure desktop updater",
            error,
        )
    })?;
    let update = updater.check().await.map_err(|error| {
        desktop_update_error(
            "DESKTOP_UPDATE_CHECK_FAILED",
            "Cannot check for desktop updates",
            error,
        )
    })?;

    let Some(update) = update else {
        *coordinator.prepared()? = None;
        return Ok(DesktopUpdateInfo::current());
    };
    let downloaded_bytes = coordinator.reconcile_download(&update)?;
    Ok(DesktopUpdateInfo::available(&update, downloaded_bytes))
}

pub(crate) async fn download<R: Runtime>(
    app: AppHandle<R>,
    expected_version: String,
) -> Result<DesktopUpdateInfo, DesktopUpdateCommandError> {
    let expected_version = expected_version.trim().to_string();
    if expected_version.is_empty() {
        return Err(DesktopUpdateCommandError::new(
            "DESKTOP_UPDATE_VERSION_REQUIRED",
            "The expected desktop update version is required.",
        ));
    }
    let coordinator = app.state::<DesktopUpdateCoordinator>();
    let _operation = coordinator.begin()?;
    let updater = app.updater().map_err(|error| {
        desktop_update_error(
            "DESKTOP_UPDATE_DOWNLOAD_FAILED",
            "Cannot configure desktop updater",
            error,
        )
    })?;
    let Some(update) = updater.check().await.map_err(|error| {
        desktop_update_error(
            "DESKTOP_UPDATE_DOWNLOAD_FAILED",
            "Cannot refresh desktop update",
            error,
        )
    })?
    else {
        *coordinator.prepared()? = None;
        return Err(DesktopUpdateCommandError::new(
            "DESKTOP_UPDATE_NOT_AVAILABLE",
            "The announced desktop update is no longer available.",
        ));
    };
    let retained = coordinator.reconcile_download(&update)?;
    if update.version != expected_version {
        return Err(DesktopUpdateCommandError::new(
            "DESKTOP_UPDATE_VERSION_CHANGED",
            format!(
                "The desktop update changed from {expected_version} to {}. Check again before downloading.",
                update.version
            ),
        ));
    }

    if retained.is_some() {
        return Ok(DesktopUpdateInfo::available(&update, retained));
    }
    let downloaded = Arc::new(AtomicU64::new(0));
    let progress_bytes = downloaded.clone();
    let progress_app = app.clone();
    let progress_version = update.version.clone();
    let bytes = update
        .download(
            move |chunk_length, content_length| {
                let downloaded_bytes = progress_bytes
                    .fetch_add(chunk_length as u64, Ordering::AcqRel)
                    + chunk_length as u64;
                emit_desktop_update_progress(
                    &progress_app,
                    DesktopUpdateProgress {
                        version: progress_version.clone(),
                        downloaded_bytes,
                        total_bytes: content_length,
                        finished: false,
                    },
                );
            },
            || {},
        )
        .await
        .map_err(|error| {
            desktop_update_error(
                "DESKTOP_UPDATE_DOWNLOAD_FAILED",
                "Cannot download signed desktop update",
                error,
            )
        })?;
    let info = DesktopUpdateInfo::available(&update, Some(bytes.len() as u64));
    let finished = DesktopUpdateProgress {
        version: update.version.clone(),
        downloaded_bytes: bytes.len() as u64,
        total_bytes: Some(bytes.len() as u64),
        finished: true,
    };
    *coordinator.prepared()? = Some(PreparedDesktopUpdate { update, bytes });
    emit_desktop_update_progress(&app, finished);
    Ok(info)
}

pub(crate) async fn install<R: Runtime>(
    app: AppHandle<R>,
    expected_version: String,
) -> Result<bool, DesktopUpdateCommandError> {
    // A failed installation can require the full managed health deadline.
    tauri::async_runtime::spawn_blocking(move || install_desktop_update(app, expected_version))
        .await
        .map_err(|error| {
            desktop_update_error(
                "DESKTOP_UPDATE_INSTALL_FAILED",
                "Desktop update worker failed",
                error,
            )
        })?
}

fn install_desktop_update<R: Runtime>(
    app: AppHandle<R>,
    expected_version: String,
) -> Result<bool, DesktopUpdateCommandError> {
    let expected_version = expected_version.trim();
    let coordinator = app.state::<DesktopUpdateCoordinator>();
    let _operation = coordinator.begin()?;
    let prepared = {
        let mut prepared = coordinator.prepared()?;
        match prepared.as_ref() {
            Some(download) if download.update.version == expected_version => prepared.take(),
            _ => None,
        }
        .ok_or_else(|| {
            DesktopUpdateCommandError::new(
                "DESKTOP_UPDATE_NOT_DOWNLOADED",
                format!("Desktop update {expected_version} has not been downloaded and verified."),
            )
        })?
    };

    // The verified package survives a failed install: put it back so the next
    // attempt installs what was already downloaded instead of reporting the
    // package missing forever.
    match install_with_recovery(&app, || {
        prepared
            .update
            .install(&prepared.bytes)
            .map_err(|error| error.to_string())
    }) {
        Ok(never) => match never {},
        Err(failure) => {
            *coordinator.prepared()? = Some(prepared);
            Err(install_error(failure))
        }
    }
}

fn install_error(failure: InstallFailure) -> DesktopUpdateCommandError {
    let (mut error, recovery) = match failure {
        InstallFailure::Shutdown { detail, recovery } => (
            desktop_update_error(
                "DESKTOP_UPDATE_SHUTDOWN_FAILED",
                "Cannot establish terminal managed-backend ownership before update",
                detail,
            ),
            recovery,
        ),
        InstallFailure::Install { detail, recovery } => (
            desktop_update_error(
                "DESKTOP_UPDATE_INSTALL_FAILED",
                "Cannot install verified desktop update",
                detail,
            ),
            Some(recovery),
        ),
    };
    match recovery {
        Some(Ok(outcome)) => {
            if let ManagedServerOutcome::Failed(failure) = outcome.as_ref() {
                error.message.push_str(&format!(
                    " Managed backend recovery failed: {}",
                    failure.detail
                ));
            }
            error.recovery = Some(outcome);
        }
        Some(Err(detail)) => error
            .message
            .push_str(&format!(" Managed backend recovery unavailable: {detail}")),
        None => {}
    }
    error
}

#[test]
fn update_shutdown_error_keeps_optional_recovery_wire_shape() {
    let failure = |recovery| {
        install_error(InstallFailure::Shutdown {
            detail: "pending".into(),
            recovery,
        })
    };
    let plain = failure(None);
    assert_eq!(
        serde_json::to_string(&plain).unwrap(),
        r#"{"code":"DESKTOP_UPDATE_SHUTDOWN_FAILED","message":"Cannot establish terminal managed-backend ownership before update: pending"}"#
    );
    let recovered = failure(Some(Ok(Box::new(ManagedServerOutcome::External))));
    assert_eq!(
        serde_json::to_string(&recovered).unwrap(),
        r#"{"code":"DESKTOP_UPDATE_SHUTDOWN_FAILED","message":"Cannot establish terminal managed-backend ownership before update: pending","recovery":{"kind":"external"}}"#
    );
}
