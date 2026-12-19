use tauri::{AppHandle, Manager, Runtime, UserAttentionType};
#[cfg(not(windows))]
use tauri_plugin_notification::NotificationExt;
#[cfg(windows)]
use winrt_toast_reborn::{register, Toast, ToastManager};

/// AUMID means Application User Model ID, the stable identity Windows requires
/// for a portable desktop executable to submit an attributed system toast.
#[cfg(windows)]
fn windows_notification_identity<'a>(
    application_id: &'a str,
    product_name: Option<&'a str>,
) -> Result<(&'a str, &'a str), String> {
    let display_name = product_name.ok_or_else(|| {
        "Windows notification display name is missing from Tauri configuration".to_string()
    })?;
    Ok((application_id, display_name))
}

#[cfg(windows)]
fn send_overlay_system_notification<R: Runtime>(
    app: &AppHandle<R>,
    title: &str,
    body: Option<&str>,
) -> Result<(), String> {
    let config = app.config();
    let (application_id, display_name) =
        windows_notification_identity(config.identifier.as_str(), config.product_name.as_deref())?;
    register(application_id, display_name, None).map_err(|error| {
        format!("cannot register Windows notification identity {application_id}: {error}")
    })?;

    let mut toast = Toast::new();
    toast.text1(title);
    if let Some(body) = body {
        toast.text2(body);
    }
    let manager = ToastManager::new(application_id);
    manager
        .show(&toast)
        .map_err(|error| format!("cannot submit Windows system notification: {error}"))
}

#[cfg(not(windows))]
fn send_overlay_system_notification<R: Runtime>(
    app: &AppHandle<R>,
    title: &str,
    body: Option<&str>,
) -> Result<(), String> {
    let mut notification = app.notification().builder().title(title);
    if let Some(body) = body {
        notification = notification.body(body);
    }
    notification
        .show()
        .map_err(|error| format!("cannot submit system notification: {error}"))
}

pub(crate) fn notification_send<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    body: Option<String>,
) -> Result<bool, String> {
    deliver_native_message_notification(
        || request_native_notification_attention(&app),
        || send_overlay_system_notification(&app, &title, body.as_deref()),
    )
}

fn deliver_native_message_notification(
    request_attention: impl FnOnce() -> Result<(), String>,
    send_system_notification: impl FnOnce() -> Result<(), String>,
) -> Result<bool, String> {
    request_attention()?;
    send_system_notification()?;
    Ok(true)
}

fn native_notification_attention_type() -> UserAttentionType {
    UserAttentionType::Informational
}

fn request_native_notification_attention<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or_else(|| {
        "main window is unavailable for native notification attention".to_string()
    })?;
    window
        .request_user_attention(Some(native_notification_attention_type()))
        .map_err(|error| format!("cannot request native notification attention: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_message_delivery_requests_attention_before_system_notification() {
        let effects = std::cell::RefCell::new(Vec::new());
        let accepted = deliver_native_message_notification(
            || {
                effects.borrow_mut().push(format!(
                    "attention:{:?}",
                    native_notification_attention_type()
                ));
                Ok(())
            },
            || {
                effects.borrow_mut().push("system-notification".to_string());
                Ok(())
            },
        )
        .expect("native delivery should succeed");

        assert!(accepted);
        assert_eq!(
            effects.into_inner(),
            ["attention:Informational", "system-notification"]
        );
    }
}
