use super::scope::{
    browser_preview_webview_label, with_browser_preview_scope, BrowserPreviewCallbackOwner,
    BrowserPreviewCallbackStore, BrowserPreviewScopeOwner,
};
use crate::contracts::deserialize_present_value;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{AppHandle, Manager, Runtime};
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BrowserPreviewSelection {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    label: String,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    tag_name: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    selector: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    js_path: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    dom_path: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    text_preview: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    role: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    accessible_name: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    page_url: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    page_title: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    source_hint: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    computed_color: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    computed_font: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    anchor_x: Option<f64>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    anchor_y: Option<f64>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_value",
        skip_serializing_if = "Option::is_none"
    )]
    captured_at: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BrowserPreviewSelectionLabels {
    page: String,
    target: String,
    source: String,
    color: String,
    font: String,
    placeholder: String,
    cancel: String,
    send: String,
    label: String,
    annotate: String,
    context_hint: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BrowserPreviewSelectionPalette {
    surface: String,
    surface_inset: String,
    surface_hover: String,
    text: String,
    text_muted: String,
    border: String,
    accent: String,
    accent_dim: String,
    accent_ring: String,
    shadow: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BrowserPreviewSelectionPresentation {
    labels: BrowserPreviewSelectionLabels,
    palette: BrowserPreviewSelectionPalette,
}

fn clean_browser_preview_selection_value(name: &str, value: String) -> Result<String, String> {
    let value = value.trim().to_string();
    if value.is_empty() {
        return Err(format!(
            "browser preview selection presentation value `{name}` must not be blank"
        ));
    }
    Ok(value)
}

fn validate_browser_preview_selection_labels(
    labels: BrowserPreviewSelectionLabels,
) -> Result<BrowserPreviewSelectionLabels, String> {
    Ok(BrowserPreviewSelectionLabels {
        page: clean_browser_preview_selection_value("page", labels.page)?,
        target: clean_browser_preview_selection_value("target", labels.target)?,
        source: clean_browser_preview_selection_value("source", labels.source)?,
        color: clean_browser_preview_selection_value("color", labels.color)?,
        font: clean_browser_preview_selection_value("font", labels.font)?,
        placeholder: clean_browser_preview_selection_value("placeholder", labels.placeholder)?,
        cancel: clean_browser_preview_selection_value("cancel", labels.cancel)?,
        send: clean_browser_preview_selection_value("send", labels.send)?,
        label: clean_browser_preview_selection_value("label", labels.label)?,
        annotate: clean_browser_preview_selection_value("annotate", labels.annotate)?,
        context_hint: clean_browser_preview_selection_value("contextHint", labels.context_hint)?,
    })
}

fn validate_browser_preview_selection_palette(
    palette: BrowserPreviewSelectionPalette,
) -> Result<BrowserPreviewSelectionPalette, String> {
    Ok(BrowserPreviewSelectionPalette {
        surface: clean_browser_preview_selection_value("surface", palette.surface)?,
        surface_inset: clean_browser_preview_selection_value(
            "surfaceInset",
            palette.surface_inset,
        )?,
        surface_hover: clean_browser_preview_selection_value(
            "surfaceHover",
            palette.surface_hover,
        )?,
        text: clean_browser_preview_selection_value("text", palette.text)?,
        text_muted: clean_browser_preview_selection_value("textMuted", palette.text_muted)?,
        border: clean_browser_preview_selection_value("border", palette.border)?,
        accent: clean_browser_preview_selection_value("accent", palette.accent)?,
        accent_dim: clean_browser_preview_selection_value("accentDim", palette.accent_dim)?,
        accent_ring: clean_browser_preview_selection_value("accentRing", palette.accent_ring)?,
        shadow: clean_browser_preview_selection_value("shadow", palette.shadow)?,
    })
}

fn validate_browser_preview_selection_presentation(
    presentation: BrowserPreviewSelectionPresentation,
) -> Result<BrowserPreviewSelectionPresentation, String> {
    Ok(BrowserPreviewSelectionPresentation {
        labels: validate_browser_preview_selection_labels(presentation.labels)?,
        palette: validate_browser_preview_selection_palette(presentation.palette)?,
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum BrowserPreviewSelectionResult {
    Comment {
        selection: BrowserPreviewSelection,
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
    pub(super) callbacks: BrowserPreviewCallbackStore<BrowserPreviewSelectionResult>,
}

impl BrowserPreviewSelectionState {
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

fn clean_browser_preview_selection_text(input: Option<String>) -> Option<String> {
    input
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(500).collect())
}

fn clean_browser_preview_selection_number(input: Option<f64>) -> Option<f64> {
    input.filter(|value| value.is_finite())
}

fn validate_browser_preview_selection(
    selection: BrowserPreviewSelection,
) -> Result<BrowserPreviewSelection, String> {
    if !selection.x.is_finite()
        || !selection.y.is_finite()
        || !selection.width.is_finite()
        || !selection.height.is_finite()
        || selection.width <= 0.0
        || selection.height <= 0.0
    {
        return Err(
            "browser preview selection must contain finite x/y and positive width/height"
                .to_string(),
        );
    }
    let label = selection.label.trim().to_string();
    if label.is_empty() {
        return Err("browser preview selection label must not be empty".to_string());
    }
    Ok(BrowserPreviewSelection {
        x: selection.x,
        y: selection.y,
        width: selection.width,
        height: selection.height,
        label: label.chars().take(200).collect(),
        tag_name: clean_browser_preview_selection_text(selection.tag_name),
        selector: clean_browser_preview_selection_text(selection.selector),
        js_path: clean_browser_preview_selection_text(selection.js_path),
        dom_path: clean_browser_preview_selection_text(selection.dom_path),
        text_preview: clean_browser_preview_selection_text(selection.text_preview),
        role: clean_browser_preview_selection_text(selection.role),
        accessible_name: clean_browser_preview_selection_text(selection.accessible_name),
        page_url: clean_browser_preview_selection_text(selection.page_url),
        page_title: clean_browser_preview_selection_text(selection.page_title),
        source_hint: clean_browser_preview_selection_text(selection.source_hint),
        computed_color: clean_browser_preview_selection_text(selection.computed_color),
        computed_font: clean_browser_preview_selection_text(selection.computed_font),
        anchor_x: clean_browser_preview_selection_number(selection.anchor_x),
        anchor_y: clean_browser_preview_selection_number(selection.anchor_y),
        captured_at: clean_browser_preview_selection_number(selection.captured_at),
    })
}

fn browser_preview_selection_set_enabled_script(
    enabled: bool,
    presentation: Option<&BrowserPreviewSelectionPresentation>,
) -> Result<String, String> {
    let presentation_json = presentation
        .map(|value| serde_json::to_string(value).map_err(|err| err.to_string()))
        .transpose()?;
    if enabled {
        let presentation_json = presentation_json.ok_or_else(|| {
            "browser preview selection presentation is required when enabling selection".to_string()
        })?;
        Ok(format!(
            "window.__OPENCORVUS_PREVIEW_SELECTION__ && window.__OPENCORVUS_PREVIEW_SELECTION__.setEnabled(true, {presentation_json});"
        ))
    } else if let Some(presentation_json) = presentation_json {
        Ok(format!(
            "window.__OPENCORVUS_PREVIEW_SELECTION__ && window.__OPENCORVUS_PREVIEW_SELECTION__.setEnabled(false, {presentation_json});"
        ))
    } else {
        Ok("window.__OPENCORVUS_PREVIEW_SELECTION__ && window.__OPENCORVUS_PREVIEW_SELECTION__.setEnabled(false);".to_string())
    }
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
            Some(begin_browser_preview_selection(&surface_id, scope.clone())?)
        } else {
            clear_browser_preview_selection_state(&surface_id)?;
            None
        };
        let script = browser_preview_selection_set_enabled_script(enabled, presentation.as_ref())?;
        if let Err(error) = webview.eval(script) {
            if let Some(owner) = owner.as_ref() {
                invalidate_browser_preview_selection_owner(&surface_id, owner)?;
            }
            return Err(error.to_string());
        }
        Ok(true)
    })
}

// Deserialization mirror of the guest runtime's published selection payload
// (`window.__OPENCORVUS_PREVIEW_SELECTION_RESULT__`). The host reads this global
// via `eval_with_callback` while the overlay is polling for completion.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum GuestSelectionPayload {
    Waiting {},
    Comment {
        selection: BrowserPreviewSelection,
        comment: String,
    },
    Canceled {},
    Error {
        message: String,
    },
}

// Read and clear the guest global that stores the latest selection/cancel. The
// expression always returns one JSON document as a string, which wry serializes
// into the callback as a JSON string. This is the sole callback wire format.
const BROWSER_PREVIEW_SELECTION_DRAIN_SCRIPT: &str = r#"(function () {
  try {
    var value = window.__OPENCORVUS_PREVIEW_SELECTION_RESULT__;
    window.__OPENCORVUS_PREVIEW_SELECTION_RESULT__ = null;
    if (value == null || value === "") return JSON.stringify({ kind: "waiting" });
    if (typeof value !== "string") {
      return JSON.stringify({ kind: "error", message: "guest selection result must be a JSON string" });
    }
    return value;
  } catch (err) {
    return JSON.stringify({ kind: "error", message: String(err && err.message ? err.message : err) });
  }
})()"#;

