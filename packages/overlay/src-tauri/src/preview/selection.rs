mod model;
use model::{validate_browser_preview_selection, validate_browser_preview_selection_presentation};
pub(crate) use model::{BrowserPreviewSelection, BrowserPreviewSelectionPresentation};

use super::scope::{
    browser_preview_webview_label, with_browser_preview_scope, BrowserPreviewCallbackOwner,
    BrowserPreviewCallbackStore, BrowserPreviewScopeOwner,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum BrowserPreviewSelectionResult {
    Comment {
        selection: Box<BrowserPreviewSelection>,
        comment: String,
    },
    Canceled,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct BrowserPreviewSelectionOwner {
    scope: BrowserPreviewScopeOwner,
    generation: u64,
}

#[derive(Default)]
pub(super) struct BrowserPreviewSelectionState {
    pub(super) active: Option<BrowserPreviewSelectionOwner>,
    pub(super) next_generation: u64,
    pub(super) callbacks: BrowserPreviewCallbackStore<SelectionDelivery>,
    last_delivery: Option<(u64, String, u64)>,
}

impl BrowserPreviewSelectionState {
    pub(super) fn consume(
        &mut self,
        scope: &BrowserPreviewScopeOwner,
        acknowledge: impl FnOnce(&str, u64) -> Result<(), String>,
    ) -> Result<Option<BrowserPreviewSelectionResult>, String> {
        // Keep the validated host copy until the acknowledgement is queued.
        // A subsequent poll may observe the same slot before guest dispatch.
        if let Some(delivery) = self.callbacks.peek(scope) {
            acknowledge(&delivery.document_id, delivery.result_id)?;
        }
        let Some(delivery) = self.callbacks.take(scope).transpose()? else {
            return Ok(None);
        };
        let receipt = (scope.generation, delivery.document_id, delivery.result_id);
        if self.last_delivery.as_ref() == Some(&receipt) {
            return Ok(None);
        }
        self.last_delivery = Some(receipt);
        delivery.result.map(Some)
    }

    pub(super) fn enable(
        &mut self,
        scope: BrowserPreviewScopeOwner,
    ) -> Result<BrowserPreviewSelectionOwner, String> {
        self.next_generation = self
            .next_generation
            .checked_add(1)
            .ok_or_else(|| "browser preview selection generation overflowed".to_string())?;
        let owner = BrowserPreviewSelectionOwner {
            scope,
            generation: self.next_generation,
        };
        self.active = Some(owner.clone());
        self.callbacks.clear();
        Ok(owner)
    }

    pub(super) fn retire_document(&mut self) -> Result<(), String> {
        self.last_delivery = None;
        self.disable()
    }

    pub(super) fn disable(&mut self) -> Result<(), String> {
        self.next_generation = self
            .next_generation
            .checked_add(1)
            .ok_or_else(|| "browser preview selection generation overflowed".to_string())?;
        self.active = None;
        self.callbacks.clear();
        Ok(())
    }
}

pub(super) static BROWSER_PREVIEW_SELECTIONS: OnceLock<
    Mutex<HashMap<String, Arc<Mutex<BrowserPreviewSelectionState>>>>,
> = OnceLock::new();

pub(super) fn browser_preview_selection_state(
    surface_id: &str,
) -> Result<Arc<Mutex<BrowserPreviewSelectionState>>, String> {
    let mut selections = BROWSER_PREVIEW_SELECTIONS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|err| err.to_string())?;
    Ok(selections
        .entry(surface_id.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(BrowserPreviewSelectionState::default())))
        .clone())
}

fn browser_preview_selection_set_enabled_script(
    enabled: bool,
    presentation: Option<&BrowserPreviewSelectionPresentation>,
) -> Result<String, String> {
    let presentation_json = serde_json::to_string(&presentation).map_err(|err| err.to_string())?;
    Ok(format!("window.__OPENCORVUS_PREVIEW_SELECTION__?.setEnabled('__SCOPE_GENERATION__', {enabled}, {presentation_json});"))
}

pub(super) fn clear_browser_preview_selection_state(surface_id: &str) -> Result<(), String> {
    browser_preview_selection_state(surface_id)?
        .lock()
        .map_err(|err| err.to_string())?
        .disable()
}

fn begin_browser_preview_selection(
    surface_id: &str,
    scope: BrowserPreviewScopeOwner,
) -> Result<BrowserPreviewSelectionOwner, String> {
    browser_preview_selection_state(surface_id)?
        .lock()
        .map_err(|err| err.to_string())?
        .enable(scope)
}

fn invalidate_browser_preview_selection_owner(
    surface_id: &str,
    owner: &BrowserPreviewSelectionOwner,
) -> Result<(), String> {
    let selection_state = browser_preview_selection_state(surface_id)?;
    let mut state = selection_state.lock().map_err(|err| err.to_string())?;
    if state.active.as_ref() == Some(owner) {
        state.active = None;
        state.callbacks.clear();
    }
    Ok(())
}

