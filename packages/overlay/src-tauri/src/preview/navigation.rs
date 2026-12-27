use super::{
    page_info::{browser_preview_page_info_store, PageInfoStore},
    scope::{browser_preview_webview_label, with_browser_preview_scope},
    selection::{browser_preview_selection_state, BrowserPreviewSelectionState},
};
use std::sync::{Arc, Mutex, Weak};
use tauri::{AppHandle, Manager, Runtime};

// Capture the mount's stores once. A late page load must never look up a
// replacement webview by its reused surface label.
pub(super) struct DocumentCallbacks {
    page_info: Weak<PageInfoStore>,
    selection: Weak<Mutex<BrowserPreviewSelectionState>>,
}

impl DocumentCallbacks {
    pub(super) fn for_surface(surface_id: &str) -> Result<Self, String> {
        Ok(Self {
            page_info: Arc::downgrade(&browser_preview_page_info_store(surface_id)?),
            selection: Arc::downgrade(&browser_preview_selection_state(surface_id)?),
        })
    }

    pub(super) fn document_started(&self) -> Result<(), String> {
        if let Some(store) = self.page_info.upgrade() {
            store.lock().map_err(|err| err.to_string())?.clear();
        }
        if let Some(state) = self.selection.upgrade() {
            state
                .lock()
                .map_err(|err| err.to_string())?
                .retire_document()?;
        }
        Ok(())
    }
}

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
        DocumentCallbacks::for_surface(&surface_id)?.document_started()?;
        match script {
            Some(script) => webview.eval(script).map_err(|err| err.to_string())?,
            None => webview.reload().map_err(|err| err.to_string())?,
        }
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
    use crate::contracts::{validate_http_destination, HttpDestinationError};
    validate_http_destination(url).map_err(|error| match error {
        HttpDestinationError::Protocol => "browser preview URL must use HTTP or HTTPS",
        HttpDestinationError::Credentials => "browser preview URL must not contain credentials",
        HttpDestinationError::ZeroPort => "browser preview URL port must be positive",
    })?;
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
        DocumentCallbacks::for_surface(&surface_id)?.document_started()?;
        webview
            .navigate(target_url)
            .map_err(|error| error.to_string())?;
        Ok(true)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::preview::{scope::BrowserPreviewScopeOwner, BrowserPreviewPageInfo};

    #[test]
    fn preview_requires_an_addressable_http_port() {
        assert_eq!(
            parse_browser_preview_navigation_url("https://[::1]:0").unwrap_err(),
            "browser preview URL port must be positive"
        );
        assert_eq!(
            parse_browser_preview_navigation_url("https://[::1]:8443/a")
                .unwrap()
                .port(),
            Some(8443)
        );
    }

    #[test]
    fn guest_document_start_retires_page_requests_and_selections_in_the_same_scope() {
        let scope = BrowserPreviewScopeOwner {
            scope_key: "guest".into(),
            generation: 1,
        };
        let pages = Arc::new(PageInfoStore::default());
        let selection = Arc::new(Mutex::new(BrowserPreviewSelectionState::default()));
        let callbacks = DocumentCallbacks {
            page_info: Arc::downgrade(&pages),
            selection: Arc::downgrade(&selection),
        };
        let page = |title: &str| BrowserPreviewPageInfo {
            url: format!("https://example.org/{title}"),
            title: title.into(),
            annotation_requested: false,
            interaction_ready: true,
        };
        selection.lock().unwrap().enable(scope.clone()).unwrap();
        let old = pages.lock().unwrap().begin(&scope).unwrap().unwrap();
        callbacks.document_started().unwrap();
        assert_eq!(selection.lock().unwrap().next_generation, 2);
        let mut store = pages.lock().unwrap();
        let current = store.begin(&scope).unwrap().unwrap();
        store.complete(&old, Ok(page("A")));
        store.complete(&current, Ok(page("B")));
        assert_eq!(store.take(&scope).unwrap().unwrap().title, "B");
    }
}
