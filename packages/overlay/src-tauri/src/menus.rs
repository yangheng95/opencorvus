#[cfg(any(target_os = "macos", test))]
use crate::contracts::DEVTOOLS_ENABLED;
use crate::{contracts::NativeLocale, icons::create_tray_icon, window::show_window};
#[cfg(target_os = "macos")]
use tauri::menu::{AboutMetadataBuilder, MenuBuilder, SubmenuBuilder};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, Runtime,
};

const TRAY_ID: &str = "main-tray";
const TRAY_TOOLTIP_DEFAULT: &str = "OpenCorvus";

const NATIVE_MENU_EVENT: &str = "oc:native-menu";
const QUIT_ACTION: &str = "native-menu:quit";

pub(crate) fn emit_native_action<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if id == QUIT_ACTION {
        if let Some(window) = app.get_webview_window("main") {
            show_window(&window);
        }
    }
    let target = app.webview_windows().into_values().find(|window| {
        crate::window::is_workbench(window.label()) && window.is_focused().unwrap_or(false)
    });
    let label = target
        .as_ref()
        .map(|window| window.label())
        .unwrap_or("main");
    if let Err(error) = app.emit_to(label, NATIVE_MENU_EVENT, id) {
        eprintln!("overlay: [native_menu_emit_failed] action={id} {error}");
    }
}

#[cfg(any(target_os = "macos", test))]
fn native_actions(
    locale: NativeLocale,
) -> [(&'static str, &'static str, Option<&'static str>); 20] {
    [
        (
            "native-menu:settings",
            locale.text("Settings...", "设置…"),
            Some("CmdOrCtrl+,"),
        ),
        (
            QUIT_ACTION,
            locale.text("Quit OpenCorvus", "退出 OpenCorvus"),
            Some("CmdOrCtrl+Q"),
        ),
        (
            "native-menu:new-window",
            locale.text("New Window", "新建窗口"),
            Some("CmdOrCtrl+Shift+N"),
        ),
        (
            "native-menu:new-chat",
            locale.text("New Chat", "新建对话"),
            Some("CmdOrCtrl+N"),
        ),
        (
            "native-menu:open-folder",
            locale.text("Open Folder...", "打开文件夹…"),
            Some("CmdOrCtrl+O"),
        ),
        (
            "native-menu:close-project",
            locale.text("Close Project", "关闭项目"),
            Some("CmdOrCtrl+W"),
        ),
        (
            "native-menu:search",
            locale.text("Search", "搜索"),
            Some("CmdOrCtrl+G"),
        ),
        (
            "native-menu:providers",
            locale.text("Providers...", "提供商…"),
            None,
        ),
        (
            "native-menu:theme-system",
            locale.text("System", "跟随系统"),
            None,
        ),
        (
            "native-menu:theme-light",
            locale.text("Light", "浅色"),
            None,
        ),
        ("native-menu:theme-dark", locale.text("Dark", "深色"), None),
        (
            "native-menu:toggle-locale",
            locale.text("Switch Language", "切换语言"),
            None,
        ),
        (
            "native-menu:zoom-in",
            locale.text("Zoom In", "放大"),
            Some("CmdOrCtrl+="),
        ),
        (
            "native-menu:zoom-out",
            locale.text("Zoom Out", "缩小"),
            Some("CmdOrCtrl+-"),
        ),
        (
            "native-menu:zoom-reset",
            locale.text("Actual Size", "实际大小"),
            Some("CmdOrCtrl+0"),
        ),
        (
            "native-menu:reset-layout",
            locale.text("Reset Layout", "重置布局"),
            None,
        ),
        (
            "native-menu:docs",
            locale.text("Documentation", "文档"),
            None,
        ),
        (
            "native-menu:sdk",
            locale.text("SDK Reference", "SDK 参考"),
            None,
        ),
        (
            "native-menu:logs",
            locale.text("Open Logs", "打开日志"),
            None,
        ),
        (
            "native-menu:devtools",
            locale.text("Developer Tools", "开发者工具"),
            None,
        ),
    ]
}

#[cfg(any(target_os = "macos", test))]
fn native_action_enabled(id: &str) -> bool {
    id != "native-menu:devtools" || DEVTOOLS_ENABLED
}

#[cfg(target_os = "macos")]
pub(crate) fn build_macos_application_menu<R: Runtime>(
    app: &AppHandle<R>,
    locale: NativeLocale,
) -> tauri::Result<Menu<R>> {
    let [settings, quit, new_window, new_chat, open_folder, close_project, search, providers, theme_system, theme_light, theme_dark, toggle_locale, zoom_in, zoom_out, zoom_reset, reset_layout, docs, sdk, logs, devtools] =
        native_actions(locale);
    let item = |(id, label, shortcut): (&str, &str, Option<&str>)| {
        MenuItem::with_id(app, id, label, native_action_enabled(id), shortcut)
    };

    let application = SubmenuBuilder::new(app, "OpenCorvus")
        .about_with_text(
            locale.text("About OpenCorvus", "关于 OpenCorvus"),
            Some(
                AboutMetadataBuilder::new()
                    .name(Some("OpenCorvus"))
                    .version(Some(env!("CARGO_PKG_VERSION")))
                    .build(),
            ),
        )
        .separator()
        .item(&item(settings)?)
        .separator()
        .services_with_text(locale.text("Services", "服务"))
        .separator()
        .hide_with_text(locale.text("Hide OpenCorvus", "隐藏 OpenCorvus"))
        .hide_others_with_text(locale.text("Hide Others", "隐藏其他应用"))
        .show_all_with_text(locale.text("Show All", "显示全部"))
        .separator()
        .item(&item(quit)?)
        .build()?;

    let file = SubmenuBuilder::new(app, locale.text("File", "文件"))
        .item(&item(new_window)?)
        .item(&item(new_chat)?)
        .separator()
        .item(&item(open_folder)?)
        .item(&item(close_project)?)
        .build()?;

    let edit = SubmenuBuilder::new(app, locale.text("Edit", "编辑"))
        .undo_with_text(locale.text("Undo", "撤销"))
        .redo_with_text(locale.text("Redo", "重做"))
        .separator()
        .cut_with_text(locale.text("Cut", "剪切"))
        .copy_with_text(locale.text("Copy", "复制"))
        .paste_with_text(locale.text("Paste", "粘贴"))
        .select_all_with_text(locale.text("Select All", "全选"))
        .separator()
        .item(&item(search)?)
        .item(&item(providers)?)
        .build()?;

    let theme = SubmenuBuilder::new(app, locale.text("Theme", "主题"))
        .item(&item(theme_system)?)
        .item(&item(theme_light)?)
        .item(&item(theme_dark)?)
        .build()?;
    let view = SubmenuBuilder::new(app, locale.text("View", "视图"))
        .item(&theme)
        .item(&item(toggle_locale)?)
        .separator()
        .item(&item(zoom_in)?)
        .item(&item(zoom_out)?)
        .item(&item(zoom_reset)?)
        .separator()
        .item(&item(reset_layout)?)
        .build()?;

    let window = SubmenuBuilder::new(app, locale.text("Window", "窗口"))
        .minimize_with_text(locale.text("Minimize", "最小化"))
        .fullscreen_with_text(locale.text("Full Screen", "全屏"))
        .separator()
        .bring_all_to_front_with_text(locale.text("Bring All to Front", "全部置于顶层"))
        .build()?;

    let help = SubmenuBuilder::new(app, locale.text("Help", "帮助"))
        .item(&item(docs)?)
        .item(&item(sdk)?)
        .separator()
        .item(&item(logs)?)
        .item(&item(devtools)?)
        .build()?;

    MenuBuilder::new(app)
        .items(&[&application, &file, &edit, &view, &window, &help])
        .build()
}

fn tray_labels(locale: NativeLocale) -> [(&'static str, &'static str); 4] {
    [
        ("show", locale.text("Show Panel", "显示面板")),
        ("hide", locale.text("Hide Panel", "隐藏面板")),
        ("restart", locale.text("Restart", "重启后端")),
        ("quit", locale.text("Quit", "退出")),
    ]
}

// Linux trays retain the original menu. Keep its item handles to update in place.
pub(crate) struct TrayItems<R: Runtime>(Vec<MenuItem<R>>);

pub(crate) fn build_tray<R: Runtime>(
    app: &AppHandle<R>,
    locale: NativeLocale,
    restart: fn(AppHandle<R>),
) -> tauri::Result<TrayItems<R>> {
    let items = tray_labels(locale)
        .into_iter()
        .map(|(id, label)| MenuItem::with_id(app, id, label, true, None::<&str>))
        .collect::<tauri::Result<Vec<_>>>()?;
    let separator = tauri::menu::PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[&items[0], &items[1], &items[2], &separator, &items[3]],
    )?;
    let icon = create_tray_icon();

    let _tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip(TRAY_TOOLTIP_DEFAULT)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| {
            let id = event.id().as_ref();
            match id {
                "show" => {
                    if let Some(window) = app.get_webview_window("main") {
                        show_window(&window);
                    }
                }
                "hide" => {
                    if let Some(window) = app.get_webview_window("main") {
                        if let Err(error) = window.hide() {
                            eprintln!("overlay: [tray_hide_failed] {error}");
                        }
                    }
                }
                "restart" => restart(app.clone()),
                "quit" => emit_native_action(app, QUIT_ACTION),
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let tauri::tray::TrayIconEvent::Click {
                button: tauri::tray::MouseButton::Left,
                button_state: tauri::tray::MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    show_window(&window);
                }
            }
        })
        .build(app)?;

    Ok(TrayItems(items))
}

