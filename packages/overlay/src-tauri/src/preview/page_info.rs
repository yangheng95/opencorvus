use super::scope::{
    browser_preview_callback_start_failed, browser_preview_webview_label,
    with_browser_preview_scope, BrowserPreviewCallbackOwner, BrowserPreviewCallbackStore,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{AppHandle, Manager, Runtime};

const BROWSER_PREVIEW_PAGE_INFO_SCRIPT: &str = r#"(function () {
  try {
    var runtime = window.__OPENCORVUS_PREVIEW_SELECTION__;
    if (runtime) runtime.bindScope("__SCOPE_GENERATION__");
    var annotationRequested = !!(runtime && runtime.peekContextRequest("__SCOPE_GENERATION__"));
    var interactionReady = !!(runtime && typeof runtime.interactionReady === "function" && runtime.interactionReady());
    return JSON.stringify({ kind: "page", url: location.href, title: document.title || "", annotationRequested: annotationRequested, interactionReady: interactionReady });
  }
  catch (error) {
    return JSON.stringify({ kind: "error", message: String(error && error.message ? error.message : error) });
  }
})()"#;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BrowserPreviewPageInfo {
    pub(super) url: String,
    pub(super) title: String,
    pub(super) annotation_requested: bool,
    pub(super) interaction_ready: bool,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum GuestPageInfoPayload {
    Page {
        url: String,
        title: String,
        annotation_requested: bool,
        interaction_ready: bool,
    },
    Error {
        message: String,
    },
}

pub(super) type PageInfoStore = Mutex<BrowserPreviewCallbackStore<BrowserPreviewPageInfo>>;

pub(super) static BROWSER_PREVIEW_PAGE_INFO: OnceLock<Mutex<HashMap<String, Arc<PageInfoStore>>>> =
    OnceLock::new();

pub(super) fn browser_preview_page_info_store(
    surface_id: &str,
) -> Result<Arc<PageInfoStore>, String> {
    let mut stores = BROWSER_PREVIEW_PAGE_INFO
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|err| err.to_string())?;
    Ok(stores
        .entry(surface_id.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(BrowserPreviewCallbackStore::default())))
        .clone())
}

pub(super) fn clear_browser_preview_page_info_store(surface_id: &str) -> Result<(), String> {
    browser_preview_page_info_store(surface_id)?
        .lock()
        .map_err(|err| err.to_string())?
        .clear();
    Ok(())
}

pub(super) fn decode_browser_preview_page_info(
    raw: &str,
) -> Result<BrowserPreviewPageInfo, String> {
    let inner = serde_json::from_str::<String>(raw.trim())
        .map_err(|err| format!("browser preview page callback is not a JSON string: {err}"))?;
    match serde_json::from_str::<GuestPageInfoPayload>(&inner)
        .map_err(|err| format!("browser preview guest page payload is invalid: {err}"))?
    {
        GuestPageInfoPayload::Error { message } => Err(format!(
            "browser preview guest page inspection failed: {message}"
        )),
        GuestPageInfoPayload::Page {
            url,
            title,
            annotation_requested,
            interaction_ready,
        } => {
            let url = url.trim().to_string();
            if url.is_empty() {
                return Err("browser preview guest page URL is empty".to_string());
            }
            Ok(BrowserPreviewPageInfo {
                url,
                title: title.trim().chars().take(240).collect(),
                annotation_requested,
                interaction_ready,
            })
        }
    }
}

fn store_browser_preview_page_info(
    store: &PageInfoStore,
    owner: &BrowserPreviewCallbackOwner,
    raw: &str,
) -> Result<(), String> {
    let completion = decode_browser_preview_page_info(raw);
    let mut callbacks = store.lock().map_err(|err| err.to_string())?;
    if completion
        .as_ref()
        .is_ok_and(|page| page.annotation_requested)
    {
        // Only enabling selection in this scope acknowledges the guest request.
        callbacks.complete_retained(owner, completion);
    } else {
        callbacks.complete(owner, completion);
    }
    Ok(())
}

// Report the live URL and document title of the browser-preview child webview.
// The callback refreshes the page record for the next poll while the command
// returns the latest record that belongs to the current URL.
pub(crate) fn current_page<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
) -> Result<Option<BrowserPreviewPageInfo>, String> {
    let webview_label = browser_preview_webview_label(&surface_id)?;
    let webview = app
        .get_webview(&webview_label)
        .ok_or_else(|| "browser preview webview is not mounted".to_string())?;
    let page_info_store = browser_preview_page_info_store(&surface_id)?;
    with_browser_preview_scope(&surface_id, &scope_key, |scope| {
        let request_owner = {
            let mut store = page_info_store.lock().map_err(|err| err.to_string())?;
            if let Some(completion) = store.take(scope) {
                return completion.map(Some);
            }
            store.begin(scope)?
        };
        if let Some(owner) = request_owner {
            let callback_owner = owner.clone();
            let callback_store = std::sync::Arc::downgrade(&page_info_store);
            if let Err(error) = webview.eval_with_callback(
                scope.guest_script(BROWSER_PREVIEW_PAGE_INFO_SCRIPT),
                move |raw| {
                    let Some(callback_store) = callback_store.upgrade() else {
                        return;
                    };
                    if let Err(error) =
                        store_browser_preview_page_info(&callback_store, &callback_owner, &raw)
                    {
                        eprintln!("browser preview page callback store failed: {error}");
                    }
                },
            ) {
                return browser_preview_callback_start_failed(
                    &page_info_store,
                    &owner,
                    error.to_string(),
                );
            }
        }
        Ok(None)
    })
}