// Toggle the in-guest element picker inside the browser-preview child webview.
// Enabling arms the injected runtime's click capture; disabling clears it. This
// keeps element selection inside the native webview (like open-mirror-app),
// instead of trying to route clicks through a host overlay that the native
// child webview would occlude.
pub(crate) fn selection_set_enabled<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
    enabled: bool,
    presentation: Option<BrowserPreviewSelectionPresentation>,
) -> Result<bool, String> {
    let webview_label = browser_preview_webview_label(&surface_id)?;
    let webview = app
        .get_webview(&webview_label)
        .ok_or_else(|| "browser preview webview is not mounted".to_string())?;
    with_browser_preview_scope(&surface_id, &scope_key, |scope| {
        let presentation = presentation
            .map(validate_browser_preview_selection_presentation)
            .transpose()?;
        if enabled && presentation.is_none() {
            return Err(
                "browser preview selection presentation is required when enabling selection"
                    .to_string(),
            );
        }
        let owner = if enabled {
            // Retire reads started before this acknowledgement. A rejected
            // enable leaves the request in the guest for a fresh page poll.
            super::page_info::clear_browser_preview_page_info_store(&surface_id)?;
            Some(begin_browser_preview_selection(&surface_id, scope.clone())?)
        } else {
            if presentation.is_none() {
                clear_browser_preview_selection_state(&surface_id)?;
                super::page_info::clear_browser_preview_page_info_store(&surface_id)?;
            }
            None
        };
        let script = browser_preview_selection_set_enabled_script(enabled, presentation.as_ref())?;
        if let Err(error) = webview.eval(scope.guest_script(&script)) {
            if let Some(owner) = owner.as_ref() {
                invalidate_browser_preview_selection_owner(&surface_id, owner)?;
            }
            return Err(error.to_string());
        }
        Ok(true)
    })
}

// Deserialization mirror of the guest runtime's published selection payload
// in a generation-bound slot. The host reads it
// via `eval_with_callback` while the overlay is polling for completion.
#[derive(Deserialize)]
#[cfg_attr(test, derive(Serialize))]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum GuestSelectionEnvelope {
    Waiting {},
    Completed {
        generation: String,
        #[serde(rename = "documentId")]
        document_id: String,
        #[serde(rename = "resultId")]
        result_id: u64,
        payload: serde_json::Value,
    },
    Error {
        message: String,
    },
}

#[derive(Debug)]
pub(super) struct SelectionDelivery {
    pub(super) document_id: String,
    pub(super) result_id: u64,
    // Preserve a valid receipt even if the payload fails validation. The
    // exact rejected slot must be acknowledged before returning the error.
    pub(super) result: Result<BrowserPreviewSelectionResult, String>,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(Serialize))]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum GuestSelectionPayload {
    Comment {
        selection: Box<BrowserPreviewSelection>,
        comment: String,
    },
    Canceled {},
}

// Read without clearing the generation-bound guest slot that stores the latest selection/cancel. The
// expression always returns one JSON document as a string, which wry serializes
// into the callback as a JSON string. This is the sole callback wire format.
const BROWSER_PREVIEW_SELECTION_PEEK_SCRIPT: &str = r#"(function () {
  try {
    return window.__OPENCORVUS_PREVIEW_SELECTION__?.peek("__SCOPE_GENERATION__") ?? JSON.stringify({ kind: "waiting" });
  } catch (err) {
    return JSON.stringify({ kind: "error", message: String(err && err.message ? err.message : err) });
  }
})()"#;

pub(super) fn decode_guest_selection_payload(
    raw: &str,
    generation: u64,
) -> Result<Option<SelectionDelivery>, String> {
    let inner = serde_json::from_str::<String>(raw.trim())
        .map_err(|err| format!("browser preview selection callback is not a JSON string: {err}"))?;
    let payload = serde_json::from_str::<GuestSelectionEnvelope>(&inner)
        .map_err(|err| format!("browser preview guest selection payload is invalid: {err}"))?;
    let (document_id, result_id, payload) = match payload {
        GuestSelectionEnvelope::Waiting {} => return Ok(None),
        GuestSelectionEnvelope::Error { message } => {
            return Err(format!("browser preview guest selection failed: {message}"))
        }
        GuestSelectionEnvelope::Completed {
            generation: actual,
            document_id,
            result_id,
            payload,
        } => {
            if actual != generation.to_string()
                || document_id.len() != 32
                || !document_id.bytes().all(|byte| byte.is_ascii_hexdigit())
                || !(1..=9_007_199_254_740_991).contains(&result_id)
            {
                return Err("browser preview selection receipt identity mismatch".into());
            }
            (document_id, result_id, payload)
        }
    };
    Ok(Some(SelectionDelivery {
        document_id,
        result_id,
        result: validate_guest_payload(payload),
    }))
}

