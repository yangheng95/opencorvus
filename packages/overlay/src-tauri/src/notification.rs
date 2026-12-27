use tauri::{AppHandle, Manager, Runtime, UserAttentionType};
#[cfg(not(windows))]
use tauri_plugin_notification::NotificationExt;
#[cfg(any(not(windows), test))]
use tauri_plugin_notification::PermissionState;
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

#[cfg(any(windows, test))]
fn evaluate_windows_notification_permission(
    policy_toast_disabled: Option<u32>,
    global_toast_enabled: Option<u32>,
    app_enabled: Option<u32>,
) -> &'static str {
    if policy_toast_disabled == Some(1) || global_toast_enabled == Some(0) || app_enabled == Some(0)
    {
        "denied"
    } else {
        "granted"
    }
}

#[cfg(any(not(windows), test))]
fn host_permission_from_state(state: PermissionState) -> &'static str {
    match state {
        PermissionState::Granted => "granted",
        PermissionState::Denied => "denied",
        PermissionState::Prompt | PermissionState::PromptWithRationale => "default",
    }
}

#[cfg(windows)]
const HKEY_CURRENT_USER: isize = -2147483647i32 as isize;
#[cfg(windows)]
const HKEY_LOCAL_MACHINE: isize = -2147483646i32 as isize;

#[cfg(any(windows, test))]
fn registry_dword_result(
    status: u32,
    size: u32,
    data: u32,
    name: &str,
) -> Result<Option<u32>, String> {
    const ERROR_SUCCESS: u32 = 0;
    const ERROR_FILE_NOT_FOUND: u32 = 2;
    const ERROR_PATH_NOT_FOUND: u32 = 3;
    match status {
        ERROR_SUCCESS if size == std::mem::size_of::<u32>() as u32 => Ok(Some(data)),
        ERROR_SUCCESS => Err(format!(
            "Invalid notification registry DWORD size for {name}: {size}"
        )),
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(None),
        _ => Err(format!(
            "Cannot read notification registry value {name}: Windows error {status}"
        )),
    }
}

#[cfg(windows)]
fn read_windows_registry_dword(
    root_key: isize,
    subkey: &str,
    value_name: &str,
) -> Result<Option<u32>, String> {
    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;

    const RRF_RT_REG_DWORD: u32 = 0x0000_0010;
    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(
            hkey: *mut c_void,
            lpsubkey: *const u16,
            lpvalue: *const u16,
            dwflags: u32,
            pdwtype: *mut u32,
            pvdata: *mut c_void,
            pcbdata: *mut u32,
        ) -> u32;
    }

    let wide_subkey: Vec<u16> = OsStr::new(subkey).encode_wide().chain(Some(0)).collect();
    let wide_value: Vec<u16> = OsStr::new(value_name)
        .encode_wide()
        .chain(Some(0))
        .collect();
    let mut data: u32 = 0;
    let mut size: u32 = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            root_key as *mut c_void,
            wide_subkey.as_ptr(),
            wide_value.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut data as *mut u32).cast::<c_void>(),
            &mut size,
        )
    };
    registry_dword_result(status, size, data, value_name)
}

#[cfg(windows)]
fn windows_notification_permission(application_id: &str) -> Result<&'static str, String> {
    let policy_subkey = r"Software\Policies\Microsoft\Windows\CurrentVersion\PushNotifications";
    let hkcu_policy = read_windows_registry_dword(
        HKEY_CURRENT_USER,
        policy_subkey,
        "NoToastApplicationNotification",
    )?;
    let hklm_policy = read_windows_registry_dword(
        HKEY_LOCAL_MACHINE,
        policy_subkey,
        "NoToastApplicationNotification",
    )?;
    let policy_toast_disabled = if hkcu_policy == Some(1) || hklm_policy == Some(1) {
        Some(1)
    } else {
        hkcu_policy.or(hklm_policy)
    };
    let global_toast_enabled = read_windows_registry_dword(
        HKEY_CURRENT_USER,
        r"Software\Microsoft\Windows\CurrentVersion\PushNotifications",
        "ToastEnabled",
    )?;
    let app_key = format!(
        r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\{application_id}"
    );
    let app_enabled = read_windows_registry_dword(HKEY_CURRENT_USER, &app_key, "Enabled")?;
    Ok(evaluate_windows_notification_permission(
        policy_toast_disabled,
        global_toast_enabled,
        app_enabled,
    ))
}

pub(crate) fn notification_permission<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<&'static str, String> {
    #[cfg(windows)]
    {
        windows_notification_permission(app.config().identifier.as_str())
    }
    #[cfg(not(windows))]
    {
        let state = app
            .notification()
            .permission_state()
            .map_err(|error| format!("cannot check system notification permission: {error}"))?;
        Ok(host_permission_from_state(state))
    }
}

pub(crate) fn notification_request_permission<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<&'static str, String> {
    #[cfg(windows)]
    {
        windows_notification_permission(app.config().identifier.as_str())
    }
    #[cfg(not(windows))]
    {
        let state = app
            .notification()
            .request_permission()
            .map_err(|error| format!("cannot request system notification permission: {error}"))?;
        Ok(host_permission_from_state(state))
    }
}

#[cfg(windows)]
pub(crate) fn send_overlay_system_notification<R: Runtime>(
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
pub(crate) fn send_overlay_system_notification<R: Runtime>(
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

    #[test]
    fn registry_observation_distinguishes_missing_values_from_access_and_type_errors() {
        assert_eq!(registry_dword_result(0, 4, 1, "Enabled"), Ok(Some(1)));
        assert_eq!(registry_dword_result(2, 0, 0, "Enabled"), Ok(None));
        for status in [5, 1630] {
            assert_eq!(
                registry_dword_result(status, 0, 0, "Enabled"),
                Err(format!(
                    "Cannot read notification registry value Enabled: Windows error {status}"
                ))
            );
        }
    }

    #[test]
    fn windows_notification_permission_respects_policy_global_and_app_settings() {
        assert_eq!(
            evaluate_windows_notification_permission(None, None, None),
            "granted"
        );
        assert_eq!(
            evaluate_windows_notification_permission(Some(0), Some(1), None),
            "granted"
        );
        assert_eq!(
            evaluate_windows_notification_permission(None, Some(1), Some(1)),
            "granted"
        );
        assert_eq!(
            evaluate_windows_notification_permission(Some(1), None, None),
            "denied"
        );
        assert_eq!(
            evaluate_windows_notification_permission(Some(1), Some(1), Some(1)),
            "denied"
        );
        assert_eq!(
            evaluate_windows_notification_permission(None, Some(0), None),
            "denied"
        );
        assert_eq!(
            evaluate_windows_notification_permission(None, Some(1), Some(0)),
            "denied"
        );
        assert_eq!(
            evaluate_windows_notification_permission(None, None, Some(0)),
            "denied"
        );
    }

    #[test]
    fn host_permission_state_maps_every_plugin_permission_variant() {
        assert_eq!(
            host_permission_from_state(PermissionState::Granted),
            "granted"
        );
        assert_eq!(
            host_permission_from_state(PermissionState::Denied),
            "denied"
        );
        assert_eq!(
            host_permission_from_state(PermissionState::Prompt),
            "default"
        );
        assert_eq!(
            host_permission_from_state(PermissionState::PromptWithRationale),
            "default"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_notification_permission_probe_returns_valid_host_state() {
        let state = windows_notification_permission("ai.opencorvus.overlay").unwrap();
        assert!(matches!(state, "granted" | "denied"));
    }
}
