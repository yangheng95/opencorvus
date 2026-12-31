use crate::{
    contracts::{
        ManagedServerOutcome, ManagedStartupFailure, NativeLocale, OverlayServerInfo,
        StartupFailureDetails, StartupFailureKind, StartupProgress, StartupRecovery, StartupStage,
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
#[cfg(test)]
use std::{fs, path::Path};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Once,
    },
    thread,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, Runtime};

// Only the final exit event owns shutdown. A quit request can still be cancelled.
pub(crate) fn handle_application_event<R: Runtime>(app: &AppHandle<R>, event: tauri::RunEvent) {
    if let tauri::RunEvent::Exit = event {
        stop_server(app);
    }
}

mod archive;
mod diagnostics;
mod install;
mod snapshot;

use archive::regular_member;
pub(crate) use archive::{archive_database_files, DatabaseArchiveReceipt};
#[cfg(test)]
use diagnostics::OVERLAY_STARTUP_LOG_MAX_BYTES;
use diagnostics::{
    append_overlay_startup_diagnostic, startup_failure_diagnostic_message, surface_startup_failure,
};
pub(crate) use install::{install_with_recovery, InstallFailure};
pub(crate) use snapshot::StartupSnapshot;
use snapshot::{emit_startup_event, emit_startup_progress, StartupEvent};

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

#[tauri::command]
pub(crate) fn overlay_startup_snapshot(
    state: tauri::State<'_, StartupSnapshot>,
    attempt_id: u64,
) -> Result<Option<StartupEvent>, String> {
    state.read(attempt_id)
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
    let app = webview.app_handle().clone();
    let snapshot = app.state::<StartupSnapshot>();
    if webview.label() != "main" {
        if retry_of.is_none() && crate::window::is_workbench(webview.label()) {
            return snapshot.current_attempt();
        }
        return Err("Only the main document can initialize the managed backend".into());
    }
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