fn validate_guest_payload(
    payload: serde_json::Value,
) -> Result<BrowserPreviewSelectionResult, String> {
    let payload = serde_json::from_value::<GuestSelectionPayload>(payload)
        .map_err(|err| format!("browser preview guest selection payload is invalid: {err}"))?;
    Ok(match payload {
        GuestSelectionPayload::Canceled {} => BrowserPreviewSelectionResult::Canceled,
        GuestSelectionPayload::Comment {
            mut selection,
            comment,
        } => {
            *selection = validate_browser_preview_selection(*selection)?;
            let comment = comment.trim();
            if comment.is_empty() {
                return Err("browser preview guest selection comment is empty".to_string());
            }
            if comment.chars().nth(2000).is_some() {
                return Err("browser preview selection comment exceeds 2000 code points".into());
            }
            BrowserPreviewSelectionResult::Comment {
                selection,
                comment: comment.to_owned(),
            }
        }
    })
}

#[test]
fn selection_wire_preserves_guest_envelope_and_command_result() {
    let comment = r#"{"kind":"comment","selection":{"x":1.0,"y":2.0,"width":3.0,"height":4.0,"label":"target","jsPath":"document.body","pageUrl":"https://example.org/"},"comment":"inspect"}"#;
    let wire = format!(
        r#"{{"kind":"completed","generation":"7","documentId":"0123456789abcdef0123456789abcdef","resultId":1,"payload":{comment}}}"#
    );
    let envelope: GuestSelectionEnvelope = serde_json::from_str(&wire).unwrap();
    assert_eq!(
        serde_json::to_value(&envelope).unwrap(),
        serde_json::from_str::<serde_json::Value>(&wire).unwrap()
    );
    let callback = serde_json::to_string(&wire).unwrap();
    let delivery = decode_guest_selection_payload(&callback, 7)
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::to_string(&delivery.result.unwrap()).unwrap(),
        comment
    );
    assert_eq!(
        serde_json::to_string(&BrowserPreviewSelectionResult::Canceled).unwrap(),
        r#"{"kind":"canceled"}"#
    );
    assert_eq!(
        serde_json::to_string(&Option::<BrowserPreviewSelectionResult>::None).unwrap(),
        "null"
    );
}

pub(super) fn store_guest_selection_payload(
    state: &Mutex<BrowserPreviewSelectionState>,
    owner: &BrowserPreviewCallbackOwner,
    raw: &str,
) -> Result<(), String> {
    let mut state = state.lock().map_err(|err| err.to_string())?;
    let Some(active) = &state.active else {
        return Ok(());
    };
    match decode_guest_selection_payload(raw, active.scope.generation) {
        Ok(None) => state.callbacks.cancel(owner),
        Ok(Some(result)) => state.callbacks.complete_retained(owner, Ok(result)),
        Err(error) => state.callbacks.complete(owner, Err(error)),
    }
    Ok(())
}

// Pull-and-clear the latest guest selection state. The overlay polls this after
// entering selection mode; returns None while the guest comment panel remains
// open. A host-side pull reads the guest slot via `eval_with_callback`; its
// callback populates the store for the next poll.
pub(crate) fn selection_take<R: Runtime>(
    app: AppHandle<R>,
    surface_id: String,
    scope_key: String,
) -> Result<Option<BrowserPreviewSelectionResult>, String> {
    let webview_label = browser_preview_webview_label(&surface_id)?;
    let webview = app
        .get_webview(&webview_label)
        .ok_or_else(|| "browser preview selection webview is not available".to_string())?;
    let selection_state = browser_preview_selection_state(&surface_id)?;
    with_browser_preview_scope(&surface_id, &scope_key, |scope| {
        let request_owner = {
            let mut state = selection_state.lock().map_err(|err| err.to_string())?;
            let active = state
                .active
                .as_ref()
                .filter(|owner| owner.scope == *scope)
                .ok_or_else(|| {
                    "browser preview selection is not enabled for the active scope".to_string()
                })?;
            let callback_scope = active.scope.clone();
            if let Some(result) = state.consume(&callback_scope, |document, id| {
                webview.eval(scope.guest_script(&format!(
                    "window.__OPENCORVUS_PREVIEW_SELECTION__?.acknowledge('__SCOPE_GENERATION__', '{document}', {id});"
                ))).map_err(|err|err.to_string())
            })? {
                return Ok(Some(result));
            }
            state.callbacks.begin(&callback_scope)?
        };
        if let Some(owner) = request_owner {
            let callback_owner = owner.clone();
            let callback_state = std::sync::Arc::downgrade(&selection_state);
            if let Err(error) = webview.eval_with_callback(
                scope.guest_script(BROWSER_PREVIEW_SELECTION_PEEK_SCRIPT),
                move |raw| {
                    let Some(callback_state) = callback_state.upgrade() else {
                        return;
                    };
                    if let Err(error) =
                        store_guest_selection_payload(&callback_state, &callback_owner, &raw)
                    {
                        eprintln!("browser preview selection callback store failed: {error}");
                    }
                },
            ) {
                let mut state = selection_state.lock().map_err(|err| err.to_string())?;
                state.callbacks.cancel(&owner);
                return Err(error.to_string());
            }
        }
        Ok(None)
    })
}
