mod guest_runtime;
mod navigation;
mod page_info;
mod scope;
mod selection;

pub(crate) use navigation::{navigate, navigate_url, set_zoom};
pub(crate) use page_info::{current_page, BrowserPreviewPageInfo};
pub(crate) use selection::{
    selection_set_enabled, selection_take, BrowserPreviewSelectionPresentation,
    BrowserPreviewSelectionResult,
};

use guest_runtime::BROWSER_PREVIEW_SELECTION_RUNTIME;
use navigation::{parse_browser_preview_navigation_url, validate_destination};
use page_info::{clear_browser_preview_page_info_store, BROWSER_PREVIEW_PAGE_INFO};
use scope::{
    browser_preview_scope_state, browser_preview_webview_label,
    invalidate_browser_preview_scope_owner, replace_browser_preview_scope,
    require_browser_preview_scope_owner, BrowserPreviewScopeState, BROWSER_PREVIEW_SCOPES,
};
use selection::{clear_browser_preview_selection_state, BROWSER_PREVIEW_SELECTIONS};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Mutex};
use tauri::{AppHandle, Manager, Runtime};

// WKWebView persists named stores by UUID, independently of data_directory.
// Stable FNV-1a 128 over the native profile path preserves separate runtime homes.
#[cfg(any(target_os = "macos", test))]
fn preview_store_identifier(directory: &std::path::Path) -> [u8; 16] {
    let mut value = 0x6c62272e07bb014262b821756295c58d_u128;
    for byte in b"opencorvus.preview\0"
        .iter()
        .chain(directory.as_os_str().as_encoded_bytes())
    {
        value ^= u128::from(*byte);
        value = value.wrapping_mul(0x0000000001000000000000000000013b);
    }
    let mut id = value.to_be_bytes();
    id[6] = (id[6] & 0x0f) | 0x80;
    id[8] = (id[8] & 0x3f) | 0x80;
    id
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserPreviewBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn validate_browser_preview_bounds(
    bounds: BrowserPreviewBounds,
) -> Result<BrowserPreviewBounds, String> {
    if !bounds.x.is_finite()
        || !bounds.y.is_finite()
        || !bounds.width.is_finite()
        || !bounds.height.is_finite()
        || bounds.width <= 0.0
        || bounds.height <= 0.0
    {
        return Err(
            "browser preview webview bounds must contain finite x/y and positive width/height"
                .to_string(),
        );
    }
    Ok(bounds)
}

fn browser_preview_position(bounds: BrowserPreviewBounds) -> tauri::LogicalPosition<f64> {
    tauri::LogicalPosition::new(bounds.x, bounds.y)
}

fn browser_preview_size(bounds: BrowserPreviewBounds) -> tauri::LogicalSize<f64> {
    tauri::LogicalSize::new(bounds.width, bounds.height)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserPreviewSyncError {
    message: String,
    surface_hidden: bool,
}

impl From<String> for BrowserPreviewSyncError {
    fn from(message: String) -> Self {
        Self {
            message,
            surface_hidden: false,
        }
    }
}

fn browser_preview_sync_error_with_cleanup(
    operation_error: String,
    cleanup_errors: Vec<String>,
    surface_hidden: bool,
) -> BrowserPreviewSyncError {
    let message = if cleanup_errors.is_empty() {
        operation_error
    } else {
        format!(
            "browser preview sync failed: {operation_error}; cleanup failed: {}",
            cleanup_errors.join("; ")
        )
    };
    BrowserPreviewSyncError {
        message,
        surface_hidden,
    }
}

fn with_browser_preview_sync_preflight_cleanup<Hide, ClearPage, ClearSelection>(
    state: &Mutex<BrowserPreviewScopeState>,
    operation_error: String,
    hide_surface: Hide,
    clear_page_info: ClearPage,
    clear_selection: ClearSelection,
) -> BrowserPreviewSyncError
where
    Hide: FnOnce() -> Result<(), String>,
    ClearPage: FnOnce() -> Result<(), String>,
    ClearSelection: FnOnce() -> Result<(), String>,
{
    let mut state = match state.lock() {
        Ok(state) => state,
        Err(error) => {
            return browser_preview_sync_error_with_cleanup(
                operation_error,
                vec![format!("scope owner cleanup failed: {error}")],
                false,
            );
        }
    };
    let mut cleanup_errors = Vec::new();
    let surface_hidden = match hide_surface() {
        Ok(()) => true,
        Err(error) => {
            cleanup_errors.push(format!("hide failed: {error}"));
            false
        }
    };
    if let Err(error) = clear_page_info() {
        cleanup_errors.push(format!("page callback cleanup failed: {error}"));
    }
    if let Err(error) = clear_selection() {
        cleanup_errors.push(format!("selection cleanup failed: {error}"));
    }
    if state.active.is_some() {
        match state.next_generation.checked_add(1) {
            Some(next_generation) => {
                state.next_generation = next_generation;
                state.active = None;
            }
            None => {
                state.active = None;
                cleanup_errors.push("scope generation overflowed during invalidation".to_string());
            }
        }
    }
    browser_preview_sync_error_with_cleanup(operation_error, cleanup_errors, surface_hidden)
}

fn clear_guest_selection<R: Runtime>(webview: &tauri::Webview<R>) -> Result<(), String> {
    webview
        .eval("window.__OPENCORVUS_PREVIEW_SELECTION__?.clearScope()")
        .map_err(|e| e.to_string())
}

fn browser_preview_sync_preflight_failed<R: Runtime>(
    app: &AppHandle<R>,
    surface_id: &str,
    webview_label: &str,
    operation_error: String,
) -> BrowserPreviewSyncError {
    let state = match browser_preview_scope_state(surface_id) {
        Ok(state) => state,
        Err(error) => {
            return browser_preview_sync_error_with_cleanup(
                operation_error,
                vec![format!("scope registry cleanup failed: {error}")],
                false,
            )
        }
    };
    with_browser_preview_sync_preflight_cleanup(
        &state,
        operation_error,
        || {
            if let Some(webview) = app.get_webview(webview_label) {
                let cleared = clear_guest_selection(&webview);
                webview.hide().map_err(|error| error.to_string())?;
                cleared?;
            }
            Ok(())
        },
        || clear_browser_preview_page_info_store(surface_id),
        || clear_browser_preview_selection_state(surface_id),
    )
}

fn browser_preview_sync_mutation_failed<R: Runtime>(
    app: &AppHandle<R>,
    surface_id: &str,
    webview_label: &str,
    operation_error: String,
) -> BrowserPreviewSyncError {
    let mut cleanup_errors = Vec::new();
    let surface_hidden = if let Some(webview) = app.get_webview(webview_label) {
        if let Err(error) = clear_guest_selection(&webview) {
            cleanup_errors.push(format!("guest selection cleanup failed: {error}"));
        }
        match webview.hide() {
            Ok(()) => true,
            Err(error) => {
                cleanup_errors.push(format!("hide failed: {error}"));
                false
            }
        }
    } else {
        true
    };
    if let Err(error) = clear_browser_preview_page_info_store(surface_id) {
        cleanup_errors.push(format!("page callback cleanup failed: {error}"));
    }
    if let Err(error) = clear_browser_preview_selection_state(surface_id) {
        cleanup_errors.push(format!("selection cleanup failed: {error}"));
    }
    browser_preview_sync_error_with_cleanup(operation_error, cleanup_errors, surface_hidden)
}

// Serialize the native label lookup, mutation and registry retirement. Both
// commands run off the main thread and never suspend while holding the lock.
static MOUNT_MUTATION: Mutex<()> = Mutex::new(());

pub(crate) async fn sync<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
    mount_generation: String,
    mount_url: String,
    bounds: BrowserPreviewBounds,
) -> Result<bool, BrowserPreviewSyncError> {
    let webview_label = browser_preview_webview_label(&surface_id)
        .map_err(|message| BrowserPreviewSyncError::from(message))?;
    let _mutation = MOUNT_MUTATION
        .lock()
        .map_err(|err| BrowserPreviewSyncError::from(err.to_string()))?;
    if mount_generation.trim().is_empty() {
        return Err(BrowserPreviewSyncError::from(
            "Missing preview mount generation".to_string(),
        ));
    }
    let state = browser_preview_scope_state(&surface_id).map_err(BrowserPreviewSyncError::from)?;
    state
        .lock()
        .map_err(|err| BrowserPreviewSyncError::from(err.to_string()))?
        .mount_generation = Some(mount_generation);
    let scope_key = scope_key.trim();
    if scope_key.is_empty() {
        return Err(browser_preview_sync_preflight_failed(
            &app,
            &surface_id,
            &webview_label,
            "browser preview scope key is required".to_string(),
        ));
    }
    let bounds = validate_browser_preview_bounds(bounds).map_err(|message| {
        browser_preview_sync_preflight_failed(&app, &surface_id, &webview_label, message)
    })?;
    let mount_url = parse_browser_preview_navigation_url(&mount_url).map_err(|message| {
        browser_preview_sync_preflight_failed(&app, &surface_id, &webview_label, message)
    })?;
    let position = browser_preview_position(bounds);
    let size = browser_preview_size(bounds);
    if let Some(webview) = app.get_webview(&webview_label) {
        return replace_browser_preview_scope(
            &surface_id,
            scope_key,
            false,
            |owner, scope_changed| {
                let mutation = (|| -> Result<bool, String> {
                    if scope_changed {
                        clear_browser_preview_page_info_store(&surface_id)?;
                        clear_browser_preview_selection_state(&surface_id)?;
                        let bind = owner.guest_script(
                            "window.__OPENCORVUS_PREVIEW_SELECTION__?.bindScope('__SCOPE_GENERATION__')",
                        );
                        webview.eval(bind).map_err(|err| err.to_string())?;
                        if webview.url().map_err(|err| err.to_string())? != mount_url {
                            webview
                                .navigate(mount_url.clone())
                                .map_err(|err| err.to_string())?;
                        }
                    }
                    webview
                        .set_position(position)
                        .map_err(|err| err.to_string())?;
                    webview.set_size(size).map_err(|err| err.to_string())?;
                    webview.show().map_err(|err| err.to_string())?;
                    Ok(true)
                })();
                mutation.map_err(|error| {
                    browser_preview_sync_mutation_failed(&app, &surface_id, &webview_label, error)
                })
            },
        );
    }

    let window = app.get_window("main").ok_or_else(|| {
        browser_preview_sync_preflight_failed(
            &app,
            &surface_id,
            &webview_label,
            "main overlay window is unavailable".to_string(),
        )
    })?;
    let runtime_paths = crate::paths::overlay_runtime_paths(&app).map_err(|error| {
        browser_preview_sync_preflight_failed(&app, &surface_id, &webview_label, error)
    })?;
    // Hold only this mount's store. A late load from a destroyed surface
    // cannot retire a replacement mounted under the same label.
    let selection =
        std::sync::Arc::downgrade(&selection::browser_preview_selection_state(&surface_id)?);
    let builder = tauri::webview::WebviewBuilder::<R>::new(
        &webview_label,
        tauri::WebviewUrl::External(mount_url),
    );
    let directory = runtime_paths.preview_webview_dir();
    #[cfg(target_os = "macos")]
    let builder = builder.data_store_identifier(preview_store_identifier(&directory));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.data_directory(directory);
    let builder = builder
        .on_page_load(move |_, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                if let Some(state) = selection.upgrade() {
                    if let Err(error) = state
                        .lock()
                        .map_err(|err| err.to_string())
                        .and_then(|mut state| state.retire_document())
                    {
                        eprintln!("browser preview document retirement failed: {error}");
                    }
                }
            }
        })
        .on_navigation(|url| validate_destination(url).is_ok())
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    replace_browser_preview_scope(&surface_id, scope_key, true, |owner, _| {
        let builder = builder.initialization_script_for_all_frames(
            owner.guest_script(BROWSER_PREVIEW_SELECTION_RUNTIME),
        );
        let mutation = (|| -> Result<bool, String> {
            clear_browser_preview_page_info_store(&surface_id)?;
            clear_browser_preview_selection_state(&surface_id)?;
            let webview = window
                .add_child(builder, position, size)
                .map_err(|err| err.to_string())?;
            webview
                .set_auto_resize(false)
                .map_err(|err| err.to_string())?;
            Ok(true)
        })();
        mutation.map_err(|error| {
            browser_preview_sync_mutation_failed(&app, &surface_id, &webview_label, error)
        })
    })
}

