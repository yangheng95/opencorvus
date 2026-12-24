use crate::{
    contracts::{
        ManagedServerOutcome, ManagedStartupFailure, NativeLocale, OverlayServerInfo,
        StartupFailureDetails, StartupFailureKind, StartupProgress, StartupRecovery, StartupStage,
        STARTUP_PROGRESS_EVENT,
    },
    paths::overlay_runtime_paths,
    payload::embedded_payload_total_bytes,
    settings::{load_overlay_settings, overlay_settings_path, OverlaySettings},
    supervisor::{
        observe_server_process, prepare_server, start_prepared_server, stop_server_state,
        with_prepared_server, Server, StopPolicy, SERVER_HEALTH_READINESS_TIMEOUT,
    },
    window::show_window,
};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Once,
    },
    thread,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

const OVERLAY_STARTUP_LOG_MAX_BYTES: u64 = 512 * 1024;

fn append_overlay_startup_diagnostic(dir: &Path, message: &str) -> Result<PathBuf, String> {
    crate::paths::ensure_private_dir(dir).map_err(|err| {
        format!(
            "cannot create overlay startup diagnostic directory {}: {err}",
            dir.to_string_lossy()
        )
    })?;
    let path = dir.join("overlay-startup.log");
    if fs::metadata(&path).is_ok_and(|meta| meta.len() >= OVERLAY_STARTUP_LOG_MAX_BYTES) {
        // Replace the previous generation when possible. A locked log must still accept diagnostics.
        if let Err(error) = fs::rename(&path, dir.join("overlay-startup.prev.log")) {
            eprintln!("overlay: cannot rotate startup log: {error}");
        }
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|err| format!("system clock is before Unix epoch: {err}"))?
        .as_secs();
    let entry = format!("[{secs}] {message}\n\n");
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|err| {
            format!(
                "cannot open overlay startup diagnostic log {}: {err}",
                path.to_string_lossy()
            )
        })?;
    crate::paths::harden_private_file(&path).map_err(|err| {
        format!(
            "cannot harden overlay startup diagnostic log {}: {err}",
            path.to_string_lossy()
        )
    })?;
    file.write_all(entry.as_bytes()).map_err(|err| {
        format!(
            "cannot write overlay startup diagnostic log {}: {err}",
            path.to_string_lossy()
        )
    })?;
    Ok(path)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DatabaseArchiveReceipt {
    pub(crate) archive_dir: String,
    pub(crate) moved_files: Vec<String>,
}

