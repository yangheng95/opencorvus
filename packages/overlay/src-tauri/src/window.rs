use serde::Deserialize;
#[cfg(windows)]
use std::sync::OnceLock;
use tauri::{utils::config::Color, Runtime};

pub(crate) const OVERLAY_STARTUP_SURFACE_LIGHT: Color = Color(255, 255, 255, 255);
pub(crate) const OVERLAY_STARTUP_SURFACE_DARK: Color = Color(19, 19, 21, 255);

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct OverlayWindowSize {
    pub(crate) width: f64,
    pub(crate) height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct OverlayWindowPosition {
    pub(crate) x: f64,
    pub(crate) y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct OverlayWindowPlacement {
    pub(crate) size: OverlayWindowSize,
    pub(crate) position: OverlayWindowPosition,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OverlayWindowPlacementConfig {
    initial_work_area_ratio: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct OverlayWindowConstraints {
    pub(crate) min_size: OverlayWindowSize,
    pub(crate) min_aspect_ratio: f64,
}

fn overlay_window_constraints(min_size: OverlayWindowSize) -> OverlayWindowConstraints {
    OverlayWindowConstraints {
        min_size,
        min_aspect_ratio: min_size.width / min_size.height,
    }
}

type MainConstraints = Result<OverlayWindowConstraints, &'static str>;

pub(crate) fn overlay_main_size_constraints(
    config: &tauri::utils::config::Config,
) -> MainConstraints {
    let main_window = config
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or("main window config must exist")?;
    let min_size = OverlayWindowSize {
        width: main_window
            .min_width
            .ok_or("main window config must set minWidth")?,
        height: main_window
            .min_height
            .ok_or("main window config must set minHeight")?,
    };
    let configured_size = OverlayWindowSize {
        width: main_window.width,
        height: main_window.height,
    };
    if !min_size.width.is_finite()
        || !min_size.height.is_finite()
        || min_size.width <= 0.0
        || min_size.height <= 0.0
    {
        return Err("main window minimum size must be finite and positive");
    }
    if !configured_size.width.is_finite() || configured_size.width < min_size.width {
        return Err("main window config width must be greater than or equal to minWidth");
    }
    if !configured_size.height.is_finite() || configured_size.height < min_size.height {
        return Err("main window config height must be greater than or equal to minHeight");
    }
    Ok(overlay_window_constraints(min_size))
}

fn overlay_window_placement_config(
    config: &tauri::utils::config::Config,
) -> Result<OverlayWindowPlacementConfig, String> {
    let value = config
        .plugins
        .0
        .get("opencorvus")
        .ok_or_else(|| "Tauri config must define plugins.opencorvus".to_string())?;
    let placement: OverlayWindowPlacementConfig = serde_json::from_value(value.clone())
        .map_err(|error| format!("invalid Tauri plugins.opencorvus config: {error}"))?;
    if !placement.initial_work_area_ratio.is_finite()
        || !(0.0..=1.0).contains(&placement.initial_work_area_ratio)
        || placement.initial_work_area_ratio == 0.0
    {
        return Err(
            "plugins.opencorvus.initialWorkAreaRatio must be greater than 0 and at most 1"
                .to_string(),
        );
    }
    Ok(placement)
}

pub(crate) fn overlay_main_window_placement<R: Runtime>(
    app: &tauri::App<R>,
    constraints: MainConstraints,
) -> Result<OverlayWindowPlacement, String> {
    let constraints = constraints?;
    let placement_config = overlay_window_placement_config(app.config())?;
    let monitor = app
        .primary_monitor()
        .map_err(|error| format!("failed to read the primary monitor: {error}"))?
        .ok_or_else(|| "primary monitor is unavailable".to_string())?;
    let scale_factor = monitor.scale_factor();
    if !scale_factor.is_finite() || scale_factor <= 0.0 {
        return Err(format!(
            "primary monitor reported invalid scale factor {scale_factor}"
        ));
    }

    let work_area = monitor.work_area();
    let work_size = OverlayWindowSize {
        width: f64::from(work_area.size.width) / scale_factor,
        height: f64::from(work_area.size.height) / scale_factor,
    };
    if work_size.width < constraints.min_size.width
        || work_size.height < constraints.min_size.height
    {
        return Err(format!(
            "primary monitor work area {:.0}x{:.0} cannot contain the legal Overlay minimum {:.0}x{:.0}",
            work_size.width,
            work_size.height,
            constraints.min_size.width,
            constraints.min_size.height,
        ));
    }

    let size = OverlayWindowSize {
        width: (work_size.width * placement_config.initial_work_area_ratio)
            .max(constraints.min_size.width),
        height: (work_size.height * placement_config.initial_work_area_ratio)
            .max(constraints.min_size.height),
    };
    let work_origin = OverlayWindowPosition {
        x: f64::from(work_area.position.x) / scale_factor,
        y: f64::from(work_area.position.y) / scale_factor,
    };
    Ok(OverlayWindowPlacement {
        size,
        position: OverlayWindowPosition {
            x: work_origin.x + (work_size.width - size.width) / 2.0,
            y: work_origin.y + (work_size.height - size.height) / 2.0,
        },
    })
}

fn overlay_min_aspect_ratio(constraints: OverlayWindowConstraints) -> f64 {
    constraints.min_aspect_ratio
}

#[cfg(windows)]
#[derive(Clone, Copy, Debug, PartialEq)]
struct OverlayResizeRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[cfg(windows)]
impl OverlayResizeRect {
    fn width(self) -> i32 {
        self.right - self.left
    }

    fn height(self) -> i32 {
        self.bottom - self.top
    }
}

#[cfg(windows)]
#[derive(Clone, Copy, Debug, PartialEq)]
struct OverlayMaximizedBounds {
    position_x: i32,
    position_y: i32,
    width: i32,
    height: i32,
}

#[cfg(windows)]
fn overlay_maximized_bounds_from_work_area(
    monitor: OverlayResizeRect,
    work_area: OverlayResizeRect,
) -> Option<OverlayMaximizedBounds> {
    let width = work_area.width();
    let height = work_area.height();
    if width <= 0 || height <= 0 {
        return None;
    }
    Some(OverlayMaximizedBounds {
        position_x: work_area.left - monitor.left,
        position_y: work_area.top - monitor.top,
        width,
        height,
    })
}

#[cfg(windows)]
unsafe fn apply_overlay_maximized_work_area(
    hwnd: windows_sys::Win32::Foundation::HWND,
    minmax: &mut windows_sys::Win32::UI::WindowsAndMessaging::MINMAXINFO,
) -> bool {
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };

    let monitor_handle = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
    if monitor_handle.is_null() {
        return false;
    }
    let mut monitor_info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if GetMonitorInfoW(monitor_handle, &mut monitor_info) == 0 {
        return false;
    }
    let Some(bounds) = overlay_maximized_bounds_from_work_area(
        OverlayResizeRect {
            left: monitor_info.rcMonitor.left,
            top: monitor_info.rcMonitor.top,
            right: monitor_info.rcMonitor.right,
            bottom: monitor_info.rcMonitor.bottom,
        },
        OverlayResizeRect {
            left: monitor_info.rcWork.left,
            top: monitor_info.rcWork.top,
            right: monitor_info.rcWork.right,
            bottom: monitor_info.rcWork.bottom,
        },
    ) else {
        return false;
    };
    minmax.ptMaxPosition.x = bounds.position_x;
    minmax.ptMaxPosition.y = bounds.position_y;
    minmax.ptMaxSize.x = bounds.width;
    minmax.ptMaxSize.y = bounds.height;
    true
}

#[cfg(windows)]
#[derive(Clone, Copy, Debug, PartialEq)]
enum OverlayResizeEdge {
    Left,
    Right,
    Top,
    TopLeft,
    TopRight,
    Bottom,
    BottomLeft,
    BottomRight,
}

#[cfg(windows)]
fn overlay_resize_edge_moves_left(edge: OverlayResizeEdge) -> bool {
    matches!(
        edge,
        OverlayResizeEdge::Left | OverlayResizeEdge::TopLeft | OverlayResizeEdge::BottomLeft
    )
}

#[cfg(windows)]
fn overlay_resize_edge_moves_top(edge: OverlayResizeEdge) -> bool {
    matches!(
        edge,
        OverlayResizeEdge::Top | OverlayResizeEdge::TopLeft | OverlayResizeEdge::TopRight
    )
}

#[cfg(windows)]
fn overlay_resize_edge_from_wparam(value: usize) -> Option<OverlayResizeEdge> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        WMSZ_BOTTOM, WMSZ_BOTTOMLEFT, WMSZ_BOTTOMRIGHT, WMSZ_LEFT, WMSZ_RIGHT, WMSZ_TOP,
        WMSZ_TOPLEFT, WMSZ_TOPRIGHT,
    };

    match value as u32 {
        WMSZ_LEFT => Some(OverlayResizeEdge::Left),
        WMSZ_RIGHT => Some(OverlayResizeEdge::Right),
        WMSZ_TOP => Some(OverlayResizeEdge::Top),
        WMSZ_TOPLEFT => Some(OverlayResizeEdge::TopLeft),
        WMSZ_TOPRIGHT => Some(OverlayResizeEdge::TopRight),
        WMSZ_BOTTOM => Some(OverlayResizeEdge::Bottom),
        WMSZ_BOTTOMLEFT => Some(OverlayResizeEdge::BottomLeft),
        WMSZ_BOTTOMRIGHT => Some(OverlayResizeEdge::BottomRight),
        _ => None,
    }
}

#[cfg(windows)]
fn constrain_overlay_resize_rect_to_minimum_aspect(
    rect: OverlayResizeRect,
    edge: OverlayResizeEdge,
    constraints: OverlayWindowConstraints,
) -> OverlayResizeRect {
    let mut next = rect;
    let min_size = constraints.min_size;
    let min_width = min_size.width.round() as i32;
    let min_height = min_size.height.round() as i32;
    if next.width() < min_width {
        if overlay_resize_edge_moves_left(edge) {
            next.left = next.right - min_width;
        } else {
            next.right = next.left + min_width;
        }
    }
    if next.height() < min_height {
        if overlay_resize_edge_moves_top(edge) {
            next.top = next.bottom - min_height;
        } else {
            next.bottom = next.top + min_height;
        }
    }

    let max_height = (next.width() as f64 / overlay_min_aspect_ratio(constraints))
        .round()
        .max(min_size.height) as i32;
    if next.height() > max_height {
        if overlay_resize_edge_moves_top(edge) {
            next.top = next.bottom - max_height;
        } else {
            next.bottom = next.top + max_height;
        }
    }

    next
}

#[cfg(windows)]
struct OverlayWindowGeometryState {
    constraints: OverlayWindowConstraints,
}

#[cfg(windows)]
static OVERLAY_WINDOW_GEOMETRY_STATE: OnceLock<OverlayWindowGeometryState> = OnceLock::new();

#[cfg(windows)]
const OVERLAY_WINDOW_GEOMETRY_SUBCLASS_ID: usize = 0x0C0A_5A51;

#[cfg(windows)]
unsafe extern "system" fn overlay_window_geometry_subclass_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
    subclass_id: usize,
    ref_data: usize,
) -> windows_sys::Win32::Foundation::LRESULT {
    use windows_sys::Win32::{
        Foundation::RECT,
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass},
            WindowsAndMessaging::{MINMAXINFO, WM_GETMINMAXINFO, WM_NCDESTROY, WM_SIZING},
        },
    };

    // WM_GETMINMAXINFO (Window Message Get Minimum/Maximum Information)
    // is the Win32 pre-commit owner for taskbar-aware maximized geometry.
    if msg == WM_GETMINMAXINFO {
        let default_result = DefSubclassProc(hwnd, msg, wparam, lparam);
        let minmax = &mut *(lparam as *mut MINMAXINFO);
        apply_overlay_maximized_work_area(hwnd, minmax);
        return default_result;
    }

    if msg == WM_SIZING {
        let state = &*(ref_data as *const OverlayWindowGeometryState);
        if let Some(edge) = overlay_resize_edge_from_wparam(wparam) {
            let rect = &mut *(lparam as *mut RECT);
            let constrained = constrain_overlay_resize_rect_to_minimum_aspect(
                OverlayResizeRect {
                    left: rect.left,
                    top: rect.top,
                    right: rect.right,
                    bottom: rect.bottom,
                },
                edge,
                state.constraints,
            );
            rect.left = constrained.left;
            rect.top = constrained.top;
            rect.right = constrained.right;
            rect.bottom = constrained.bottom;
            return 1;
        }
    }

    if msg == WM_NCDESTROY {
        RemoveWindowSubclass(
            hwnd,
            Some(overlay_window_geometry_subclass_proc),
            subclass_id,
        );
    }
    DefSubclassProc(hwnd, msg, wparam, lparam)
}