pub(crate) fn refresh_native_menus<R: Runtime>(
    app: &AppHandle<R>,
    locale: NativeLocale,
) -> tauri::Result<()> {
    for (item, (_, label)) in app
        .state::<TrayItems<R>>()
        .0
        .iter()
        .zip(tray_labels(locale))
    {
        item.set_text(label)?;
    }
    #[cfg(target_os = "macos")]
    app.set_menu(build_macos_application_menu(app, locale)?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_and_tray_localize_actions_preserving_ids_and_shortcuts() {
        let en = native_actions(NativeLocale::EnUs);
        let zh = native_actions(NativeLocale::ZhCn);
        assert_eq!(
            en[0],
            ("native-menu:settings", "Settings...", Some("CmdOrCtrl+,"))
        );
        assert_eq!(native_action_enabled(en[19].0), DEVTOOLS_ENABLED);
        assert!(native_action_enabled(en[0].0));
        assert_eq!(zh[19], ("native-menu:devtools", "开发者工具", None));
        assert_eq!(
            en.map(|(id, _, key)| (id, key)),
            zh.map(|(id, _, key)| (id, key))
        );
        assert_eq!(
            tray_labels(NativeLocale::ZhCn),
            [
                ("show", "显示面板"),
                ("hide", "隐藏面板"),
                ("restart", "重启后端"),
                ("quit", "退出")
            ]
        );
        assert_eq!(tray_labels(NativeLocale::EnUs)[2], ("restart", "Restart"));
    }
}
