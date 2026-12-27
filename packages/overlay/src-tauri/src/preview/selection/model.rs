use crate::contracts::deserialize_present_value;
use serde::{Deserialize, Serialize};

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

pub(super) fn validate_browser_preview_selection_presentation(
    presentation: BrowserPreviewSelectionPresentation,
) -> Result<BrowserPreviewSelectionPresentation, String> {
    Ok(BrowserPreviewSelectionPresentation {
        labels: validate_browser_preview_selection_labels(presentation.labels)?,
        palette: validate_browser_preview_selection_palette(presentation.palette)?,
    })
}

fn clean_browser_preview_selection_text(input: Option<String>) -> Option<String> {
    input
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(500).collect())
}

// Identity fields must remain directly usable in the source document.
// Count Unicode code points, separately from the 500-character display limit.
fn selection_identity(name: &str, input: Option<String>) -> Result<Option<String>, String> {
    const LIMIT: usize = 16_384;
    if input
        .as_ref()
        .is_some_and(|value| value.chars().nth(LIMIT).is_some())
    {
        return Err(format!(
            "browser preview selection {name} exceeds {LIMIT} characters"
        ));
    }
    Ok(input.filter(|value| !value.trim().is_empty()))
}

fn clean_browser_preview_selection_number(input: Option<f64>) -> Option<f64> {
    input.filter(|value| value.is_finite())
}

pub(super) fn validate_browser_preview_selection(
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
        selector: selection_identity("selector", selection.selector)?,
        js_path: selection_identity("jsPath", selection.js_path)?,
        dom_path: selection_identity("domPath", selection.dom_path)?,
        text_preview: clean_browser_preview_selection_text(selection.text_preview),
        role: clean_browser_preview_selection_text(selection.role),
        accessible_name: clean_browser_preview_selection_text(selection.accessible_name),
        page_url: selection_identity("pageUrl", selection.page_url)?,
        page_title: clean_browser_preview_selection_text(selection.page_title),
        source_hint: clean_browser_preview_selection_text(selection.source_hint),
        computed_color: clean_browser_preview_selection_text(selection.computed_color),
        computed_font: clean_browser_preview_selection_text(selection.computed_font),
        anchor_x: clean_browser_preview_selection_number(selection.anchor_x),
        anchor_y: clean_browser_preview_selection_number(selection.anchor_y),
        captured_at: clean_browser_preview_selection_number(selection.captured_at),
    })
}
