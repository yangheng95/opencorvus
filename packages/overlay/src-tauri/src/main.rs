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
mod update;
mod window;

#[cfg(target_os = "macos")]
use crate::menus::{build_macos_application_menu, NATIVE_MENU_EVENT};
#[cfg(windows)]
use crate::window::install_overlay_window_geometry_constraints;
use crate::{
    contracts::DEVTOOLS_ENABLED,
    handoff::{accept_expert_squad_install_handoff, PendingExpertSquadInstallHandoff},
    icons::set_window_icon,
    lifecycle::restart_from_tray,
    menus::build_tray,
    os::{resolve_unique_download_path, sanitize_download_filename},
    paths::{ensure_private_dir, overlay_runtime_paths},
    settings::{load_overlay_settings, overlay_settings_path},
    supervisor::{stop_server, Server},
    update::DesktopUpdateCoordinator,
    window::{
        clear_native_notification_attention, overlay_main_size_constraints,
        overlay_main_window_placement, OVERLAY_STARTUP_SURFACE_DARK, OVERLAY_STARTUP_SURFACE_LIGHT,
    },
};
use std::fs;
#[cfg(target_os = "macos")]
use tauri::Emitter;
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
            if let Err(error) = app.emit_to("main", NATIVE_MENU_EVENT, id) {
                eprintln!("overlay: [native_menu_emit_failed] action={id} {error}");
            }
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
                for argument in std::env::args().skip(1) {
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
            let main_window_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .ok_or_else(|| std::io::Error::other("main window config must exist"))?;
            let constraints = overlay_main_size_constraints(app.config());
            let placement =
                overlay_main_window_placement(app, constraints).map_err(std::io::Error::other)?;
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
            let startup_theme_json = serde_json::to_string(&startup_theme)?;
            tauri::WebviewWindowBuilder::from_config(app.handle(), main_window_config)?
                .initialization_script(format!(
                    "globalThis.__OPENCORVUS_STARTUP_THEME__ = {startup_theme_json}; globalThis.__OPENCORVUS_DEVTOOLS__ = {DEVTOOLS_ENABLED};"
                ))
                .inner_size(placement.size.width, placement.size.height)
                .position(placement.position.x, placement.position.y)
                .data_directory(runtime_paths.webview_dir)
                .on_download(|webview, event| {
                    if let tauri::webview::DownloadEvent::Requested { destination, .. } = event {
                        let suggested = destination
                            .file_name()
                            .and_then(|name| name.to_str())
                            .unwrap_or("download");
                        let safe_name = sanitize_download_filename(suggested);
                        let downloads = match webview.app_handle().path().download_dir() {
                            Ok(path) => path,
                            Err(error) => {
                                eprintln!("overlay: [download_directory_unavailable] {error}");
                                return false;
                            }
                        };
                        if let Err(error) = fs::create_dir_all(&downloads) {
                            eprintln!("overlay: [download_directory_failed] {error}");
                            return false;
                        }
                        *destination = resolve_unique_download_path(&downloads, &safe_name);
                    }
                    true
                })
                .build()?;
            // bundle.icon applies to packaged apps; set the runtime icon as well
            // so development builds use the same native taskbar/Alt+Tab identity.
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                window.with_webview(|webview| {
                    if let Err(error) = platform::macos_webview_keyboard::install_arrow_key_repair(webview.inner()) {
                        eprintln!("overlay: [keyboard_repair_failed] {error}");
                    }
                })?;

                set_window_icon(&window);
                // macOS receives its full-size Overlay titlebar during window
                // construction. Windows and Linux remove the hidden
                // construction decoration before this window is ever shown.
                #[cfg(not(target_os = "macos"))]
                window.set_decorations(false)?;
                #[cfg(not(target_os = "macos"))]
                window.remove_menu()?;
                let startup_surface = match startup_theme.as_str() {
                    "dark" => OVERLAY_STARTUP_SURFACE_DARK,
                    "light" => OVERLAY_STARTUP_SURFACE_LIGHT,
                    _ if window
                        .theme()
                        .is_ok_and(|theme| theme == tauri::Theme::Dark) =>
                    {
                        OVERLAY_STARTUP_SURFACE_DARK
                    }
                    _ => OVERLAY_STARTUP_SURFACE_LIGHT,
                };
                window.set_background_color(Some(startup_surface))?;

                // Keep the WebView2 controller at its configured construction
                // size. Resizing the native parent before its first document
                // paint leaves a temporarily uncovered backing surface.
                let min_size = constraints.min_size;
                window.set_min_size(Some(tauri::LogicalSize::new(
                    min_size.width,
                    min_size.height,
                )))?;
                #[cfg(windows)]
                install_overlay_window_geometry_constraints(&window, constraints)
                    .map_err(std::io::Error::other)?;
            }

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
    application.run(|app, event| match event {
        tauri::RunEvent::Exit => stop_server(app),
        _ => {}
    })
}