pub(super) fn decode_guest_selection_payload(
    raw: &str,
) -> Result<Option<BrowserPreviewSelectionResult>, String> {
    let inner = serde_json::from_str::<String>(raw.trim())
        .map_err(|err| format!("browser preview selection callback is not a JSON string: {err}"))?;
    let payload = serde_json::from_str::<GuestSelectionPayload>(&inner)
        .map_err(|err| format!("browser preview guest selection payload is invalid: {err}"))?;
    let result = match payload {
        GuestSelectionPayload::Waiting {} => return Ok(None),
        GuestSelectionPayload::Error { message } => {
            return Err(format!("browser preview guest selection failed: {message}"));
        }
        GuestSelectionPayload::Canceled {} => BrowserPreviewSelectionResult::Canceled,
        GuestSelectionPayload::Comment { selection, comment } => {
            let selection = validate_browser_preview_selection(selection)?;
            let comment = comment.trim();
            if comment.is_empty() {
                return Err("browser preview guest selection comment is empty".to_string());
            }
            BrowserPreviewSelectionResult::Comment {
                selection,
                comment: comment.chars().take(2000).collect(),
            }
        }
    };
    Ok(Some(result))
}

fn store_guest_selection_payload(
    state: &Mutex<BrowserPreviewSelectionState>,
    owner: &BrowserPreviewCallbackOwner,
    raw: &str,
) -> Result<(), String> {
    let mut state = state.lock().map_err(|err| err.to_string())?;
    match decode_guest_selection_payload(raw) {
        Ok(None) => state.callbacks.cancel(owner),
        Ok(Some(result)) => state.callbacks.complete(owner, Ok(result)),
        Err(error) => state.callbacks.complete(owner, Err(error)),
    }
    Ok(())
}

// Pull-and-clear the latest guest selection state. The overlay polls this after
// entering selection mode; returns None while the guest comment panel remains
// open. A host-side pull reads the guest global via `eval_with_callback`; its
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
            if let Some(completion) = state.callbacks.take(&callback_scope) {
                return completion.map(Some);
            }
            state.callbacks.begin(&callback_scope)?
        };
        if let Some(owner) = request_owner {
            let callback_owner = owner.clone();
            let callback_state = std::sync::Arc::downgrade(&selection_state);
            if let Err(error) =
                webview.eval_with_callback(BROWSER_PREVIEW_SELECTION_DRAIN_SCRIPT, move |raw| {
                    let Some(callback_state) = callback_state.upgrade() else {
                        return;
                    };
                    if let Err(error) =
                        store_guest_selection_payload(&callback_state, &callback_owner, &raw)
                    {
                        eprintln!("browser preview selection callback store failed: {error}");
                    }
                })
            {
                let mut state = selection_state.lock().map_err(|err| err.to_string())?;
                state.callbacks.cancel(&owner);
                return Err(error.to_string());
            }
        }
        Ok(None)
    })
}
