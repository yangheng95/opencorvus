use crate::{
    contracts::ManagedServerOutcome,
    handoff::PendingExpertSquadInstallHandoff,
    lifecycle::{
        archive_database_files, begin_document_startup, execute_startup, DatabaseArchiveReceipt,
        StartupIntent, StartupSnapshot,
    },
    menus::refresh_native_menus,
    os::ProjectEditor,
    paths::overlay_runtime_paths,
    preview::{
        BrowserPreviewBounds, BrowserPreviewPageInfo, BrowserPreviewSelectionPresentation,
        BrowserPreviewSelectionResult, BrowserPreviewSyncError,
    },
    settings::{
        load_overlay_settings, mutate_overlay_settings, overlay_settings_path, OverlaySettings,
        OverlaySettingsMutation,
    },
    supervisor::{observe_server_process, stop_server_state, Server, StopPolicy},
    update::{DesktopUpdateCommandError, DesktopUpdateInfo},
};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

// Queue command dispatch before entering the blocking pool. The settings file
// lock also covers synchronous startup reads and migration transactions.
static SETTINGS_COMMANDS: tauri::async_runtime::Mutex<()> =
    tauri::async_runtime::Mutex::const_new(());

async fn settings_transaction<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let order = SETTINGS_COMMANDS.lock().await;
    tauri::async_runtime::spawn_blocking(move || {
        // Keep ownership even if the requesting document goes away mid-write.
        let _order = order;
        operation()
    })
    .await
    .map_err(|error| format!("[settings_worker_failed] {error}"))?
}

#[tauri::command]
pub(crate) async fn overlay_settings_load<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Option<OverlaySettings>, String> {
    settings_transaction(move || load_overlay_settings(&overlay_settings_path(&app)?)).await
}

#[tauri::command]
pub(crate) async fn overlay_settings_save<R: Runtime>(
    app: AppHandle<R>,
    mutation: OverlaySettingsMutation,
) -> Result<OverlaySettings, String> {
    settings_transaction(move || {
        mutate_overlay_settings(
            &overlay_settings_path(&app)?,
            mutation,
            &app.state::<Server>(),
            || crate::lifecycle::run_startup_locked(&app, StartupIntent::Initial, None),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn overlay_menu_refresh<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    settings_transaction(move || {
        let settings = load_overlay_settings(&overlay_settings_path(&app)?)?
            .ok_or_else(|| "saved overlay settings unavailable".to_string())?;
        let (send, receive) = std::sync::mpsc::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let result = refresh_native_menus(&handle, settings.locale)
                .map_err(|error| format!("[menu_refresh_failed] {error}"));
            if let Err(error) = send.send(result) {
                eprintln!("overlay: [menu_refresh_reply_failed] {error}");
            }
        })
        .map_err(|error| format!("[menu_dispatch_failed] {error}"))?;
        receive
            .recv()
            .map_err(|error| format!("[menu_refresh_disconnected] {error}"))??;
        Ok(true)
    })
    .await
}

#[cfg(test)]
#[test]
fn settings_worker_orders_disk_transactions_while_the_async_runtime_advances() {
    use crate::settings::{save_overlay_settings, settings_tests::overlay_test_settings};
    use tauri::async_runtime::{block_on, channel, spawn};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("overlay.jsonc");
    let target = path.clone();
    let (entered, mut started) = channel(1);
    let (resume, paused) = std::sync::mpsc::channel();
    let expected = overlay_test_settings();
    block_on(async move {
        let save = spawn(settings_transaction(move || {
            entered.blocking_send(()).unwrap();
            paused
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap();
            save_overlay_settings(&target, overlay_test_settings())
        }));
        started.recv().await.unwrap();
        let read = spawn(settings_transaction(move || load_overlay_settings(&path)));
        spawn(async move { resume.send(()).unwrap() })
            .await
            .unwrap();
        assert_eq!(save.await.unwrap(), Ok(expected.clone()));
        assert_eq!(read.await.unwrap(), Ok(Some(expected)));
    });
}

#[tauri::command]
pub(crate) fn overlay_expert_squad_install_handoff_current(
    pending: tauri::State<'_, PendingExpertSquadInstallHandoff>,
) -> Result<Option<String>, String> {
    pending.current()
}

#[tauri::command]
pub(crate) fn overlay_expert_squad_install_handoff_acknowledge(
    pending: tauri::State<'_, PendingExpertSquadInstallHandoff>,
    raw: String,
) -> Result<bool, String> {
    pending.acknowledge(&raw)
}

#[tauri::command]
#[cfg(feature = "devtools")]
pub(crate) fn overlay_toggle_devtools<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_devtools_open() {
            window.close_devtools();
        } else {
            window.open_devtools();
        }
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Final window.quit command, dispatched after the main renderer confirms departure.
#[tauri::command]
pub(crate) fn overlay_quit<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    app.exit(0);
    Ok(true)
}

