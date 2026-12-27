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
        observe_server_process, prepare_server, start_prepared_server, stop_server,
        stop_server_state, with_prepared_server, Server, StopPolicy,
        SERVER_HEALTH_READINESS_TIMEOUT,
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

// Only the final exit event owns shutdown. A quit request can still be cancelled.
pub(crate) fn handle_application_event<R: Runtime>(app: &AppHandle<R>, event: tauri::RunEvent) {
    if let tauri::RunEvent::Exit = event {
        stop_server(app);
    }
}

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

mod archive;
use archive::regular_member;
pub(crate) use archive::{archive_database_files, DatabaseArchiveReceipt};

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
    let data_dir = overlay_runtime_paths(app)?.data_dir;
    let pending = data_dir.join("recovery-backups/pending.json");
    if regular_member(&pending)? {
        *stage = StartupStage::HealthFailure(StartupFailureDetails {
            failure_kind: Some(StartupFailureKind::DatabaseMigrationBlocked),
            error_code: Some("DATABASE_ARCHIVE_PENDING".into()),
            database_path: Some(
                data_dir
                    .join("opencorvus.db")
                    .to_string_lossy()
                    .into_owned(),
            ),
            backup_path: Some(pending.to_string_lossy().into_owned()),
        });
        return Err(locale
            .text(
                "Database archival was interrupted. Confirm archival to resume.",
                "数据库归档中断，请确认归档以继续。",
            )
            .into());
    }
    {
        // A queued retry or tray request can outlive the window that initiated it.
        // with_prepared_server reacquires this same admission guard before publication.
        let _operation = server.operation()?;
        if intent == StartupIntent::Initial {
            if let Some(info) = observe_server_process(&server).current_server_info()? {
                return Ok(info);
            }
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
    let mut spawned_launch = None;
    let locale = startup_locale(&settings);
    let result = settings.and_then(|settings| {
        if settings.is_some_and(|saved| !saved.auto_server) {
            stage = StartupStage::Stop;
            server.retire_for_external()?.outcome?;
            return Ok(ManagedServerOutcome::External);
        }
        let mut report = |progress| {
            if let Some(report) = &mut report_progress {
                report(progress);
            }
        };
        // The startup worker serializes launches. Reattaching to the same
        // occurrence never grants this attempt authority to force-stop it.
        let previous = server.launch_identity()?;
        let info = start(&mut stage, &mut report)?;
        if previous.as_ref() != Some(&info.occurrence_id) {
            spawned_launch = Some(info.occurrence_id.clone());
        }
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
    // Health probes and payload extraction run outside this lock. If exit
    // won admission, retire without publishing a failure for the closed window.
    let _operation = server.operation()?;
    let outcome = result.unwrap_or_else(|mut detail| {
        let recovery = if let Some(launch) = spawned_launch {
            match server.rollback_startup(&launch) {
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

    // The document reconciles the snapshot after receiving the new id.
    // Even a failed spawn must return that id so a retry can name it.
    fn start_worker(
        &self,
        retry_of: Option<u64>,
        spawn: impl FnOnce(u64) -> std::io::Result<()>,
        on_failure: impl FnOnce(StartupEvent),
    ) -> Result<u64, String> {
        let id = self.begin(retry_of)?;
        if let Err(error) = spawn(id) {
            let progress =
                StartupProgress::failed(0, 0, format!("[startup_spawn_failed] {error}"), None);
            if let Some(event) = self.publish(id, progress, None)? {
                on_failure(event);
            }
        }
        Ok(id)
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

fn emit_startup_event<R: Runtime>(app: &AppHandle<R>, event: StartupEvent) {
    let id = event.attempt_id;
    if let Err(err) = app.emit(STARTUP_PROGRESS_EVENT, event) {
        eprintln!("overlay: [startup_emit_failed] attempt={id} {err}");
    }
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
        Ok(Some(event)) => emit_startup_event(app, event),
        Ok(None) => (),
        Err(err) => eprintln!("overlay: [startup_snapshot_failed] attempt={id} {err}"),
    }
}

// The worker serializes preparation, replacement and health admission. The
// document observes the result of its own attempt, even if a prior owner lives.
pub(crate) fn run_startup_locked<R: Runtime>(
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
    let snapshot = app.state::<StartupSnapshot>();
    let intent = if retry_of.is_some() {
        StartupIntent::Retry
    } else {
        StartupIntent::Initial
    };
    snapshot.start_worker(
        retry_of,
        |id| {
            let app = app.clone();
            thread::Builder::new()
                .name("overlay-startup".into())
                .spawn(move || {
                    if let Err(error) = execute_startup(&app, intent, Some(id)) {
                        if app.state::<Server>().shutdown_requested() {
                            return;
                        }
                        eprintln!("overlay: [startup_worker_failed] attempt={id} {error}");
                        if app.state::<StartupSnapshot>().read(id).is_ok() {
                            if let Some(window) = app.get_webview_window("main") {
                                show_window(&window);
                            }
                        }
                        emit_startup_progress(
                            &app,
                            id,
                            StartupProgress::failed(0, 0, error, None),
                            None,
                        );
                    }
                })
                .map(|_| ())
        },
        |event| {
            emit_startup_event(&app, event);
            if let Some(window) = app.get_webview_window("main") {
                show_window(&window);
            }
        },
    )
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
    Shutdown {
        detail: String,
        recovery: Option<Result<Box<ManagedServerOutcome>, String>>,
    },
    Install {
        detail: String,
        recovery: Result<Box<ManagedServerOutcome>, String>,
    },
}

impl InstallFailure {
    fn before_retirement(detail: String) -> Self {
        Self::Shutdown {
            detail,
            recovery: None,
        }
    }
}

fn install_after_retirement(
    server: &Server,
    install: impl FnOnce() -> Result<(), String>,
    recover: impl FnOnce() -> Result<ManagedServerOutcome, String>,
) -> Result<(), InstallFailure> {
    let retirement = server
        .retire_for_external()
        .map_err(InstallFailure::before_retirement)?;
    if let Err(detail) = retirement.outcome {
        return Err(InstallFailure::Shutdown {
            detail,
            recovery: retirement.retired.then(|| recover().map(Box::new)),
        });
    }
    install().map_err(|detail| InstallFailure::Install {
        detail,
        recovery: recover().map(Box::new),
    })
}

pub(crate) fn install_with_recovery<R: Runtime>(
    app: &AppHandle<R>,
    install: impl FnOnce() -> Result<(), String>,
) -> Result<std::convert::Infallible, InstallFailure> {
    let server = app.state::<Server>();
    let _worker = server
        .worker
        .acquire()
        .map_err(InstallFailure::before_retirement)?;
    install_after_retirement(&server, install, || {
        run_startup_locked(app, StartupIntent::UpdateRecovery, None)
    })?;
    app.restart()
}

#[test]
fn update_recovers_after_physical_exit_with_pending_evidence() {
    use crate::supervisor::tests::{exit_live_child, with_live_child};
    with_live_child(43320, |server, info, launch| {
        let worker = server.worker.acquire().unwrap();
        server
            .record_attempt(&ManagedServerOutcome::Ready(info))
            .unwrap();
        fs::write(&launch.shutdown_request_path, "{").unwrap();
        exit_live_child(server);
        with_live_child(43321, |replacement, info, _| {
            let ready = ManagedServerOutcome::Ready(info);
            let failure = install_after_retirement(
                server,
                || panic!("terminal evidence is pending"),
                || {
                    let _operation = server.operation()?;
                    server.admit_test_replacement(replacement, &ready)?;
                    Ok(ready.clone())
                },
            );
            let Err(InstallFailure::Shutdown {
                detail,
                recovery: Some(Ok(outcome)),
            }) = failure
            else {
                panic!("expected recovered shutdown failure")
            };
            assert!(detail.contains("terminal_evidence_pending"));
            assert_eq!(*outcome, ready);
            drop(worker);
            assert_eq!(server.current_outcome(), Ok(ready));
            exit_live_child(server);
        });
    });
}

#[test]
fn refused_update_preserves_the_admitted_launch() {
    use crate::{
        contracts::LOCAL_SERVER_HOST,
        process_http::tests::{http_response, respond_once},
        supervisor::tests::with_live_child,
    };
    let listener = std::net::TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
    with_live_child(listener.local_addr().unwrap().port(), |server, info, _| {
        let ready = ManagedServerOutcome::Ready(info);
        server.record_attempt(&ready).unwrap();
        let reply = respond_once(listener, http_response("409 Conflict", r#"{"ok":false}"#));
        let worker = server.worker.acquire().unwrap();
        let result = install_after_retirement(
            server,
            || panic!("shutdown was refused"),
            || panic!("the original launch is still live"),
        );
        drop(worker);
        reply.join().unwrap();
        let Err(InstallFailure::Shutdown {
            detail,
            recovery: None,
        }) = result
        else {
            panic!("expected a refused shutdown")
        };
        assert_eq!(
            detail,
            "shutdown refused: HTTP 409: supervisor occurrence identity mismatch"
        );
        assert_eq!(server.current_outcome(), Ok(ready));
    });
}

#[test]
fn failed_reattachment_preserves_the_admitted_occurrence() {
    crate::supervisor::tests::with_live_child(43318, |server, info, launch| {
        let admitted = ManagedServerOutcome::Ready(info.clone());
        server.record_attempt(&admitted).unwrap();
        fs::write(
            launch.startup_receipt_path(),
            serde_json::json!({
                "schemaVersion": 1, "occurrenceID": launch.id, "outcome": "failed",
                "error": "readiness failed"
            })
            .to_string(),
        )
        .unwrap();
        let outcome = start_configured_server(
            server,
            Ok(None),
            |_| Ok(info),
            |_| Ok(launch.sidecar_log_path.clone()),
        )
        .unwrap();
        let ManagedServerOutcome::Failed(failure) = outcome else {
            panic!("expected a failed health probe")
        };
        assert_eq!(failure.recovery, StartupRecovery::NotRequired);
        assert_eq!(server.current_outcome(), Ok(admitted));
    });
}

#[cfg(test)]
#[path = "lifecycle_tests.rs"]
mod lifecycle_tests;
