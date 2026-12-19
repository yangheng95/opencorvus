use crate::{
    contracts::{ManagedServerOutcome, NativeLocale},
    handoff::PendingExpertSquadInstallHandoff,
    lifecycle::{execute_startup, StartupIntent},
    menus::refresh_native_menus,
    os::ProjectEditor,
    preview::{
        BrowserPreviewBounds, BrowserPreviewPageInfo, BrowserPreviewSelectionPresentation,
        BrowserPreviewSelectionResult, BrowserPreviewSyncError,
    },
    settings::{
        load_overlay_settings, overlay_settings_path, save_overlay_settings, OverlaySettings,
    },
    supervisor::Server,
    update::{DesktopUpdateCommandError, DesktopUpdateInfo},
};
use tauri::{AppHandle, Manager, Runtime};

#[tauri::command]
pub(crate) fn overlay_settings_load<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Option<OverlaySettings>, String> {
    load_overlay_settings(&overlay_settings_path(&app)?)
}

#[tauri::command]
pub(crate) fn overlay_settings_save<R: Runtime>(
    app: AppHandle<R>,
    settings: OverlaySettings,
) -> Result<bool, String> {
    let path = overlay_settings_path(&app)?;
    save_overlay_settings(&path, settings)
}

#[tauri::command]
pub(crate) fn overlay_menu_refresh<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    let settings = load_overlay_settings(&overlay_settings_path(&app)?)?
        .ok_or_else(|| "saved overlay settings unavailable".to_string())?;
    refresh_native_menus(&app, NativeLocale::from_saved(&settings.locale))
        .map_err(|error| error.to_string())?;
    Ok(true)
}

#[tauri::command]
pub(crate) fn overlay_expert_squad_install_handoff_current(
    pending: tauri::State<'_, PendingExpertSquadInstallHandoff>,
) -> Option<String> {
    pending.current()
}

#[tauri::command]
pub(crate) fn overlay_expert_squad_install_handoff_acknowledge(
    pending: tauri::State<'_, PendingExpertSquadInstallHandoff>,
    raw: String,
) -> bool {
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

#[tauri::command]
pub(crate) fn overlay_quit<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    app.exit(0);
    Ok(true)
}

#[tauri::command]
pub(crate) async fn overlay_server_info<R: Runtime>(
    app: AppHandle<R>,
) -> Result<ManagedServerOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Server>().worker.confirmed())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn overlay_server_restart<R: Runtime>(
    app: AppHandle<R>,
) -> Result<ManagedServerOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || execute_startup(&app, StartupIntent::Manual))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn overlay_startup_retry<R: Runtime>(
    app: AppHandle<R>,
) -> Result<ManagedServerOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || execute_startup(&app, StartupIntent::Retry))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn overlay_startup_open_log<R: Runtime>(
    app: AppHandle<R>,
    path: String,
) -> Result<bool, String> {
    crate::os::open_path(app, path)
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
pub(crate) fn overlay_open_project_editor<R: Runtime>(
    app: AppHandle<R>,
    editor: ProjectEditor,
    path: String,
    line: Option<u32>,
    column: Option<u32>,
) -> Result<bool, String> {
    crate::os::open_project_editor(app, editor, path, line, column)
}

#[tauri::command]
pub(crate) async fn overlay_browser_preview_sync<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
    mount_url: String,
    bounds: BrowserPreviewBounds,
) -> Result<bool, BrowserPreviewSyncError> {
    crate::preview::sync(app, surface_id, scope_key, mount_url, bounds).await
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
pub(crate) fn overlay_browser_preview_destroy<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
) -> Result<bool, String> {
    crate::preview::destroy(app, surface_id)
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
pub(crate) async fn overlay_pick_files<R: Runtime>(
    app: AppHandle<R>,
    start: Option<String>,
    multiple: Option<bool>,
) -> Result<Vec<String>, String> {
    crate::os::pick_files(app, start, multiple).await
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