#[tauri::command]
pub(crate) async fn overlay_server_info<R: Runtime>(
    app: AppHandle<R>,
) -> Result<ManagedServerOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Server>().current_outcome())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn overlay_server_restart<R: Runtime>(
    app: AppHandle<R>,
) -> Result<ManagedServerOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || execute_startup(&app, StartupIntent::Manual, None))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) fn overlay_startup_begin<R: Runtime>(webview: tauri::Webview<R>) -> Result<u64, String> {
    begin_document_startup(webview, None)
}

#[tauri::command]
pub(crate) fn overlay_startup_retry<R: Runtime>(
    webview: tauri::Webview<R>,
    attempt_id: u64,
) -> Result<u64, String> {
    begin_document_startup(webview, Some(attempt_id))
}

#[tauri::command]
pub(crate) fn overlay_startup_open_log<R: Runtime>(
    app: AppHandle<R>,
    path: String,
) -> Result<bool, String> {
    crate::os::open_path(app, path)
}

#[tauri::command]
pub(crate) async fn overlay_startup_archive_database<R: Runtime>(
    webview: tauri::Webview<R>,
    attempt_id: u64,
) -> Result<DatabaseArchiveReceipt, String> {
    if webview.label() != "main" {
        return Err("Only the main document can archive the database".into());
    }
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let server = app.state::<Server>();
        let _worker = server.worker.acquire()?;
        let _operation = server.operation()?;
        app.state::<StartupSnapshot>()
            .require_archive_attempt(attempt_id)?;
        // A tray restart may have admitted another backend since the failure was displayed.
        if observe_server_process(&server)
            .current_server_info()?
            .is_some()
        {
            return Err("Cannot archive while the managed backend is running".into());
        }
        stop_server_state(&server, StopPolicy::FailedStartup)?.require_clean()?;
        archive_database_files(&overlay_runtime_paths(&app)?.data_dir, attempt_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn backup_directory(data_dir: &Path, path: Option<&str>) -> Result<PathBuf, String> {
    let root = data_dir.canonicalize().map_err(|error| error.to_string())?;
    let target = match path {
        Some(path) => {
            let mut target = data_dir.join(path);
            let database_file = target.extension().is_some_and(|ext| {
                ext.eq_ignore_ascii_case("sqlite") || ext.eq_ignore_ascii_case("db")
            });
            if target.is_file() || (database_file && !target.is_dir()) {
                target.pop();
            }
            target
        }
        None => {
            let backups = data_dir.join("migration-backups");
            if !backups.is_dir() {
                return Ok(root);
            }
            backups
        }
    };
    let target = target.canonicalize().map_err(|error| error.to_string())?;
    if target == root || !target.starts_with(&root) || !target.is_dir() {
        return Err("Backup directory must be inside the data directory".into());
    }
    Ok(target)
}

#[tauri::command]
pub(crate) fn overlay_startup_open_backup_dir<R: Runtime>(
    app: AppHandle<R>,
    path: Option<String>,
) -> Result<bool, String> {
    let paths = overlay_runtime_paths(&app)?;
    let dir = backup_directory(&paths.data_dir, path.as_deref())?;
    crate::os::open_path(app, dir.to_string_lossy().into_owned())
}

#[cfg(test)]
#[test]
fn backup_locations_resolve_to_canonical_private_directories() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    std::fs::create_dir(&data).unwrap();
    assert_eq!(
        backup_directory(&data, None).unwrap(),
        data.canonicalize().unwrap()
    );
    let backups = data.join("migration-backups");
    std::fs::create_dir(&backups).unwrap();
    let file = backups.join("snapshot.sqlite");
    for target in [
        None,
        backups.to_str(),
        file.to_str(),
        Some("migration-backups/snapshot.db"),
    ] {
        assert_eq!(
            backup_directory(&data, target).unwrap(),
            backups.canonicalize().unwrap()
        );
    }
    assert_eq!(
        backup_directory(&data, Some("../outside.sqlite")),
        Err("Backup directory must be inside the data directory".into())
    );
}

#[tauri::command]
pub(crate) fn overlay_clipboard_read_text<R: Runtime>(app: AppHandle<R>) -> Result<String, String> {
    crate::os::clipboard_read_text(app)
}

#[tauri::command]
pub(crate) fn overlay_clipboard_write_text<R: Runtime>(
    app: AppHandle<R>,
    text: String,
) -> Result<(), String> {
    crate::os::clipboard_write_text(app, text)
}

#[tauri::command]
pub(crate) fn overlay_open_path<R: Runtime>(
    app: AppHandle<R>,
    path: String,
) -> Result<bool, String> {
    crate::os::open_path(app, path)
}

#[tauri::command]
pub(crate) async fn overlay_save_file<R: Runtime>(
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    crate::os::save_file(app, request).await
}

#[tauri::command]
pub(crate) fn overlay_open_url<R: Runtime>(app: AppHandle<R>, url: String) -> Result<bool, String> {
    crate::os::open_url(app, url)
}

#[tauri::command]
pub(crate) async fn overlay_open_project_editor<R: Runtime>(
    app: AppHandle<R>,
    editor: ProjectEditor,
    path: String,
    line: Option<u32>,
    column: Option<u32>,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::os::open_project_editor(app, editor, path, line, column)
    })
    .await
    .map_err(|error| format!("[editor_worker_failed] {error}"))?
}