fn create_archive_dir(data_dir: &Path) -> Result<PathBuf, String> {
    let root = data_dir.join("recovery-backups");
    match fs::create_dir(&root) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let actual = root.canonicalize().map_err(|error| error.to_string())?;
            if actual
                != data_dir
                    .canonicalize()
                    .map_err(|error| error.to_string())?
                    .join("recovery-backups")
            {
                return Err("Recovery directory must be inside the data directory".into());
            }
        }
        Err(error) => return Err(format!("Cannot create recovery directory: {error}")),
    }
    crate::paths::ensure_private_dir(&root).map_err(|error| error.to_string())?;
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_millis();
    let name = format!("opencorvus.db.archived.{timestamp}");
    let mut dir = root.join(&name);
    for suffix in 1.. {
        match fs::create_dir(&dir) {
            Ok(()) => break,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                dir = root.join(format!("{name}.{suffix}"));
            }
            Err(error) => return Err(format!("Cannot create database archive: {error}")),
        }
    }
    crate::paths::ensure_private_dir(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

pub(crate) fn archive_database_files(data_dir: &Path) -> Result<DatabaseArchiveReceipt, String> {
    let mut files = Vec::new();
    for name in [
        "opencorvus.db",
        "opencorvus.db-wal",
        "opencorvus.db-shm",
        "opencorvus.db-journal",
    ] {
        match fs::symlink_metadata(data_dir.join(name)) {
            Ok(meta) if meta.is_file() => files.push(name),
            Ok(_) => return Err(format!("Expected a regular database file: {name}")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Cannot inspect {name}: {error}")),
        }
    }
    if files.is_empty() {
        return Err("No database file found to archive".into());
    }
    let dir = create_archive_dir(data_dir)?;
    for (index, name) in files.iter().enumerate() {
        if let Err(error) = fs::rename(data_dir.join(name), dir.join(name)) {
            let mut detail = format!("Cannot archive {name}: {error}");
            for moved in files[..index].iter().rev() {
                let original = data_dir.join(moved);
                // Never replace a database recreated by a different process during rollback.
                let restored = match fs::symlink_metadata(&original) {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                        fs::rename(dir.join(moved), original)
                    }
                    Err(e) => Err(e),
                    Ok(_) => Err(std::io::ErrorKind::AlreadyExists.into()),
                };
                if let Err(error) = restored {
                    detail.push_str(&format!(
                        "\nCannot restore {moved} from {}: {error}",
                        dir.display()
                    ));
                }
            }
            let _ = fs::remove_dir(&dir);
            return Err(detail);
        }
    }
    Ok(DatabaseArchiveReceipt {
        archive_dir: dir.to_string_lossy().into_owned(),
        moved_files: files.into_iter().map(String::from).collect(),
    })
}

fn startup_failure_diagnostic_message(
    locale: NativeLocale,
    failure: &ManagedStartupFailure,
) -> String {
    let stage = match failure.stage {
        StartupStage::Settings => locale.text("Cannot load backend settings", "无法读取后端设置"),
        StartupStage::Prepare => {
            locale.text("Cannot prepare the embedded backend", "无法准备内置后端")
        }
        StartupStage::Stop => {
            locale.text("Cannot stop the previous backend", "无法停止上一个后端进程")
        }
        StartupStage::Spawn => locale.text("Cannot start the backend process", "无法启动后端进程"),
        StartupStage::Health | StartupStage::HealthFailure(_) => {
            locale.text("Backend health check failed", "后端健康检查失败")
        }
    };
    let mut details = format!("{stage}\n\n{}", failure.detail);
    if let StartupRecovery::Failed { detail } = &failure.recovery {
        details.push_str(&format!(
            "\n\n{}: {detail}",
            locale.text("Backend cleanup failed", "清理后端进程失败")
        ));
    }
    if let Some(path) = &failure.log_path {
        details.push_str(&format!(
            "\n\n{}: {path}",
            locale.text("Overlay diagnostic log", "桌面端诊断日志")
        ));
    }
    details
}

fn surface_startup_failure<R: Runtime>(
    app: &AppHandle<R>,
    locale: NativeLocale,
    failure: &ManagedStartupFailure,
) {
    let details = startup_failure_diagnostic_message(locale, failure);
    let title = locale.text(
        "OpenCorvus backend failed to start",
        "OpenCorvus 后端启动失败",
    );
    eprintln!("overlay: {}: {details}", failure.execution_id);
    if let Err(err) = crate::notification::send_overlay_system_notification(
        app,
        title,
        Some(locale.text(
            "Open the error dialog for backend diagnostics.",
            "请查看错误对话框中的后端诊断信息。",
        )),
    ) {
        let retry = format!("native notification failed: {err}\n\n{details}");
        if let Err(write_error) = overlay_runtime_paths(app)
            .and_then(|paths| append_overlay_startup_diagnostic(&paths.log_dir, &retry))
        {
            eprintln!("overlay: cannot persist notification failure: {write_error}");
        }
    }
    app.dialog()
        .message(details)
        .title(title)
        .kind(MessageDialogKind::Error)
        .show(|_| {});
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum StartupIntent {
    Initial,
    Retry,
    Manual,
    Tray,
    UpdateRecovery,
}

fn launch_managed<R: Runtime>(
    app: &AppHandle<R>,
    intent: StartupIntent,
    stage: &mut StartupStage,
    locale: NativeLocale,
    report_progress: &mut dyn FnMut(StartupProgress),
) -> Result<OverlayServerInfo, String> {
    let server = app.state::<Server>();
    *stage = StartupStage::Prepare;
    if intent == StartupIntent::Initial {
        let _operation = server.operation()?;
        if let Some(info) = observe_server_process(&server).current_server_info()? {
            return Ok(info);
        }
    }
    with_prepared_server(
        &server,
        report_progress,
        |progress| prepare_server(app, locale, progress),
        |progress, prepared| {
            *stage = StartupStage::Stop;
            stop_server_state(&server, StopPolicy::Replacement)?.require_clean()?;
            *stage = StartupStage::Spawn;
            start_prepared_server(app, prepared, locale, progress)
        },
    )
}

fn startup_locale(settings: &Result<Option<OverlaySettings>, String>) -> NativeLocale {
    settings
        .as_ref()
        .ok()
        .and_then(Option::as_ref)
        .map(|saved| saved.locale)
        .unwrap_or_default()
}

#[cfg(test)]
pub(crate) fn start_configured_server(
    server: &Server,
    settings: Result<Option<OverlaySettings>, String>,
    start: impl FnOnce(&mut StartupStage) -> Result<OverlayServerInfo, String>,
    diagnose: impl FnOnce(&str) -> Result<PathBuf, String>,
) -> Result<ManagedServerOutcome, String> {
    start_configured_server_with_progress(server, settings, |stage, _| start(stage), diagnose, None)
}

pub(crate) fn start_configured_server_with_progress(
    server: &Server,
    settings: Result<Option<OverlaySettings>, String>,
    start: impl FnOnce(
        &mut StartupStage,
        &mut dyn FnMut(StartupProgress),
    ) -> Result<OverlayServerInfo, String>,
    diagnose: impl FnOnce(&str) -> Result<PathBuf, String>,
    mut report_progress: Option<&mut dyn FnMut(StartupProgress)>,
) -> Result<ManagedServerOutcome, String> {
    static NEXT_EXECUTION: AtomicU64 = AtomicU64::new(1);
    let execution_id = format!(
        "{}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| format!("[startup_clock_failed] {error}"))?
            .as_millis(),
        NEXT_EXECUTION.fetch_add(1, Ordering::Relaxed)
    );
    let mut stage = StartupStage::Settings;
    let mut health_failure = None;
    let locale = startup_locale(&settings);
    let result = settings.and_then(|settings| {
        if settings.is_some_and(|saved| !saved.auto_server) {
            stage = StartupStage::Stop;
            server.retire_for_external()?;
            return Ok(ManagedServerOutcome::External);
        }
        let mut report = |progress| {
            if let Some(report) = &mut report_progress {
                report(progress);
            }
        };
        let info = start(&mut stage, &mut report)?;
        stage = StartupStage::Health;
        server
            .wait_for_startup(
                info,
                SERVER_HEALTH_READINESS_TIMEOUT,
                locale,
                embedded_payload_total_bytes(),
                &mut report,
            )
            .map(ManagedServerOutcome::Ready)
            .map_err(|failure| {
                health_failure = Some(StartupFailureDetails {
                    failure_kind: Some(failure.failure_kind),
                    error_code: failure.error_code,
                    database_path: failure.database_path,
                    backup_path: failure.backup_path,
                });
                failure.detail
            })
    });
    let outcome = result.unwrap_or_else(|mut detail| {
        let recovery = if stage == StartupStage::Health {
            match server
                .operation()
                .and_then(|_guard| stop_server_state(server, StopPolicy::FailedStartup))
            {
                Ok(_) => StartupRecovery::Stopped,
                Err(detail) => StartupRecovery::Failed { detail },
            }
        } else {
            StartupRecovery::NotRequired
        };
        let log_path = match diagnose(&format!(
            "{execution_id} {stage:?}: {detail}\nrecovery: {recovery:?}"
        )) {
            Ok(path) => Some(path.to_string_lossy().into_owned()),
            Err(error) => {
                detail.push_str(&format!(
                    "\n{}: {error}",
                    locale.text(
                        "overlay diagnostic log unavailable",
                        "无法写入桌面端诊断日志"
                    )
                ));
                None
            }
        };
        ManagedServerOutcome::Failed(ManagedStartupFailure {
            execution_id,
            stage: health_failure
                .map(StartupStage::HealthFailure)
                .unwrap_or(stage),
            detail,
            log_path,
            recovery,
        })
    });
    server.record_attempt(&outcome)?;
    Ok(outcome)
}

pub(crate) fn terminal_progress(
    outcome: &ManagedServerOutcome,
    locale: NativeLocale,
    completed_bytes: u64,
    total_bytes: u64,
) -> StartupProgress {
    match outcome {
        ManagedServerOutcome::Ready(_) => {
            StartupProgress::ready(total_bytes, locale.text("Backend ready", "后端已就绪"))
        }
        ManagedServerOutcome::External => StartupProgress::ready(
            0,
            locale.text("External server connection mode", "正在连接外部服务器"),
        ),
        ManagedServerOutcome::Failed(failure) => StartupProgress::failed(
            completed_bytes,
            total_bytes,
            startup_failure_diagnostic_message(locale, failure),
            Some(failure),
        ),
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupEvent {
    attempt_id: u64,
    generation: u64,
    #[serde(flatten)]
    progress: StartupProgress,
    #[serde(skip_serializing_if = "Option::is_none")]
    outcome: Option<ManagedServerOutcome>,
}

#[derive(Default)]
struct StartupAttempt {
    id: u64,
    latest: Option<StartupEvent>,
}

#[derive(Default)]
pub(crate) struct StartupSnapshot(std::sync::Mutex<StartupAttempt>);

impl StartupSnapshot {
    fn begin(&self, retry_of: Option<u64>) -> Result<u64, String> {
        let mut current = crate::lock_state(&self.0, "startup snapshot")?;
        if retry_of.is_some_and(|id| id != current.id) {
            return Err("Startup retry belongs to a retired document".into());
        }
        current.id += 1;
        current.latest = None;
        Ok(current.id)
    }

    fn read(&self, id: u64) -> Result<Option<StartupEvent>, String> {
        let current = crate::lock_state(&self.0, "startup snapshot")?;
        if current.id != id {
            return Err("Startup attempt superseded".into());
        }
        Ok(current.latest.clone())
    }

    pub(crate) fn require_archive_attempt(&self, id: u64) -> Result<(), String> {
        match self
            .read(id)?
            .and_then(|event| event.progress.failure.failure_kind)
        {
            Some(
                StartupFailureKind::DatabaseMigrationBlocked | StartupFailureKind::DatabaseCorrupt,
            ) => Ok(()),
            _ => Err("This startup attempt is not eligible for database archival".into()),
        }
    }

    fn publish(
        &self,
        attempt_id: u64,
        progress: StartupProgress,
        outcome: Option<&ManagedServerOutcome>,
    ) -> Result<Option<StartupEvent>, String> {
        let mut current = crate::lock_state(&self.0, "startup snapshot")?;
        if current.id != attempt_id {
            return Ok(None);
        }
        let event = StartupEvent {
            attempt_id,
            generation: current
                .latest
                .as_ref()
                .map_or(1, |event| event.generation + 1),
            progress,
            outcome: outcome.cloned(),
        };
        current.latest = Some(event.clone());
        Ok(Some(event))
    }
}

#[tauri::command]
pub(crate) fn overlay_startup_snapshot(
    state: tauri::State<'_, StartupSnapshot>,
    attempt_id: u64,
) -> Result<Option<StartupEvent>, String> {
    state.read(attempt_id)
}

fn emit_startup_progress<R: Runtime>(
    app: &AppHandle<R>,
    id: u64,
    progress: StartupProgress,
    outcome: Option<&ManagedServerOutcome>,
) {
    match app
        .state::<StartupSnapshot>()
        .publish(id, progress, outcome)
    {
        Ok(Some(event)) => {
            if let Err(err) = app.emit(STARTUP_PROGRESS_EVENT, event) {
                eprintln!("overlay: [startup_emit_failed] attempt={id} {err}");
            }
        }
        Ok(None) => (),
        Err(err) => eprintln!("overlay: [startup_snapshot_failed] attempt={id} {err}"),
    }
}

// The worker serializes preparation, replacement and health admission. The
// document observes the result of its own attempt, even if a prior owner lives.
fn run_startup_locked<R: Runtime>(
    app: &AppHandle<R>,
    intent: StartupIntent,
    attempt: Option<u64>,
) -> Result<ManagedServerOutcome, String> {
    let server = app.state::<Server>();
    let settings = overlay_settings_path(app).and_then(|path| load_overlay_settings(&path));
    let locale = startup_locale(&settings);
    let mut completed_bytes = 0;
    let reveal = Once::new();
    let show = || {
        reveal.call_once(|| {
            if let Some(window) = app.get_webview_window("main") {
                show_window(&window);
            }
        })
    };
    let mut report = |progress: StartupProgress| {
        if let Some(id) = attempt {
            show();
            completed_bytes = progress.completed_bytes;
            emit_startup_progress(app, id, progress, None);
        }
    };
    let outcome = start_configured_server_with_progress(
        &server,
        settings,
        |stage, progress| launch_managed(app, intent, stage, locale, progress),
        |detail| append_overlay_startup_diagnostic(&overlay_runtime_paths(app)?.log_dir, detail),
        attempt.map(|_| &mut report as &mut dyn FnMut(StartupProgress)),
    )?;
    if let Some(id) = attempt {
        app.state::<StartupSnapshot>().read(id)?;
        show();
        let progress = terminal_progress(
            &outcome,
            locale,
            completed_bytes,
            embedded_payload_total_bytes(),
        );
        emit_startup_progress(app, id, progress, Some(&outcome));
    }
    if (attempt.is_none() && intent == StartupIntent::Tray)
        || app.get_webview_window("main").is_none()
    {
        if let ManagedServerOutcome::Failed(failure) = &outcome {
            surface_startup_failure(app, locale, failure);
        }
    }
    Ok(outcome)
}

pub(crate) fn execute_startup<R: Runtime>(
    app: &AppHandle<R>,
    intent: StartupIntent,
    attempt: Option<u64>,
) -> Result<ManagedServerOutcome, String> {
    let server = app.state::<Server>();
    let _worker = server.worker.acquire()?;
    if let Some(id) = attempt {
        app.state::<StartupSnapshot>().read(id)?;
    }
    run_startup_locked(app, intent, attempt)
}

pub(crate) fn begin_document_startup<R: Runtime>(
    webview: tauri::Webview<R>,
    retry_of: Option<u64>,
) -> Result<u64, String> {
    if webview.label() != "main" {
        return Err("Only the main document can initialize the managed backend".into());
    }
    let app = webview.app_handle().clone();
    let id = app.state::<StartupSnapshot>().begin(retry_of)?;
    let intent = if retry_of.is_some() {
        StartupIntent::Retry
    } else {
        StartupIntent::Initial
    };
    thread::Builder::new()
        .name("overlay-startup".into())
        .spawn(move || {
            if let Err(error) = execute_startup(&app, intent, Some(id)) {
                eprintln!("overlay: [startup_worker_failed] attempt={id} {error}");
                if app.state::<StartupSnapshot>().read(id).is_ok() {
                    if let Some(window) = app.get_webview_window("main") {
                        show_window(&window);
                    }
                }
                emit_startup_progress(&app, id, StartupProgress::failed(0, 0, error, None), None);
            }
        })
        .map_err(|error| format!("[startup_spawn_failed] {error}"))?;
    Ok(id)
}

pub(crate) fn restart_from_tray<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn_blocking(move || {
        match execute_startup(&app, StartupIntent::Tray, None) {
            Ok(ManagedServerOutcome::Ready(_)) => {
                if let Some(window) = app.get_webview_window("main") {
                    if let Err(error) = window.reload() {
                        eprintln!("overlay: [tray_reload_failed] {error}");
                    }
                    show_window(&window);
                } else {
                    eprintln!("overlay: [tray_reload_failed] main window unavailable");
                }
            }
            Ok(_) => (),
            Err(error) => eprintln!("overlay: [tray_restart_failed] {error}"),
        }
    });
}

pub(crate) enum InstallFailure {
    Shutdown(String),
    Install {
        detail: String,
        recovery: Result<ManagedServerOutcome, String>,
    },
}

pub(crate) fn install_with_recovery<R: Runtime>(
    app: &AppHandle<R>,
    install: impl FnOnce() -> Result<(), String>,
) -> Result<(), InstallFailure> {
    let server = app.state::<Server>();
    let _worker = server.worker.acquire().map_err(InstallFailure::Shutdown)?;
    {
        let _operation = server.operation().map_err(InstallFailure::Shutdown)?;
        stop_server_state(&server, StopPolicy::Replacement)
            .and_then(|receipt| receipt.require_clean())
            .map_err(InstallFailure::Shutdown)?;
    }
    install().map_err(|detail| InstallFailure::Install {
        detail,
        recovery: run_startup_locked(app, StartupIntent::UpdateRecovery, None),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_log_rotates_the_full_generation_before_appending() {
        let dir = tempfile::tempdir().unwrap();
        let previous = dir.path().join("overlay-startup.prev.log");
        let current = dir.path().join("overlay-startup.log");
        fs::write(&previous, b"older generation").unwrap();
        let full = vec![b'x'; OVERLAY_STARTUP_LOG_MAX_BYTES as usize];
        fs::write(&current, &full).unwrap();
        let log = append_overlay_startup_diagnostic(dir.path(), "new failure").unwrap();
        assert_eq!(log, current);
        assert_eq!(fs::read(previous).unwrap(), full);
        let entry = fs::read_to_string(log).unwrap();
        assert_eq!(entry.split_once("] ").unwrap().1, "new failure\n\n");
    }

    #[test]
    fn database_archive_preserves_the_complete_file_set_and_its_contents() {
        let data = tempfile::tempdir().unwrap();
        let names = [
            "opencorvus.db",
            "opencorvus.db-wal",
            "opencorvus.db-shm",
            "opencorvus.db-journal",
        ];
        for (i, name) in names.iter().enumerate() {
            fs::write(data.path().join(name), [i as u8, 0, 255]).unwrap();
        }
        let receipt = archive_database_files(data.path()).unwrap();
        let dir = Path::new(&receipt.archive_dir);
        let root = data.path().join("recovery-backups");
        assert_eq!(dir.parent().unwrap(), root);
        let stamp = dir
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .strip_prefix("opencorvus.db.archived.")
            .unwrap();
        assert!(stamp.parse::<u128>().unwrap() > 0);
        assert_eq!(receipt.moved_files, names);
        for (i, name) in names.iter().enumerate() {
            assert_eq!(fs::read(dir.join(name)).unwrap(), [i as u8, 0, 255]);
        }
        let inventory: Vec<_> = fs::read_dir(data.path())
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        assert_eq!(inventory, [root]);
        assert_eq!(
            archive_database_files(data.path()),
            Err("No database file found to archive".into())
        );
    }

    #[cfg(windows)]
    #[test]
    fn locked_sidecar_restores_previously_moved_database_files() {
        use std::os::windows::fs::OpenOptionsExt;

        let data = tempfile::tempdir().unwrap();
        let db = data.path().join("opencorvus.db");
        let wal = data.path().join("opencorvus.db-wal");
        fs::write(&db, b"original database").unwrap();
        fs::write(&wal, b"committed frames").unwrap();
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&wal)
            .unwrap();
        let error = archive_database_files(data.path()).unwrap_err();
        assert!(error.starts_with("Cannot archive opencorvus.db-wal:"));
        drop(lock);
        assert_eq!(fs::read(&db).unwrap(), b"original database");
        assert_eq!(fs::read(&wal).unwrap(), b"committed frames");
        assert_eq!(
            fs::read_dir(data.path().join("recovery-backups"))
                .unwrap()
                .count(),
            0
        );
        assert_eq!(
            archive_database_files(data.path()).unwrap().moved_files,
            ["opencorvus.db", "opencorvus.db-wal"]
        );
    }

    #[test]
    fn database_archival_is_bound_to_the_current_recoverable_attempt() {
        let snapshot = StartupSnapshot::default();
        for kind in [
            StartupFailureKind::DatabaseMigrationBlocked,
            StartupFailureKind::DatabaseCorrupt,
        ] {
            let id = snapshot.begin(None).unwrap();
            let outcome = ManagedServerOutcome::Failed(ManagedStartupFailure {
                execution_id: id.to_string(),
                stage: StartupStage::HealthFailure(StartupFailureDetails {
                    failure_kind: Some(kind),
                    ..Default::default()
                }),
                detail: "Database unavailable".into(),
                log_path: None,
                recovery: StartupRecovery::Stopped,
            });
            let progress = terminal_progress(&outcome, NativeLocale::EnUs, 10, 10);
            snapshot.publish(id, progress, Some(&outcome)).unwrap();
            assert_eq!(snapshot.require_archive_attempt(id), Ok(()));
            snapshot.begin(Some(id)).unwrap();
            assert_eq!(
                snapshot.require_archive_attempt(id),
                Err("Startup attempt superseded".into())
            );
        }
    }

    #[test]
    fn startup_failure_diagnostic_exposes_log_write_failure() {
        let outcome = start_configured_server(
            &Server::default(),
            Err("path resolution failed".into()),
            |_| unreachable!(),
            |_| Err("app_log_dir unavailable".into()),
        )
        .unwrap();
        let ManagedServerOutcome::Failed(failure) = outcome else {
            panic!("expected failure")
        };
        assert_eq!(failure.stage, StartupStage::Settings);
        assert_eq!(failure.recovery, StartupRecovery::NotRequired);
        assert_eq!(
            failure.detail,
            "path resolution failed\noverlay diagnostic log unavailable: app_log_dir unavailable"
        );
    }

    #[test]
    fn startup_failure_receipt_projects_localized_stage_log_and_recovery() {
        let server = Server::default();
        let result = start_configured_server(
            &server,
            Ok(None),
            |stage| {
                *stage = StartupStage::Spawn;
                Err("OS error 2".into())
            },
            |_| Ok("startup.log".into()),
        )
        .unwrap();
        let payload = serde_json::to_value(&result).unwrap();
        assert_eq!(payload["kind"], "failed");
        assert_eq!(payload["value"]["stage"], "spawn");
        assert_eq!(payload["value"]["recovery"]["kind"], "notRequired");
        assert_eq!(payload["value"]["logPath"], "startup.log");
        let zh = terminal_progress(&result, NativeLocale::ZhCn, 23, 34);
        assert_eq!(
            zh.message,
            "无法启动后端进程\n\nOS error 2\n\n桌面端诊断日志: startup.log"
        );
        let en = terminal_progress(&result, NativeLocale::EnUs, 23, 34);
        assert_eq!(
            en.message,
            "Cannot start the backend process\n\nOS error 2\n\nOverlay diagnostic log: startup.log"
        );
    }

    #[test]
    fn startup_attempt_retires_predecessor_and_its_late_publications() {
        let snapshot = StartupSnapshot::default();
        let previous = snapshot.begin(None).unwrap();
        snapshot
            .publish(
                previous,
                StartupProgress::ready(10, "ready"),
                Some(&ManagedServerOutcome::External),
            )
            .unwrap();
        let current = snapshot.begin(None).unwrap();
        assert_eq!(
            snapshot.read(previous).err().as_deref(),
            Some("Startup attempt superseded")
        );
        assert_eq!(
            snapshot
                .read(current)
                .unwrap()
                .map(|e| e.generation)
                .unwrap_or(0),
            0
        );
        snapshot
            .publish(
                current,
                StartupProgress::starting(10, NativeLocale::EnUs),
                None,
            )
            .unwrap();
        snapshot
            .publish(previous, StartupProgress::ready(10, "late"), None)
            .unwrap();
        let event = snapshot.read(current).unwrap().unwrap();
        assert_eq!(
            (
                event.attempt_id,
                event.generation,
                event.progress.phase.as_str()
            ),
            (current, 1, "starting")
        );
        let ready = snapshot
            .publish(
                current,
                StartupProgress::ready(10, "current"),
                Some(&ManagedServerOutcome::External),
            )
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::to_value(snapshot.read(current).unwrap()).unwrap(),
            serde_json::to_value(ready).unwrap()
        );
        assert_eq!(
            snapshot.begin(Some(previous)),
            Err("Startup retry belongs to a retired document".into())
        );
        let retry = snapshot.begin(Some(current)).unwrap();
        let event = snapshot
            .publish(retry, StartupProgress::failed(0, 10, "failed", None), None)
            .unwrap()
            .unwrap();
        assert_eq!(
            (
                event.attempt_id,
                event.generation,
                event.progress.phase.as_str()
            ),
            (retry, 1, "failed")
        );
    }

    #[test]
    fn health_failure_publishes_one_receipt_to_startup_and_readers() {
        let server = Server::default();
        let outcome = start_configured_server(
            &server,
            Ok(None),
            |_| {
                Ok(OverlayServerInfo {
                    url: "http://127.0.0.1:7878".into(),
                    port: 7878,
                    pid: 42,
                    occurrence_id: "launch-42".into(),
                    sidecar_log_path: None,
                })
            },
            |_| Ok("startup.log".into()),
        )
        .unwrap();
        let snapshot = StartupSnapshot::default();
        let id = snapshot.begin(None).unwrap();
        let event = serde_json::to_value(
            snapshot
                .publish(
                    id,
                    terminal_progress(&outcome, NativeLocale::EnUs, 100, 100),
                    Some(&outcome),
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(event["attemptId"], id);
        assert_eq!(event["phase"], "failed");
        assert_eq!(
            event["outcome"],
            serde_json::to_value(server.current_outcome().unwrap()).unwrap()
        );
        assert_eq!(event["outcome"]["value"]["stage"], "health");
        assert_eq!(event["outcome"]["value"]["recovery"]["kind"], "stopped");
    }
}
