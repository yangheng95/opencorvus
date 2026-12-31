// Prevents additional console window on Windows in release
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod contracts;
mod handoff;
mod icons;
#[cfg(test)]
mod integration_tests;
mod lifecycle;
mod menus;
mod notification;
mod occurrence;
mod os;
mod paths;
mod payload;
mod platform;
mod preview;
mod process_http;
mod settings;
mod supervisor;
#[cfg(windows)]
mod trusted_webviews;
mod update;
mod window;

#[cfg(target_os = "macos")]
use crate::menus::{build_macos_application_menu, emit_native_action};
use crate::{
    handoff::{accept_expert_squad_install_handoff, PendingExpertSquadInstallHandoff},
    lifecycle::restart_from_tray,
    menus::build_tray,
    paths::{ensure_private_dir, overlay_runtime_paths},
    settings::{load_overlay_settings, overlay_settings_path},
    supervisor::Server,
    update::DesktopUpdateCoordinator,
    window::clear_native_notification_attention,
};
use tauri::Manager;
#[cfg(any(target_os = "macos", windows, target_os = "linux"))]
use tauri_plugin_deep_link::DeepLinkExt;

fn lock_state<'a, T>(
    state: &'a std::sync::Mutex<T>,
    owner: &str,
) -> Result<std::sync::MutexGuard<'a, T>, String> {
    state
        .lock()
        .map_err(|_| format!("[state_poisoned] {owner}"))
}

fn main() {
    // An inherited WebView2 override takes precedence over per-webview
    // data directories. Clear it before creating any worker threads.
    #[cfg(windows)]
    std::env::remove_var("WEBVIEW2_USER_DATA_FOLDER");
    let builder = tauri::Builder::default();

    #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        for argument in argv {
            accept_expert_squad_install_handoff(app, &argument);
        }
    }));

    let builder = builder
        .manage(Server::default())
        .manage(lifecycle::StartupSnapshot::default())
        .manage(PendingExpertSquadInstallHandoff::default())
        .manage(DesktopUpdateCoordinator::default())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build());

    #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_deep_link::init());

    #[cfg(target_os = "macos")]
    let builder = builder.on_menu_event(|app, event| {
        let id = event.id().as_ref();
        if id.starts_with("native-menu:") {
            emit_native_action(app, id);
        }
    });

    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::overlay_settings_load,
        commands::overlay_menu_refresh,
        commands::overlay_settings_save,
        commands::overlay_clipboard_read_text,
        commands::overlay_clipboard_write_text,
        commands::overlay_expert_squad_install_handoff_current,
        commands::overlay_expert_squad_install_handoff_acknowledge,
        commands::overlay_server_info,
        commands::overlay_server_restart,
        commands::overlay_startup_begin,
        commands::overlay_startup_retry,
        lifecycle::overlay_startup_snapshot,
        commands::overlay_startup_open_log,
        commands::overlay_startup_open_backup_dir,
        commands::overlay_startup_archive_database,
        commands::overlay_open_path,
        commands::overlay_open_url,
        commands::overlay_save_file,
        commands::overlay_open_project_editor,
        commands::overlay_browser_preview_sync,
        commands::overlay_browser_preview_navigate,
        commands::overlay_browser_preview_navigate_url,
        commands::overlay_browser_preview_current_page,
        commands::overlay_browser_preview_close,
        commands::overlay_browser_preview_destroy,
        commands::overlay_browser_preview_selection_set_enabled,
        commands::overlay_browser_preview_selection_take,
        commands::overlay_browser_preview_set_zoom,
        commands::overlay_pick_dir,
        commands::overlay_notification_permission,
        commands::overlay_notification_request_permission,
        commands::overlay_notification_send,
        #[cfg(feature = "devtools")]
        commands::overlay_toggle_devtools,
        commands::overlay_desktop_update_check,
        commands::overlay_desktop_update_download,
        commands::overlay_desktop_update_install,
        window::overlay_new_window,
        commands::overlay_quit
    ]);

    let application = builder
        .setup(|app| {
            #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
            {
                // A first Windows protocol launch reaches the registered executable as a
                // command-line argument. The deep-link plugin's `get_current()` is not a
                // reliable source for that cold-start argument, so ingest argv through the
                // same strict handoff parser used by the single-instance callback.
                for argument in handoff::unicode_arguments(std::env::args_os().skip(1)) {
                    accept_expert_squad_install_handoff(app.handle(), &argument);
                }
                let handle = app.handle().clone();
                app.deep_link().on_open_url(move |event| {
                    for url in event.urls() {
                        accept_expert_squad_install_handoff(&handle, url.as_str());
                    }
                });
                if let Some(urls) = app
                    .deep_link()
                    .get_current()
                    .map_err(std::io::Error::other)?
                {
                    for url in urls {
                        accept_expert_squad_install_handoff(app.handle(), url.as_str());
                    }
                }
                #[cfg(any(windows, target_os = "linux"))]
                if let Err(error) = app.deep_link().register_all() {
                    eprintln!("overlay: [deep_link_register_failed] {error}");
                }
            }
            let runtime_paths =
                overlay_runtime_paths(app.handle()).map_err(std::io::Error::other)?;
            ensure_private_dir(&runtime_paths.root)?;
            ensure_private_dir(&runtime_paths.webview_dir)?;
            ensure_private_dir(&runtime_paths.preview_webview_dir())?;
            app.manage(runtime_paths);
            #[cfg(windows)]
            app.handle().plugin(trusted_webviews::plugin())?;
            // Keep the diagnostic surface available if startup cannot load settings.
            let saved = match overlay_settings_path(app.handle()).and_then(|path| load_overlay_settings(&path)) {
                Ok(saved) => saved,
                Err(error) => {
                    eprintln!("overlay: [initial_settings_failed] {error}");
                    None
                }
            };
            let locale = saved.as_ref().map(|s| s.locale).unwrap_or_default();
            #[cfg(target_os = "macos")]
            app.set_menu(build_macos_application_menu(app.handle(), locale)?)?;
            app.manage(build_tray(app.handle(), locale, restart_from_tray)?);
            let startup_theme = saved.map(|settings| settings.theme).unwrap_or_else(|| "system".into());
            window::build_workbench(app.handle(), None, &startup_theme)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Focused(true)) {
                clear_native_notification_attention(|| window.request_user_attention(None));
            }
        })
        .build(tauri::generate_context!());
    let application = match application {
        Ok(app) => app,
        Err(error) => {
            eprintln!("overlay: [application_build_failed] {error}");
            std::process::exit(1);
        }
    };
    application.run(lifecycle::handle_application_event)
}