#[tauri::command]
pub(crate) async fn overlay_browser_preview_sync<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
    mount_generation: String,
    mount_url: String,
    bounds: BrowserPreviewBounds,
) -> Result<bool, BrowserPreviewSyncError> {
    crate::preview::sync(
        app,
        surface_id,
        scope_key,
        mount_generation,
        mount_url,
        bounds,
    )
    .await
}

#[tauri::command]
pub(crate) fn overlay_browser_preview_set_zoom<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
    factor: f64,
) -> Result<bool, String> {
    crate::preview::set_zoom(app, surface_id, scope_key, factor)
}

#[tauri::command]
pub(crate) fn overlay_browser_preview_navigate<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
    action: String,
) -> Result<bool, String> {
    crate::preview::navigate(app, surface_id, scope_key, action)
}

#[tauri::command]
pub(crate) fn overlay_browser_preview_navigate_url<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
    url: String,
) -> Result<bool, String> {
    crate::preview::navigate_url(app, surface_id, scope_key, url)
}

#[tauri::command]
pub(crate) fn overlay_browser_preview_current_page<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
) -> Result<Option<BrowserPreviewPageInfo>, String> {
    crate::preview::current_page(app, surface_id, scope_key)
}

#[tauri::command]
pub(crate) fn overlay_browser_preview_close<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
) -> Result<bool, String> {
    crate::preview::close(app, surface_id, scope_key)
}

#[tauri::command]
pub(crate) async fn overlay_browser_preview_destroy<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    mount_generation: String,
) -> Result<bool, String> {
    crate::preview::destroy(app, surface_id, mount_generation)
}

#[tauri::command]
pub(crate) fn overlay_browser_preview_selection_set_enabled<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
    enabled: bool,
    presentation: Option<BrowserPreviewSelectionPresentation>,
) -> Result<bool, String> {
    crate::preview::selection_set_enabled(app, surface_id, scope_key, enabled, presentation)
}

#[tauri::command]
pub(crate) fn overlay_browser_preview_selection_take<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
) -> Result<Option<BrowserPreviewSelectionResult>, String> {
    crate::preview::selection_take(app, surface_id, scope_key)
}

#[tauri::command]
pub(crate) async fn overlay_pick_dir<R: Runtime>(
    app: AppHandle<R>,
    start: Option<String>,
) -> Result<Option<String>, String> {
    crate::os::pick_dir(app, start).await
}

#[tauri::command]
pub(crate) fn overlay_notification_permission<R: Runtime>(
    app: AppHandle<R>,
) -> Result<&'static str, String> {
    crate::notification::notification_permission(&app)
}

#[tauri::command]
pub(crate) fn overlay_notification_request_permission<R: Runtime>(
    app: AppHandle<R>,
) -> Result<&'static str, String> {
    crate::notification::notification_request_permission(&app)
}

#[tauri::command]
pub(crate) fn overlay_notification_send<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    body: Option<String>,
    tag: Option<String>,
) -> Result<bool, String> {
    if tag.is_some() {
        return Err("This host does not support notification replacement tags".into());
    }
    crate::notification::notification_send(app, title, body)
}

#[tauri::command]
pub(crate) async fn overlay_desktop_update_check<R: Runtime>(
    app: AppHandle<R>,
) -> Result<DesktopUpdateInfo, DesktopUpdateCommandError> {
    crate::update::check(app).await
}

#[tauri::command]
pub(crate) async fn overlay_desktop_update_download<R: Runtime>(
    app: AppHandle<R>,
    expected_version: String,
) -> Result<DesktopUpdateInfo, DesktopUpdateCommandError> {
    crate::update::download(app, expected_version).await
}

#[tauri::command]
pub(crate) async fn overlay_desktop_update_install<R: Runtime>(
    app: AppHandle<R>,
    expected_version: String,
) -> Result<bool, DesktopUpdateCommandError> {
    crate::update::install(app, expected_version).await
}
