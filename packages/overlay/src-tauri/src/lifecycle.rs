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

fn recovery_root(data_dir: &Path) -> Result<PathBuf, String> {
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
    Ok(root)
}

fn create_archive_dir(root: &Path) -> Result<PathBuf, String> {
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

const DATABASE_FILES: [&str; 4] = [
    "opencorvus.db",
    "opencorvus.db-wal",
    "opencorvus.db-shm",
    "opencorvus.db-journal",
];

#[derive(Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ArchiveProgress {
    attempt_id: u64,
    directory: String,
    files: Vec<String>,
    identities: Vec<ArchiveFileIdentity>,
    moved_files: Vec<String>,
}

#[derive(Serialize, serde::Deserialize, PartialEq)]
struct ArchiveFileIdentity {
    volume: u64,
    file: u64,
    length: u64,
    modified: SystemTime,
}

impl ArchiveFileIdentity {
    fn read(file: &fs::File) -> std::io::Result<Self> {
        let metadata = file.metadata()?;
        #[cfg(windows)]
        let (volume, id) = {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{
                GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
            };
            let mut info = BY_HANDLE_FILE_INFORMATION::default();
            if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
                return Err(std::io::Error::last_os_error());
            }
            (
                info.dwVolumeSerialNumber as u64,
                ((info.nFileIndexHigh as u64) << 32) | info.nFileIndexLow as u64,
            )
        };
        #[cfg(unix)]
        let (volume, id) = {
            use std::os::unix::fs::MetadataExt;
            (metadata.dev(), metadata.ino())
        };
        Ok(Self {
            volume,
            file: id,
            length: metadata.len(),
            modified: metadata.modified()?,
        })
    }
}

impl ArchiveProgress {
    fn persist(&self, root: &Path) -> std::io::Result<()> {
        let mut temp = tempfile::NamedTempFile::new_in(root)?;
        serde_json::to_writer(&mut temp, self)?;
        temp.as_file().sync_all()?;
        temp.persist(root.join("pending.json"))?;
        sync_directory(root)
    }
}

fn sync_directory(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    fs::File::open(dir)?.sync_all()?;
    #[cfg(windows)]
    let _ = dir;
    Ok(())
}

// Migration uses SQLite's physical database lock, not the desktop mutex.
// Pin every member before moving anything. On Windows deny read/write opens
// but allow rename. On Unix lockf covers SQLite's byte-range locks, including
// its high shared-lock region beyond EOF.
fn pin_database_file(path: &Path) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_DELETE);
    }
    let file = options.open(path)?;
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        extern "C" {
            fn lockf(fd: i32, cmd: i32, len: i64) -> i32;
        }
        const F_TLOCK: i32 = 2;
        if unsafe { lockf(file.as_raw_fd(), F_TLOCK, 0) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok(file)
}

fn regular_member(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(true),
        Ok(_) => Err(format!(
            "Expected a regular database file: {}",
            path.display()
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn archive_database_files(
    data_dir: &Path,
    attempt_id: u64,
) -> Result<DatabaseArchiveReceipt, String> {
    let root = recovery_root(data_dir)?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("opencorvus.db.maintenance.lock"))
        .map_err(|e| e.to_string())?;
    lock.try_lock()
        .map_err(|e| format!("database_ownership_conflict: {e}"))?;
    let pending = root.join("pending.json");
    let existing = if regular_member(&pending)? {
        let progress: ArchiveProgress =
            serde_json::from_reader(fs::File::open(&pending).map_err(|e| e.to_string())?)
                .map_err(|e| format!("archive_receipt_invalid: {e}"))?;
        let dir = root.join(&progress.directory);
        if !progress
            .directory
            .strip_prefix("opencorvus.db.archived.")
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit() || b == b'.'))
            || dir.canonicalize().map_err(|e| e.to_string())?
                != root
                    .canonicalize()
                    .map_err(|e| e.to_string())?
                    .join(&progress.directory)
        {
            return Err("archive_receipt_invalid: destination".into());
        }
        Some(progress)
    } else {
        None
    };
    let mut files = Vec::new();
    let mut pins = Vec::new();
    let mut moved = Vec::new();
    for name in DATABASE_FILES {
        let path = data_dir.join(name);
        let archived = existing
            .as_ref()
            .map(|p| root.join(&p.directory).join(name));
        let at_target = archived
            .as_ref()
            .map(|path| regular_member(path))
            .transpose()?
            .unwrap_or(false);
        let at_source = regular_member(&path)?;
        if at_source && at_target {
            return Err(format!("archive_conflict: {name} exists on both sides"));
        }
        if at_source || at_target {
            let target = if at_target {
                moved.push(name.to_owned());
                archived.unwrap()
            } else {
                path
            };
            pins.push(
                pin_database_file(&target)
                    .map_err(|e| format!("database_ownership_conflict: {name}: {e}"))?,
            );
            files.push(name.to_owned());
        }
    }
    if files.is_empty() {
        return Err("No database file found to archive".into());
    }
    let identities = pins
        .iter()
        .map(ArchiveFileIdentity::read)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut progress = if let Some(progress) = existing {
        if progress.files != files
            || progress.identities != identities
            || !moved.ends_with(&progress.moved_files)
            || !files.ends_with(&moved)
        {
            return Err("archive_conflict: database inventory changed".into());
        }
        ArchiveProgress {
            moved_files: moved,
            ..progress
        }
    } else {
        let dir = create_archive_dir(&root)?;
        ArchiveProgress {
            attempt_id,
            directory: dir.file_name().unwrap().to_string_lossy().into_owned(),
            files,
            identities,
            moved_files: Vec::new(),
        }
    };
    let dir = root.join(&progress.directory);
    progress.persist(&root).map_err(|e| e.to_string())?;
    // Move the main file last so new SQLite users cannot create a replacement
    // database midway through the transfer. A crash between rename and receipt
    // is resolved from the unique source/destination inventory on next entry.
    for name in progress.files.iter().rev() {
        if progress.moved_files.contains(name) {
            continue;
        }
        let target = dir.join(name);
        if regular_member(&target)? {
            return Err(format!("archive_conflict: {name}"));
        }
        fs::rename(data_dir.join(name), &target)
            .map_err(|e| format!("Cannot archive {name}: {e}"))?;
        sync_directory(&dir)
            .and_then(|_| sync_directory(data_dir))
            .map_err(|e| e.to_string())?;
        progress.moved_files.insert(0, name.clone());
        progress.persist(&root).map_err(|e| e.to_string())?;
    }
    fs::rename(pending, dir.join("receipt.json")).map_err(|e| e.to_string())?;
    sync_directory(&dir)
        .and_then(|_| sync_directory(&root))
        .map_err(|e| e.to_string())?;
    Ok(DatabaseArchiveReceipt {
        archive_dir: dir.to_string_lossy().into_owned(),
        moved_files: progress.moved_files,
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
) -> Result<std::convert::Infallible, InstallFailure> {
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
    })?;
    app.restart()
}

#[cfg(test)]
#[path = "lifecycle_tests.rs"]
mod lifecycle_tests;
