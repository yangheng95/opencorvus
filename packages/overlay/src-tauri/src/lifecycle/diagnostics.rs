use crate::{
    contracts::{ManagedStartupFailure, NativeLocale, StartupRecovery, StartupStage},
    paths::overlay_runtime_paths,
};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

pub(super) const OVERLAY_STARTUP_LOG_MAX_BYTES: u64 = 512 * 1024;

pub(super) fn append_overlay_startup_diagnostic(
    dir: &Path,
    message: &str,
) -> Result<PathBuf, String> {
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

pub(super) fn startup_failure_diagnostic_message(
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

pub(super) fn surface_startup_failure<R: Runtime>(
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