pub(crate) fn close<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
) -> Result<bool, String> {
    let webview_label = browser_preview_webview_label(&surface_id)?;
    let state = browser_preview_scope_state(&surface_id)?;
    let mut state = state.lock().map_err(|err| err.to_string())?;
    require_browser_preview_scope_owner(&state, &scope_key)?;
    let mut cleared = Ok(());
    let hidden = if let Some(webview) = app.get_webview(&webview_label) {
        // Reuse the single preview child webview across scope changes. Tauri's
        // `close()` removes the manager entry before native teardown finishes,
        // which can race a same-label `add_child(...)` and surface
        // "webview ... already exists" on fast reopen. Hiding keeps the label
        // stable and lets `sync` show/navigate/resize the same surface.
        cleared = clear_guest_selection(&webview);
        webview.hide().map_err(|err| err.to_string())?;
        true
    } else {
        false
    };
    invalidate_browser_preview_scope_owner(&mut state, &scope_key)?;
    clear_browser_preview_page_info_store(&surface_id)?;
    clear_browser_preview_selection_state(&surface_id)?;
    drop(state);
    cleared?;
    Ok(hidden)
}

fn matching_mount(
    surface_id: &str,
    generation: &str,
) -> Result<Option<std::sync::Arc<Mutex<BrowserPreviewScopeState>>>, String> {
    let Some(scope) = BROWSER_PREVIEW_SCOPES
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|err| err.to_string())?
        .get(surface_id)
        .cloned()
    else {
        return Ok(None);
    };
    let matches = scope
        .lock()
        .map_err(|err| err.to_string())?
        .mount_generation
        .as_deref()
        == Some(generation);
    Ok(matches.then_some(scope))
}

pub(crate) fn destroy<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    mount_generation: String,
) -> Result<bool, String> {
    let webview_label = browser_preview_webview_label(&surface_id)?;
    let _mutation = MOUNT_MUTATION.lock().map_err(|err| err.to_string())?;
    let Some(scope) = matching_mount(&surface_id, &mount_generation)? else {
        return Ok(false);
    };
    let mut state = scope.lock().map_err(|err| err.to_string())?;
    let removed = if let Some(webview) = app.get_webview(&webview_label) {
        webview.close().map_err(|err| err.to_string())?;
        true
    } else {
        false
    };
    state.active = None;
    BROWSER_PREVIEW_SCOPES
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|err| err.to_string())?
        .remove(surface_id.as_str());
    BROWSER_PREVIEW_PAGE_INFO
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|err| err.to_string())?
        .remove(surface_id.as_str());
    BROWSER_PREVIEW_SELECTIONS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|err| err.to_string())?
        .remove(surface_id.as_str());
    Ok(removed)
}

#[cfg(test)]
mod tests;
