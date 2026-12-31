//! Windows profile ownership for the webview commands enabled in capabilities/default.json.
//! Tauri's built-in JS window factory resolves its own per-label data directory.
//! Register the app's factory before loading main, keeping the existing webview
//! command permissions and the same window creation / error event protocol.
use crate::paths::OverlayRuntimePaths;
use tauri::{
    utils::config::WindowConfig, AppHandle, Manager, Runtime, Webview, WebviewUrl,
    WebviewWindowBuilder,
};

fn validate_menu(caller: &str, options: &WindowConfig) -> Result<(), String> {
    let generation = match &options.url {
        WebviewUrl::App(path) => path
            .to_str()
            .and_then(|path| path.strip_prefix("native-menu.html?generation="))
            .and_then(|value| value.parse::<u64>().ok()),
        _ => None,
    };
    if crate::window::is_workbench(caller)
        && options.label == format!("native-menu-surface-{caller}")
        && options.parent.as_deref() == Some(caller)
        && generation.is_some_and(|value| value > 0)
    {
        Ok(())
    } else {
        Err("Expected a native menu document owned by the calling window".into())
    }
}

#[tauri::command]
async fn create_webview_window<R: Runtime>(
    webview: Webview<R>,
    options: WindowConfig,
) -> Result<(), String> {
    validate_menu(webview.label(), &options)?;
    let app = webview.app_handle();
    let directory = app.state::<OverlayRuntimePaths>().webview_dir.clone();
    WebviewWindowBuilder::from_config(app, &options)
        .map_err(|error| error.to_string())?
        .data_directory(directory)
        .build()
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn webview_descriptor(window_label: &str, label: &str) -> serde_json::Value {
    serde_json::json!({ "windowLabel": window_label, "label": label })
}

#[tauri::command]
async fn get_all_webviews<R: Runtime>(app: AppHandle<R>) -> Vec<serde_json::Value> {
    app.webviews()
        .values()
        .map(|view| webview_descriptor(view.window_ref().label(), view.label()))
        .collect()
}

fn resolve<R: Runtime>(view: Webview<R>, label: Option<String>) -> tauri::Result<Webview<R>> {
    match label.filter(|value| !value.is_empty()) {
        Some(label) => view
            .get_webview(&label)
            .ok_or(tauri::Error::WebviewNotFound),
        None => Ok(view),
    }
}

#[tauri::command]
async fn webview_position<R: Runtime>(
    webview: Webview<R>,
    label: Option<String>,
) -> tauri::Result<tauri::PhysicalPosition<i32>> {
    resolve(webview, label)?.position()
}

#[tauri::command]
async fn webview_size<R: Runtime>(
    webview: Webview<R>,
    label: Option<String>,
) -> tauri::Result<tauri::PhysicalSize<u32>> {
    resolve(webview, label)?.size()
}

#[cfg(any(debug_assertions, feature = "devtools"))]
#[tauri::command]
async fn internal_toggle_devtools<R: Runtime>(
    webview: Webview<R>,
    label: Option<String>,
) -> tauri::Result<()> {
    let view = resolve(webview, label)?;
    if view.is_devtools_open() {
        view.close_devtools()
    } else {
        view.open_devtools()
    }
    Ok(())
}

pub(crate) fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let builder = tauri::plugin::Builder::new("webview");
    #[cfg(any(debug_assertions, feature = "devtools"))]
    let builder = builder.js_init_script(
        r#"
        document.addEventListener("keydown", event => {
          if (event.ctrlKey && event.shiftKey && event.code === "KeyI")
            window.__TAURI_INTERNALS__.invoke("plugin:webview|internal_toggle_devtools");
        });
    "#,
    );
    builder
        .invoke_handler(tauri::generate_handler![
            create_webview_window,
            get_all_webviews,
            webview_position,
            webview_size,
            #[cfg(any(debug_assertions, feature = "devtools"))]
            internal_toggle_devtools
        ])
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webview_descriptor_matches_tauri_client() {
        assert_eq!(
            webview_descriptor("main", "preview"),
            serde_json::json!({ "windowLabel": "main", "label": "preview" })
        );
    }

    #[test]
    fn trusted_menu_configuration_uses_a_local_generation_bound_document() {
        let mut options: WindowConfig = serde_json::from_value(serde_json::json!({
            "label":"native-menu-surface-main", "parent":"main", "url":"native-menu.html?generation=42"
        }))
        .unwrap();
        assert_eq!(validate_menu("main", &options), Ok(()));
        options.label = "native-menu-surface-workbench-2".into();
        options.parent = Some("workbench-2".into());
        assert_eq!(validate_menu("workbench-2", &options), Ok(()));
        assert_eq!(
            validate_menu("main", &options),
            Err("Expected a native menu document owned by the calling window".into())
        );
        options.url = WebviewUrl::External(tauri::Url::parse("https://example.org").unwrap());
        assert_eq!(
            validate_menu("workbench-2", &options),
            Err("Expected a native menu document owned by the calling window".into())
        );
    }
}
