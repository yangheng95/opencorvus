use crate::{
    contracts::{
        ManagedServerOutcome, ManagedStartupFailure, NativeLocale, OverlayServerInfo,
        StartupProgress, StartupRecovery, StartupStage, STARTUP_PROGRESS_EVENT,
    },
    paths::overlay_runtime_paths,
    payload::embedded_payload_total_bytes,
    settings::{load_overlay_settings, overlay_settings_path, OverlaySettings},
    supervisor::{
        observe_server_process, prepare_server, start_prepared_server, stop_server_state,
        wait_for_server_health, with_prepared_server, Server, StopPolicy,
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
use tauri_plugin_notification::NotificationExt;

fn append_overlay_startup_diagnostic<R: Runtime>(
    app: &AppHandle<R>,
    message: &str,
) -> Result<PathBuf, String> {
    let paths = overlay_runtime_paths(app)?;
    let dir = paths.log_dir;
    fs::create_dir_all(&dir).map_err(|err| {
        format!(
            "cannot create overlay startup diagnostic directory {}: {err}",
            dir.to_string_lossy()
        )
    })?;
    let path = dir.join("overlay-startup.log");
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
    file.write_all(entry.as_bytes()).map_err(|err| {
        format!(
            "cannot write overlay startup diagnostic log {}: {err}",
            path.to_string_lossy()
        )
    })?;
    Ok(path)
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
        StartupStage::Health => locale.text("Backend health check failed", "后端健康检查失败"),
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
    if let Err(err) = app
        .notification()
        .builder()
        .title(title)
        .body(locale.text(
            "Open the error dialog for backend diagnostics.",
            "请查看错误对话框中的后端诊断信息。",
        ))
        .large_body(details.clone())
        .show()
    {
        let retry = format!("native notification failed: {err}\n\n{details}");
        if let Err(write_error) = append_overlay_startup_diagnostic(app, &retry) {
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
        let _operation = server.operation.lock().unwrap();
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
        .map(|saved| NativeLocale::from_saved(&saved.locale))
        .unwrap_or_default()
}

pub(crate) fn start_configured_server(
    server: &Server,
    receipt: &mut Option<ManagedServerOutcome>,
    settings: Result<Option<OverlaySettings>, String>,
    start: impl FnOnce(&mut StartupStage) -> Result<OverlayServerInfo, String>,
    diagnose: impl FnOnce(&str) -> Result<PathBuf, String>,
) -> ManagedServerOutcome {
    static NEXT_EXECUTION: AtomicU64 = AtomicU64::new(1);
    let execution_id = format!(
        "{}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
        NEXT_EXECUTION.fetch_add(1, Ordering::Relaxed)
    );
    let mut stage = StartupStage::Settings;
    let locale = startup_locale(&settings);
    let result = settings.and_then(|settings| {
        if settings.is_some_and(|saved| !saved.auto_server) {
            return Ok(ManagedServerOutcome::External);
        }
        let info = start(&mut stage)?;
        stage = StartupStage::Health;
        wait_for_server_health(server, info, SERVER_HEALTH_READINESS_TIMEOUT)
            .map(ManagedServerOutcome::Ready)
    });
    let outcome = result.unwrap_or_else(|mut detail| {
        let recovery = if stage == StartupStage::Health {
            let _operation = server.operation.lock().unwrap();
            match stop_server_state(server, StopPolicy::FailedStartup) {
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
            stage,
            detail,
            log_path,
            recovery,
        })
    });
    *receipt = Some(outcome.clone());
    outcome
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
            failure.log_path.as_deref().map(Path::new),
        ),
    }
}

#[derive(Clone, Serialize)]
pub(crate) struct StartupEvent {
    generation: u64,
    #[serde(flatten)]
    progress: StartupProgress,
    #[serde(skip_serializing_if = "Option::is_none")]
    outcome: Option<ManagedServerOutcome>,
}

#[derive(Default)]
pub(crate) struct StartupSnapshot(std::sync::Mutex<Option<StartupEvent>>);

impl StartupSnapshot {
    fn publish(
        &self,
        progress: StartupProgress,
        outcome: Option<&ManagedServerOutcome>,
    ) -> StartupEvent {
        let mut latest = self.0.lock().unwrap();
        let generation = latest.as_ref().map_or(1, |event| event.generation + 1);
        let event = StartupEvent {
            generation,
            progress,
            outcome: outcome.cloned(),
        };
        *latest = Some(event.clone());
        event
    }
}

#[tauri::command]
pub(crate) fn overlay_startup_snapshot(
    state: tauri::State<'_, StartupSnapshot>,
) -> Option<StartupEvent> {
    state.0.lock().unwrap().clone()
}

fn emit_startup_progress<R: Runtime>(
    app: &AppHandle<R>,
    progress: StartupProgress,
    outcome: Option<&ManagedServerOutcome>,
) {
    let event = app.state::<StartupSnapshot>().publish(progress, outcome);
    if let Err(err) = app.emit(STARTUP_PROGRESS_EVENT, event) {
        eprintln!("overlay: failed to emit startup progress: {err}");
    }
}

// Called only with the worker's exclusive receipt. This covers preparation, process
// replacement, health confirmation, diagnostics, and publication in one order.
fn run_startup_locked<R: Runtime>(
    app: &AppHandle<R>,
    receipt: &mut Option<ManagedServerOutcome>,
    intent: StartupIntent,
) -> ManagedServerOutcome {
    let server = app.state::<Server>();
    let settings = overlay_settings_path(app).and_then(|path| load_overlay_settings(&path));
    let locale = startup_locale(&settings);
    let startup = matches!(intent, StartupIntent::Initial | StartupIntent::Retry);
    let mut completed_bytes = 0;
    let reveal = Once::new();
    let show = || {
        reveal.call_once(|| {
            if let Some(window) = app.get_webview_window("main") {
                show_window(&window);
            }
        })
    };
    let outcome = start_configured_server(
        &server,
        receipt,
        settings,
        |stage| {
            launch_managed(app, intent, stage, locale, &mut |progress| {
                if startup {
                    show();
                    completed_bytes = progress.completed_bytes;
                    emit_startup_progress(app, progress, None);
                }
            })
        },
        |detail| append_overlay_startup_diagnostic(app, detail),
    );
    if startup {
        show();
        let progress = terminal_progress(
            &outcome,
            locale,
            completed_bytes,
            embedded_payload_total_bytes(),
        );
        emit_startup_progress(app, progress, receipt.as_ref());
    }
    if startup || intent == StartupIntent::Tray {
        if let ManagedServerOutcome::Failed(failure) = &outcome {
            surface_startup_failure(app, locale, failure);
        }
    }
    outcome
}

pub(crate) fn execute_startup<R: Runtime>(
    app: &AppHandle<R>,
    intent: StartupIntent,
) -> ManagedServerOutcome {
    app.state::<Server>()
        .worker
        .execute(|receipt| run_startup_locked(app, receipt, intent))
}

pub(crate) fn spawn_startup_worker<R: Runtime>(app: AppHandle<R>, intent: StartupIntent) {
    thread::spawn(move || {
        let outcome = execute_startup(&app, intent);
        if intent == StartupIntent::Tray && matches!(outcome, ManagedServerOutcome::Ready(_)) {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.reload();
                show_window(&window);
            }
        }
    });
}

pub(crate) enum InstallFailure {
    Shutdown(String),
    Install {
        detail: String,
        recovery: ManagedServerOutcome,
    },
}

pub(crate) fn install_with_recovery<R: Runtime>(
    app: &AppHandle<R>,
    install: impl FnOnce() -> Result<(), String>,
) -> Result<(), InstallFailure> {
    let server = app.state::<Server>();
    server.worker.execute(|receipt| {
        {
            let _operation = server.operation.lock().unwrap();
            stop_server_state(&server, StopPolicy::Replacement)
                .and_then(|receipt| receipt.require_clean())
                .map_err(InstallFailure::Shutdown)?;
        }
        *receipt = None;
        install().map_err(|detail| InstallFailure::Install {
            detail,
            recovery: run_startup_locked(app, receipt, StartupIntent::UpdateRecovery),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_failure_diagnostic_exposes_log_write_failure() {
        let outcome = start_configured_server(
            &Server::default(),
            &mut None,
            Err("path resolution failed".into()),
            |_| unreachable!(),
            |_| Err("app_log_dir unavailable".into()),
        );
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
            &mut None,
            Ok(None),
            |stage| {
                *stage = StartupStage::Spawn;
                Err("OS error 2".into())
            },
            |_| Ok("startup.log".into()),
        );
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
    fn latest_startup_generation_survives_late_subscription() {
        let snapshot = StartupSnapshot::default();
        let first = snapshot.publish(StartupProgress::starting(10, NativeLocale::EnUs), None);
        let ready = snapshot.publish(
            StartupProgress::ready(10, "ready"),
            Some(&ManagedServerOutcome::External),
        );
        let stored = snapshot.0.lock().unwrap().clone().unwrap();
        assert_eq!(
            (first.generation, ready.generation, stored.generation),
            (1, 2, 2)
        );
        assert_eq!(
            serde_json::to_value(&stored).unwrap(),
            serde_json::to_value(&ready).unwrap()
        );
    }

    #[test]
    fn health_failure_publishes_one_receipt_to_startup_and_readers() {
        let server = Server::default();
        let event = server.worker.execute(|receipt| {
            // No live child owns this address. The real health observer must fail before publication.
            let outcome = start_configured_server(
                &server,
                receipt,
                Ok(None),
                |_| {
                    Ok(OverlayServerInfo {
                        url: "http://127.0.0.1:7878".into(),
                        port: 7878,
                        pid: Some(42),
                        sidecar_log_path: None,
                    })
                },
                |_| Ok("startup.log".into()),
            );
            serde_json::to_value(StartupSnapshot::default().publish(
                terminal_progress(&outcome, NativeLocale::EnUs, 100, 100),
                receipt.as_ref(),
            ))
            .unwrap()
        });
        let queried = server.worker.confirmed().unwrap();
        assert_eq!(event["phase"], "failed");
        assert_eq!(event["outcome"], serde_json::to_value(&queried).unwrap());
        assert_eq!(event["outcome"]["value"]["stage"], "health");
        assert_eq!(event["outcome"]["value"]["recovery"]["kind"], "stopped");
        assert_eq!(server.worker.confirmed(), Ok(queried));
    }
}
