use super::{
    page_info::clear_browser_preview_page_info_store,
    scope::{browser_preview_webview_label, with_browser_preview_scope},
    selection::browser_preview_selection_state,
};
use tauri::{AppHandle, Manager, Runtime};

pub(super) fn validate_browser_preview_zoom(factor: f64) -> Result<f64, String> {
    if !factor.is_finite() || factor <= 0.0 {
        return Err("browser preview zoom factor must be a finite positive number".to_string());
    }
    if !(0.25..=5.0).contains(&factor) {
        return Err("browser preview zoom factor must be between 0.25 and 5".to_string());
    }
    Ok(factor)
}

// Apply a WebView2 ZoomFactor-style page-content zoom to the browser-preview
// child webview. Mirrors browser Ctrl +/- behavior: the layout viewport (and
// therefore `getBoundingClientRect()` coordinates the selection runtime reads)
// stays in CSS pixels, while rendered content scales by `factor`.
pub(crate) fn set_zoom<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
    factor: f64,
) -> Result<bool, String> {
    let factor = validate_browser_preview_zoom(factor)?;
    let webview_label = browser_preview_webview_label(&surface_id)?;
    let webview = app
        .get_webview(&webview_label)
        .ok_or_else(|| "browser preview webview is not mounted".to_string())?;
    with_browser_preview_scope(&surface_id, &scope_key, |_| {
        webview.set_zoom(factor).map_err(|err| err.to_string())?;
        Ok(true)
    })
}

pub(super) fn browser_preview_navigation_script(
    action: &str,
) -> Result<Option<&'static str>, String> {
    match action {
        "back" => Ok(Some("history.back();")),
        "forward" => Ok(Some("history.forward();")),
        "reload" => Ok(None),
        _ => Err(format!(
            "unsupported browser preview navigation action: {action}"
        )),
    }
}

pub(crate) fn navigate<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
    action: String,
) -> Result<bool, String> {
    let script = browser_preview_navigation_script(action.trim())?;
    let webview_label = browser_preview_webview_label(&surface_id)?;
    let webview = app
        .get_webview(&webview_label)
        .ok_or_else(|| "browser preview webview is not mounted".to_string())?;
    with_browser_preview_scope(&surface_id, &scope_key, |_| {
        clear_browser_preview_page_info_store(&surface_id)?;
        match script {
            Some(script) => webview.eval(script).map_err(|err| err.to_string())?,
            None => webview.reload().map_err(|err| err.to_string())?,
        }
        browser_preview_selection_state(&surface_id)?
            .lock()
            .map_err(|err| err.to_string())?
            .retire_document()?;
        Ok(true)
    })
}

fn is_tauri_internal_host(host: &str) -> bool {
    let normalized = host.trim().trim_end_matches('.').to_ascii_lowercase();
    normalized == "tauri.localhost"
        || normalized == "ipc.localhost"
        || normalized.ends_with(".tauri.localhost")
        || normalized.ends_with(".ipc.localhost")
}

pub(super) fn validate_destination(url: &tauri::Url) -> Result<(), String> {
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("browser preview URL must use HTTP or HTTPS".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("browser preview URL must not contain credentials".into());
    }
    if url.host_str().is_some_and(is_tauri_internal_host) {
        return Err("browser preview URL cannot target an internal desktop host".into());
    }
    Ok(())
}

pub(super) fn parse_browser_preview_navigation_url(input: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(input.trim()).map_err(|error| error.to_string())?;
    validate_destination(&url)?;
    Ok(url)
}

pub(crate) fn navigate_url<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
    url: String,
) -> Result<bool, String> {
    let target_url = parse_browser_preview_navigation_url(&url)?;
    let webview_label = browser_preview_webview_label(&surface_id)?;
    let webview = app
        .get_webview(&webview_label)
        .ok_or_else(|| "browser preview webview is not mounted".to_string())?;
    with_browser_preview_scope(&surface_id, &scope_key, |_| {
        clear_browser_preview_page_info_store(&surface_id)?;
        browser_preview_selection_state(&surface_id)?
            .lock()
            .map_err(|err| err.to_string())?
            .retire_document()?;
        webview
            .navigate(target_url)
            .map_err(|error| error.to_string())?;
        Ok(true)
    })
}