#[cfg(windows)]
pub(crate) fn install_overlay_window_geometry_constraints<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    constraints: MainConstraints,
) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::SetWindowSubclass;

    let constraints = constraints?;

    let state =
        OVERLAY_WINDOW_GEOMETRY_STATE.get_or_init(|| OverlayWindowGeometryState { constraints });
    let hwnd = window.hwnd().map_err(|err| err.to_string())?;
    let ok = unsafe {
        SetWindowSubclass(
            hwnd.0 as _,
            Some(overlay_window_geometry_subclass_proc),
            OVERLAY_WINDOW_GEOMETRY_SUBCLASS_ID,
            state as *const OverlayWindowGeometryState as usize,
        )
    };
    if ok == 0 {
        return Err("failed to install overlay window geometry constraints".to_string());
    }
    Ok(())
}

pub(crate) fn show_window<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    clear_native_notification_attention(|| window.request_user_attention(None));
    if let Err(error) = window.unminimize() {
        eprintln!("overlay: [window_unminimize_failed] {error}");
    }
    if let Err(error) = window.show() {
        eprintln!("overlay: [window_show_failed] {error}");
        return;
    }
    if let Err(error) = window.set_focus() {
        eprintln!("overlay: [window_focus_failed] {error}");
    }
}

pub(crate) fn clear_native_notification_attention<E: std::fmt::Display>(
    clear_attention: impl FnOnce() -> Result<(), E>,
) {
    if let Err(error) = clear_attention() {
        eprintln!("overlay: cannot clear native notification attention: {error}");
    }
}
